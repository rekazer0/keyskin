use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, UNIX_EPOCH};
#[cfg(target_os = "windows")]
use tauri::window::{Effect, EffectsBuilder};
use tauri::Manager;
use tauri_plugin_fs::FsExt;
mod adb;
mod binary_ipc;
mod mcp;
mod project_index;
use adb::{pair_adb_device, share_skin_adb, test_adb_connection};
use mcp::{
    create_mcp_api_key, delete_mcp_api_key, load_mcp_state, mcp_respond, save_mcp_settings,
    toggle_mcp_api_key, McpServerState,
};
use project_index::{
    clear_project_index, load_project_index, remove_project_index_entries, trim_project_index,
    upsert_project_index_entry,
};
mod model_oauth;
#[cfg(target_os = "macos")]
mod resource_drag;
#[cfg(target_os = "macos")]
mod window_material;
use model_oauth::{
    model_oauth_accounts, model_oauth_cancel, model_oauth_login, model_oauth_logout,
    model_oauth_token,
};

struct OpenedFiles(Mutex<Vec<String>>);
struct ClientLog(Mutex<()>);

static MODEL_CONFIG_LOCK: Mutex<()> = Mutex::new(());
static SOURCE_DIR_CONFIG_LOCK: Mutex<()> = Mutex::new(());

static MODEL_API_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent("KeySkin model connection test")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("build model API HTTP client")
});

static MODEL_STREAM_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("build model stream HTTP client")
});

static RELEASE_PAGE_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent("KeySkin update checker")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .expect("build release page HTTP client")
});

const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_SOURCE_BYTES: usize = 256 * 1024 * 1024;
// Keep in sync with MAX_FILES in src/skin-zip.ts.
const MAX_SOURCE_FILES: usize = 5000;
const SOURCE_MARKER: &str = ".keyskin-source";
const SOURCE_MARKER_CONTENT: &[u8] = b"KeySkin source workspace\n";
const SOURCE_MANIFEST: &str = ".keyskin-files.json";
const SOURCE_DIRECTORY_FILE: &str = "source-directory.json";
const RELEASES_URL: &str = "https://github.com/rekazer0/keyskin/releases";
const MAX_RELEASE_PAGE_BYTES: usize = 2 * 1024 * 1024;
const CLIENT_LOG_FILE: &str = "client.jsonl";
const CLIENT_LOG_PREVIOUS_FILE: &str = "client.previous.jsonl";
const MAX_CLIENT_LOG_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CLIENT_LOG_BATCH_BYTES: usize = 256 * 1024;
const MODEL_CONFIG_FILE: &str = "model-config.json";
const MAX_MODEL_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_MODEL_CHAT_BYTES: usize = 8 * 1024 * 1024;

pub(crate) fn ensure_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可执行此操作".into());
    }
    Ok(())
}

pub(crate) async fn read_response_bytes_capped(
    mut response: reqwest::Response,
    max_bytes: usize,
    too_large: &str,
    map_err: impl Fn(reqwest::Error) -> String,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(too_large.into());
    }
    let mut output = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(&map_err)? {
        if output.len().saturating_add(chunk.len()) > max_bytes {
            return Err(too_large.into());
        }
        output.extend_from_slice(&chunk);
    }
    Ok(output)
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelConfiguration {
    provider: String,
    protocol: String,
    api_url: String,
    model: String,
    api_key: String,
    /// "image" marks the image-generation model; empty for chat models.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    kind: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    thinking_override: Vec<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelConfigurationState {
    configuration: Option<ModelConfiguration>,
    configurations: Vec<ModelConfiguration>,
    path: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct ModelConfigurationStore {
    #[serde(flatten)]
    configuration: ModelConfiguration,
    #[serde(default)]
    configurations: Vec<ModelConfiguration>,
}

fn read_model_profiles(path: &Path) -> Result<Vec<ModelConfiguration>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store: ModelConfigurationStore =
        serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let profiles = if store.configurations.is_empty() {
        vec![store.configuration]
    } else {
        store.configurations
    };
    for profile in &profiles {
        validate_model_configuration(profile)?;
    }
    Ok(profiles)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelConnectionResult {
    message: String,
    model_count: usize,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelHttpRequest {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

#[derive(Clone, serde::Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ModelHttpEvent {
    Headers {
        status: u16,
        headers: Vec<(String, String)>,
    },
    Chunk {
        body: Vec<u8>,
    },
    // Channel messages are ordered among themselves but not against the command's return.
    End,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientLogFile {
    name: String,
    data: Vec<u8>,
}

fn append_client_log_path(directory: &Path, lines: &str, max_bytes: u64) -> Result<(), String> {
    if lines.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let current = directory.join(CLIENT_LOG_FILE);
    let previous = directory.join(CLIENT_LOG_PREVIOUS_FILE);
    let incoming = lines.len() as u64 + u64::from(!lines.ends_with('\n'));
    if fs::metadata(&current).map(|value| value.len()).unwrap_or(0) + incoming > max_bytes {
        if previous.exists() {
            fs::remove_file(&previous).map_err(|error| error.to_string())?;
        }
        if current.exists() {
            fs::rename(&current, &previous).map_err(|error| error.to_string())?;
        }
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(current)
        .map_err(|error| error.to_string())?;
    file.write_all(lines.as_bytes())
        .map_err(|error| error.to_string())?;
    if !lines.ends_with('\n') {
        file.write_all(b"\n").map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn read_client_log_path(directory: &Path) -> Result<Vec<ClientLogFile>, String> {
    [CLIENT_LOG_PREVIOUS_FILE, CLIENT_LOG_FILE]
        .into_iter()
        .filter_map(|name| {
            let path = directory.join(name);
            path.is_file().then(|| {
                fs::read(path)
                    .map(|data| ClientLogFile {
                        name: name.into(),
                        data,
                    })
                    .map_err(|error| error.to_string())
            })
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceFile {
    path: String,
    data: Vec<u8>,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EncodedSourceFile {
    path: String,
    data: String,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceChange {
    path: String,
    data: Option<Vec<u8>>,
    directory: bool,
}

fn is_skin_file_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("bdi" | "bds" | "bda" | "ssf" | "mssf" | "sxi" | "it" | "itx")
    )
}

fn is_image_file_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp")
    )
}

fn is_supported_image_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || (bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff)
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || bytes.starts_with(b"BM")
}

#[cfg(desktop)]
fn is_supported_open_extension(path: &Path) -> bool {
    is_skin_file_extension(path)
        || matches!(
            path.extension()
                .and_then(|value| value.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("psd" | "zip")
        )
}

#[cfg(any(windows, test))]
fn strip_verbatim_prefix_str(path: &str) -> &str {
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/')
        {
            return rest;
        }
    }
    path
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(text) = path.to_str() {
            return PathBuf::from(strip_verbatim_prefix_str(text));
        }
    }
    path.to_path_buf()
}

fn normalize_for_symlink_check(path: &Path) -> PathBuf {
    let stripped = strip_verbatim_prefix(path);
    #[cfg(target_os = "macos")]
    {
        for root in ["/var", "/tmp", "/etc"] {
            if let Ok(rest) = stripped.strip_prefix(root) {
                return Path::new("/private")
                    .join(root.trim_start_matches('/'))
                    .join(rest);
            }
        }
    }
    stripped
}

fn is_in_fs_scope(app: &tauri::AppHandle, path: &Path) -> bool {
    let scope = app.fs_scope();
    scope.is_allowed(path) || scope.is_allowed(strip_verbatim_prefix(path))
}

fn is_exact_pattern_allowed(
    scope: &tauri::fs::Scope,
    allowed: &HashSet<tauri::scope::fs::Pattern>,
    path: &Path,
) -> bool {
    use tauri::scope::fs::Pattern;
    let stripped = strip_verbatim_prefix(path);
    if !scope.is_allowed(path) && !scope.is_allowed(&stripped) {
        return false;
    }
    let candidates: Vec<String> = [path.to_str(), stripped.to_str()]
        .into_iter()
        .flatten()
        .map(Pattern::escape)
        .collect();
    allowed.iter().any(|pattern| {
        candidates.iter().any(|candidate| {
            #[cfg(windows)]
            {
                pattern.as_str().eq_ignore_ascii_case(candidate)
            }
            #[cfg(not(windows))]
            {
                pattern.as_str() == candidate
            }
        })
    })
}

fn canonicalize_path_or_parent(path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(path) {
        return canonical;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(canonical_parent) = fs::canonicalize(parent) {
            return canonical_parent.join(name);
        }
    }
    path.to_path_buf()
}

fn path_within_dir(canonical: &Path, dir: &Path) -> bool {
    canonical.starts_with(dir)
        || strip_verbatim_prefix(canonical).starts_with(strip_verbatim_prefix(dir))
}

fn is_protected_app_config_path(
    canonical: &Path,
    config_dir: Option<&Path>,
    default_source_root: Option<&Path>,
) -> bool {
    if default_source_root.is_some_and(|root| path_within_dir(canonical, root)) {
        return false;
    }
    config_dir.is_some_and(|dir| path_within_dir(canonical, dir))
}

fn app_config_dir_canonical(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(canonicalize_path_or_parent(&dir))
}

fn default_source_root_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Err("请先选择用户可访问的源码保存目录".into())
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("skin-sources"))
    }
}

fn default_source_root_canonical(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = default_source_root_path(app).ok()?;
    Some(canonicalize_path_or_parent(&root))
}

fn is_inside_default_source_root(app: &tauri::AppHandle, canonical: &Path) -> bool {
    default_source_root_canonical(app).is_some_and(|root| path_within_dir(canonical, &root))
}

fn is_inside_protected_app_config_dir(app: &tauri::AppHandle, canonical: &Path) -> bool {
    let config_dir = app_config_dir_canonical(app);
    let source_root = default_source_root_canonical(app);
    is_protected_app_config_path(canonical, config_dir.as_deref(), source_root.as_deref())
}

const MAX_PERSISTED_SOURCE_ROOTS: usize = 32;

fn source_directory_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join(SOURCE_DIRECTORY_FILE))
}

fn read_persisted_source_root_entries(path: &Path) -> Vec<String> {
    let Ok(data) = fs::read(path) else {
        return Vec::new();
    };
    if let Ok(list) = serde_json::from_slice::<Vec<String>>(&data) {
        return list;
    }
    if let Ok(Some(single)) = serde_json::from_slice::<Option<String>>(&data) {
        return vec![single];
    }
    Vec::new()
}

fn read_persisted_source_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let _guard = SOURCE_DIR_CONFIG_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let Ok(path) = source_directory_config_path(app) else {
        return Vec::new();
    };
    read_persisted_source_root_entries(&path)
        .into_iter()
        .filter_map(|stored| fs::canonicalize(PathBuf::from(stored)).ok())
        .collect()
}

fn record_persisted_source_root_to_path(path: &Path, directory: &Path) -> Result<(), String> {
    let value = directory.to_string_lossy().into_owned();
    let mut entries = Vec::with_capacity(MAX_PERSISTED_SOURCE_ROOTS);
    entries.push(value.clone());
    for existing in read_persisted_source_root_entries(path) {
        if existing != value && entries.len() < MAX_PERSISTED_SOURCE_ROOTS {
            entries.push(existing);
        }
    }
    write_model_store_path(path, &entries)
}

fn write_persisted_source_root(
    app: &tauri::AppHandle,
    directory: Option<&Path>,
) -> Result<(), String> {
    let Some(dir) = directory else {
        // 重置为内置目录时不清空历史上授权过的自定义根目录，避免已保存的最近皮肤工作区无法重新打开。
        return Ok(());
    };
    let _guard = SOURCE_DIR_CONFIG_LOCK
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let path = source_directory_config_path(app)?;
    record_persisted_source_root_to_path(&path, dir)
}

fn is_inside_persisted_source_root(app: &tauri::AppHandle, canonical: &Path) -> bool {
    read_persisted_source_roots(app)
        .iter()
        .any(|root| path_within_dir(canonical, root))
}

fn authorize_source_directory(app: &tauri::AppHandle, raw: &str) -> Result<PathBuf, String> {
    let raw = raw.trim();
    let path = Path::new(raw);
    if raw.is_empty()
        || !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err("无效的源码目录路径".into());
    }
    let canonical = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if !canonical.is_dir() {
        return Err("源码保存路径不是文件夹".into());
    }
    if canonical.parent().is_none() {
        return Err("不允许访问该目录".into());
    }
    if is_inside_default_source_root(app, &canonical) {
        return Ok(canonical);
    }
    if is_inside_protected_app_config_dir(app, &canonical) {
        return Err("不允许访问该目录".into());
    }
    if is_in_fs_scope(app, &canonical)
        || is_in_fs_scope(app, path)
        || is_inside_persisted_source_root(app, &canonical)
    {
        Ok(canonical)
    } else {
        Err("请通过系统文件夹选择器选择源码保存目录".into())
    }
}

fn authorize_read_path(app: &tauri::AppHandle, raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if raw.is_empty()
        || !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err("无效的文件路径".into());
    }
    let canonical = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if is_inside_protected_app_config_dir(app, &canonical) {
        return Err("不允许访问应用配置目录".into());
    }
    if is_in_fs_scope(app, &canonical) || is_in_fs_scope(app, path) {
        return Ok(canonical);
    }
    if canonical.is_file() && is_skin_file_extension(&canonical) {
        return Ok(canonical);
    }
    Err("没有该文件的读取权限".into())
}

