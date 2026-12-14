use std::fs;
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbSettings {
    executable: String,
    serial: String,
    directory: String,
    package: String,
    activity: String,
    #[serde(default)]
    host: String,
    #[serde(default)]
    port: String,
}

fn is_bare_adb_name(executable: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        executable.eq_ignore_ascii_case("adb") || executable.eq_ignore_ascii_case("adb.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        executable == "adb"
    }
}

fn is_expected_adb_filename(name: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        name.eq_ignore_ascii_case("adb.exe") || name.eq_ignore_ascii_case("adb")
    }
    #[cfg(not(target_os = "windows"))]
    {
        name == "adb"
    }
}

fn validate_adb_executable(raw: &str) -> Result<(), String> {
    let executable = raw.trim();
    if executable.is_empty() || executable.starts_with('-') || raw.chars().any(char::is_control) {
        return Err("请在设置中填写 ADB 可执行文件路径".into());
    }
    if is_bare_adb_name(executable) {
        return Ok(());
    }
    let path = Path::new(executable);
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::CurDir | Component::ParentDir))
    {
        return Err("ADB 可执行文件路径必须为绝对路径或直接使用 adb".into());
    }
    let Some(file_name) = path.file_name().and_then(|value| value.to_str()) else {
        return Err("ADB 可执行文件名必须为 adb".into());
    };
    if !is_expected_adb_filename(file_name) {
        return Err(if cfg!(target_os = "windows") {
            "ADB 可执行文件名必须为 adb.exe".into()
        } else {
            "ADB 可执行文件名必须为 adb".into()
        });
    }
    Ok(())
}

fn resolve_adb_executable(raw: &str) -> Result<PathBuf, String> {
    validate_adb_executable(raw)?;
    let executable = raw.trim();
    if is_bare_adb_name(executable) {
        let binary_name = if cfg!(target_os = "windows") {
            "adb.exe"
        } else {
            "adb"
        };
        if let Some(path_env) = std::env::var_os("PATH") {
            for directory in std::env::split_paths(&path_env) {
                if directory.as_os_str().is_empty() || !directory.is_absolute() {
                    continue;
                }
                let candidate = directory.join(binary_name);
                if candidate.is_file() {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        if fs::metadata(&candidate)
                            .map(|meta| meta.permissions().mode() & 0o111 != 0)
                            .unwrap_or(false)
                        {
                            return Ok(candidate);
                        }
                    }
                    #[cfg(not(unix))]
                    {
                        return Ok(candidate);
                    }
                }
            }
        }
        return Err("无法启动 ADB，请检查设置中的路径：在 PATH 中未找到 adb".into());
    }
    let path = PathBuf::from(executable);
    if path.is_file() {
        return Ok(path);
    }
    #[cfg(target_os = "windows")]
    if path
        .file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("adb"))
    {
        let with_exe = path.with_extension("exe");
        if with_exe.is_file() {
            return Ok(with_exe);
        }
    }
    Err("无法启动 ADB，请检查设置中的路径：文件不存在".into())
}

impl AdbSettings {
    fn validate(&self) -> Result<(), String> {
        validate_adb_executable(&self.executable)?;
        if self.serial.starts_with('-') || self.serial.chars().any(char::is_whitespace) {
            return Err("设备序列号不能包含空白或以 - 开头".into());
        }
        let safe_name = |s: &str| {
            !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._".contains(&c))
        };
        if !safe_name(&self.package) || !self.package.contains('.') {
            return Err("百度输入法包名无效".into());
        }
        if !self.activity.is_empty() && !safe_name(&self.activity) {
            return Err("预览 Activity 请填写类名，不含包名/前缀或命令参数".into());
        }
        if !self.directory.is_empty()
            && (!(self.directory.starts_with("/sdcard/")
                || self.directory.starts_with("/storage/emulated/0/"))
                || self
                    .directory
                    .split('/')
                    .any(|part| part == ".." || part == ".")
                || !self
                    .directory
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/_-.".contains(&c)))
        {
            return Err(
                "设备目录须位于 /sdcard/ 或 /storage/emulated/0/ 下，且仅含英文、数字、/_-.".into(),
            );
        }
        self.network_target()?;
        Ok(())
    }

    fn network_target(&self) -> Result<Option<String>, String> {
        if self.host.is_empty() && self.port.is_empty() {
            return Ok(None);
        }
        network_endpoint(&self.host, &self.port).map(Some)
    }
}
/// 手机端输入法：皮肤格式、导入入口与目录都由它决定，包名是唯一判据。
#[derive(Clone, Copy, PartialEq, Eq)]
enum SkinTarget {
    Baidu,
    Sogou,
    ShouXin,
    Custom,
}

impl SkinTarget {
    fn of(package: &str) -> Self {
        if package.starts_with("com.baidu.input") {
            Self::Baidu
        } else if package.starts_with("com.sohu.inputmethod.sogou") {
            Self::Sogou
        } else if package.starts_with("com.xinshuru.inputmethod") {
            Self::ShouXin
        } else {
            Self::Custom
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Baidu => "百度输入法",
            Self::Sogou => "搜狗输入法",
            Self::ShouXin => "手心输入法",
            Self::Custom => "输入法",
        }
    }

    /// 各输入法手机端能安装的皮肤包格式。
    fn formats(self) -> &'static [&'static str] {
        match self {
            Self::Baidu | Self::Custom => &["bds", "bda"],
            Self::Sogou => &["ssf"],
            Self::ShouXin => &["sxi"],
        }
    }

    /// 接收皮肤文件的界面；设置里留空时用它。
    fn import_activity(self) -> Option<&'static str> {
        match self {
            Self::Baidu => Some(".ImeUpdateActivity"),
            Self::ShouXin => Some(".FTInputSettingsActivity"),
            _ => None,
        }
    }

    /// adb shell 会再次解析参数，通配 MIME 必须引用，避免展开成设备文件路径。
    fn mime_type(self) -> &'static str {
        match self {
            Self::Baidu => "application/octet-stream",
            _ => "'*/*'",
        }
    }
}

/// 默认放在输入法自己的外部目录：没有存储权限的输入法也能读。
fn skin_directory(settings: &AdbSettings) -> String {
    if settings.directory.is_empty() {
        match SkinTarget::of(&settings.package) {
            SkinTarget::Sogou => format!(
                "/sdcard/Android/data/{}/files/sga/wallpaper",
                settings.package
            ),
            // .piska 的 ACTION_VIEW 入口按 file:// 读取，放输入法自己的目录才不需要存储权限。
            _ => format!("/sdcard/Android/data/{}/files/KeySkin", settings.package),
        }
    } else {
        settings.directory.trim_end_matches('/').to_owned()
    }
}

fn network_endpoint(host: &str, port: &str) -> Result<String, String> {
    let ip = host
        .parse::<IpAddr>()
        .map_err(|_| "请填写有效的设备 IP（IPv4 或 IPv6，不含端口）")?;
    let port = port
        .parse::<u16>()
        .ok()
        .filter(|port| *port > 0)
        .ok_or("端口须为 1–65535 的整数")?;
    Ok(std::net::SocketAddr::new(ip, port).to_string())
}

const ADB_TIMEOUT: Duration = Duration::from_secs(60);

fn is_dump_command(args: &[&str]) -> bool {
    args.windows(2)
        .any(|pair| pair[0] == "shell" && matches!(pair[1], "dumpsys" | "cat"))
}