fn authorize_write_path(app: &tauri::AppHandle, raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if raw.is_empty()
        || !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err("无效的文件路径".into());
    }
    let parent = path.parent().ok_or_else(|| "无效的文件路径".to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "无效的文件路径".to_string())?;
    let canonical_parent = fs::canonicalize(parent).map_err(|error| error.to_string())?;
    let target = canonical_parent.join(file_name);
    if is_inside_protected_app_config_dir(app, &target) {
        return Err("不允许写入应用配置目录".into());
    }
    let existing = match fs::symlink_metadata(&target) {
        Ok(meta) if meta.is_file() => true,
        Ok(_) => return Err("目标路径不是普通文件".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.to_string()),
    };
    if is_in_fs_scope(app, &target) || is_in_fs_scope(app, path) {
        return Ok(target);
    }
    if existing && is_skin_file_extension(&target) {
        return Ok(target);
    }
    Err("没有该文件的写入权限".into())
}

fn is_reserved_source_name(name: &std::ffi::OsStr) -> bool {
    name.to_str().is_some_and(|value| {
        value.eq_ignore_ascii_case(SOURCE_MARKER) || value.eq_ignore_ascii_case(SOURCE_MANIFEST)
    })
}

fn safe_source_path(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path).components().all(|part| match part {
            Component::Normal(name) => !is_reserved_source_name(name),
            _ => false,
        })
}

fn internal_source_metadata_target(root: &Path, name: &str) -> Result<PathBuf, String> {
    let target = root.join(name);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            Err(format!("皮肤源码元数据路径包含符号链接：{name}"))
        }
        Ok(_) => Ok(target),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(target),
        Err(error) => Err(error.to_string()),
    }
}

fn source_target(root: &Path, path: &str) -> Result<PathBuf, String> {
    if !safe_source_path(path) {
        return Err(format!("皮肤源码包含不安全路径：{path}"));
    }
    let mut target = root.to_path_buf();
    for part in Path::new(path).components() {
        let Component::Normal(name) = part else {
            unreachable!()
        };
        target.push(name);
        match fs::symlink_metadata(&target) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(format!("皮肤源码路径包含符号链接：{path}"));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(target)
}

fn canonical_event_path(path: PathBuf) -> PathBuf {
    fs::canonicalize(&path).unwrap_or_else(|_| {
        let Some(parent) = path.parent() else {
            return path.clone();
        };
        let Some(name) = path.file_name() else {
            return path.clone();
        };
        fs::canonicalize(parent)
            .map(|canonical| canonical.join(name))
            .unwrap_or(path)
    })
}

fn ensure_default_source_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = default_source_root_path(app)?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    if !directory.is_dir() {
        return Err("源码保存路径不是文件夹".into());
    }
    fs::canonicalize(directory).map_err(|error| error.to_string())
}

fn authorized_source_root(app: &tauri::AppHandle, path: Option<String>) -> Result<PathBuf, String> {
    match path.filter(|value| !value.trim().is_empty()) {
        Some(value) => authorize_source_directory(app, &value),
        None => ensure_default_source_root(app),
    }
}

fn source_paths(files: &[SourceFile]) -> Result<Vec<String>, String> {
    if files.len() > MAX_SOURCE_FILES {
        return Err(format!("皮肤源码文件超过 {MAX_SOURCE_FILES} 个"));
    }
    let mut total = 0usize;
    let mut paths = Vec::with_capacity(files.len());
    let mut seen = HashSet::with_capacity(files.len());
    for file in files {
        if !safe_source_path(&file.path) {
            return Err(format!("皮肤源码包含不安全路径：{}", file.path));
        }
        total = total
            .checked_add(file.data.len())
            .ok_or_else(|| "皮肤源码过大".to_string())?;
        if total > MAX_SOURCE_BYTES {
            return Err("皮肤源码超过 256 MB".into());
        }
        if !seen.insert(file.path.clone()) {
            return Err(format!("皮肤源码包含重复路径：{}", file.path));
        }
        paths.push(file.path.clone());
    }
    Ok(paths)
}

fn validate_source_changes(changes: &[SourceChange]) -> Result<(), String> {
    if changes.len() > MAX_SOURCE_FILES {
        return Err(format!("皮肤源码变更超过 {MAX_SOURCE_FILES} 个"));
    }
    let mut total = 0usize;
    for change in changes {
        if !safe_source_path(&change.path) {
            return Err(format!("皮肤源码包含不安全路径：{}", change.path));
        }
        if let Some(data) = &change.data {
            total = total
                .checked_add(data.len())
                .ok_or_else(|| "皮肤源码过大".to_string())?;
            if total > MAX_SOURCE_BYTES {
                return Err("皮肤源码超过 256 MB".into());
            }
        }
    }
    Ok(())
}

// Binary resources must not cross IPC as one JSON number per byte.
fn encode_source_files(files: Vec<SourceFile>) -> Vec<EncodedSourceFile> {
    files
        .into_iter()
        .map(|file| EncodedSourceFile {
            path: file.path,
            data: BASE64_STANDARD.encode(file.data),
        })
        .collect()
}

fn decode_source_files(files: &[EncodedSourceFile]) -> Result<Vec<SourceFile>, String> {
    if files.len() > MAX_SOURCE_FILES {
        return Err(format!("皮肤源码文件超过 {MAX_SOURCE_FILES} 个"));
    }
    let mut output = Vec::with_capacity(files.len());
    let mut total = 0usize;
    for file in files {
        if !safe_source_path(&file.path) {
            return Err(format!("皮肤源码包含不安全路径：{}", file.path));
        }
        let data = BASE64_STANDARD
            .decode(&file.data)
            .map_err(|_| format!("皮肤源码数据无效：{}", file.path))?;
        total = total
            .checked_add(data.len())
            .ok_or_else(|| "皮肤源码过大".to_string())?;
        if total > MAX_SOURCE_BYTES {
            return Err("皮肤源码超过 256 MB".into());
        }
        output.push(SourceFile {
            path: file.path.clone(),
            data,
        });
    }
    source_paths(&output)?;
    Ok(output)
}

fn remove_empty_parents(mut path: PathBuf, root: &Path) -> Result<(), String> {
    while path != root {
        if fs::read_dir(&path)
            .map_err(|error| error.to_string())?
            .next()
            .is_some()
        {
            break;
        }
        fs::remove_dir(&path).map_err(|error| error.to_string())?;
        let Some(parent) = path.parent() else { break };
        path = parent.to_path_buf();
    }
    Ok(())
}

fn write_source_files(directory: &Path, files: &[SourceFile]) -> Result<(), String> {
    let paths = source_paths(files)?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let manifest = internal_source_metadata_target(directory, SOURCE_MANIFEST)?;
    let previous: Vec<String> = fs::read(&manifest)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default();
    for path in previous.iter().filter(|path| !paths.contains(path)) {
        if !safe_source_path(path) {
            continue;
        }
        let target = source_target(directory, path)?;
        if target.is_file() {
            fs::remove_file(&target).map_err(|error| error.to_string())?;
            if let Some(parent) = target.parent() {
                remove_empty_parents(parent.to_path_buf(), directory)?;
            }
        }
    }
    for file in files {
        let target = source_target(directory, &file.path)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        fs::write(target, &file.data).map_err(|error| error.to_string())?;
    }
    fs::write(
        manifest,
        serde_json::to_vec(&paths).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())
}

fn read_source_files_bounded(
    directory: &Path,
    output: &mut Vec<SourceFile>,
    total: &mut usize,
    file_count: &mut usize,
) -> Result<(), String> {
    fn visit(
        root: &Path,
        directory: &Path,
        output: &mut Vec<SourceFile>,
        total: &mut usize,
        file_count: &mut usize,
    ) -> Result<(), String> {
        for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            let name = entry.file_name();
            if directory == root && (is_reserved_source_name(&name) || name == ".DS_Store") {
                continue;
            }
            let file_type = entry.file_type().map_err(|error| error.to_string())?;
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                visit(root, &path, output, total, file_count)?;
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            if *file_count >= MAX_SOURCE_FILES {
                return Err(format!("皮肤源码文件超过 {MAX_SOURCE_FILES} 个"));
            }
            let remaining = MAX_SOURCE_BYTES.saturating_sub(*total) as u64;
            let data = read_regular_file_capped(&path, remaining, "皮肤源码超过 256 MB")?;
            *total = total
                .checked_add(data.len())
                .ok_or_else(|| "皮肤源码过大".to_string())?;
            if *total > MAX_SOURCE_BYTES {
                return Err("皮肤源码超过 256 MB".into());
            }
            *file_count += 1;
            let relative = path
                .strip_prefix(root)
                .map_err(|error| error.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            output.push(SourceFile {
                path: relative,
                data,
            });
        }
        Ok(())
    }

    if !directory.is_dir() {
        return Err("选择的路径不是文件夹".into());
    }
    let start = output.len();
    visit(directory, directory, output, total, file_count)?;
    output[start..].sort_by(|left, right| left.path.cmp(&right.path));
    Ok(())
}

fn read_source_files(directory: &Path) -> Result<Vec<SourceFile>, String> {
    let mut files = Vec::new();
    let mut total = 0;
    let mut file_count = 0;
    read_source_files_bounded(directory, &mut files, &mut total, &mut file_count)?;
    Ok(files)
}

fn workspace_name(name: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("skin");
    let cleaned: String = stem
        .chars()
        .map(|value| {
            if value.is_control()
                || value == '/'
                || (cfg!(any(windows, target_os = "android")) && "<>:\"\\|?*".contains(value))
            {
                '-'
            } else {
                value
            }
        })
        .collect();
    let cleaned = if cfg!(windows) {
        cleaned.trim_end_matches([' ', '.'])
    } else {
        cleaned.as_str()
    };
    if cleaned.trim_matches([' ', '.']).is_empty() {
        return "skin".into();
    }
    let device = cleaned
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if cfg!(windows)
        && (matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || device
                .strip_prefix("COM")
                .or_else(|| device.strip_prefix("LPT"))
                .is_some_and(|number| {
                    "0123456789¹²³".contains(number) && number.chars().count() == 1
                }))
    {
        return format!("_{cleaned}");
    }
    cleaned.into()
}

fn create_workspace_directory(root: &Path, name: &str) -> Result<PathBuf, String> {
    let mut workspace = root.join(name);
    for suffix in 2.. {
        match fs::create_dir(&workspace) {
            Ok(()) => return Ok(workspace),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                workspace = root.join(format!("{name} ({suffix})"));
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    unreachable!()
}

fn prune_source_workspaces(root: &Path, current: &Path, limit: usize) -> Result<(), String> {
    if limit == 0 {
        return Ok(());
    }
    let mut workspaces = fs::read_dir(root)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.path() != current
                && entry.file_type().is_ok_and(|kind| kind.is_dir())
                && fs::symlink_metadata(entry.path().join(SOURCE_MARKER))
                    .is_ok_and(|marker| marker.is_file())
        })
        .collect::<Vec<_>>();
    // 按标记文件时间排序：打开源码目录时会刷新它，最近用过的目录不会先被删。
    workspaces.sort_by_key(|entry| {
        let modified = fs::metadata(entry.path().join(SOURCE_MARKER))
            .and_then(|metadata| metadata.modified())
            .unwrap_or(UNIX_EPOCH);
        (modified, entry.file_name())
    });
    let remove_count = workspaces.len().saturating_sub(limit - 1);
    for entry in workspaces.into_iter().take(remove_count) {
        fs::remove_dir_all(entry.path()).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn prepare_source_directory(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if let Some(uri) = path
        .as_deref()
        .filter(|value| value.starts_with("content://"))
    {
        return Ok(uri.to_string());
    }
    let custom = path
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());
    tauri::async_runtime::spawn_blocking(move || {
        let directory = authorized_source_root(&app, path)?;
        app.fs_scope()
            .allow_directory(&directory, true)
            .map_err(|error| error.to_string())?;
        let persisted = if custom && !is_inside_default_source_root(&app, &directory) {
            Some(directory.as_path())
        } else {
            None
        };
        write_persisted_source_root(&app, persisted)?;
        Ok(strip_verbatim_prefix(&directory)
            .to_string_lossy()
            .into_owned())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn create_source_workspace(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    directory: Option<String>,
    name: String,
    files: Vec<EncodedSourceFile>,
    source_limit: i32,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    let name = workspace_name(&name);
    let source_limit =
        usize::try_from(source_limit).map_err(|_| "保留数量不能小于 0".to_string())?;
    // Validate paths, file counts, and total decoded size before any platform early return.
    let decoded = tauri::async_runtime::spawn_blocking(move || {
        let decoded = decode_source_files(&files)?;
        Ok::<_, String>((files, decoded))
    })
    .await
    .map_err(|error| error.to_string())??;
    #[cfg(target_os = "android")]
    if let Some(uri) = directory
        .as_deref()
        .filter(|value| value.starts_with("content://"))
    {
        let (encoded, _) = decoded;
        return tauri_plugin_native_share::create_source_workspace(
            &app,
            uri.to_string(),
            name,
            serde_json::to_value(encoded).map_err(|error| error.to_string())?,
            (source_limit > 0).then_some(source_limit),
        )
        .await;
    }
    let (_, files) = decoded;
    tauri::async_runtime::spawn_blocking(move || {
        let root = authorized_source_root(&app, directory)?;
        let workspace = create_workspace_directory(&root, &name)?;
        let result = (|| {
            fs::write(workspace.join(SOURCE_MARKER), SOURCE_MARKER_CONTENT)
                .map_err(|error| error.to_string())?;
            write_source_files(&workspace, &files)?;
            prune_source_workspaces(&root, &workspace, source_limit)?;
            app.fs_scope()
                .allow_directory(&workspace, true)
                .map_err(|error| error.to_string())?;
            Ok(strip_verbatim_prefix(&workspace)
                .to_string_lossy()
                .into_owned())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&workspace);
        }
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_source_workspace(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<Vec<EncodedSourceFile>, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        let value = tauri_plugin_native_share::read_source_workspace(&app, path).await?;
        let files: Vec<SourceFile> =
            serde_json::from_value(value).map_err(|error| error.to_string())?;
        source_paths(&files)?;
        return Ok(encode_source_files(files));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = authorize_source_directory(&app, &path)?;
        let files = read_source_files(&directory)?;
        if files.is_empty() {
            return Err("源码文件夹为空".into());
        }
        source_paths(&files)?;
        let marker = directory.join(SOURCE_MARKER);
        if fs::symlink_metadata(&marker).is_ok_and(|metadata| metadata.is_file()) {
            let _ = OpenOptions::new()
                .write(true)
                .open(&marker)
                .and_then(|file| file.set_modified(std::time::SystemTime::now()));
        }
        app.fs_scope()
            .allow_directory(&directory, true)
            .map_err(|error| error.to_string())?;
        Ok(encode_source_files(files))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_source_workspace_archive(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<serde_json::Value, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return tauri_plugin_native_share::read_source_workspace_archive(&app, path).await;
    }
    let _ = (app, path);
    Err("Compact source archives are only available for Android content URIs".into())
}

#[tauri::command]
async fn apply_source_changes(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
    changes: Vec<SourceChange>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    validate_source_changes(&changes)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return tauri_plugin_native_share::apply_source_changes(
            &app,
            path,
            serde_json::to_value(changes).map_err(|error| error.to_string())?,
        )
        .await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = authorize_source_directory(&app, &path)?;
        apply_source_changes_dir(&directory, changes)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn apply_source_changes_dir(directory: &Path, changes: Vec<SourceChange>) -> Result<(), String> {
    validate_source_changes(&changes)?;
    for change in changes {
        let target = source_target(directory, &change.path)?;
        match change.data {
            Some(data) => {
                if data.len() > MAX_SOURCE_BYTES {
                    return Err("单个源码文件超过 256 MB".into());
                }
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                fs::write(target, data).map_err(|error| error.to_string())?;
            }
            None => {
                if target.is_file() {
                    fs::remove_file(&target).map_err(|error| error.to_string())?;
                    if let Some(parent) = target.parent() {
                        remove_empty_parents(parent.to_path_buf(), directory)?;
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
fn apply_source_changes_path(path: String, changes: Vec<SourceChange>) -> Result<(), String> {
    let directory = fs::canonicalize(path).map_err(|error| error.to_string())?;
    apply_source_changes_dir(&directory, changes)
}

#[tauri::command]
async fn read_source_changes(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
    changed_paths: Vec<String>,
) -> Result<Vec<SourceChange>, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        let value = tauri_plugin_native_share::read_source_workspace(&app, path).await?;
        let files: Vec<SourceFile> =
            serde_json::from_value(value).map_err(|error| error.to_string())?;
        source_paths(&files)?;
        let mut output = vec![SourceChange {
            path: String::new(),
            data: None,
            directory: true,
        }];
        output.extend(files.into_iter().map(|file| SourceChange {
            path: file.path,
            data: Some(file.data),
            directory: false,
        }));
        return Ok(output);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = authorize_source_directory(&app, &path)?;
        read_source_changes_dir(&directory, changed_paths)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn read_source_changes_dir(
    directory: &Path,
    changed_paths: Vec<String>,
) -> Result<Vec<SourceChange>, String> {
    let mut output = Vec::new();
    let mut total_bytes = 0usize;
    let mut total_files = 0usize;
    for changed_path in changed_paths {
        let target = canonical_event_path(PathBuf::from(&changed_path));
        let relative = target
            .strip_prefix(directory)
            .map_err(|_| "源码变动路径不属于当前工作区".to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        if relative.eq_ignore_ascii_case(SOURCE_MARKER)
            || relative.eq_ignore_ascii_case(SOURCE_MANIFEST)
            || relative == ".DS_Store"
            || (!relative.is_empty() && !safe_source_path(&relative))
        {
            continue;
        }
        let metadata = match fs::symlink_metadata(&target) {
            Ok(metadata) => Some(metadata),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.to_string()),
        };
        if metadata
            .as_ref()
            .is_some_and(|meta| meta.file_type().is_symlink())
        {
            continue;
        }
        if metadata.as_ref().is_some_and(|meta| meta.is_dir()) {
            let mut dir_files = Vec::new();
            read_source_files_bounded(&target, &mut dir_files, &mut total_bytes, &mut total_files)?;
            for file in dir_files {
                let nested = if relative.is_empty() {
                    file.path
                } else {
                    format!("{}/{}", relative.trim_end_matches('/'), file.path)
                };
                output.push(SourceChange {
                    path: nested,
                    data: Some(file.data),
                    directory: false,
                });
            }
            output.insert(
                0,
                SourceChange {
                    path: relative,
                    data: None,
                    directory: true,
                },
            );
        } else {
            let missing = metadata.is_none();
            let data = if metadata.as_ref().is_some_and(|meta| meta.is_file()) {
                if total_files >= MAX_SOURCE_FILES {
                    return Err(format!("皮肤源码文件超过 {MAX_SOURCE_FILES} 个"));
                }
                let remaining = MAX_SOURCE_BYTES.saturating_sub(total_bytes) as u64;
                let bytes = read_regular_file_capped(&target, remaining, "皮肤源码超过 256 MB")?;
                total_bytes = total_bytes
                    .checked_add(bytes.len())
                    .ok_or_else(|| "皮肤源码过大".to_string())?;
                if total_bytes > MAX_SOURCE_BYTES {
                    return Err("皮肤源码超过 256 MB".into());
                }
                total_files += 1;
                Some(bytes)
            } else {
                None
            };
            output.push(SourceChange {
                path: relative,
                data,
                directory: missing,
            });
        }
    }
    Ok(output)
}

#[cfg(test)]
fn read_source_changes_path(
    path: String,
    changed_paths: Vec<String>,
) -> Result<Vec<SourceChange>, String> {
    let directory = fs::canonicalize(path).map_err(|error| error.to_string())?;
    read_source_changes_dir(&directory, changed_paths)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SourcePreviewStamp {
    relative_path: String,
    size: u64,
    modified: u64,
}

const MAX_SOURCE_PREVIEW_DEPTH: usize = 4;
const MAX_SOURCE_PREVIEW_DIRS: usize = 256;

fn is_source_preview_segment_skipped(name: &str) -> bool {
    name == "__MACOSX" || name.starts_with("._")
}

/// 在本地源码目录中按与 `template-preview.ts` 一致的规则查找效果预览图：
/// 根路径 `preview.png` 优先（手心皮肤），其次为层级最浅的 `demo.png` / `square_preview.png`。
fn find_source_preview_file(
    directory: &Path,
) -> Result<Option<(String, PathBuf, fs::Metadata)>, String> {
    let mut current_level = vec![(String::new(), directory.to_path_buf())];
    let mut visited_dirs = 0usize;

    for depth in 0..=MAX_SOURCE_PREVIEW_DEPTH {
        let mut next_level = Vec::new();
        let mut root_preview: Option<(String, PathBuf, fs::Metadata)> = None;
        let mut matches: Vec<(String, PathBuf, fs::Metadata)> = Vec::new();

        for (prefix, dir) in current_level {
            if visited_dirs >= MAX_SOURCE_PREVIEW_DIRS {
                break;
            }
            visited_dirs += 1;
            let entries = match fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(_) if depth > 0 => continue,
                Err(error) => return Err(error.to_string()),
            };
            for entry in entries {
                let entry = entry.map_err(|error| error.to_string())?;
                let file_name = entry.file_name();
                if depth == 0 && (is_reserved_source_name(&file_name) || file_name == ".DS_Store") {
                    continue;
                }
                let Some(name) = file_name.to_str() else {
                    continue;
                };
                if is_source_preview_segment_skipped(name) {
                    continue;
                }
                let file_type = entry.file_type().map_err(|error| error.to_string())?;
                if file_type.is_symlink() {
                    continue;
                }
                let entry_path = entry.path();
                let relative = if prefix.is_empty() {
                    name.to_string()
                } else {
                    format!("{prefix}/{name}")
                };
                if file_type.is_dir() {
                    if depth < MAX_SOURCE_PREVIEW_DEPTH {
                        next_level.push((relative, entry_path));
                    }
                    continue;
                }
                if !file_type.is_file() {
                    continue;
                }
                if depth == 0 && name == "preview.png" {
                    if let Ok(metadata) = entry.metadata() {
                        root_preview = Some((relative, entry_path, metadata));
                    }
                    continue;
                }
                if name.eq_ignore_ascii_case("demo.png")
                    || (depth == 0 && name.eq_ignore_ascii_case("square_preview.png"))
                {
                    if let Ok(metadata) = entry.metadata() {
                        matches.push((relative, entry_path, metadata));
                    }
                }
            }
        }

        if let Some(found) = root_preview {
            return Ok(Some(found));
        }
        if !matches.is_empty() {
            matches.sort_by(|left, right| left.0.cmp(&right.0));
            return Ok(matches.into_iter().next());
        }
        if next_level.is_empty() {
            break;
        }
        next_level.sort_by(|left, right| left.0.cmp(&right.0));
        current_level = next_level;
    }

    Ok(None)
}

#[tauri::command]
async fn source_preview_stamp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<Option<SourcePreviewStamp>, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = authorize_source_directory(&app, &path)?;
        let Some((relative_path, _, metadata)) = find_source_preview_file(&directory)? else {
            return Ok(None);
        };
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_millis() as u64);
        Ok(Some(SourcePreviewStamp {
            relative_path,
            size: metadata.len(),
            modified,
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_source_preview(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return Err("Android content:// 源码目录暂不支持单独读取预览图".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let directory = authorize_source_directory(&app, &path)?;
        let Some((_, file_path, _)) = find_source_preview_file(&directory)? else {
            return Err("源码目录中没有 demo 预览图".into());
        };
        read_regular_file_capped(&file_path, MAX_ARCHIVE_BYTES, "预览图超过 64 MB")
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn path_is_directory(window: tauri::WebviewWindow, app: tauri::AppHandle, path: String) -> bool {
    if window.label() != "main" {
        return false;
    }
    authorize_source_directory(&app, &path).is_ok()
}

#[tauri::command]
fn observe_window_insets(
    app: tauri::AppHandle,
    handler: tauri::ipc::Channel<serde_json::Value>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return tauri_plugin_native_share::observe_window_insets(&app, handler);
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, handler);
        Ok(())
    }
}

#[tauri::command]
fn pick_source_directory(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    return tauri_plugin_native_share::pick_source_directory(&app);
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("SAF directory selection is only available on Android".into())
    }
}

#[tauri::command]
async fn pick_skin_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    initial_uri: Option<String>,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    return tauri_plugin_native_share::pick_skin_file(&app, initial_uri).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, initial_uri);
        Err("SAF file selection is only available on Android".into())
    }
}

#[tauri::command]
fn start_source_observer(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
    handler: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    return tauri_plugin_native_share::start_source_observer(&app, path, handler);
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, path, handler);
        Ok(())
    }
}

#[tauri::command]
fn stop_source_observer(window: tauri::WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    return tauri_plugin_native_share::stop_source_observer(&app);
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(())
    }
}

fn valid_share_filename(name: &str) -> bool {
    let path = Path::new(name);
    path.file_name().and_then(|value| value.to_str()) == Some(name)
        && matches!(
            path.extension()
                .and_then(|value| value.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("bdi" | "bds" | "bda" | "ssf" | "sxi" | "it" | "itx")
        )
}

fn read_regular_file_capped(path: &Path, limit: u64, limit_err: &str) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("目标路径不是普通文件".into());
    }
    if metadata.len() > limit {
        return Err(limit_err.into());
    }
    let mut output = Vec::with_capacity(metadata.len().min(limit) as usize);
    file.take(limit.saturating_add(1))
        .read_to_end(&mut output)
        .map_err(|error| error.to_string())?;
    if output.len() as u64 > limit {
        return Err(limit_err.into());
    }
    Ok(output)
}

#[cfg(test)]
fn read_file_bytes(path: &str) -> Result<Vec<u8>, String> {
    read_regular_file_capped(
        Path::new(path),
        MAX_ARCHIVE_BYTES,
        "skin file exceeds 64 MB",
    )
}

/// 皮肤动辄十几 MB：必须走二进制 IPC，把 `Vec<u8>` 序列化成 JSON 数字数组会额外产生
/// 数倍体积的字符串和上亿个数字对象，既慢又占内存。
/// 读写大文件的命令都用 async：同步命令跑在主线程，会卡住窗口拖动与点击。
fn read_image_file_bytes(
    raw: &str,
    config_dir: Option<&Path>,
    source_root: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    let path = Path::new(trimmed);
    if trimmed.is_empty()
        || !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err("无效的图片文件路径".into());
    }
    let canonical = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if is_protected_app_config_path(&canonical, config_dir, source_root) {
        return Err("不允许访问应用配置目录".into());
    }
    if !canonical.is_file() {
        return Err("目标路径不是普通文件".into());
    }
    if !is_image_file_extension(&canonical) {
        return Err("仅支持读取本地图片文件（PNG/JPG/WebP/GIF/BMP）".into());
    }
    let bytes = read_regular_file_capped(&canonical, MAX_IMAGE_FILE_BYTES, "图片文件不能超过 32 MB")?;
    if !is_supported_image_bytes(&bytes) {
        return Err("无效的图片文件格式".into());
    }
    Ok(bytes)
}

#[tauri::command]
async fn read_image_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    ensure_main_window(&window)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let config_dir = app_config_dir_canonical(&app);
        let source_root = default_source_root_canonical(&app);
        read_image_file_bytes(&path, config_dir.as_deref(), source_root.as_deref())
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    ensure_main_window(&window)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let authorized = authorize_read_path(&app, &path)?;
        read_regular_file_capped(&authorized, MAX_ARCHIVE_BYTES, "skin file exceeds 64 MB")
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

fn open_file_size_limit(path: &str) -> (u64, &'static str) {
    let name = path.to_ascii_lowercase();
    if name.ends_with(".psd") {
        (200_000_000, "PSD design exceeds 200 MB")
    } else if name.ends_with(".zip") {
        (256 * 1024 * 1024, "PSD bundle exceeds 256 MB")
    } else {
        (MAX_ARCHIVE_BYTES, "skin file exceeds 64 MB")
    }
}

fn check_open_file_size(path: &str, size: u64) -> Result<(), String> {
    let (limit, message) = open_file_size_limit(path);
    if size > limit {
        return Err(message.into());
    }
    Ok(())
}

#[tauri::command]
async fn skin_file_size(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<u64, String> {
    ensure_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let authorized = authorize_read_path(&app, &path)?;
        let metadata = fs::metadata(&authorized).map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("目标路径不是普通文件".into());
        }
        let size = metadata.len();
        check_open_file_size(&path, size)?;
        Ok(size)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// 最近打开缩略图的缓存戳：大小 + 修改时间(ms)，任一变化即视为文件已改。
#[tauri::command]
async fn skin_file_stamp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
) -> Result<[u64; 2], String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "android")]
    if path.starts_with("content://") {
        return tauri_plugin_native_share::skin_file_stamp(&app, path).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let authorized = authorize_read_path(&app, &path)?;
        let metadata = fs::metadata(&authorized).map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("目标路径不是普通文件".into());
        }
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_millis() as u64);
        Ok([metadata.len(), modified])
    })
    .await
    .map_err(|error| error.to_string())?
}

fn checked_skin_path(path: &Path) -> Result<Option<PathBuf>, String> {
    if !path.is_absolute()
        || path.components().any(|part| part == Component::ParentDir)
        || !is_skin_file_extension(path)
    {
        return Err("只可删除本地皮肤文件".into());
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => fs::canonicalize(path)
            .map(Some)
            .map_err(|error| error.to_string()),
        Ok(_) => Err("所选路径不是普通皮肤文件".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

// A recent entry may also point at a manually selected source directory. Only
// remove editor-created workspaces, and never follow a substituted symlink.
fn managed_source_for_deletion(path: &Path) -> Result<Option<PathBuf>, String> {
    fn check(path: &Path) -> Result<Option<PathBuf>, std::io::Error> {
        if !path.is_absolute()
            || path.file_name().is_none()
            || path.components().any(|part| part == Component::ParentDir)
            || !fs::symlink_metadata(path)?.is_dir()
        {
            return Err(std::io::Error::other("不是有效的源码目录路径"));
        }
        let canonical = fs::canonicalize(path)?;
        if normalize_for_symlink_check(&canonical) != normalize_for_symlink_check(path) {
            return Err(std::io::Error::other("不是有效的源码目录路径"));
        }
        let marker = canonical.join(SOURCE_MARKER);
        let metadata = fs::symlink_metadata(&marker)?;
        if !metadata.is_file()
            || metadata.len() != SOURCE_MARKER_CONTENT.len() as u64
            || fs::read(&marker)? != SOURCE_MARKER_CONTENT
        {
            return Ok(None);
        }
        Ok(Some(canonical))
    }
    match check(path) {
        Ok(path) => Ok(path),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("无法检查源码目录 {}：{error}", path.display())),
    }
}

#[derive(serde::Deserialize)]
struct SkinDeletion {
    path: String,
    source: Option<String>,
}

fn delete_local_skin(path: Option<PathBuf>, source: Option<PathBuf>) -> Result<(), String> {
    if let Some(path) = path {
        fs::remove_file(&path).map_err(|error| error.to_string())?;
    }
    if let Some(source) = source {
        fs::remove_dir_all(&source)
            .map_err(|error| format!("无法删除源码目录 {}：{error}", source.display()))?;
    }
    Ok(())
}

#[tauri::command]
async fn delete_skin_files(
    window: tauri::WebviewWindow,
    skins: Vec<SkinDeletion>,
) -> Result<Option<Vec<Option<String>>>, String> {
    ensure_main_window(&window)?;
    let (skins, candidates) = tauri::async_runtime::spawn_blocking(move || {
        let candidates = skins
            .iter()
            .map(|skin| {
                #[cfg(target_os = "android")]
                if skin.path.starts_with("content://") {
                    return (Ok(None), Ok(None));
                }
                let path_candidate = checked_skin_path(Path::new(&skin.path));
                let source_candidate = match skin.source.as_deref() {
                    Some(source) => managed_source_for_deletion(Path::new(source)),
                    None => Ok(None),
                };
                (path_candidate, source_candidate)
            })
            .collect::<Vec<_>>();
        (skins, candidates)
    })
    .await
    .map_err(|error| error.to_string())?;
    {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

        // 只信任原生选取的精确路径，不把自定义源码根目录的递归授权当成删除许可。
        let scope = window.fs_scope();
        let allowed = scope.allowed_patterns();
        let mut unapproved = Vec::new();
        for (path_candidate, source_candidate) in &candidates {
            let (Ok(path_opt), Ok(source_opt)) = (path_candidate, source_candidate) else {
                continue;
            };
            if let Some(path) = path_opt {
                if !is_exact_pattern_allowed(&scope, &allowed, path) {
                    unapproved.push(strip_verbatim_prefix(path).display().to_string());
                }
            }
            if let Some(source) = source_opt {
                if !is_exact_pattern_allowed(&scope, &allowed, source) {
                    unapproved.push(format!(
                        "源码目录：{}",
                        strip_verbatim_prefix(source).display()
                    ));
                }
            }
        }
        if !unapproved.is_empty() {
            let (tx, mut rx) = tauri::async_runtime::channel::<bool>(1);
            window
                .dialog()
                .message(format!(
                    "允许键设永久删除以下皮肤文件？\n\n{}",
                    unapproved.join("\n")
                ))
                .title("确认文件删除权限")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "删除".into(),
                    "取消".into(),
                ))
                .show(move |confirmed| {
                    let _ = tx.try_send(confirmed);
                });
            if !rx.recv().await.unwrap_or(false) {
                return Ok(None);
            }
        }
    }
    let mut errors = Vec::with_capacity(skins.len());
    for (skin, (path_candidate, source_candidate)) in skins.into_iter().zip(candidates) {
        #[cfg(target_os = "android")]
        if skin.path.starts_with("content://") {
            errors.push(
                tauri_plugin_native_share::delete_skin_file(
                    window.app_handle(),
                    skin.path,
                    skin.source,
                )
                .await
                .err(),
            );
            continue;
        }
        #[cfg(not(target_os = "android"))]
        let _ = skin;
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            let path = path_candidate?;
            let source = source_candidate?;
            delete_local_skin(path, source)
        })
        .await
        .map_err(|error| error.to_string())?;
        errors.push(outcome.err());
    }
    Ok(Some(errors))
}