fn run_adb_input(
    executable: &str,
    args: &[&str],
    input: Option<&str>,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
) -> Result<String, String> {
    let resolved = resolve_adb_executable(executable)?;
    let mut command = Command::new(resolved);
    command
        .args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // 不为每条 ADB 命令弹出控制台。
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动 ADB，请检查设置中的路径：{e}"))?;
    let read = |mut pipe: Box<dyn Read + Send>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            pipe.read_to_end(&mut bytes).map(|_| bytes)
        })
    };
    let stdout = read(Box::new(child.stdout.take().unwrap()));
    let stderr = read(Box::new(child.stderr.take().unwrap()));
    if let Some(input) = input {
        if let Err(error) = child.stdin.take().unwrap().write_all(input.as_bytes()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("无法提交 ADB 配对码：{error}"));
        }
    }
    let started = Instant::now();
    let mut interval = Duration::from_millis(2);
    let status = loop {
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("已取消分享到 ADB".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(interval);
                interval = (interval * 2).min(Duration::from_millis(50));
            }
            result => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(match result {
                    Err(error) => format!("读取 ADB 状态失败：{error}"),
                    _ => "ADB 操作超时，请检查设备连接后重试".into(),
                });
            }
        }
    };
    // Check timeout/cancel errors before joining pipe threads so an inherited adb daemon never hangs.
    let status = status?;
    let output = stdout
        .join()
        .map_err(|_| "读取 ADB 输出失败")?
        .map_err(|e| e.to_string())?;
    let errors = stderr
        .join()
        .map_err(|_| "读取 ADB 错误失败")?
        .map_err(|e| e.to_string())?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output),
        String::from_utf8_lossy(&errors)
    );
    let heuristic_error = !is_dump_command(args)
        && text.lines().any(|line| {
            let line = line.trim();
            line.starts_with("Error:")
                || line.starts_with("Error type")
                || line.starts_with("Exception")
        });
    if !status.success() || heuristic_error {
        return Err(format!("ADB 执行失败：{}", text.trim()));
    }
    Ok(text)
}

fn select_device(output: &str, requested: &str) -> Result<String, String> {
    let devices: Vec<_> = output
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let serial = parts.next()?;
            let state = parts.next()?;
            (state == "device" || state == "offline" || state == "unauthorized")
                .then_some((serial, state))
        })
        .collect();
    let (serial, state) = if requested.is_empty() {
        match devices.as_slice() {
            [device] => *device,
            [] => return Err("未找到 Android 设备，请连接设备并开启 USB 调试".into()),
            _ => return Err("检测到多台设备，请在设置中填写目标设备序列号（adb devices）".into()),
        }
    } else {
        *devices
            .iter()
            .find(|(serial, _)| *serial == requested)
            .ok_or("未找到指定设备，请检查设置中的设备序列号和 ADB 连接")?
    };
    match state {
        "unauthorized" => Err("设备尚未授权，请在手机上允许此电脑进行 USB 调试".into()),
        "offline" => Err("设备已离线，请重新连接后重试".into()),
        _ => Ok(serial.into()),
    }
}

fn connect(settings: &AdbSettings, cancel: Option<&AtomicBool>) -> Result<String, String> {
    settings.validate()?;
    let run = |args: &[&str]| {
        if let Some(flag) = cancel {
            ensure_not_cancelled(flag)?;
        }
        run_adb_input(&settings.executable, args, None, ADB_TIMEOUT, cancel)
    };
    let target = settings.network_target()?;
    if let Some(target) = &target {
        let result = run(&["connect", target])?;
        if !result.lines().any(|line| {
            line.starts_with("connected to ") || line.starts_with("already connected to ")
        }) {
            return Err(format!(
                "网络 ADB 连接失败：{}。请检查 IP、连接端口；无线调试请先配对设备",
                result.trim()
            ));
        }
    }
    let devices = run(&["devices"])?;
    let serial = select_device(&devices, target.as_deref().unwrap_or(&settings.serial))?;
    let installed = run(&["-s", &serial, "shell", "pm", "path", &settings.package])?;
    if !installed.lines().any(|line| line.starts_with("package:")) {
        return Err(format!(
            "设备未安装 {}（{}），请检查设置中的输入法包名",
            settings.package,
            SkinTarget::of(&settings.package).name()
        ));
    }
    Ok(serial)
}

#[tauri::command]
pub async fn pair_adb_device(
    window: tauri::WebviewWindow,
    settings: AdbSettings,
    pair_port: String,
    code: String,
) -> Result<(), String> {
    crate::ensure_main_window(&window)?;
    if !cfg!(any(target_os = "windows", target_os = "macos")) {
        return Err("ADB 配对仅支持 Windows 和 macOS 客户端".into());
    }
    tauri::async_runtime::spawn_blocking(move || pair(&settings, &pair_port, &code))
        .await
        .map_err(|e| e.to_string())?
}

fn pair(settings: &AdbSettings, port: &str, code: &str) -> Result<(), String> {
    if code.len() != 6 || !code.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("请填写手机无线调试页面显示的六位配对码".into());
    }
    let target = network_endpoint(&settings.host, port)?;
    // 配对不要求连接端口已经填好。
    let validation = AdbSettings {
        host: String::new(),
        port: String::new(),
        ..settings.clone()
    };
    validation.validate()?;
    // 配对码仅通过标准输入传入，不出现在进程参数或错误消息中。
    let output = run_adb_input(
        &settings.executable,
        &["pair", &target],
        Some(&format!("{code}\n")),
        ADB_TIMEOUT,
        None,
    )
    .map_err(|error| error.replace(code, "[已隐藏]"))?;
    if !output.contains("Successfully paired to ") {
        return Err(
            "ADB 配对失败，请检查配对端口和配对码；可能需要更新 Android Platform Tools".into(),
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn test_adb_connection(
    window: tauri::WebviewWindow,
    settings: AdbSettings,
) -> Result<String, String> {
    crate::ensure_main_window(&window)?;
    if !cfg!(any(target_os = "windows", target_os = "macos")) {
        return Err("ADB 分享仅支持 Windows 和 macOS 客户端".into());
    }
    tauri::async_runtime::spawn_blocking(move || connect(&settings, None))
        .await
        .map_err(|e| e.to_string())?
}

fn valid_skin_name(name: &str, extension: &str) -> bool {
    name.ends_with(&format!(".{extension}"))
        && name.len() <= 240
        && !name.starts_with('.')
        && !name
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
}

fn device_file_uri(path: &str) -> String {
    let mut uri = String::from("file://");
    for byte in path.bytes() {
        uri.push_str(&device_uri_byte(byte));
    }
    uri
}

fn device_uri_byte(byte: u8) -> String {
    if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
        (byte as char).to_string()
    } else {
        format!("%{byte:02X}")
    }
}

fn ui_bounds_for_label(xml: &str, label: &str) -> Option<(i32, i32)> {
    let markers = [
        format!("text=\"{label}\""),
        format!("content-desc=\"{label}\""),
    ];
    let (start, _) = markers
        .iter()
        .filter_map(|marker| xml.find(marker).map(|start| (start, marker)))
        .min_by_key(|(start, _)| *start)?;
    let node_start = xml[..start].rfind("<node")?;
    let node_end = xml[start..].find("/>").map(|offset| start + offset)?;
    let node = &xml[node_start..node_end];
    let bounds = node.split("bounds=\"").nth(1)?.split('"').next()?;
    let numbers: Vec<i32> = bounds
        .trim_matches(&['[', ']'][..])
        .split(['[', ']', ','])
        .filter_map(|value| value.parse().ok())
        .collect();
    (numbers.len() == 4).then_some(((numbers[0] + numbers[2]) / 2, (numbers[1] + numbers[3]) / 2))
}

fn ui_bounds_for_local_card(xml: &str, listing_name: Option<&str>) -> Option<(i32, i32)> {
    let marker = format!("text=\"{}\"", listing_name.unwrap_or("(本地)"));
    let start = xml.find(&marker)?;
    let image_marker = "class=\"android.widget.ImageView\"";
    let clickable_marker = "clickable=\"true\"";
    let mut cursor = start;
    let image_start = loop {
        let offset = xml[..cursor].rfind(image_marker)?;
        let node_start = xml[..offset].rfind("<node")?;
        let node_end = xml[offset..].find("/>").map(|end| offset + end)?;
        let node = &xml[node_start..node_end];
        if node.contains(clickable_marker) {
            break node_start;
        }
        cursor = offset;
    };
    let node_end = xml[image_start..]
        .find("/>")
        .map(|offset| image_start + offset)?;
    let node = &xml[image_start..node_end];
    let bounds = node.split("bounds=\"").nth(1)?.split('"').next()?;
    let numbers: Vec<i32> = bounds
        .trim_matches(&['[', ']'][..])
        .split(['[', ']', ','])
        .filter_map(|value| value.parse().ok())
        .collect();
    (numbers.len() == 4).then_some(((numbers[0] + numbers[2]) / 2, (numbers[1] + numbers[3]) / 2))
}

fn is_safe_ui_dump_path(path: &str) -> bool {
    (path.starts_with("/sdcard/")
        || path.starts_with("/data/local/tmp/")
        || path.starts_with("/storage/emulated/0/"))
        && !path.split('/').any(|part| part == ".." || part == ".")
        && path
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/_-.".contains(&byte))
}

fn ui_dump_path(output: &str) -> Option<&str> {
    output.lines().find_map(|line| {
        let marker = line
            .find("dumped to:")
            .map(|index| index + "dumped to:".len())?;
        let path = line[marker..].trim();
        is_safe_ui_dump_path(path).then_some(path)
    })
}

fn dump_ui(adb: &impl Fn(&[&str]) -> Result<String, String>) -> Result<String, String> {
    let preferred = "/data/local/tmp/keyskin-window.xml";
    let legacy = "/sdcard/keyskin-window.xml";
    let _ = adb(&["shell", "rm", "-f", preferred, legacy])?;
    let output = adb(&["shell", "uiautomator", "dump", preferred])?;
    if output.lines().any(|line| line.trim().starts_with("ERROR:")) {
        return Err(format!("读取设备界面失败：{}", output.trim()));
    }
    let path = ui_dump_path(&output).unwrap_or(preferred);
    match adb(&["shell", "cat", path]) {
        Ok(xml) => Ok(xml),
        Err(_) if path != legacy => {
            let output = adb(&["shell", "uiautomator", "dump", legacy])?;
            if output.lines().any(|line| line.trim().starts_with("ERROR:")) {
                return Err(format!("读取设备界面失败：{}", output.trim()));
            }
            let path = ui_dump_path(&output).unwrap_or(legacy);
            adb(&["shell", "cat", path])
        }
        Err(error) => Err(error),
    }
}

fn tap_ui_text(
    adb: &impl Fn(&[&str]) -> Result<String, String>,
    xml: &str,
    text: &str,
) -> Result<bool, String> {
    if let Some((x, y)) = ui_bounds_for_label(xml, text) {
        adb(&["shell", "input", "tap", &x.to_string(), &y.to_string()])?;
        return Ok(true);
    }
    Ok(false)
}

/// 搜狗的深链有时落在首页而不是「我的皮肤」，用首页的「皮肤」入口兜底。
fn open_sogou_skins(
    adb: &impl Fn(&[&str]) -> Result<String, String>,
    package: &str,
    listing_name: Option<&str>,
) -> Result<(i32, i32), String> {
    // CLEAR_TASK 让深链从任何残留页面（详情/试打页）都能重新落到「我的皮肤」。
    let deep_link = [
        "shell",
        "am",
        "start",
        "-W",
        "-f",
        "0x10008000",
        "-n",
        &format!("{package}/com.sogou.inputmethod.navigation.UniRouteActivity"),
        "-a",
        "android.intent.action.VIEW",
        "-d",
        "sogou://com.sogou.sogouinput/mine-my-skins",
    ];
    let started = Instant::now();
    let mut launched = false;
    let mut retried = false;
    while started.elapsed() < Duration::from_secs(15) {
        if !launched {
            adb(&deep_link)?;
            launched = true;
            // 搜狗先扫描新推送的文件；旧的本地卡片可先于扫描结果出现，不能把它当作新皮肤就绪。
            std::thread::sleep(Duration::from_secs(2));
        }
        let xml = dump_ui(adb)?;
        if let Some(point) = ui_bounds_for_local_card(&xml, listing_name) {
            return Ok(point);
        }
        if ui_bounds_for_label(&xml, "我的制作").is_none() {
            tap_ui_text(adb, &xml, "皮肤")?;
        }
        if !retried && started.elapsed() > Duration::from_secs(8) {
            retried = true;
            launched = false;
            continue;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Err("未能打开搜狗输入法的「我的皮肤」页面，请确认设备已解锁后重试".into())
}

/// 打开本地皮肤并点「立即启用」，顺带处理音效确认弹窗。
fn apply_sogou_skin(
    adb: &impl Fn(&[&str]) -> Result<String, String>,
    (x, y): (i32, i32),
    before_install: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    adb(&["shell", "input", "tap", &x.to_string(), &y.to_string()])?;
    let started = Instant::now();
    let (x, y) = loop {
        let xml = dump_ui(adb)?;
        if let Some(point) =
            ui_bounds_for_label(&xml, "立即启用").or_else(|| ui_bounds_for_label(&xml, "启用"))
        {
            break point;
        }
        if started.elapsed() >= Duration::from_secs(12) {
            return Err("搜狗皮肤详情页没有「立即启用」，请重试".into());
        }
        tap_ui_text(adb, &xml, "暂不定制")?;
        std::thread::sleep(Duration::from_millis(400));
    };
    before_install()?;
    adb(&["shell", "input", "tap", &x.to_string(), &y.to_string()])?;
    // 带音效的皮肤会额外询问是否开启播放；没有弹窗就直接继续。
    for _ in 0..3 {
        let xml = dump_ui(adb)?;
        if tap_ui_text(adb, &xml, "确定")? {
            break;
        }
        std::thread::sleep(Duration::from_millis(350));
    }
    Ok(())
}

/// 当前分享的取消开关；「取消」命令只影响正在进行的这一次分享。
static ACTIVE_SHARE_CANCEL: std::sync::Mutex<Option<std::sync::Arc<AtomicBool>>> =
    std::sync::Mutex::new(None);

fn ensure_not_cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消分享到 ADB".into());
    }
    Ok(())
}

struct ActiveShareGuard(std::sync::Arc<AtomicBool>);

impl ActiveShareGuard {
    fn acquire() -> Result<Self, String> {
        let mut active = ACTIVE_SHARE_CANCEL
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active.is_some() {
            return Err("已有正在进行的 ADB 分享，请等待完成或先取消".into());
        }
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        *active = Some(cancel.clone());
        Ok(Self(cancel))
    }

    fn cancel_flag(&self) -> std::sync::Arc<AtomicBool> {
        self.0.clone()
    }
}

impl Drop for ActiveShareGuard {
    fn drop(&mut self) {
        let mut active = ACTIVE_SHARE_CANCEL
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active
            .as_ref()
            .is_some_and(|current| std::sync::Arc::ptr_eq(current, &self.0))
        {
            *active = None;
        }
    }
}

fn cancel_active_share() {
    let active = ACTIVE_SHARE_CANCEL
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some(cancel) = active.as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn cancel_adb_share(window: tauri::WebviewWindow) {
    if window.label() != "main" {
        return;
    }
    cancel_active_share();
}

const BAIDU_IMPORT_TIMEOUT: Duration = Duration::from_secs(45);
const BAIDU_POLL_INTERVAL: Duration = Duration::from_millis(150);

fn is_activity_importing(activities: &str, package: &str, import_activity: &str) -> bool {
    let matches_target = |line: &str| {
        line.contains(package) && (import_activity.is_empty() || line.contains(import_activity))
    };
    // Android 10+ 以 topResumedActivity 为准，避免分屏或后台任务的 mResumedActivity 残留拖住等待。
    let mut top_resumed = activities
        .lines()
        .filter(|line| line.contains("topResumedActivity"))
        .peekable();
    if top_resumed.peek().is_some() {
        return top_resumed.any(matches_target);
    }
    activities
        .lines()
        .filter(|line| line.contains("mResumedActivity"))
        .any(matches_target)
}

fn wait_for_baidu_import(
    adb: &impl Fn(&[&str]) -> Result<String, String>,
    package: &str,
    import_activity: &str,
    target_name: &str,
) -> Result<(), String> {
    let started = Instant::now();
    loop {
        let activities = adb(&["shell", "dumpsys", "activity", "activities"])?;
        if !is_activity_importing(&activities, package, import_activity) {
            return Ok(());
        }
        if started.elapsed() > BAIDU_IMPORT_TIMEOUT {
            return Err(format!(
                "皮肤已推送，{target_name}仍停留在导入页；请在设备上处理兼容性/权限提示后重新分享"
            ));
        }
        std::thread::sleep(BAIDU_POLL_INTERVAL);
    }
}

fn share(
    settings: AdbSettings,
    format: String,
    name: String,
    data: Vec<u8>,
    sogou_listing_length: usize,
    cancel: &AtomicBool,
    progress: impl Fn(&str),
) -> Result<String, String> {
    let target = SkinTarget::of(&settings.package);
    const MAX_SKIN_BYTES: usize = 64 * 1024 * 1024;
    if !matches!(
        data.len().checked_sub(sogou_listing_length),
        Some(1..=MAX_SKIN_BYTES)
    ) || sogou_listing_length > MAX_SKIN_BYTES
        || (sogou_listing_length > 0 && target != SkinTarget::Sogou)
    {
        return Err("无效的 Android 皮肤包（最大 64 MB）".into());
    }
    if !target.formats().contains(&format.as_str()) {
        return Err(format!(
            "{}只接受 {} 皮肤包，请改用对应格式导出",
            target.name(),
            target.formats().join(" / ").to_uppercase()
        ));
    }
    // 手心「本地皮肤」是 .piska 压缩包，其余输入法用导出的原格式扩展名。
    let extension = if target == SkinTarget::ShouXin {
        "piska"
    } else {
        format.as_str()
    };
    if !valid_skin_name(&name, extension) {
        return Err("皮肤文件名无效，请使用不含路径的皮肤文件名".into());
    }
    ensure_not_cancelled(cancel)?;
    let serial = connect(&settings, Some(cancel))?;
    let adb_with_timeout = |timeout: Duration, args: &[&str]| {
        ensure_not_cancelled(cancel)?;
        let mut all = vec!["-s", serial.as_str()];
        all.extend_from_slice(args);
        run_adb_input(&settings.executable, &all, None, timeout, Some(cancel))
    };
    let adb = |args: &[&str]| adb_with_timeout(ADB_TIMEOUT, args);
    let selected = adb(&["shell", "settings", "get", "secure", "default_input_method"])?;
    if selected.trim().split('/').next() != Some(settings.package.as_str()) {
        return Err(format!(
            "请先在设备的系统输入法设置中将{}设为当前输入法，再重新分享；未更改设备默认输入法",
            target.name()
        ));
    }
    // 留空时用该输入法自己的入口；自定义包名才退回按包名解析。
    let import_activity = if settings.activity.is_empty() {
        target.import_activity().unwrap_or_default()
    } else {
        settings.activity.as_str()
    };
    let id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    // 同一进程内并发分享时系统时钟可能只到微秒，附加计数器保证目录名唯一。
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let temporary = std::env::temp_dir().join(format!(
        "keyskin-adb-{}-{id}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed),
    ));
    fs::create_dir(&temporary).map_err(|e| e.to_string())?;
    let local = temporary.join(&name);
    let directory = skin_directory(&settings);
    let remote = format!("{directory}/{name}");
    let pending = format!("{directory}/.{name}.pending");
    let (listing, bytes) = data.split_at(sogou_listing_length);
    let listing_name = (!listing.is_empty()).then(|| name.strip_suffix(".ssf").unwrap_or(&name));
    let quote = |path: &str| format!("'{}'", path.replace('\'', "'\\''"));
    let mut listing_pushed = false;
    let mut pending_pushed = false;
    let result = (|| {
        fs::write(&local, bytes).map_err(|e| e.to_string())?;
        adb(&["shell", "mkdir", "-p", &directory])?;
        let local_path = local.to_str().ok_or("临时文件路径无效")?;
        if listing_name.is_some() {
            pending_pushed = true;
            adb(&["push", local_path, &pending])?;
            fs::write(&local, listing).map_err(|e| e.to_string())?;
            listing_pushed = true;
        }
        adb(&["push", local_path, &remote])?;
        progress(&format!(
            "皮肤已推送，正在启动{}导入；若设备弹出提示，请先在设备端处理",
            target.name()
        ));
        // 搜狗只扫描 wallpaper 目录得到本地皮肤，再在「我的皮肤」里启用。
        if target == SkinTarget::Sogou {
            let point = open_sogou_skins(&adb, &settings.package, listing_name)
                .map_err(|e| format!("无法启用推送到 {remote} 的皮肤：{e}"))?;
            progress("正在搜狗「我的皮肤」里启用刚推送的皮肤…");
            apply_sogou_skin(&adb, point, || {
                if listing_pushed {
                    // 详情页已载入本地卡片。点启用之前替换成含完整原生配置的正式包。
                    adb(&["shell", "mv", &quote(&pending), &quote(&remote)])?;
                    listing_pushed = false;
                    pending_pushed = false;
                }
                Ok(())
            })?;
        } else {
            // ACTION_VIEW 与 Android 客户端的分享入口一致；仅传递校验过的参数，绝不执行自定义 shell。
            let uri = device_file_uri(&remote);
            let mut args = vec![
                "shell",
                "am",
                "start",
                "-W",
                "-a",
                "android.intent.action.VIEW",
                "-d",
                uri.as_str(),
                "-t",
                target.mime_type(),
                "-f",
                "0x10008000",
            ];
            // exhibit 会打开「今日推荐」广告页；ask=false 让导入直接启用皮肤。
            if target == SkinTarget::Baidu {
                args.extend(["--ez", "exhibit", "false", "--ez", "ask", "false"]);
            }
            // 百度从 URI 猜名称时不解码；显式传显示名称，并引用以通过 adb shell 的再次解析。
            let display_name = format!(
                "'{}'",
                name.rsplit_once('.').unwrap().0.replace('\'', "'\\''")
            );
            if target == SkinTarget::Baidu {
                args.extend(["--es", "name", &display_name]);
            }
            let component;
            if import_activity.is_empty() {
                args.extend(["-p", &settings.package]);
            } else {
                component = format!("{}/{import_activity}", settings.package);
                args.extend(["-n", &component]);
            }
            adb(&args).map_err(|e| format!(
                "皮肤已推送到 {remote}，但启动{}导入失败：{e}。请检查包名、Activity 和输入法文件访问权限",
                target.name()
            ))?;
        }
        // 手心导入成功后会用自己的弹窗询问是否应用；不模拟点击，交给设备端确认。
        if target == SkinTarget::ShouXin {
            progress("已导入手心输入法，请在手机弹窗点「确定」应用皮肤");
        }
        if target == SkinTarget::Baidu {
            progress(&format!(
                "等待{}完成导入；请在设备上查看兼容性或权限提示",
                target.name()
            ));
            let adb_fast = |args: &[&str]| adb_with_timeout(Duration::from_secs(10), args);
            wait_for_baidu_import(&adb_fast, &settings.package, import_activity, target.name())?;
        }
        Ok(serial.clone())
    })();
    for path in [
        listing_pushed.then_some(&remote),
        pending_pushed.then_some(&pending),
    ]
    .into_iter()
    .flatten()
    {
        let _ = run_adb_input(
            &settings.executable,
            &["-s", &serial, "shell", "rm", "-f", &quote(path)],
            None,
            Duration::from_secs(3),
            None,
        );
    }
    let _ = fs::remove_dir_all(temporary);
    // 设备上的皮肤保留到下次分享覆盖，避免输入法异步读取时文件已被删除。
    result
}

fn adb_screen_size(output: &str) -> Option<[u32; 2]> {
    ["Override size:", "Physical size:"]
        .iter()
        .find_map(|prefix| {
            let size = output.lines().find_map(|line| line.strip_prefix(prefix))?;
            let (width, height) = size.trim().split_once('x')?;
            let (width, height) = (width.parse().ok()?, height.parse().ok()?);
            (width > 0 && height > 0).then_some([width, height])
        })
}

#[tauri::command]
pub async fn share_skin_adb(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<[u32; 2]>, String> {
    if webview.label() != "main" {
        return Err("仅主窗口可执行此操作".into());
    }
    if !cfg!(any(target_os = "windows", target_os = "macos")) {
        return Err("ADB 分享仅支持 Windows 和 macOS 客户端".into());
    }
    #[derive(serde::Deserialize)]
    struct Arguments {
        settings: AdbSettings,
        format: String,
        name: String,
        progress: tauri::ipc::JavaScriptChannelId,
        #[serde(default, rename = "sogouListingLength")]
        sogou_listing_length: usize,
    }
    let args: Arguments = crate::binary_ipc::arguments(request.headers())?;
    let data = crate::binary_ipc::bytes(request.body())?;
    let data = data.into_owned();
    let progress = args.progress.channel_on(webview);
    let _active_guard = ActiveShareGuard::acquire()?;
    let cancel = _active_guard.cancel_flag();
    tauri::async_runtime::spawn_blocking(move || {
        let executable = (args.format == "bds").then(|| args.settings.executable.clone());
        let serial = share(
            args.settings,
            args.format,
            args.name,
            data,
            args.sogou_listing_length,
            &cancel,
            |detail| {
                let _ = progress.send(detail.to_owned());
            },
        )?;
        Ok(executable.and_then(|path| {
            if cancel.load(Ordering::SeqCst) {
                return None;
            }
            let output = run_adb_input(
                &path,
                &["-s", &serial, "shell", "wm", "size"],
                None,
                Duration::from_secs(3),
                Some(&cancel),
            )
            .ok()?;
            adb_screen_size(&output)
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screen_size_prefers_the_effective_resolution() {
        assert_eq!(
            adb_screen_size("Physical size: 2160x3840\r\n"),
            Some([2160, 3840])
        );
        assert_eq!(
            adb_screen_size("Physical size: 2160x3840\nOverride size: 1080x1920\n"),
            Some([1080, 1920])
        );
        assert_eq!(adb_screen_size("Override size: 0x3840\n"), None);
    }

    fn settings() -> AdbSettings {
        AdbSettings {
            executable: "adb".into(),
            serial: "".into(),
            directory: "/sdcard/Download/KeySkin".into(),
            package: "com.baidu.input".into(),
            activity: "".into(),
            host: String::new(),
            port: String::new(),
        }
    }

    #[test]
    fn targets_own_their_format_entry_and_directory() {
        assert_eq!(SkinTarget::of("com.baidu.input_mi").name(), "百度输入法");
        assert_eq!(
            SkinTarget::of("com.sohu.inputmethod.sogou.chuizi").name(),
            "搜狗输入法"
        );
        assert_eq!(
            SkinTarget::of("com.xinshuru.inputmethod").name(),
            "手心输入法"
        );
        assert_eq!(SkinTarget::of("com.example.ime").name(), "输入法");
        assert_eq!(
            SkinTarget::of("com.sohu.inputmethod.sogou").formats(),
            ["ssf"]
        );
        assert_eq!(SkinTarget::of("com.baidu.input").formats(), ["bds", "bda"]);
        assert_eq!(
            SkinTarget::of("com.sohu.inputmethod.sogou").import_activity(),
            None
        );
        assert_eq!(
            SkinTarget::of("com.xinshuru.inputmethod").import_activity(),
            Some(".FTInputSettingsActivity")
        );
        assert_eq!(
            SkinTarget::of("com.baidu.input").mime_type(),
            "application/octet-stream"
        );
        assert_eq!(
            SkinTarget::of("com.sohu.inputmethod.sogou").mime_type(),
            "'*/*'"
        );
        assert_eq!(
            skin_directory(&AdbSettings {
                directory: String::new(),
                ..settings()
            }),
            "/sdcard/Android/data/com.baidu.input/files/KeySkin"
        );
        assert_eq!(
            skin_directory(&AdbSettings {
                directory: String::new(),
                package: "com.sohu.inputmethod.sogou".into(),
                ..settings()
            }),
            "/sdcard/Android/data/com.sohu.inputmethod.sogou/files/sga/wallpaper"
        );
        assert_eq!(
            skin_directory(&AdbSettings {
                directory: String::new(),
                package: "com.xinshuru.inputmethod".into(),
                ..settings()
            }),
            "/sdcard/Android/data/com.xinshuru.inputmethod/files/KeySkin"
        );
        assert_eq!(
            skin_directory(&AdbSettings {
                directory: "/sdcard/Download/Skin/".into(),
                ..settings()
            }),
            "/sdcard/Download/Skin"
        );
    }

    #[test]
    fn share_rejects_formats_the_target_cannot_install() {
        let sogou = AdbSettings {
            package: "com.sohu.inputmethod.sogou".into(),
            ..settings()
        };
        assert!(share(
            sogou,
            "bds".into(),
            "a.bds".into(),
            vec![1],
            0,
            &AtomicBool::new(false),
            |_| {}
        )
        .unwrap_err()
        .contains("SSF"));
        // SXI is a supported hand-heart import format.
        assert!(share(
            settings(),
            "ssf".into(),
            "a.ssf".into(),
            vec![1],
            0,
            &AtomicBool::new(false),
            |_| {}
        )
        .unwrap_err()
        .contains("BDS / BDA"));
    }

    #[cfg(unix)]
    #[test]
    fn shouxin_share_opens_the_piska_view_entry_without_ui_automation() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-shouxin-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        let calls = root.join("calls");
        fs::write(
            &executable,
            format!(
                "#!/bin/sh\necho \"$@\" >> '{}'\ncase \"$1\" in\ndevices) printf 'dev\\tdevice\\n';;\n-s) case \"$4\" in pm) echo package:/shouxin.apk;; settings) echo com.xinshuru.inputmethod/.ImeService;; esac;;\nesac\n",
                calls.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            directory: String::new(),
            package: "com.xinshuru.inputmethod".into(),
            ..settings()
        };
        let messages = std::cell::RefCell::new(Vec::new());
        assert_eq!(
            share(
                config,
                "sxi".into(),
                "keyskin-test.piska".into(),
                vec![1],
                0,
                &AtomicBool::new(false),
                |detail| messages.borrow_mut().push(detail.to_owned())
            )
            .unwrap(),
            "dev"
        );
        let written = fs::read_to_string(&calls).unwrap();
        // 手心从自己的外部目录读取 .piska，再由 FTInputSettingsActivity 的 ACTION_VIEW 导入。
        assert!(written.contains(
            "/sdcard/Android/data/com.xinshuru.inputmethod/files/KeySkin/keyskin-test.piska"
        ));
        assert!(written.contains(
            "shell am start -W -a android.intent.action.VIEW -d file:///sdcard/Android/data/com.xinshuru.inputmethod/files/KeySkin/keyskin-test.piska -t '*/*' -f 0x10008000 -n com.xinshuru.inputmethod/.FTInputSettingsActivity"
        ));
        assert!(messages
            .borrow()
            .iter()
            .any(|message| message.contains("请在手机弹窗点「确定」")));
        assert!(!written.contains("uiautomator"));
        assert!(!written.contains("input tap"));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn sogou_share_swaps_the_listing_for_the_full_skin_before_enabling() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-sogou-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        let calls = root.join("calls");
        fs::write(
            &executable,
            format!(
                "#!/bin/sh\necho \"$@\" >> '{}'\ncase \"$1\" in\ndevices) printf 'dev\\tdevice\\n';;\n-s) case \"$4\" in pm) echo package:/sogou.apk;; settings) echo com.sohu.inputmethod.sogou/.SogouIME;; uiautomator) echo 'UI hierchary dumped to: /sdcard/keyskin-window.xml';; cat) echo '<hierarchy><node class=\"android.widget.ImageView\" clickable=\"true\" bounds=\"[0,0][100,100]\"/><node text=\"(本地)\"/><node class=\"android.widget.ImageView\" clickable=\"true\" bounds=\"[100,0][200,100]\"/><node text=\"keyskin-test\"/><node text=\"立即启用\" bounds=\"[0,200][100,300]\"/></hierarchy>';; esac;;\nesac\n",
                calls.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            directory: String::new(),
            package: "com.sohu.inputmethod.sogou".into(),
            ..settings()
        };
        assert_eq!(
            share(
                config,
                "ssf".into(),
                "keyskin-test.ssf".into(),
                vec![1, 2],
                1,
                &AtomicBool::new(false),
                |_| {}
            )
            .unwrap(),
            "dev"
        );
        let written = fs::read_to_string(&calls).unwrap();
        assert!(written.contains("push"));
        assert!(written.contains(
            "-n com.sohu.inputmethod.sogou/com.sogou.inputmethod.navigation.UniRouteActivity"
        ));
        assert!(written.contains("sogou://com.sogou.sogouinput/mine-my-skins"));
        assert!(
            written.contains("/sdcard/Android/data/com.sohu.inputmethod.sogou/files/sga/wallpaper")
        );
        assert!(!written.contains("exhibit"));
        let staged = written.find("shell input tap 150 50").unwrap();
        let replaced = written.find("shell mv ").unwrap();
        let enabled = written.find("shell input tap 50 250").unwrap();
        assert!(staged < replaced && replaced < enabled);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn skin_names_preserve_unicode_and_escape_file_uris() {
        assert!(valid_skin_name("森 · 皮肤.bds", "bds"));
        for name in [
            "../skin.bds",
            "/skin.bds",
            "a\\skin.bds",
            "a\nskin.bds",
            "skin.bda",
            ".bds",
        ] {
            assert!(!valid_skin_name(name, "bds"));
        }
        assert_eq!(
            device_file_uri("/sdcard/测试 皮肤.bds"),
            "file:///sdcard/%E6%B5%8B%E8%AF%95%20%E7%9A%AE%E8%82%A4.bds"
        );
        assert_eq!(
            device_file_uri("/sdcard/a'$(id);#.bds"),
            "file:///sdcard/a%27%24%28id%29%3B%23.bds"
        );
    }

    #[test]
    fn device_selection_requires_one_authorized_target() {
        assert_eq!(
            select_device("List of devices attached\na\tdevice\n", "").unwrap(),
            "a"
        );
        assert!(select_device("", "").unwrap_err().contains("未找到"));
        assert!(select_device("a\tdevice\nb\tdevice", "")
            .unwrap_err()
            .contains("多台"));
        assert_eq!(select_device("a\tdevice\nb\tdevice", "b").unwrap(), "b");
        assert!(select_device("a\tunauthorized", "a")
            .unwrap_err()
            .contains("授权"));
        assert!(select_device("a\toffline", "")
            .unwrap_err()
            .contains("离线"));
        assert!(select_device("a\tdevice", "b").is_err());
    }

    #[test]
    fn rejects_remote_shell_injection_and_path_traversal() {
        assert!(settings().validate().is_ok());
        for directory in [
            "/data/local/tmp",
            "/sdcard/../data",
            "/sdcard/a;reboot",
            "/sdcard/a b",
            "/sdcard/$(id)",
        ] {
            assert!(AdbSettings {
                directory: directory.into(),
                ..settings()
            }
            .validate()
            .is_err());
        }
        for package in ["com.baidu.input;reboot", "-a", "com.baidu input"] {
            assert!(AdbSettings {
                package: package.into(),
                ..settings()
            }
            .validate()
            .is_err());
        }
        assert!(AdbSettings {
            activity: ".SkinActivity".into(),
            ..settings()
        }
        .validate()
        .is_ok());
        assert!(AdbSettings {
            activity: "x --es cmd reboot".into(),
            ..settings()
        }
        .validate()
        .is_err());
    }

    #[test]
    fn network_endpoints_validate_ip_and_port() {
        assert!(settings().network_target().unwrap().is_none());
        assert_eq!(
            network_endpoint("127.0.0.1", "12345").unwrap(),
            "127.0.0.1:12345"
        );
        assert_eq!(network_endpoint("::1", "12345").unwrap(), "[::1]:12345");
        for (host, port) in [
            ("", "12345"),
            ("127.0.0.1", ""),
            ("127.0.0.1:1", "12345"),
            ("127.0.0.1", "0"),
            ("127.0.0.1", "65536"),
            ("127.0.0.1;id", "1"),
        ] {
            assert!(network_endpoint(host, port).is_err());
        }
        assert!(pair(&settings(), "12345", "bad")
            .unwrap_err()
            .contains("六位"));
    }

    #[cfg(unix)]
    #[test]
    fn network_connect_and_pair_use_one_target_and_stdin_without_leaking_codes() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-adb-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        let write = |body: &str| {
            fs::write(&executable, format!("#!/bin/sh\n{body}\n")).unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        };
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            host: "127.0.0.1".into(),
            port: "12345".into(),
            serial: "ignored-usb-device".into(),
            ..settings()
        };
        write("case \"$1\" in\nconnect) echo \"connected to $2\";;\ndevices) printf 'other-device\\tdevice\\n127.0.0.1:12345\\tdevice\\n';;\n-s) test \"$2\" = '127.0.0.1:12345' || exit 1; case \"$4\" in pm) echo package:/test.apk;; settings) echo com.baidu.input/.ImeService;; am) case \"$*\" in *\"--es name '测试 皮肤'\"*) :;; *) exit 1;; esac;; dumpsys) echo 'mCurId=com.baidu.input/.ImeService mBoundToMethod=true mInputShown=true';; uiautomator) echo 'UI hierarchy dumped to: /data/local/tmp/keyskin-window.xml';; cat) printf '%s' '<hierarchy><node resource-id=\"com.baidu.input:id/recycler_view\" bounds=\"[0,0][1080,1800]\"><node class=\"android.view.ViewGroup\" clickable=\"true\" bounds=\"[0,100][500,500]\"><node resource-id=\"com.baidu.input:id/skin_name\" text=\"测试 皮肤\" bounds=\"[0,100][500,150]\"/><node resource-id=\"com.baidu.input:id/tag_in_use\" text=\"已启用\" bounds=\"[0,150][500,200]\"/></node></node><node class=\"android.widget.EditText\" bounds=\"[0,0][100,100]\"/></hierarchy>';; esac;;\npair) test \"$#\" -eq 2 || exit 1; read -r code; test \"${#code}\" -eq 6 || exit 1; echo \"Successfully paired to $2\";;\nesac");
        assert_eq!(connect(&config, None).unwrap(), "127.0.0.1:12345");
        let messages = std::cell::RefCell::new(Vec::new());
        assert!(share(
            config.clone(),
            "bds".into(),
            "测试 皮肤.bds".into(),
            vec![1],
            0,
            &AtomicBool::new(false),
            |detail| messages.borrow_mut().push(detail.to_owned())
        )
        .is_ok());
        assert!(messages
            .borrow()
            .iter()
            .any(|message| message.contains("皮肤已推送")));
        assert!(messages
            .borrow()
            .iter()
            .any(|message| message.contains("兼容性或权限提示")));
        write("case \"$1\" in connect) echo \"connected to $2\";; devices) printf '127.0.0.1:12345\\tdevice\\n';; -s) case \"$4\" in pm) echo package:/test.apk;; settings) echo com.other/.ImeService;; *) exit 1;; esac;; esac");
        assert!(share(
            config.clone(),
            "bds".into(),
            "test.bds".into(),
            vec![1],
            0,
            &AtomicBool::new(false),
            |_| {}
        )
        .unwrap_err()
        .contains("设为当前输入法"));
        write("case \"$1\" in pair) read -r code; echo \"Successfully paired to $2\";; esac");
        let code = "1".repeat(6);
        assert!(pair(
            &AdbSettings {
                port: String::new(),
                ..config.clone()
            },
            "23456",
            &code
        )
        .is_ok());
        write("echo 'failed to connect'; exit 0");
        assert!(connect(&config, None)
            .unwrap_err()
            .contains("网络 ADB 连接失败"));
        write("read -r code; echo \"Error: invalid $code\"; exit 1");
        let error = pair(&config, "23456", &code).unwrap_err();
        assert!(!error.contains(&code));
        assert!(error.contains("已隐藏"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sogou_local_card_bounds_use_the_nearest_clickable_preview() {
        let xml = r#"<hierarchy>
            <node class="android.widget.ImageView" clickable="true" bounds="[10,20][110,220]" />
            <node text="测试皮肤" bounds="[10,220][110,260]" />
            <node text="(本地)" bounds="[110,220][180,260]" />
        </hierarchy>"#;
        assert_eq!(ui_bounds_for_label(xml, "立即启用"), None);
        assert_eq!(ui_bounds_for_local_card(xml, None), Some((60, 120)));
    }

    #[test]
    fn sogou_share_reuses_one_snapshot_for_each_ready_screen() {
        let dumps = std::cell::Cell::new(0);
        let taps = std::cell::Cell::new(0);
        let adb = |args: &[&str]| -> Result<String, String> {
            match args {
                ["shell", "uiautomator", "dump", _] => {
                    dumps.set(dumps.get() + 1);
                    Ok("UI hierarchy dumped to: /data/local/tmp/keyskin-window.xml".into())
                }
                ["shell", "cat", _] => Ok(match dumps.get() {
                    1 => r#"<node class="android.widget.ImageView" clickable="true" bounds="[0,0][100,100]"/><node text="(本地)"/>"#,
                    2 => r#"<node text="启用" bounds="[0,0][100,100]"/>"#,
                    3 => r#"<node text="确定" bounds="[0,0][100,100]"/>"#,
                    _ => panic!("重复读取已经就绪的界面"),
                }.into()),
                ["shell", "input", "tap", _, _] => {
                    taps.set(taps.get() + 1);
                    Ok(String::new())
                }
                _ => Ok(String::new()),
            }
        };
        let point = open_sogou_skins(&adb, "com.sohu.inputmethod.sogou", None).unwrap();
        apply_sogou_skin(&adb, point, || Ok(())).unwrap();
        assert_eq!(dumps.get(), 3);
        assert_eq!(taps.get(), 3);
    }

    #[test]
    fn cancel_request_stops_before_the_next_adb_call() {
        let cancel = AtomicBool::new(true);
        assert!(ensure_not_cancelled(&cancel)
            .unwrap_err()
            .contains("已取消"));
        assert!(ensure_not_cancelled(&AtomicBool::new(false)).is_ok());
        // 取消命令只置位当前这一次分享的开关，并发分享会被拒绝，守卫释放后才会清空。
        let guard = ActiveShareGuard::acquire().unwrap();
        assert!(ActiveShareGuard::acquire().is_err());
        let active = guard.cancel_flag();
        cancel_active_share();
        assert!(active.load(Ordering::SeqCst));
        drop(guard);
        assert!(ACTIVE_SHARE_CANCEL.lock().unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn share_stops_after_the_running_step_when_cancel_is_requested() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-cancel-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        let calls = root.join("calls");
        fs::write(
            &executable,
            format!(
                "#!/bin/sh\necho \"$@\" >> '{}'\ncase \"$1\" in\ndevices) printf 'dev\\tdevice\\n';;\n-s) case \"$3\" in\npush) echo pushed;;\nshell) case \"$4\" in\npm) echo package:/x.apk;;\nsettings) echo com.baidu.input/.ImeService;;\nesac;;\nesac;;\nesac\n",
                calls.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            package: "com.baidu.input".into(),
            ..settings()
        };
        let cancel = AtomicBool::new(false);
        let error = share(
            config,
            "bds".into(),
            "测试.bds".into(),
            vec![1],
            0,
            &cancel,
            |detail| {
                if detail.contains("皮肤已推送") {
                    cancel.store(true, Ordering::SeqCst);
                }
            },
        )
        .unwrap_err();
        assert!(error.contains("已取消"), "{error}");
        let written = fs::read_to_string(&calls).unwrap();
        assert!(written.contains("push"));
        assert!(
            !written.contains("am start"),
            "取消后不再启动导入: {written}"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn settings_deserialize_the_payload_the_webview_sends() {
        let settings: AdbSettings = serde_json::from_str(
            r#"{"executable":"adb","serial":"","directory":"","package":"com.sohu.inputmethod.sogou","activity":"","host":"","port":""}"#,
        )
        .unwrap();
        assert_eq!(settings.executable, "adb");
        assert_eq!(settings.package, "com.sohu.inputmethod.sogou");
    }

    #[test]
    fn ui_dump_path_accepts_both_android_messages() {
        assert_eq!(
            ui_dump_path("UI hierchary dumped to: /sdcard/keyskin-window.xml"),
            Some("/sdcard/keyskin-window.xml")
        );
        assert_eq!(
            ui_dump_path("UI hierarchy dumped to: /data/local/tmp/keyskin-window.xml"),
            Some("/data/local/tmp/keyskin-window.xml")
        );
        for unsafe_output in [
            "UI hierarchy dumped to: /etc/passwd",
            "UI hierarchy dumped to: /sdcard/window.xml; id",
            "UI hierarchy dumped to: /sdcard/../data/file.xml",
            "UI hierarchy dumped to: /data/local/tmp/a b.xml",
            "UI hierarchy dumped to: /sdcard/$(id).xml",
        ] {
            assert_eq!(ui_dump_path(unsafe_output), None, "{unsafe_output}");
        }
    }

    #[test]
    fn executable_validation_accepts_only_adb_binaries() {
        assert!(validate_adb_executable("adb").is_ok());
        #[cfg(not(target_os = "windows"))]
        {
            assert!(validate_adb_executable("/usr/local/bin/adb").is_ok());
            assert!(validate_adb_executable("./adb").is_err());
            assert!(validate_adb_executable("../adb").is_err());
            assert!(validate_adb_executable("/usr/local/bin/../bin/adb").is_err());
            assert!(validate_adb_executable("/bin/sh").is_err());
            assert!(validate_adb_executable("sh").is_err());
            assert!(validate_adb_executable("/tmp/adb.sh").is_err());
        }
        #[cfg(target_os = "windows")]
        {
            assert!(validate_adb_executable("adb.exe").is_ok());
            assert!(validate_adb_executable(r"C:\platform-tools\adb.exe").is_ok());
            assert!(validate_adb_executable(r"C:\platform-tools\adb").is_ok());
            assert!(validate_adb_executable(r"C:\Windows\System32\cmd.exe").is_err());
            assert!(validate_adb_executable(r".\adb.exe").is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn dump_commands_ignore_error_text_in_stdout_and_connect_respects_cancel() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-adb-dump-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        fs::write(
            &executable,
            "#!/bin/sh\necho 'Error: visible label on screen'\necho 'Exception in title'\n",
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(run_adb_input(
            executable.to_str().unwrap(),
            &[
                "-s",
                "dev",
                "shell",
                "cat",
                "/data/local/tmp/keyskin-window.xml"
            ],
            None,
            Duration::from_secs(5),
            None
        )
        .is_ok());
        assert!(run_adb_input(
            executable.to_str().unwrap(),
            &["-s", "dev", "shell", "dumpsys", "activity", "activities"],
            None,
            Duration::from_secs(5),
            None
        )
        .is_ok());
        assert!(run_adb_input(
            executable.to_str().unwrap(),
            &["-s", "dev", "shell", "am", "start"],
            None,
            Duration::from_secs(5),
            None
        )
        .is_err());

        // Verify connect() cancels promptly when cancel flag is set.
        fs::write(&executable, "#!/bin/sh\nsleep 10\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            ..settings()
        };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let trigger = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            trigger.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let error = connect(&config, Some(&cancel)).unwrap_err();
        assert!(error.contains("已取消"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn sogou_listing_name_strips_only_single_ssf_suffix() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-sogou-suffix-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        fs::write(
            &executable,
            "#!/bin/sh\ncase \"$1\" in\ndevices) printf 'dev\\tdevice\\n';;\n-s) case \"$4\" in pm) echo package:/sogou.apk;; settings) echo com.sohu.inputmethod.sogou/.SogouIME;; uiautomator) echo 'UI hierarchy dumped to: /sdcard/keyskin-window.xml';; cat) echo '<hierarchy><node class=\"android.widget.ImageView\" clickable=\"true\" bounds=\"[100,0][200,100]\"/><node text=\"boss\"/><node text=\"立即启用\" bounds=\"[0,200][100,300]\"/></hierarchy>';; esac;;\nesac\n",
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let config = AdbSettings {
            executable: executable.to_str().unwrap().into(),
            directory: String::new(),
            package: "com.sohu.inputmethod.sogou".into(),
            ..settings()
        };
        assert_eq!(
            share(
                config,
                "ssf".into(),
                "boss.ssf".into(),
                vec![1, 2],
                1,
                &AtomicBool::new(false),
                |_| {}
            )
            .unwrap(),
            "dev"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn importing_check_prefers_top_resumed_over_stale_resumed_tasks() {
        let multi_window = "\
            topResumedActivity=ActivityRecord{111 u0 com.android.launcher3/.Launcher t1}\n\
            mResumedActivity: ActivityRecord{222 u0 com.baidu.input/.ImeUpdateActivity t2}\n";
        assert!(!is_activity_importing(
            multi_window,
            "com.baidu.input",
            ".ImeUpdateActivity"
        ));

        let active =
            "topResumedActivity=ActivityRecord{222 u0 com.baidu.input/.ImeUpdateActivity t2}\n";
        assert!(is_activity_importing(
            active,
            "com.baidu.input",
            ".ImeUpdateActivity"
        ));

        let legacy_android =
            "mResumedActivity: ActivityRecord{222 u0 com.baidu.input/.ImeUpdateActivity t2}\n";
        assert!(is_activity_importing(
            legacy_android,
            "com.baidu.input",
            ".ImeUpdateActivity"
        ));
    }

    #[test]
    fn baidu_wait_polls_until_the_import_page_closes() {
        let dumpsys_calls = std::cell::Cell::new(0);
        let adb = |args: &[&str]| -> Result<String, String> {
            match args {
                ["shell", "dumpsys", "activity", "activities"] => {
                    let count = dumpsys_calls.get() + 1;
                    dumpsys_calls.set(count);
                    Ok(if count < 3 {
                        "topResumedActivity=ActivityRecord{1 u0 com.baidu.input/.ImeUpdateActivity t1}\n"
                    } else {
                        "topResumedActivity=ActivityRecord{2 u0 com.android.launcher3/.Launcher t2}\n"
                    }
                    .into())
                }
                _ => panic!("等待导入时只允许查询前台页面"),
            }
        };
        wait_for_baidu_import(&adb, "com.baidu.input", ".ImeUpdateActivity", "百度输入法").unwrap();
        assert_eq!(dumpsys_calls.get(), 3);
    }

    #[test]
    fn dump_ui_does_not_retry_legacy_path_when_uiautomator_reports_error() {
        let dump_calls = std::cell::Cell::new(0);
        let adb = |args: &[&str]| -> Result<String, String> {
            match args {
                ["shell", "uiautomator", "dump", _] => {
                    dump_calls.set(dump_calls.get() + 1);
                    Ok("ERROR: could not get idle state.\n".into())
                }
                ["shell", "cat", _] => panic!("ERROR 时不应继续读取或二次 dump"),
                _ => Ok(String::new()),
            }
        };
        let error = dump_ui(&adb).unwrap_err();
        assert!(error.contains("ERROR:"));
        assert_eq!(dump_calls.get(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn cancel_interrupts_running_adb_command_immediately() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "keyskin-cancel-running-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let executable = root.join("adb");
        fs::write(&executable, "#!/bin/sh\nsleep 10\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let trigger = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            trigger.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let error = run_adb_input(
            executable.to_str().unwrap(),
            &[],
            None,
            Duration::from_secs(10),
            Some(&cancel),
        )
        .unwrap_err();
        assert!(error.contains("已取消"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore]
    fn verify_conversion_matrix_on_device() {
        let path = std::env::var("KEYSKIN_VERIFY_REQUEST").unwrap();
        let request: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        let settings: AdbSettings = serde_json::from_value(request["settings"].clone()).unwrap();
        let data = fs::read(request["dataPath"].as_str().unwrap()).unwrap();
        share(
            settings,
            request["format"].as_str().unwrap().into(),
            request["name"].as_str().unwrap().into(),
            data,
            request["sogouListingLength"].as_u64().unwrap_or_default() as usize,
            &AtomicBool::new(false),
            |detail| println!("{detail}"),
        )
        .unwrap();
    }
}