#[tauri::command]
async fn read_skin_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
    progress: tauri::ipc::Channel<[u64; 2]>,
) -> Result<tauri::ipc::Response, String> {
    ensure_main_window(&window)?;
    let output = tauri::async_runtime::spawn_blocking(move || {
        let authorized = authorize_read_path(&app, &path)?;
        let (limit, limit_err) = open_file_size_limit(&path);
        let file = fs::File::open(&authorized).map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("目标路径不是普通文件".into());
        }
        let size = metadata.len();
        if size > limit {
            return Err(limit_err.into());
        }
        let mut reader = file.take(limit.saturating_add(1));
        let mut output = Vec::with_capacity(size.min(limit) as usize);
        let mut chunk = vec![0u8; 256 * 1024];
        loop {
            let read = reader.read(&mut chunk).map_err(|error| error.to_string())?;
            if read == 0 {
                break;
            }
            output.extend_from_slice(&chunk[..read]);
            if output.len() as u64 > limit {
                return Err(limit_err.into());
            }
            let reported_total = size.max(output.len() as u64);
            progress
                .send([output.len() as u64, reported_total])
                .map_err(|error| error.to_string())?;
        }
        Ok::<_, String>(output)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(output))
}

async fn write_file_authorized(
    app: tauri::AppHandle,
    path: String,
    data: Vec<u8>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let authorized = authorize_write_path(&app, &path)?;
        fs::write(&authorized, data).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn write_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    path: String,
    data: Vec<u8>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    write_file_authorized(app, path, data).await
}

#[tauri::command]
async fn write_binary_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    #[derive(serde::Deserialize)]
    struct Arguments {
        path: String,
    }
    let args: Arguments = binary_ipc::arguments(request.headers())?;
    let data = binary_ipc::bytes(request.body())?.into_owned();
    write_file_authorized(app, args.path, data).await
}

#[tauri::command]
fn append_client_log(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, ClientLog>,
    lines: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    if lines.len() > MAX_CLIENT_LOG_BATCH_BYTES {
        return Err("client log batch exceeds 256 KiB".into());
    }
    let _guard = state.0.lock().unwrap_or_else(|error| error.into_inner());
    let directory = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    append_client_log_path(&directory, &lines, MAX_CLIENT_LOG_BYTES)
}

#[tauri::command]
fn read_client_logs(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, ClientLog>,
) -> Result<Vec<ClientLogFile>, String> {
    ensure_main_window(&window)?;
    let _guard = state.0.lock().unwrap_or_else(|error| error.into_inner());
    let directory = app
        .path()
        .app_log_dir()
        .map_err(|error| error.to_string())?;
    read_client_log_path(&directory)
}

#[tauri::command]
async fn share_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    name: String,
    data: Vec<u8>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    if !valid_share_filename(&name) {
        return Err("invalid skin filename".into());
    }
    if data.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err("skin file exceeds 64 MB".into());
    }
    #[cfg(target_os = "android")]
    {
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("shared-skins");
        let file_name = name.clone();
        let path = tauri::async_runtime::spawn_blocking(move || {
            fs::create_dir_all(&cache_dir).map_err(|error| error.to_string())?;
            let path = cache_dir.join(&file_name);
            fs::write(&path, data).map_err(|error| error.to_string())?;
            Ok::<_, String>(path)
        })
        .await
        .map_err(|error| error.to_string())??;
        tauri_plugin_native_share::share_file(
            &app,
            path.to_string_lossy().into_owned(),
            name,
            "application/octet-stream".into(),
        )?;
        return Ok(());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, data);
        Err("native file sharing is only available on Android".into())
    }
}

#[tauri::command]
fn take_opened_files(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Vec<String>, String> {
    ensure_main_window(&window)?;
    Ok(std::mem::take(
        &mut *app
            .state::<OpenedFiles>()
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner()),
    ))
}

fn validate_external_url(raw: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| "无效的链接地址".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return Err("仅支持打开 http 或 https 链接".into());
    }
    Ok(parsed.into())
}

#[tauri::command]
fn open_external_url(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    url: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let validated = validate_external_url(&url)?;
    #[cfg(target_os = "android")]
    {
        return tauri_plugin_native_share::open_url(&app, validated);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        model_oauth::open_browser(&validated).map_err(|error| format!("无法打开浏览器：{error}"))
    }
}

#[tauri::command]
fn quit_app(window: tauri::WebviewWindow, app: tauri::AppHandle) {
    if window.label() != "main" {
        return;
    }
    app.exit(0);
}

#[tauri::command]
fn window_material_kind() -> &'static str {
    #[cfg(target_os = "macos")]
    return "glass";
    #[cfg(target_os = "windows")]
    return windows_material_kind(windows_version::OsVersion::current().build);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return "none";
}

#[cfg(any(target_os = "windows", test))]
fn windows_material_kind(build: u32) -> &'static str {
    if build >= 22_000 {
        "glass"
    } else {
        "acrylic"
    }
}

#[cfg(any(target_os = "windows", test))]
fn acrylic_alpha(opacity: u8) -> u8 {
    ((u16::from(opacity.min(100)) * 255 + 50) / 100) as u8
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn move_macos_window(window: tauri::WebviewWindow, dx: f64, dy: f64) -> Result<(), String> {
    use objc2_app_kit::{NSWindow, NSWindowStyleMask};

    if window.label() != "main" {
        return Ok(());
    }
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(pointer) = target.ns_window() else {
                return;
            };
            // SAFETY: Tauri owns this NSWindow, accessed on the AppKit main thread.
            let window = unsafe { &*pointer.cast::<NSWindow>() };
            if !window.isMovable() || window.styleMask().contains(NSWindowStyleMask::FullScreen) {
                return;
            }
            let mut origin = window.frame().origin;
            origin.x += dx;
            origin.y -= dy; // AppKit's screen coordinates increase upwards.
            window.setFrameOrigin(origin);
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn set_window_material(
    window: tauri::WebviewWindow,
    enabled: bool,
    opacity: u8,
    navigation_width: Option<u16>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = opacity;
        window_material::set_material(window, enabled.then_some(navigation_width.unwrap_or(0)))
            .await
    }
    #[cfg(target_os = "windows")]
    {
        let _ = navigation_width;
        if !enabled {
            return window.set_effects(None).map_err(|error| error.to_string());
        }
        let effect = if window_material_kind() == "glass" {
            EffectsBuilder::new().effect(Effect::Mica)
        } else {
            EffectsBuilder::new()
                .effect(Effect::Acrylic)
                .color(tauri::window::Color(32, 34, 38, acrylic_alpha(opacity)))
        };
        window
            .set_effects(effect.build())
            .map_err(|error| error.to_string())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, enabled, opacity, navigation_width);
        Ok(())
    }
}

/// Windows 去掉系统标题栏后，悬停自绘最大化按钮时用 Win+Z 唤出 Windows 11 的贴靠布局。
#[tauri::command]
fn show_snap_layouts(window: tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        if window.label() != "main"
            || !window.is_focused().unwrap_or(false)
            || windows_version::OsVersion::current().build < 22_000
        {
            return;
        }
        unsafe {
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
                KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_LWIN, VK_Z,
            };

            let key = |vk: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        wScan: 0,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let inputs = [
                key(VK_LWIN, 0),
                key(VK_Z, 0),
                key(VK_Z, KEYEVENTF_KEYUP),
                key(VK_LWIN, KEYEVENTF_KEYUP),
            ];
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

#[tauri::command]
async fn wait_for_left_mouse_release(window: tauri::WebviewWindow) -> Result<(), String> {
    ensure_main_window(&window)?;
    #[cfg(target_os = "windows")]
    tauri::async_runtime::spawn_blocking(|| {
        use std::time::Instant;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

        let primary_button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        };
        let started = Instant::now();
        while unsafe { GetAsyncKeyState(primary_button.into()) } < 0
            && started.elapsed() < Duration::from_secs(30)
        {
            std::thread::sleep(Duration::from_millis(16));
        }
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
async fn fetch_release_page() -> Result<String, String> {
    let response = RELEASE_PAGE_CLIENT
        .get(RELEASES_URL)
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let bytes = read_response_bytes_capped(
        response,
        MAX_RELEASE_PAGE_BYTES,
        "更新页面响应过大",
        |error| error.to_string(),
    )
    .await?;
    String::from_utf8(bytes).map_err(|error| error.to_string())
}

fn parse_model_base_url(api_url: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(api_url.trim()).map_err(|_| "API 地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("API 地址必须是 HTTP 或 HTTPS 地址".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("API 地址不能包含用户名或密码".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("API 地址不能包含查询参数或片段".into());
    }
    Ok(url)
}

fn append_api_segments(api_url: &str, segments: &[&str]) -> Result<reqwest::Url, String> {
    let mut url = parse_model_base_url(api_url)?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| "API 地址无效".to_string())?;
        path.pop_if_empty();
        for segment in segments {
            path.push(segment);
        }
    }
    Ok(url)
}

fn validate_model_configuration(configuration: &ModelConfiguration) -> Result<(), String> {
    if configuration.provider.is_empty() || configuration.provider.len() > 64 {
        return Err("模型服务商无效".into());
    }
    if !matches!(
        configuration.protocol.as_str(),
        "anthropic" | "openai-chat" | "openai-responses" | "openai-codex" | "google"
    ) {
        return Err("不支持的模型服务协议".into());
    }
    if configuration.api_url.len() > 2048 {
        return Err("API 地址过长".into());
    }
    parse_model_base_url(&configuration.api_url)?;
    if configuration.model.len() > 256 {
        return Err("模型名称过长".into());
    }
    if configuration.api_key.len() > 16 * 1024 {
        return Err("API 密钥过长".into());
    }
    if !matches!(configuration.kind.as_str(), "" | "image") {
        return Err("模型类型无效".into());
    }
    if configuration.thinking_override.len() > 7
        || configuration.thinking_override.iter().any(|level| {
            !matches!(
                level.as_str(),
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            )
        })
    {
        return Err("模型思考等级无效".into());
    }
    Ok(())
}

fn model_configuration_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join(MODEL_CONFIG_FILE))
}

fn read_model_configuration_path(path: &Path) -> Result<Option<ModelConfiguration>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    let configuration: ModelConfiguration =
        serde_json::from_slice(&bytes).map_err(|error| format!("模型配置文件无效：{error}"))?;
    validate_model_configuration(&configuration)?;
    Ok(Some(configuration))
}

#[cfg(test)]
fn write_model_configuration_path(
    path: &Path,
    configuration: &ModelConfiguration,
) -> Result<(), String> {
    validate_model_configuration(configuration)?;
    write_model_store_path(path, configuration)
}

fn write_model_store_path(
    path: &Path,
    configuration: &impl serde::Serialize,
) -> Result<(), String> {
    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);
    let parent = path
        .parent()
        .ok_or_else(|| "模型配置目录无效".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "模型配置文件名无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let data = serde_json::to_vec_pretty(configuration).map_err(|error| error.to_string())?;
    let temporary = parent.join(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::Relaxed),
    ));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let write_result = (|| -> Result<(), std::io::Error> {
        let mut file = options.open(&temporary)?;
        file.write_all(&data)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    #[cfg(windows)]
    let replace_result = {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let to_wide = |p: &Path| {
            p.as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect::<Vec<u16>>()
        };
        let src = to_wide(&temporary);
        let dst = to_wide(path);
        let ok = unsafe {
            MoveFileExW(
                src.as_ptr(),
                dst.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(())
        }
    };
    #[cfg(not(windows))]
    let replace_result = fs::rename(&temporary, path);
    if let Err(error) = replace_result {
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
async fn load_model_configuration(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<ModelConfigurationState, String> {
    ensure_main_window(&window)?;
    let path = model_configuration_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MODEL_CONFIG_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        Ok(ModelConfigurationState {
            configuration: read_model_configuration_path(&path)?,
            configurations: read_model_profiles(&path)?,
            path: path.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_model_configuration(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    configurations: Vec<ModelConfiguration>,
) -> Result<ModelConfigurationState, String> {
    ensure_main_window(&window)?;
    let path = model_configuration_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = MODEL_CONFIG_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        save_model_profiles_path(&path, configurations)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn save_model_profiles_path(
    path: &Path,
    configurations: Vec<ModelConfiguration>,
) -> Result<ModelConfigurationState, String> {
    if configurations.len() > 100 {
        return Err("模型配置最多 100 个".into());
    }
    for profile in &configurations {
        validate_model_configuration(profile)?;
    }
    // The first profile stays at the top level so older builds still read it.
    match configurations.first() {
        Some(first) => write_model_store_path(
            path,
            &ModelConfigurationStore {
                configuration: first.clone(),
                configurations: configurations.clone(),
            },
        )?,
        None if path.exists() => fs::remove_file(path).map_err(|error| error.to_string())?,
        None => {}
    }
    Ok(ModelConfigurationState {
        configuration: configurations.first().cloned(),
        configurations,
        path: path.to_string_lossy().into_owned(),
    })
}

fn model_list_url(configuration: &ModelConfiguration) -> Result<reqwest::Url, String> {
    let mut url = append_api_segments(&configuration.api_url, &["models"])?;
    if configuration.protocol == "google" {
        url.query_pairs_mut()
            .append_pair("key", configuration.api_key.trim());
    }
    Ok(url)
}

fn parse_model_list(protocol: &str, bytes: &[u8]) -> Result<Vec<String>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "模型列表响应不是有效 JSON".to_string())?;
    let entries = if protocol == "google" {
        value.get("models")
    } else {
        value.get("data")
    }
    .and_then(serde_json::Value::as_array)
    .ok_or_else(|| "响应中没有模型列表".to_string())?;
    let mut models: Vec<String> = entries
        .iter()
        .filter_map(|entry| {
            let field = if protocol == "google" { "name" } else { "id" };
            entry.get(field).and_then(serde_json::Value::as_str)
        })
        .map(|name| name.strip_prefix("models/").unwrap_or(name).to_string())
        .filter(|name| !name.is_empty() && name.len() <= 256)
        .collect();
    models.sort_unstable();
    models.dedup();
    Ok(models)
}

fn model_connection_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "模型服务连接超时，请检查网络后重试".into()
    } else {
        format!("连接模型服务失败：{}", error.without_url())
    }
}

async fn request_model_api(
    configuration: &ModelConfiguration,
    url: reqwest::Url,
    body: Option<serde_json::Value>,
) -> Result<Vec<u8>, String> {
    validate_model_configuration(configuration)?;
    if configuration.api_key.trim().is_empty() {
        return Err("请先填写 API 密钥".into());
    }
    let mut request = if let Some(body) = body {
        MODEL_API_CLIENT
            .post(url)
            .header("content-type", "application/json")
            .body(body.to_string())
    } else {
        MODEL_API_CLIENT.get(url)
    };
    request = match configuration.protocol.as_str() {
        "anthropic" => request
            .header("x-api-key", configuration.api_key.trim())
            .header("anthropic-version", "2023-06-01"),
        "google" => request,
        _ => request.bearer_auth(configuration.api_key.trim()),
    };
    let response = request.send().await.map_err(model_connection_error)?;
    let status = response.status();
    let bytes = read_response_bytes_capped(
        response,
        MAX_MODEL_RESPONSE_BYTES,
        "模型服务响应过大",
        model_connection_error,
    )
    .await?;
    if !status.is_success() {
        let detail = String::from_utf8_lossy(&bytes);
        let detail = detail.chars().take(400).collect::<String>();
        return Err(if detail.trim().is_empty() {
            format!("模型服务返回 HTTP {status}")
        } else {
            format!("模型服务返回 HTTP {status}：{detail}")
        });
    }
    Ok(bytes)
}

async fn request_model_list(configuration: &ModelConfiguration) -> Result<Vec<String>, String> {
    let bytes = request_model_api(configuration, model_list_url(configuration)?, None).await?;
    parse_model_list(&configuration.protocol, &bytes)
}

#[tauri::command]
async fn fetch_model_list(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    configuration: ModelConfiguration,
) -> Result<Vec<String>, String> {
    ensure_main_window(&window)?;
    if matches!(
        configuration.provider.as_str(),
        "claude-subscription" | "chatgpt-subscription"
    ) {
        return model_oauth::subscription_models(
            app,
            configuration.provider,
            configuration.kind == "image",
        )
        .await;
    }
    request_model_list(&configuration).await
}

#[tauri::command]
async fn fetch_model_thinking_levels(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    configuration: ModelConfiguration,
) -> Result<Option<Vec<String>>, String> {
    ensure_main_window(&window)?;
    if configuration.provider == "chatgpt-subscription" {
        return model_oauth::subscription_thinking_levels(
            app,
            configuration.provider,
            &configuration.model,
        )
        .await;
    }
    let url = model_list_url(&configuration)?;
    if configuration.protocol != "openai-chat"
        || url.scheme() != "https"
        || url.host_str() != Some("api.deepseek.com")
        || url.port().is_some()
    {
        return Ok(None);
    }
    let bytes = request_model_api(&configuration, url, None).await?;
    parse_deepseek_thinking_levels(&configuration.model, &bytes)
}

fn parse_deepseek_thinking_levels(
    model: &str,
    bytes: &[u8],
) -> Result<Option<Vec<String>>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "模型列表响应不是有效 JSON")?;
    let entries = value["data"].as_array().ok_or("响应中没有模型列表")?;
    let entry = entries
        .iter()
        .find(|entry| entry["id"].as_str() == Some(model));
    let Some(levels) = entry.and_then(|entry| entry["effort"]["supported_levels"].as_array())
    else {
        return Ok(None);
    };
    let efforts: Vec<String> = levels
        .iter()
        .filter_map(|level| {
            let level = level.as_str()?;
            matches!(
                level,
                "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            )
            .then(|| level.to_string())
        })
        .collect();
    Ok((!efforts.is_empty()).then(|| std::iter::once("off".into()).chain(efforts).collect()))
}

fn zhipu_connection_probe_body(model: &str) -> serde_json::Value {
    // GLM-5.3 and its Flash variants always think; disabling thinking is rejected.
    let always_thinks = {
        let id = model.to_ascii_lowercase();
        id == "glm-5.3" || id.starts_with("glm-5.3-")
    };
    let mut body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": "Reply OK" }],
        "stream": false,
        "max_tokens": 16,
        "thinking": { "type": if always_thinks { "enabled" } else { "disabled" } },
    });
    if always_thinks {
        body["reasoning_effort"] = serde_json::json!("low");
    }
    body
}

async fn test_model_connection_inner(
    configuration: ModelConfiguration,
) -> Result<ModelConnectionResult, String> {
    if configuration.protocol == "openai-chat"
        && matches!(
            configuration.provider.as_str(),
            "zhipu-ai" | "zhipu-coding-plan" | "zhipu-coding-plan-team"
        )
    {
        if configuration.model.trim().is_empty() {
            return Err("请先选择一个模型".into());
        }
        // Test the chosen model without depending on an optional /models endpoint.
        let url = append_api_segments(&configuration.api_url, &["chat", "completions"])?;
        let bytes = request_model_api(
            &configuration,
            url,
            Some(zhipu_connection_probe_body(configuration.model.trim())),
        )
        .await?;
        let response: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "模型测试响应不是有效 JSON".to_string())?;
        if response
            .get("choices")
            .and_then(serde_json::Value::as_array)
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.get("message"))
            .and_then(serde_json::Value::as_object)
            .is_none()
        {
            return Err("模型服务未返回有效的聊天响应".into());
        }
        return Ok(ModelConnectionResult {
            message: format!("连接成功，模型 {} 可用", configuration.model.trim()),
            model_count: 1,
        });
    }
    let models = request_model_list(&configuration).await?;
    let model_count = models.len();
    Ok(ModelConnectionResult {
        message: if model_count == 0 {
            "连接成功，服务未返回可用模型".into()
        } else {
            format!("连接成功，获取到 {model_count} 个模型")
        },
        model_count,
    })
}

#[tauri::command]
async fn test_model_connection(
    window: tauri::WebviewWindow,
    configuration: ModelConfiguration,
) -> Result<ModelConnectionResult, String> {
    ensure_main_window(&window)?;
    test_model_connection_inner(configuration).await
}

fn validate_model_http_url(
    raw_url: &str,
    profiles: &[ModelConfiguration],
) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw_url).map_err(|_| "模型请求地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("模型请求地址必须是 HTTP 或 HTTPS 地址".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("模型请求地址不能包含用户名或密码".into());
    }
    let lower_path = url.path().to_ascii_lowercase();
    if lower_path.contains("%2e") || lower_path.contains("%2f") || lower_path.contains("%5c") {
        return Err("模型请求地址包含非法转义路径".into());
    }
    if !profiles.iter().any(|profile| {
        let Ok(base) = parse_model_base_url(&profile.api_url) else {
            return false;
        };
        let base_path = base.path().trim_end_matches('/');
        url.scheme() == base.scheme()
            && url.host_str() == base.host_str()
            && url.port_or_known_default() == base.port_or_known_default()
            && (url.path() == base_path || url.path().starts_with(&format!("{base_path}/")))
    }) {
        return Err("模型请求地址与已保存的 API 地址不一致".into());
    }
    Ok(url)
}

#[tauri::command]
async fn model_http_request(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    request: ModelHttpRequest,
    events: tauri::ipc::Channel<ModelHttpEvent>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    if !request.method.eq_ignore_ascii_case("POST") {
        return Err("模型对话只允许 POST 请求".into());
    }
    if request.body.as_ref().map_or(0, String::len) > MAX_MODEL_CHAT_BYTES {
        return Err("模型请求体过大".into());
    }
    let config_path = model_configuration_path(&app)?;
    let profiles = tauri::async_runtime::spawn_blocking(move || {
        let _guard = MODEL_CONFIG_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        read_model_profiles(&config_path)
    })
    .await
    .map_err(|error| error.to_string())??;
    let url = validate_model_http_url(&request.url, &profiles)?;
    let mut outgoing = MODEL_STREAM_CLIENT.post(url);
    for (name, value) in request.headers {
        if name.eq_ignore_ascii_case("host") || name.eq_ignore_ascii_case("content-length") {
            continue;
        }
        outgoing = outgoing.header(&name, &value);
    }
    let mut response = outgoing
        .body(request.body.unwrap_or_default())
        .send()
        .await
        .map_err(|error| format!("连接模型服务失败：{}", error.without_url()))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_string()))
        })
        .collect();
    events
        .send(ModelHttpEvent::Headers { status, headers })
        .map_err(|error| error.to_string())?;
    let mut received = 0usize;
    while let Some(chunk) = response.chunk().await.map_err(model_stream_error)? {
        received += chunk.len();
        if received > MAX_MODEL_CHAT_BYTES {
            return Err("模型响应过大".into());
        }
        events
            .send(ModelHttpEvent::Chunk {
                body: chunk.to_vec(),
            })
            .map_err(|error| error.to_string())?;
    }
    events
        .send(ModelHttpEvent::End)
        .map_err(|error| error.to_string())?;
    Ok(())
}

// reqwest reports every mid-stream failure as "error decoding response body"; the cause chain says why.
fn model_stream_error(error: reqwest::Error) -> String {
    let mut detail = String::new();
    let mut cause = std::error::Error::source(&error);
    while let Some(inner) = cause {
        detail.push_str(&format!("：{inner}"));
        cause = inner.source();
    }
    if error.is_timeout() {
        format!("模型响应超时，超过 120 秒没有收到新内容，请重试{detail}")
    } else {
        format!("模型响应中途断开，请检查网络后重试{detail}")
    }
}

#[cfg(test)]
#[allow(clippy::items_after_test_module)]
mod tests {
    use super::{
        acrylic_alpha, append_client_log_path, apply_source_changes_path, model_list_url,
        model_stream_error, parse_model_list, prune_source_workspaces, read_client_log_path,
        read_file_bytes, read_image_file_bytes, read_model_configuration_path, read_source_changes_path,
        read_source_files, safe_source_path, strip_verbatim_prefix_str,
        test_model_connection_inner, valid_share_filename, validate_model_configuration,
        validate_model_http_url, windows_material_kind, write_model_configuration_path,
        write_source_files, ModelConfiguration, MAX_ARCHIVE_BYTES, MAX_IMAGE_FILE_BYTES,
        SOURCE_MANIFEST, SOURCE_MARKER,
    };
    use std::fs;
    use std::thread;
    use std::time::Duration;

    fn test_model_configuration(protocol: &str) -> ModelConfiguration {
        ModelConfiguration {
            provider: "test".into(),
            protocol: protocol.into(),
            api_url: "https://example.com/v1/".into(),
            model: "model-a".into(),
            api_key: "secret".into(),
            kind: String::new(),
            thinking_override: Vec::new(),
        }
    }

    #[test]
    fn model_configuration_round_trips_as_private_json() {
        let root =
            std::env::temp_dir().join(format!("keyskin-model-config-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let path = root.join("model-config.json");
        let configuration = test_model_configuration("openai-chat");
        write_model_configuration_path(&path, &configuration).expect("write model config");
        assert_eq!(
            super::read_model_profiles(&path).unwrap(),
            vec![configuration.clone()]
        );
        let mut second = configuration.clone();
        second.model = "model-b".into();
        second.thinking_override = vec!["low".into(), "max".into()];
        let profiles = vec![configuration.clone(), second];
        super::save_model_profiles_path(&path, profiles.clone()).unwrap();
        assert_eq!(super::read_model_profiles(&path).unwrap(), profiles);
        assert_eq!(
            read_model_configuration_path(&path).expect("read model config"),
            Some(configuration)
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        super::save_model_profiles_path(&path, Vec::new()).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(root).expect("cleanup model config");
    }

    #[test]
    fn deepseek_thinking_levels_follow_the_selected_model() {
        let bytes = br#"{"data":[{"id":"deepseek-flash","effort":{"supported_levels":["low","high","max","future"]}},{"id":"other","effort":{"supported_levels":["medium"]}},{"id":"no-metadata"}]}"#;
        assert_eq!(
            super::parse_deepseek_thinking_levels("deepseek-flash", bytes)
                .unwrap()
                .unwrap(),
            vec!["off", "low", "high", "max"]
        );
        assert_eq!(
            super::parse_deepseek_thinking_levels("no-metadata", bytes).unwrap(),
            None
        );
        assert_eq!(
            super::parse_deepseek_thinking_levels("missing", bytes).unwrap(),
            None
        );
    }

    #[test]
    fn model_list_url_normalizes_base_and_protects_google_key() {
        let openai = test_model_configuration("openai-chat");
        assert_eq!(
            model_list_url(&openai).unwrap().as_str(),
            "https://example.com/v1/models"
        );
        let google = test_model_configuration("google");
        assert_eq!(
            model_list_url(&google).unwrap().as_str(),
            "https://example.com/v1/models?key=secret"
        );
    }

    #[test]
    fn model_list_parser_supports_openai_anthropic_and_google_shapes() {
        let data = br#"{"data":[{"id":"z-model"},{"id":"a-model"},{"id":"a-model"}]}"#;
        assert_eq!(
            parse_model_list("openai-chat", data).unwrap(),
            vec!["a-model", "z-model"]
        );
        assert_eq!(
            parse_model_list("anthropic", data).unwrap(),
            vec!["a-model", "z-model"]
        );
        let google = br#"{"models":[{"name":"models/gemini-pro"}]}"#;
        assert_eq!(
            parse_model_list("google", google).unwrap(),
            vec!["gemini-pro"]
        );
    }

    fn model_connection_exchange(
        provider: &str,
        base_path: &str,
        status: &str,
        body: &str,
        model: &str,
    ) -> (Result<super::ModelConnectionResult, String>, String) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accept");
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("read timeout");
            let mut reader = BufReader::new(&mut socket);
            let mut request = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).expect("read headers") > 0);
                request.push_str(&line);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().expect("content length");
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).expect("read body");
            request.push_str(&String::from_utf8(body).expect("UTF-8 body"));
            socket
                .write_all(response.as_bytes())
                .expect("write response");
            request
        });
        let mut configuration = test_model_configuration("openai-chat");
        configuration.provider = provider.into();
        configuration.api_url = format!("http://{address}{base_path}/");
        configuration.model = model.into();
        configuration.api_key = " secret ".into();
        let result = tauri::async_runtime::block_on(test_model_connection_inner(configuration));
        (result, server.join().expect("server"))
    }

    #[test]
    fn zhipu_connection_tests_probe_selected_model_without_listing_models() {
        for (provider, base_path) in [
            ("zhipu-ai", "/api/paas/v4"),
            ("zhipu-coding-plan", "/api/coding/paas/v4"),
            ("zhipu-coding-plan-team", "/api/coding/paas/v4"),
        ] {
            let (result, request) = model_connection_exchange(
                provider,
                base_path,
                "200 OK",
                r#"{"choices":[{"message":{"role":"assistant","content":"OK"}}]}"#,
                "chosen-model",
            );
            let result = result.expect("connection success");
            assert_eq!(result.message, "连接成功，模型 chosen-model 可用");
            assert!(request.starts_with(&format!("POST {base_path}/chat/completions HTTP/1.1\r\n")));
            let headers = request
                .split("\r\n\r\n")
                .next()
                .unwrap()
                .to_ascii_lowercase();
            assert!(headers
                .lines()
                .any(|line| line == "authorization: bearer secret"));
            assert!(headers
                .lines()
                .any(|line| line == "content-type: application/json"));
            let body: serde_json::Value =
                serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
            assert_eq!(body["model"], "chosen-model");
            assert_eq!(body["messages"][0]["role"], "user");
            assert_eq!(body["stream"], false);
            assert_eq!(body["thinking"]["type"], "disabled");
            assert_eq!(body["max_tokens"], 16);
        }
    }

    #[test]
    fn zhipu_connection_keeps_thinking_enabled_for_glm_5_3() {
        let (result, request) = model_connection_exchange(
            "zhipu-coding-plan",
            "/api/coding/paas/v4",
            "200 OK",
            r#"{"choices":[{"message":{"role":"assistant","content":"OK"}}]}"#,
            "GLM-5.3-Flash",
        );
        result.expect("connection success");
        let body: serde_json::Value =
            serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["model"], "GLM-5.3-Flash");
        assert_eq!(body["thinking"]["type"], "enabled");
        assert_eq!(body["reasoning_effort"], "low");
    }

    #[test]
    fn zhipu_connection_reports_http_and_invalid_response_errors() {
        for (status, body, expected) in [
            (
                "401 Unauthorized",
                r#"{"error":{"message":"invalid key"}}"#,
                "HTTP 401",
            ),
            ("404 Not Found", "unsupported endpoint", "HTTP 404"),
            ("429 Too Many Requests", "quota exceeded", "quota exceeded"),
            ("200 OK", "not JSON", "不是有效 JSON"),
            ("200 OK", r#"{"choices":[]}"#, "未返回有效的聊天响应"),
            (
                "200 OK",
                r#"{"error":{"message":"unavailable model"}}"#,
                "未返回有效的聊天响应",
            ),
        ] {
            let (result, _) = model_connection_exchange(
                "zhipu-coding-plan",
                "/api/coding/paas/v4",
                status,
                body,
                "glm-4.7",
            );
            let error = result.err().expect("must fail");
            assert!(error.contains(expected), "{error}");
        }
    }

    #[test]
    fn zhipu_connection_rejects_missing_key_or_model_before_sending() {
        for (key, model, expected) in [("", "glm-4.7", "密钥"), ("secret", " ", "选择一个模型")]
        {
            let mut configuration = test_model_configuration("openai-chat");
            configuration.provider = "zhipu-ai".into();
            configuration.api_key = key.into();
            configuration.model = model.into();
            let result = tauri::async_runtime::block_on(test_model_connection_inner(configuration));
            assert!(result.err().expect("must fail").contains(expected));
        }
    }

    #[test]
    fn other_providers_keep_model_list_connection_tests() {
        let (result, request) = model_connection_exchange(
            "openai",
            "/v1",
            "200 OK",
            r#"{"data":[{"id":"model-a"},{"id":"model-b"}]}"#,
            "model-a",
        );
        assert_eq!(result.expect("list success").model_count, 2);
        assert!(request.starts_with("GET /v1/models HTTP/1.1\r\n"));
    }

    #[test]
    fn window_material_distinguishes_windows_10_acrylic_from_windows_11_glass() {
        assert_eq!(windows_material_kind(21_999), "acrylic");
        assert_eq!(windows_material_kind(22_000), "glass");
        assert_eq!(acrylic_alpha(0), 0);
        assert_eq!(acrylic_alpha(100), 255);
    }

    #[test]
    fn file_commands_report_success_and_missing_file_errors() {
        let path = std::env::temp_dir().join(format!(
            "keyskin-file-command-{}-{}.bdi",
            std::process::id(),
            1
        ));
        let path_text = path.to_string_lossy().into_owned();
        let data = vec![1, 2, 3, 4];

        fs::write(&path, &data).expect("write should succeed");
        assert_eq!(
            read_file_bytes(&path_text).expect("read should succeed"),
            data
        );
        fs::remove_file(&path).expect("cleanup should succeed");
        assert!(read_file_bytes(&path_text).is_err());

        // Directories are not regular files and must be rejected.
        assert!(read_file_bytes(&std::env::temp_dir().to_string_lossy()).is_err());

        let oversized = std::env::temp_dir().join(format!(
            "keyskin-oversized-{}-{}.bdi",
            std::process::id(),
            1
        ));
        fs::File::create(&oversized)
            .expect("create sparse test file")
            .set_len(MAX_ARCHIVE_BYTES + 1)
            .expect("size sparse test file");
        assert!(read_file_bytes(&oversized.to_string_lossy()).is_err());
        fs::remove_file(oversized).expect("cleanup sparse test file");
    }

    #[test]
    fn read_image_file_validates_extension_header_scope_and_size() {
        let root = std::env::temp_dir().join(format!("keyskin-image-read-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let protected = root.join("config");
        fs::create_dir_all(&protected).expect("create test dirs");
        let canonical_protected = fs::canonicalize(&protected).expect("canonicalize protected");

        let png = root.join("ok.png");
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR".to_vec();
        fs::write(&png, &png_bytes).expect("write png");
        assert_eq!(
            read_image_file_bytes(
                &png.to_string_lossy(),
                Some(&canonical_protected),
                None,
            )
            .expect("valid png should succeed"),
            png_bytes
        );

        let jpg = root.join("ok.JPEG");
        let jpg_bytes = vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
        fs::write(&jpg, &jpg_bytes).expect("write jpeg");
        assert_eq!(
            read_image_file_bytes(&jpg.to_string_lossy(), Some(&canonical_protected), None)
                .expect("valid jpeg should succeed"),
            jpg_bytes
        );

        let webp = root.join("ok.webp");
        let webp_bytes = b"RIFF\x12\x00\x00\x00WEBPVP8 ".to_vec();
        fs::write(&webp, &webp_bytes).expect("write webp");
        assert_eq!(
            read_image_file_bytes(&webp.to_string_lossy(), Some(&canonical_protected), None)
                .expect("valid webp should succeed"),
            webp_bytes
        );

        // Plain text disguised as .png must be rejected by header check.
        let fake_png = root.join("fake.png");
        fs::write(&fake_png, b"not a real png").expect("write fake png");
        assert!(read_image_file_bytes(&fake_png.to_string_lossy(), None, None).is_err());

        // Non-image extension must be rejected even with PNG magic bytes.
        let wrong_ext = root.join("secret.txt");
        fs::write(&wrong_ext, &png_bytes).expect("write txt");
        assert!(read_image_file_bytes(&wrong_ext.to_string_lossy(), None, None).is_err());

        // Protected app config directory must be rejected.
        let protected_png = protected.join("inside.png");
        fs::write(&protected_png, &png_bytes).expect("write protected png");
        assert!(read_image_file_bytes(
            &protected_png.to_string_lossy(),
            Some(&canonical_protected),
            None,
        )
        .is_err());

        // Relative path and parent-dir traversal must be rejected.
        assert!(read_image_file_bytes("ok.png", None, None).is_err());
        assert!(read_image_file_bytes(
            &root.join("config/../ok.png").to_string_lossy(),
            None,
            None,
        )
        .is_err());

        // Oversized image must be rejected.
        let oversized = root.join("huge.png");
        let file = fs::File::create(&oversized).expect("create oversized png");
        file.set_len(MAX_IMAGE_FILE_BYTES + 1)
            .expect("size oversized png");
        assert!(read_image_file_bytes(&oversized.to_string_lossy(), None, None).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn client_log_rotates_and_keeps_current_and_previous_files() {
        let root = std::env::temp_dir().join(format!("keyskin-client-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        append_client_log_path(&root, "first", 8).expect("append first log");
        append_client_log_path(&root, "second", 8).expect("rotate log");
        append_client_log_path(&root, "third", 8).expect("rotate log again");
        let logs = read_client_log_path(&root).expect("read logs");
        assert_eq!(logs.len(), 2);
        assert_eq!(String::from_utf8_lossy(&logs[0].data), "second\n");
        assert_eq!(String::from_utf8_lossy(&logs[1].data), "third\n");
        fs::remove_dir_all(root).expect("cleanup logs");
    }

    #[test]
    fn share_filename_accepts_skin_files_without_path_components() {
        assert!(valid_share_filename("我的皮肤.bds"));
        assert!(valid_share_filename("sample.BDA"));
        assert!(valid_share_filename("搜狗皮肤.ssf"));
        assert!(!valid_share_filename("../sample.bds"));
        assert!(!valid_share_filename("sample.zip"));
        assert!(!valid_share_filename(""));
    }

    #[test]
    fn skin_deletion_only_accepts_regular_skin_files() {
        let root = std::env::temp_dir().join(format!("keyskin-delete-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("folder.bds")).expect("create fixture directory");
        let skin = root.join("肤色.BDS");
        fs::write(&skin, b"skin").expect("create test skin");
        assert_eq!(
            super::checked_skin_path(&skin).unwrap(),
            Some(fs::canonicalize(&skin).unwrap())
        );
        assert!(super::checked_skin_path(&root.join("folder.bds")).is_err());
        assert!(super::checked_skin_path(&root.join("not-a-skin.txt")).is_err());
        assert!(super::checked_skin_path(std::path::Path::new("relative.bds")).is_err());
        assert_eq!(
            super::checked_skin_path(&root.join("missing.bds")).unwrap(),
            None
        );
        #[cfg(unix)]
        {
            let link = root.join("link.bds");
            std::os::unix::fs::symlink(&skin, &link).unwrap();
            assert!(super::checked_skin_path(&link).is_err());
        }
        fs::remove_dir_all(root).expect("cleanup fixtures");
    }

    #[test]
    fn skin_deletion_removes_only_its_managed_workspace() {
        use super::{
            checked_skin_path, create_workspace_directory, delete_local_skin,
            managed_source_for_deletion, workspace_name, SOURCE_MARKER_CONTENT,
        };

        let root =
            std::env::temp_dir().join(format!("keyskin-delete-workspace-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(&root).unwrap();
        let name = workspace_name("花奏 风和.test.bds");
        assert_eq!(name, "花奏 风和.test");
        let user_folder = create_workspace_directory(&root, &name).unwrap();
        let workspace = create_workspace_directory(&root, &name).unwrap();
        assert_eq!(workspace, root.join(format!("{name} (2)")));
        fs::write(user_folder.join(SOURCE_MARKER), b"not an editor marker").unwrap();
        fs::write(workspace.join(SOURCE_MARKER), SOURCE_MARKER_CONTENT).unwrap();
        let original = root.join("花奏 风和.test.bds");
        fs::write(&original, b"skin").unwrap();
        #[cfg(unix)]
        {
            let link = root.join("linked-source");
            std::os::unix::fs::symlink(&workspace, &link).unwrap();
            assert!(managed_source_for_deletion(&link).is_err());
        }
        assert_eq!(managed_source_for_deletion(&user_folder).unwrap(), None);
        delete_local_skin(
            checked_skin_path(&original).unwrap(),
            managed_source_for_deletion(&workspace).unwrap(),
        )
        .unwrap();
        assert!(!original.exists());
        assert!(!workspace.exists());
        assert!(user_folder.is_dir());
        assert_eq!(managed_source_for_deletion(&workspace).unwrap(), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn source_workspace_sync_only_removes_editor_managed_files() {
        let root = std::env::temp_dir().join(format!("keyskin-source-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create source root");
        fs::write(root.join("keep.txt"), b"external").expect("write external file");
        write_source_files(
            &root,
            &[super::SourceFile {
                path: "skin/a.txt".into(),
                data: b"a".to_vec(),
            }],
        )
        .expect("write managed file");
        apply_source_changes_path(
            root.to_string_lossy().into_owned(),
            vec![super::SourceChange {
                path: "skin/a.txt".into(),
                data: None,
                directory: false,
            }],
        )
        .expect("delete managed file");
        assert!(root.join("keep.txt").is_file());
        assert!(!root.join("skin/a.txt").exists());
        fs::remove_dir_all(root).expect("cleanup source root");
    }

    #[cfg(unix)]
    #[test]
    fn source_workspace_sync_rejects_symlinked_parent_paths() {
        use std::os::unix::fs::symlink;

        let root = std::env::temp_dir().join(format!("keyskin-source-link-{}", std::process::id()));
        let outside =
            std::env::temp_dir().join(format!("keyskin-source-outside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
        fs::create_dir_all(&root).expect("create source root");
        fs::create_dir_all(&outside).expect("create outside root");
        symlink(&outside, root.join("skin")).expect("create source symlink");

        let result = apply_source_changes_path(
            root.to_string_lossy().into_owned(),
            vec![super::SourceChange {
                path: "skin/a.txt".into(),
                data: Some(b"escaped".to_vec()),
                directory: false,
            }],
        );
        assert!(result.is_err());
        assert!(!outside.join("a.txt").exists());

        fs::remove_dir_all(root).expect("cleanup source root");
        fs::remove_dir_all(outside).expect("cleanup outside root");
    }

    #[test]
    fn source_pruning_respects_limit_and_keeps_current_workspace() {
        let root = std::env::temp_dir().join(format!("keyskin-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create source root");
        for index in 0..4 {
            let directory = root.join(format!("workspace-{index}"));
            fs::create_dir_all(&directory).expect("create workspace");
            fs::write(directory.join(SOURCE_MARKER), b"managed").expect("mark workspace");
            thread::sleep(Duration::from_millis(5));
        }
        let unmanaged = root.join("user-folder");
        fs::create_dir_all(&unmanaged).expect("create unmanaged folder");
        let skin = root.join("皮肤.bds");
        fs::write(&skin, b"skin package").expect("create skin package");
        let current = root.join("workspace-0");
        prune_source_workspaces(&root, &current, 0).expect("skip pruning at zero");
        assert!(root.join("workspace-1").is_dir());
        prune_source_workspaces(&root, &current, 2).expect("prune workspaces");
        let marked = fs::read_dir(&root)
            .expect("read source root")
            .filter_map(Result::ok)
            .filter(|entry| entry.path().join(SOURCE_MARKER).is_file())
            .count();
        assert_eq!(marked, 2);
        assert!(current.is_dir());
        assert!(root.join("workspace-3").is_dir());
        assert!(unmanaged.is_dir());
        assert!(skin.is_file());
        fs::remove_dir_all(root).expect("cleanup source root");
    }

    #[test]
    fn source_transfer_round_trips_binary_files_as_base64() {
        let files = vec![
            super::SourceFile {
                path: "1080/图片.png".into(),
                data: (0..=255).collect(),
            },
            super::SourceFile {
                path: "empty.ini".into(),
                data: Vec::new(),
            },
        ];
        let encoded = super::encode_source_files(files.clone());
        assert!(serde_json::to_value(&encoded).unwrap()[0]["data"].is_string());
        assert_eq!(super::decode_source_files(&encoded).unwrap(), files);
    }

    #[test]
    fn source_reader_accepts_empty_change_snapshots_and_limits_paths() {
        let root =
            std::env::temp_dir().join(format!("keyskin-empty-source-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create source root");
        assert!(read_source_files(&root)
            .expect("read empty snapshot")
            .is_empty());
        assert!(safe_source_path("skin/port/layout.ini"));
        assert!(!safe_source_path("../outside"));
        assert!(!safe_source_path("/absolute"));
        assert!(!safe_source_path(SOURCE_MARKER));
        assert!(!safe_source_path(SOURCE_MANIFEST));
        assert!(!safe_source_path(".KEYSKIN-SOURCE"));
        assert!(!safe_source_path("nested/.keyskin-files.json"));
        fs::remove_dir_all(root).expect("cleanup source root");
    }

    #[test]
    fn model_urls_reject_userinfo_queries_fragments_and_encoded_traversal() {
        for bad_url in [
            "https://user:pass@example.com/v1",
            "https://user@example.com/v1",
            "https://example.com/v1?extra=1",
            "https://example.com/v1#frag",
            "file:///etc/passwd",
        ] {
            let mut config = test_model_configuration("openai-chat");
            config.api_url = bad_url.into();
            assert!(validate_model_configuration(&config).is_err(), "{bad_url}");
            assert!(model_list_url(&config).is_err(), "{bad_url}");
        }

        let profiles = vec![test_model_configuration("openai-chat")];
        assert!(
            validate_model_http_url("https://example.com/v1/chat/completions", &profiles).is_ok()
        );
        for bad_target in [
            "https://user:pass@example.com/v1/chat/completions",
            "https://example.com/v1/%2e%2e/admin",
            "https://example.com/v1/%2E%2E/admin",
            "https://example.com/v1/a%2Fb",
            "https://example.com/v1/a%5cb",
            "https://example.com/v1/../admin",
            "https://evil.com/v1/chat/completions",
            "https://example.com:8443/v1/chat/completions",
        ] {
            assert!(
                validate_model_http_url(bad_target, &profiles).is_err(),
                "{bad_target}"
            );
        }
    }

    #[test]
    fn external_url_validation_accepts_http_and_rejects_other_schemes() {
        assert_eq!(
            super::validate_external_url("https://keyskin.work/docs/").unwrap(),
            "https://keyskin.work/docs/"
        );
        assert_eq!(
            super::validate_external_url("http://example.com/guide").unwrap(),
            "http://example.com/guide"
        );
        for bad in [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hi",
            "mailto:test@example.com",
            "-a Calculator",
            "https://",
        ] {
            assert!(super::validate_external_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn source_changes_reject_marker_and_manifest_writes() {
        let root =
            std::env::temp_dir().join(format!("keyskin-source-reserved-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for forbidden in [SOURCE_MARKER, SOURCE_MANIFEST] {
            assert!(apply_source_changes_path(
                root.to_string_lossy().into_owned(),
                vec![super::SourceChange {
                    path: forbidden.into(),
                    data: Some(b"spoof".to_vec()),
                    directory: false,
                }]
            )
            .is_err());
            assert!(write_source_files(
                &root,
                &[super::SourceFile {
                    path: forbidden.into(),
                    data: b"spoof".to_vec(),
                }]
            )
            .is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn path_normalization_handles_verbatim_prefix_and_macos_tmp_alias() {
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\C:\Users\demo\skin.bds"),
            r"C:\Users\demo\skin.bds"
        );
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\UNC\server\share\skin.bds"),
            r"\\?\UNC\server\share\skin.bds"
        );
        #[cfg(target_os = "macos")]
        {
            let root = std::path::PathBuf::from(format!(
                "/tmp/keyskin-macos-alias-{}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            fs::write(root.join(SOURCE_MARKER), super::SOURCE_MARKER_CONTENT).unwrap();
            let resolved = super::managed_source_for_deletion(&root).unwrap();
            assert_eq!(resolved, Some(fs::canonicalize(&root).unwrap()));
            // Symlinked parent under /tmp must still be rejected.
            let alias = std::path::PathBuf::from(format!(
                "/tmp/keyskin-macos-symlink-parent-{}",
                std::process::id()
            ));
            let _ = fs::remove_file(&alias);
            std::os::unix::fs::symlink(&root, &alias).unwrap();
            assert!(super::managed_source_for_deletion(&alias).is_err());
            let _ = fs::remove_file(&alias);
            fs::remove_dir_all(&root).unwrap();
        }
    }

    #[test]
    fn model_stream_error_explains_truncated_body() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("accept");
            let _ = socket.read(&mut [0; 1024]);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial")
                .expect("write");
        });
        let message = tauri::async_runtime::block_on(async {
            let mut response = reqwest::get(format!("http://{address}"))
                .await
                .expect("headers");
            loop {
                match response.chunk().await {
                    Ok(Some(_)) => continue,
                    Ok(None) => panic!("truncated body should fail"),
                    Err(error) => break model_stream_error(error),
                }
            }
        });
        server.join().expect("server");
        assert!(message.starts_with("模型响应中途断开"), "{message}");
        assert!(message.contains('：'), "cause chain missing: {message}");
    }

    #[test]
    fn source_reader_expands_workspace_root_events() {
        let root = std::env::temp_dir().join(format!("keyskin-root-event-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create source root");
        fs::write(root.join("Info.txt"), b"Name=changed").expect("write info");
        let changes = read_source_changes_path(
            root.to_string_lossy().into_owned(),
            vec![root.to_string_lossy().into_owned()],
        )
        .expect("read root event");
        assert!(changes
            .iter()
            .any(|change| change.path == "Info.txt" && change.data.is_some()));
        assert!(changes
            .iter()
            .any(|change| change.path.is_empty() && change.directory));
        let deleted = read_source_changes_path(
            root.to_string_lossy().into_owned(),
            vec![root.join("removed.tmp").to_string_lossy().into_owned()],
        )
        .expect("read missing file event");
        assert!(deleted
            .iter()
            .any(|change| change.path == "removed.tmp" && change.data.is_none()));
        let oversized = root.join("huge.bin");
        fs::File::create(&oversized)
            .unwrap()
            .set_len(super::MAX_SOURCE_BYTES as u64 + 1)
            .unwrap();
        assert!(read_source_changes_path(
            root.to_string_lossy().into_owned(),
            vec![oversized.to_string_lossy().into_owned()],
        )
        .is_err());
        fs::remove_dir_all(root).expect("cleanup source root");
    }

    #[test]
    fn find_source_preview_file_matches_demo_priority_and_skips_macos_junk() {
        let root = std::env::temp_dir().join(format!(
            "bdi-source-preview-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("__MACOSX")).unwrap();
        fs::create_dir_all(root.join("light/skin")).unwrap();
        fs::create_dir_all(root.join("skin")).unwrap();
        fs::write(root.join("__MACOSX/demo.png"), b"junk").unwrap();
        fs::write(root.join("._demo.png"), b"junk").unwrap();
        assert!(super::find_source_preview_file(&root).unwrap().is_none());

        fs::write(root.join("light/skin/demo.png"), b"themed").unwrap();
        let (rel, _, _) = super::find_source_preview_file(&root).unwrap().unwrap();
        assert_eq!(rel, "light/skin/demo.png");

        fs::write(root.join("skin/demo.png"), b"shallow").unwrap();
        let (rel, _, _) = super::find_source_preview_file(&root).unwrap().unwrap();
        assert_eq!(rel, "skin/demo.png");

        fs::write(root.join("square_preview.png"), b"sogou").unwrap();
        let (rel, _, _) = super::find_source_preview_file(&root).unwrap().unwrap();
        assert_eq!(rel, "square_preview.png");

        fs::write(root.join("demo.png"), b"root-demo").unwrap();
        let (rel, _, _) = super::find_source_preview_file(&root).unwrap().unwrap();
        assert_eq!(rel, "demo.png");

        fs::write(root.join("preview.png"), b"sxi-preview").unwrap();
        let (rel, _, _) = super::find_source_preview_file(&root).unwrap().unwrap();
        assert_eq!(rel, "preview.png");

        fs::remove_dir_all(root).expect("cleanup preview root");
    }

    #[test]
    fn default_source_root_is_not_blocked_when_app_config_equals_app_data() {
        let shared = std::path::PathBuf::from(
            "/Users/test/Library/Application Support/io.github.rekazer0.keyskin",
        );
        let default_source = shared.join("skin-sources");
        let workspace = default_source.join("my-skin");
        let secret = shared.join("model-config.json");

        assert!(!super::is_protected_app_config_path(
            &default_source,
            Some(&shared),
            Some(&default_source)
        ));
        assert!(!super::is_protected_app_config_path(
            &workspace,
            Some(&shared),
            Some(&default_source)
        ));
        assert!(super::is_protected_app_config_path(
            &shared,
            Some(&shared),
            Some(&default_source)
        ));
        assert!(super::is_protected_app_config_path(
            &secret,
            Some(&shared),
            Some(&default_source)
        ));
    }

    #[test]
    fn persisted_source_roots_preserve_history_and_legacy_single_format() {
        let root =
            std::env::temp_dir().join(format!("keyskin-persisted-roots-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp root");
        let config = root.join("source-directory.json");
        let dir_a = root.join("dir-a");
        let dir_b = root.join("dir-b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();

        // 兼容旧版单字符串格式
        fs::write(
            &config,
            serde_json::to_vec(&Some(dir_a.to_string_lossy().into_owned())).unwrap(),
        )
        .unwrap();
        assert_eq!(
            super::read_persisted_source_root_entries(&config),
            vec![dir_a.to_string_lossy().into_owned()]
        );

        // 切换到新目录时保留旧授权目录
        super::record_persisted_source_root_to_path(&config, &dir_b).unwrap();
        assert_eq!(
            super::read_persisted_source_root_entries(&config),
            vec![
                dir_b.to_string_lossy().into_owned(),
                dir_a.to_string_lossy().into_owned(),
            ]
        );

        // 重复记录去重并置顶
        super::record_persisted_source_root_to_path(&config, &dir_a).unwrap();
        assert_eq!(
            super::read_persisted_source_root_entries(&config),
            vec![
                dir_a.to_string_lossy().into_owned(),
                dir_b.to_string_lossy().into_owned(),
            ]
        );

        fs::remove_dir_all(root).expect("cleanup");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_native_share::init())
        .manage(ClientLog(Mutex::new(())))
        .manage(OpenedFiles(Mutex::new(Vec::new())))
        .manage(McpServerState::default())
        .setup(|app| {
            #[cfg(desktop)]
            {
                let opened: Vec<String> = std::env::args_os()
                    .skip(1)
                    .filter_map(|arg| {
                        let path = PathBuf::from(arg);
                        if path.is_file() && is_supported_open_extension(&path) {
                            let resolved = fs::canonicalize(&path).unwrap_or(path);
                            let _ = app.fs_scope().allow_file(&resolved);
                            Some(
                                strip_verbatim_prefix(&resolved)
                                    .to_string_lossy()
                                    .into_owned(),
                            )
                        } else {
                            None
                        }
                    })
                    .collect();
                if !opened.is_empty() {
                    app.state::<OpenedFiles>()
                        .0
                        .lock()
                        .unwrap_or_else(|error| error.into_inner())
                        .extend(opened);
                }
            }
            #[cfg(target_os = "macos")]
            {
                std::thread::spawn(resource_drag::cleanup_stale_drag_dirs);
            }
            let _ = app;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::DragDrop(drop_event) = event {
                let scope = window.fs_scope();
                match drop_event {
                    tauri::DragDropEvent::Enter { paths, .. } => {
                        for path in paths {
                            if path.is_file() {
                                let _ = scope.allow_file(path);
                            }
                        }
                    }
                    tauri::DragDropEvent::Drop { paths, .. } => {
                        for path in paths {
                            if path.is_dir() {
                                let _ = scope.allow_directory(path, true);
                            } else if path.is_file() {
                                let _ = scope.allow_file(path);
                            }
                        }
                    }
                    _ => {}
                }
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        resource_drag::start_resource_drag,
        move_macos_window,
        read_file,
        read_image_file,
        skin_file_size,
        skin_file_stamp,
        delete_skin_files,
        read_skin_file,
        write_file,
        append_client_log,
        write_binary_file,
        read_client_logs,
        share_file,
        share_skin_adb,
        adb::cancel_adb_share,
        test_adb_connection,
        pair_adb_device,
        take_opened_files,
        open_external_url,
        quit_app,
        window_material_kind,
        set_window_material,
        wait_for_left_mouse_release,
        show_snap_layouts,
        fetch_release_page,
        load_model_configuration,
        save_model_configuration,
        fetch_model_list,
        fetch_model_thinking_levels,
        test_model_connection,
        model_http_request,
        model_oauth_accounts,
        model_oauth_login,
        model_oauth_cancel,
        model_oauth_logout,
        model_oauth_token,
        load_mcp_state,
        save_mcp_settings,
        create_mcp_api_key,
        toggle_mcp_api_key,
        delete_mcp_api_key,
        mcp_respond,
        load_project_index,
        upsert_project_index_entry,
        remove_project_index_entries,
        clear_project_index,
        trim_project_index,
        prepare_source_directory,
        create_source_workspace,
        open_source_workspace,
        open_source_workspace_archive,
        apply_source_changes,
        read_source_changes,
        source_preview_stamp,
        read_source_preview,
        path_is_directory,
        observe_window_insets,
        pick_source_directory,
        pick_skin_file,
        start_source_observer,
        stop_source_observer
    ]);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        read_file,
        read_image_file,
        skin_file_size,
        skin_file_stamp,
        delete_skin_files,
        read_skin_file,
        write_file,
        append_client_log,
        write_binary_file,
        read_client_logs,
        share_file,
        share_skin_adb,
        adb::cancel_adb_share,
        test_adb_connection,
        pair_adb_device,
        take_opened_files,
        open_external_url,
        quit_app,
        window_material_kind,
        set_window_material,
        wait_for_left_mouse_release,
        show_snap_layouts,
        fetch_release_page,
        load_model_configuration,
        save_model_configuration,
        fetch_model_list,
        fetch_model_thinking_levels,
        test_model_connection,
        model_http_request,
        model_oauth_accounts,
        model_oauth_login,
        model_oauth_cancel,
        model_oauth_logout,
        model_oauth_token,
        load_mcp_state,
        save_mcp_settings,
        create_mcp_api_key,
        toggle_mcp_api_key,
        delete_mcp_api_key,
        mcp_respond,
        load_project_index,
        upsert_project_index_entry,
        remove_project_index_entries,
        clear_project_index,
        trim_project_index,
        prepare_source_directory,
        create_source_workspace,
        open_source_workspace,
        open_source_workspace_archive,
        apply_source_changes,
        read_source_changes,
        source_preview_stamp,
        read_source_preview,
        path_is_directory,
        observe_window_insets,
        pick_source_directory,
        pick_skin_file,
        start_source_observer,
        stop_source_observer
    ]);
    builder
        .build(tauri::generate_context!())
        .expect("failed to build BDI editor")
        .run(|app, event| {
            #[cfg(desktop)]
            if let tauri::RunEvent::Exit = &event {
                app.state::<McpServerState>().shutdown();
            }
            #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
            let _ = (&app, &event);
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
            if let tauri::RunEvent::Opened { urls } = event {
                use tauri::Emitter;
                let paths: Vec<String> = urls
                    .into_iter()
                    .filter_map(|url| {
                        #[cfg(target_os = "android")]
                        if url.scheme() == "content" {
                            return Some(url.to_string());
                        }
                        url.to_file_path().ok().map(|path| {
                            if path.is_dir() {
                                let _ = app.fs_scope().allow_directory(&path, true);
                            } else {
                                let _ = app.fs_scope().allow_file(&path);
                            }
                            path.to_string_lossy().into_owned()
                        })
                    })
                    .collect();
                app.state::<OpenedFiles>()
                    .0
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .extend(paths.clone());
                let _ = app.emit("opened", paths);
            }
        });
}
