use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct McpSettings {
    pub enabled: bool,
    pub port: u16,
    pub allow_write: bool,
    pub default_scope: String,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 23579,
            allow_write: true,
            default_scope: "project".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpApiKeyInfo {
    pub id: String,
    pub name: String,
    pub prefix: String,
    pub created_at: u64,
    pub last_used_at: Option<u64>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub running: bool,
    pub endpoint: Option<String>,
    pub port: Option<u16>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpInstanceInfo {
    pub instance_id: String,
    pub app_name: String,
    pub version: String,
    pub mode: String,
    pub pid: u32,
    pub executable_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webview_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpState {
    pub settings: McpSettings,
    pub keys: Vec<McpApiKeyInfo>,
    pub status: McpStatus,
    pub config_path: String,
    pub instance: McpInstanceInfo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_instance: Option<McpInstanceInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedMcpApiKey {
    pub key: McpApiKeyInfo,
    pub secret: String,
    pub state: McpState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all = "camelCase")]
pub enum McpBridgeResponse {
    Ok {
        #[serde(deserialize_with = "expect_flag::<_, true>")]
        ok: bool,
        result: serde_json::Value,
    },
    Err {
        #[serde(deserialize_with = "expect_flag::<_, false>")]
        ok: bool,
        code: i64,
        message: String,
    },
}

fn expect_flag<'de, D: serde::Deserializer<'de>, const EXPECTED: bool>(
    deserializer: D,
) -> Result<bool, D::Error> {
    let value = bool::deserialize(deserializer)?;
    if value != EXPECTED {
        return Err(serde::de::Error::custom("MCP 响应的 ok 值与内容不匹配"));
    }
    Ok(value)
}

#[cfg(desktop)]
pub use desktop::McpServerState;

#[cfg(not(desktop))]
#[derive(Default)]
pub struct McpServerState;

#[tauri::command]
pub fn load_mcp_state(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, McpServerState>,
) -> Result<McpState, String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&app, &state);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.configure(&app, None)
    }
}

#[tauri::command]
pub fn save_mcp_settings(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, McpServerState>,
    settings: McpSettings,
) -> Result<McpState, String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&app, &state, &settings);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.configure(&app, Some(settings))
    }
}

#[tauri::command]
pub fn create_mcp_api_key(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, McpServerState>,
    name: String,
) -> Result<CreatedMcpApiKey, String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&app, &state, &name);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.create(&app, name)
    }
}

#[tauri::command]
pub fn toggle_mcp_api_key(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, McpServerState>,
    id: String,
    enabled: bool,
) -> Result<McpState, String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&app, &state, &id, &enabled);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.change_key(&app, id, Some(enabled))
    }
}

#[tauri::command]
pub fn delete_mcp_api_key(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, McpServerState>,
    id: String,
) -> Result<McpState, String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&app, &state, &id);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.change_key(&app, id, None)
    }
}

#[tauri::command]
pub fn mcp_respond(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, McpServerState>,
    request_id: String,
    response: McpBridgeResponse,
) -> Result<(), String> {
    super::ensure_main_window(&window)?;
    #[cfg(not(desktop))]
    {
        let _ = (&state, &request_id, &response);
        return Err("MCP 服务仅在桌面端可用".into());
    }
    #[cfg(desktop)]
    {
        state.respond(&request_id, response);
        Ok(())
    }
}

#[cfg(desktop)]
mod desktop {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use sha2::{Digest, Sha256};
    use std::collections::{HashMap, HashSet};
    use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
    use std::sync::{Arc, Mutex};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tauri::{Emitter, Manager};

    const MCP_CONFIG_FILE: &str = "mcp-config.json";
    const MCP_ACTIVE_INSTANCE_FILE: &str = "mcp-active-instance.json";
    const MAX_KEYS: usize = 50;
    const MAX_KEY_NAME_CHARS: usize = 64;
    const MAX_HEADER_BYTES: usize = 32 * 1024;
    const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
    const BRIDGE_TIMEOUT: Duration = Duration::from_secs(120);
    const MCP_INSTRUCTIONS: &str = "KeySkin AI Design MCP Server: call get_skin_context first. If no skin is open, use list_project_templates and ask the user to choose a built-in skin or upload their own. Wait for their choice. With write access, use create_project for the chosen template or import_skin for their file. In read-only mode ask them to open it in KeySkin. Call get_skin_skill before editing (pay special attention to syncing TIPn sections for STAT_STYLE keys like space/enter, Android cross-key KEY-number draw order, and updating skin metadata Name/Author/Description in Info.txt, phoneTheme.ini, or skin.json/info for new/redesigned skins without leaving template author credits). After edits, use validate_skin (scope=project), switch_view (light/dark, key layouts, and states such as 34/21), and get_skin_preview to verify real-device parity and visuals, and update_skin_preview after full redesigns.";

    #[derive(Debug, Clone, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct McpApiKeyRecord {
        id: String,
        name: String,
        prefix: String,
        salt: String,
        hash: String,
        created_at: u64,
        last_used_at: Option<u64>,
        enabled: bool,
    }

    impl McpApiKeyRecord {
        fn public_info(&self) -> McpApiKeyInfo {
            McpApiKeyInfo {
                id: self.id.clone(),
                name: self.name.clone(),
                prefix: self.prefix.clone(),
                created_at: self.created_at,
                last_used_at: self.last_used_at,
                enabled: self.enabled,
            }
        }
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct McpStore {
        #[serde(default)]
        settings: McpSettings,
        #[serde(default)]
        keys: Vec<McpApiKeyRecord>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct McpBridgeRequest {
        pub request_id: String,
        pub method: String,
        pub params: serde_json::Value,
        pub allow_write: bool,
        pub default_scope: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub instance: Option<McpInstanceInfo>,
    }

    type BridgeDispatcher = Arc<dyn Fn(McpBridgeRequest) -> McpBridgeResponse + Send + Sync>;
    type Pending = Arc<Mutex<HashMap<String, SyncSender<McpBridgeResponse>>>>;

    struct LiveConfig {
        store: McpStore,
        config_path: Option<PathBuf>,
        sessions: HashSet<String>,
        instance: McpInstanceInfo,
    }

    impl Default for LiveConfig {
        fn default() -> Self {
            Self {
                store: McpStore::default(),
                config_path: None,
                sessions: HashSet::new(),
                instance: default_instance_info(),
            }
        }
    }

    struct RunningServer {
        addr: SocketAddr,
        stop: Arc<AtomicBool>,
        handle: Option<JoinHandle<()>>,
    }

    impl RunningServer {
        fn stop(&mut self) {
            if let Some(handle) = self.handle.take() {
                self.stop.store(true, Ordering::Release);
                handle.thread().unpark();
                let _ = handle.join();
            }
        }
    }

    impl Drop for RunningServer {
        fn drop(&mut self) {
            self.stop();
        }
    }

    #[derive(Default)]
    struct Server {
        running: Option<RunningServer>,
        error: Option<String>,
        active_owner: Option<McpInstanceInfo>,
    }

    impl Server {
        fn status(&self) -> McpStatus {
            let port = self.running.as_ref().map(|server| server.addr.port());
            McpStatus {
                running: port.is_some(),
                endpoint: port.map(|port| format!("http://127.0.0.1:{port}/mcp")),
                port,
                error: self.error.clone(),
            }
        }
    }

    #[derive(Default)]
    pub struct McpServerState {
        live: Arc<Mutex<LiveConfig>>,
        server: Mutex<Server>,
        pending: Pending,
    }

    impl McpServerState {
        pub fn shutdown(&self) {
            let mut live = self.live.lock().unwrap_or_else(|e| e.into_inner());
            let mut server = self.server.lock().unwrap_or_else(|e| e.into_inner());
            self.stop(&mut server, &mut live);
        }

        fn stop(&self, server: &mut Server, live: &mut LiveConfig) {
            server.running = None; // Drop joins the listener before a new bind.
            server.error = None;
            server.active_owner = None;
            live.sessions.clear();
            live.instance.endpoint = None;
            live.instance.port = None;
            if let Some(config_path) = live.config_path.as_deref() {
                if let Some(active_path) = active_instance_path(config_path) {
                    clear_active_instance_if_owned(&active_path, &live.instance.instance_id);
                }
            }
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
        }

        // Serialize the entire disk read/modify/write with token touches. A stale
        // lastUsedAt write must never restore a revoked key or an older policy.
        fn update<T>(
            &self,
            path: &Path,
            dispatcher: Option<BridgeDispatcher>,
            refresh_instance: Option<&dyn Fn(&mut McpInstanceInfo)>,
            edit: impl FnOnce(&mut McpStore) -> Result<(T, bool), String>,
        ) -> Result<(T, McpState), String> {
            let mut live = self.live.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(refresh) = refresh_instance {
                refresh(&mut live.instance);
            }
            let mut store = read_store_path(path)?;
            let (value, changed) = edit(&mut store)?;
            validate_settings(&store.settings)?;
            if changed {
                crate::write_model_store_path(path, &store)?;
            }
            live.config_path = Some(path.to_owned());
            live.store = store;
            let active_path = active_instance_path(path);
            let mut server = self.server.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(dispatcher) = dispatcher {
                let port = live.store.settings.port;
                let enabled = live.store.settings.enabled;
                if !enabled || server.running.as_ref().map(|s| s.addr.port()) != Some(port) {
                    self.stop(&mut server, &mut live);
                    if enabled {
                        match start_http_server(port, Arc::clone(&self.live), dispatcher) {
                            Ok(running) => {
                                let bound_port = running.addr.port();
                                live.instance.port = Some(bound_port);
                                live.instance.endpoint =
                                    Some(format!("http://127.0.0.1:{bound_port}/mcp"));
                                if let Some(active_path) = active_path.as_deref() {
                                    write_active_instance(active_path, &live.instance);
                                }
                                server.active_owner = Some(live.instance.clone());
                                server.running = Some(running);
                            }
                            Err((kind, message)) => {
                                if kind == ErrorKind::AddrInUse {
                                    if let Some(owner) = active_path
                                        .as_deref()
                                        .and_then(read_active_instance)
                                        .filter(|owner| {
                                            owner.port == Some(port)
                                                && owner.instance_id != live.instance.instance_id
                                        })
                                    {
                                        server.error = Some(format!(
                                            "端口 {port} 已被另一键设实例占用：{}",
                                            format_instance_summary(&owner)
                                        ));
                                        server.active_owner = Some(owner);
                                    } else {
                                        server.error = Some(message);
                                    }
                                } else {
                                    server.error = Some(message);
                                }
                            }
                        }
                    }
                } else if let Some(running) = server.running.as_ref() {
                    let bound_port = running.addr.port();
                    live.instance.port = Some(bound_port);
                    live.instance.endpoint = Some(format!("http://127.0.0.1:{bound_port}/mcp"));
                    if let Some(active_path) = active_path.as_deref() {
                        write_active_instance(active_path, &live.instance);
                    }
                    server.active_owner = Some(live.instance.clone());
                }
            }
            let snapshot = McpState {
                settings: live.store.settings.clone(),
                keys: live
                    .store
                    .keys
                    .iter()
                    .map(McpApiKeyRecord::public_info)
                    .collect(),
                status: server.status(),
                config_path: path.to_string_lossy().into_owned(),
                instance: live.instance.clone(),
                active_instance: server.active_owner.clone(),
            };
            Ok((value, snapshot))
        }

        pub(super) fn configure(
            &self,
            app: &tauri::AppHandle,
            settings: Option<McpSettings>,
        ) -> Result<McpState, String> {
            let dispatcher = tauri_bridge_dispatcher(app.clone(), Arc::clone(&self.pending));
            let refresh = |instance: &mut McpInstanceInfo| refresh_instance_from_app(instance, app);
            self.update(
                &config_path(app)?,
                Some(dispatcher),
                Some(&refresh),
                |store| {
                    let changed = settings.is_some();
                    if let Some(settings) = settings {
                        store.settings = settings;
                    }
                    Ok(((), changed))
                },
            )
            .map(|(_, state)| state)
        }

        pub(super) fn create(
            &self,
            app: &tauri::AppHandle,
            name: String,
        ) -> Result<CreatedMcpApiKey, String> {
            let refresh = |instance: &mut McpInstanceInfo| refresh_instance_from_app(instance, app);
            let ((key, secret), state) =
                self.update(&config_path(app)?, None, Some(&refresh), |store| {
                    store.create_key(&name).map(|pair| (pair, true))
                })?;
            Ok(CreatedMcpApiKey { key, secret, state })
        }

        pub(super) fn change_key(
            &self,
            app: &tauri::AppHandle,
            id: String,
            enabled: Option<bool>,
        ) -> Result<McpState, String> {
            let refresh = |instance: &mut McpInstanceInfo| refresh_instance_from_app(instance, app);
            self.update(&config_path(app)?, None, Some(&refresh), |store| {
                store.change_key(&id, enabled)?;
                Ok(((), true))
            })
            .map(|(_, state)| state)
        }

        pub(super) fn respond(&self, request_id: &str, response: McpBridgeResponse) {
            let sender = self
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(request_id);
            if let Some(tx) = sender {
                let _ = tx.send(response);
            }
        }
    }

    impl McpStore {
        fn create_key(&mut self, name: &str) -> Result<(McpApiKeyInfo, String), String> {
            let name = validate_key_name(name)?;
            if self.keys.len() >= MAX_KEYS {
                return Err(format!("最多只能创建 {MAX_KEYS} 个访问密钥"));
            }
            let (record, secret) = generate_api_key_record(name)?;
            let info = record.public_info();
            self.keys.insert(0, record);
            Ok((info, secret))
        }

        fn change_key(&mut self, id: &str, enabled: Option<bool>) -> Result<(), String> {
            let index = self
                .keys
                .iter()
                .position(|item| item.id == id)
                .ok_or_else(|| "找不到指定的访问密钥".to_string())?;
            if let Some(enabled) = enabled {
                self.keys[index].enabled = enabled;
            } else {
                self.keys.remove(index);
            }
            Ok(())
        }
    }

    fn now_epoch_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
        let mut bytes = [0u8; N];
        getrandom::getrandom(&mut bytes).map_err(|e| format!("生成随机数失败：{e}"))?;
        Ok(bytes)
    }

    fn hex_encode(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        out
    }

    fn hash_secret(salt: &str, secret: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(salt.as_bytes());
        hasher.update(b":");
        hasher.update(secret.as_bytes());
        hex_encode(&hasher.finalize())
    }

    fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
        if left.len() != right.len() {
            return false;
        }
        let mut diff = 0u8;
        for (&a, &b) in left.iter().zip(right.iter()) {
            diff |= a ^ b;
        }
        diff == 0
    }

    fn validate_settings(settings: &McpSettings) -> Result<(), String> {
        if settings.port < 1024 {
            return Err("MCP 监听端口必须在 1024 到 65535 之间".into());
        }
        if settings.default_scope != "panel" && settings.default_scope != "project" {
            return Err("默认操作范围必须是 panel 或 project".into());
        }
        Ok(())
    }

    fn validate_key_name(name: &str) -> Result<String, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("密钥名称不能为空".into());
        }
        if trimmed.chars().count() > MAX_KEY_NAME_CHARS {
            return Err(format!("密钥名称不能超过 {MAX_KEY_NAME_CHARS} 个字符"));
        }
        Ok(trimmed.to_string())
    }

    fn generate_api_key_record(name: String) -> Result<(McpApiKeyRecord, String), String> {
        let id = hex_encode(&random_bytes::<12>()?);
        let token_bytes = random_bytes::<32>()?;
        let secret = format!("ks_mcp_{}", URL_SAFE_NO_PAD.encode(token_bytes));
        let prefix: String = secret.chars().take(15).collect();
        let salt = hex_encode(&random_bytes::<16>()?);
        let hash = hash_secret(&salt, &secret);
        let record = McpApiKeyRecord {
            id,
            name,
            prefix,
            salt,
            hash,
            created_at: now_epoch_ms(),
            last_used_at: None,
            enabled: true,
        };
        Ok((record, secret))
    }

    fn verify_and_touch_token(
        live: &Arc<Mutex<LiveConfig>>,
        token: &str,
    ) -> Option<(bool, String)> {
        let mut guard = live.lock().unwrap_or_else(|e| e.into_inner());
        let mut matched_index = None;
        for (idx, record) in guard.store.keys.iter().enumerate() {
            if !record.enabled {
                continue;
            }
            let candidate = hash_secret(&record.salt, token);
            if constant_time_eq(candidate.as_bytes(), record.hash.as_bytes()) {
                matched_index = Some(idx);
                break;
            }
        }
        let idx = matched_index?;
        guard.store.keys[idx].last_used_at = Some(now_epoch_ms());
        if let Some(path) = &guard.config_path {
            let _ = crate::write_model_store_path(path, &guard.store);
        }
        Some((
            guard.store.settings.allow_write,
            guard.store.settings.default_scope.clone(),
        ))
    }

    fn macos_app_bundle_path(executable: &Path) -> Option<String> {
        let macos_dir = executable.parent()?;
        if macos_dir.file_name().and_then(|v| v.to_str()) != Some("MacOS") {
            return None;
        }
        let contents_dir = macos_dir.parent()?;
        if contents_dir.file_name().and_then(|v| v.to_str()) != Some("Contents") {
            return None;
        }
        let bundle = contents_dir.parent()?;
        if bundle.extension().and_then(|v| v.to_str()) == Some("app") {
            Some(bundle.to_string_lossy().into_owned())
        } else {
            None
        }
    }

    fn url_origin(url: &tauri::Url) -> Option<String> {
        let host = url.host_str()?;
        match url.port() {
            Some(port) => Some(format!("{}://{host}:{port}", url.scheme())),
            None => Some(format!("{}://{host}", url.scheme())),
        }
    }

    fn format_instance_label(app_name: &str, version: &str, mode: &str, pid: u32) -> String {
        let mode_label = if mode == "dev" {
            "开发版"
        } else {
            "正式版"
        };
        format!("{app_name} v{version}（{mode_label} · PID {pid}）")
    }

    fn format_instance_summary(info: &McpInstanceInfo) -> String {
        let mut parts = vec![info.label.clone()];
        if let Some(endpoint) = info.endpoint.as_deref().filter(|s| !s.is_empty()) {
            parts.push(endpoint.to_string());
        }
        if let Some(origin) = info.webview_origin.as_deref().filter(|s| !s.is_empty()) {
            parts.push(origin.to_string());
        }
        let location = info
            .bundle_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(info.executable_path.as_str());
        if !location.is_empty() {
            parts.push(location.to_string());
        }
        parts.join(" · ")
    }

    fn default_instance_info() -> McpInstanceInfo {
        let pid = std::process::id();
        let suffix = random_bytes::<6>()
            .map(|b| hex_encode(&b))
            .unwrap_or_else(|_| now_epoch_ms().to_string());
        let app_name = "键设 KeySkin".to_string();
        let version = env!("CARGO_PKG_VERSION").to_string();
        let mode = if cfg!(debug_assertions) {
            "dev"
        } else {
            "release"
        }
        .to_string();
        let executable_path = std::env::current_exe()
            .ok()
            .map(|path| {
                crate::strip_verbatim_prefix(&path)
                    .to_string_lossy()
                    .into_owned()
            })
            .unwrap_or_default();
        let bundle_path = macos_app_bundle_path(Path::new(&executable_path));
        let label = format_instance_label(&app_name, &version, &mode, pid);
        McpInstanceInfo {
            instance_id: format!("ks-{pid}-{suffix}"),
            app_name,
            version,
            mode,
            pid,
            executable_path,
            bundle_path,
            webview_origin: None,
            window_title: None,
            endpoint: None,
            port: None,
            label,
        }
    }

    fn refresh_instance_from_app(instance: &mut McpInstanceInfo, app: &tauri::AppHandle) {
        if let Some(name) = app
            .config()
            .product_name
            .as_deref()
            .filter(|name| !name.trim().is_empty())
        {
            instance.app_name = name.to_string();
        }
        instance.version = app.package_info().version.to_string();
        if let Some(window) = app.get_webview_window("main") {
            if let Ok(url) = window.url() {
                instance.webview_origin = url_origin(&url);
            }
            if let Ok(title) = window.title() {
                let trimmed = title.trim();
                if !trimmed.is_empty() {
                    instance.window_title = Some(trimmed.to_string());
                }
            }
        }
        instance.label = format_instance_label(
            &instance.app_name,
            &instance.version,
            &instance.mode,
            instance.pid,
        );
    }

    fn active_instance_path(config_path: &Path) -> Option<PathBuf> {
        Some(config_path.parent()?.join(MCP_ACTIVE_INSTANCE_FILE))
    }

    fn read_active_instance(path: &Path) -> Option<McpInstanceInfo> {
        let bytes = std::fs::read(path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    fn write_active_instance(path: &Path, instance: &McpInstanceInfo) {
        let _ = crate::write_model_store_path(path, instance);
    }

    fn clear_active_instance_if_owned(path: &Path, instance_id: &str) {
        if read_active_instance(path).is_some_and(|record| record.instance_id == instance_id) {
            let _ = std::fs::remove_file(path);
        }
    }

    fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
        Ok(app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?
            .join(MCP_CONFIG_FILE))
    }

    fn read_store_path(path: &Path) -> Result<McpStore, String> {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(McpStore::default()),
            Err(error) => return Err(error.to_string()),
        };
        let store: McpStore =
            serde_json::from_slice(&bytes).map_err(|error| format!("MCP 配置文件无效：{error}"))?;
        Ok(store)
    }

    fn tauri_bridge_dispatcher(app: tauri::AppHandle, pending: Pending) -> BridgeDispatcher {
        Arc::new(move |request| {
            dispatch_and_wait(&pending, &request.request_id, BRIDGE_TIMEOUT, || {
                app.emit_to("main", "mcp-request", &request)
                    .map_err(|error| format!("无法将 MCP 请求发送到主窗口：{error}"))
            })
        })
    }

    fn dispatch_and_wait(
        pending: &Pending,
        request_id: &str,
        timeout: Duration,
        emit: impl FnOnce() -> Result<(), String>,
    ) -> McpBridgeResponse {
        let (tx, rx) = mpsc::sync_channel(1);
        pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(request_id.to_owned(), tx);
        let response = emit().and_then(|()| {
            rx.recv_timeout(timeout).map_err(|error| match error {
                RecvTimeoutError::Timeout => "等待键设窗口处理 MCP 请求超时".to_string(),
                RecvTimeoutError::Disconnected => "MCP 请求通道已关闭".to_string(),
            })
        });
        pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id);
        response.unwrap_or_else(|message| McpBridgeResponse::Err {
            ok: false,
            code: -32603,
            message,
        })
    }

    #[derive(Debug)]
    struct HttpRequest {
        method: String,
        path: String,
        headers: HashMap<String, String>,
        body: Vec<u8>,
    }

    type HttpResult<T> = Result<T, (u16, String)>;

    fn read_line(reader: &mut impl BufRead, budget: &mut usize) -> HttpResult<String> {
        let mut line = Vec::new();
        let n = reader
            .take(*budget as u64 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| (400, format!("读取 HTTP 请求失败：{e}")))?;
        if n > *budget {
            return Err((431, "请求头过大".into()));
        }
        *budget -= n;
        if !line.ends_with(b"\r\n") {
            return Err((400, "HTTP 请求行不完整".into()));
        }
        line.truncate(n - 2);
        if line.iter().any(|&b| b.is_ascii_control() && b != b'\t') {
            return Err((400, "HTTP 请求含无效控制字符".into()));
        }
        String::from_utf8(line).map_err(|_| (400, "请求头编码无效".into()))
    }

    fn read_body_bytes(
        reader: &mut impl BufRead,
        body: &mut Vec<u8>,
        size: usize,
    ) -> HttpResult<()> {
        if size > MAX_BODY_BYTES - body.len() {
            return Err((413, "请求体过大".into()));
        }
        let offset = body.len();
        body.resize(offset + size, 0);
        reader
            .read_exact(&mut body[offset..])
            .map_err(|_| (400, "请求体长度不足".into()))
    }

    fn decode_chunked_body(reader: &mut impl BufRead) -> HttpResult<Vec<u8>> {
        let mut body = Vec::new();
        loop {
            let mut budget = MAX_HEADER_BYTES;
            let line = read_line(reader, &mut budget)?;
            let hex = line.split(';').next().unwrap_or("").trim();
            if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err((400, "无效的分块长度".into()));
            }
            let size =
                usize::from_str_radix(hex, 16).map_err(|_| (400, "无效的分块长度".to_string()))?;
            if size == 0 {
                // Consume the complete trailer section, including its final CRLF.
                while !read_line(reader, &mut budget)?.is_empty() {}
                return Ok(body);
            }
            read_body_bytes(reader, &mut body, size)?;
            let mut end = [0; 2];
            if reader.read_exact(&mut end).is_err() || end != *b"\r\n" {
                return Err((400, "分块结尾缺少 CRLF".into()));
            }
        }
    }

    fn read_http_request(stream: &mut TcpStream) -> HttpResult<HttpRequest> {
        let mut reader = BufReader::new(stream);
        let mut budget = MAX_HEADER_BYTES;
        let request_line = read_line(&mut reader, &mut budget)?;
        let mut parts = request_line.split_ascii_whitespace();
        let (Some(method), Some(target), Some("HTTP/1.1"), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err((400, "HTTP 请求行无效".into()));
        };
        let mut headers = HashMap::new();
        loop {
            let line = read_line(&mut reader, &mut budget)?;
            if line.is_empty() {
                break;
            }
            let (name, value) = line
                .split_once(':')
                .ok_or((400, "请求头无效".to_string()))?;
            if name.is_empty() || name.bytes().any(|b| b.is_ascii_whitespace()) {
                return Err((400, "请求头名称无效".into()));
            }
            let name = name.to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "origin" | "content-length" | "transfer-encoding" | "authorization" | "x-api-key"
            ) && headers.contains_key(&name)
            {
                return Err((400, "请求头重复".into()));
            }
            headers.insert(name, value.trim().to_owned());
        }

        let length = headers.get("content-length");
        let body = if let Some(encoding) = headers.get("transfer-encoding") {
            if length.is_some() || !encoding.eq_ignore_ascii_case("chunked") {
                return Err((400, "Transfer-Encoding 无效".into()));
            }
            decode_chunked_body(&mut reader)?
        } else {
            let mut body = Vec::new();
            if let Some(value) = length {
                if !value.bytes().all(|b| b.is_ascii_digit()) {
                    return Err((400, "Content-Length 无效".into()));
                }
                let len = value
                    .parse()
                    .map_err(|_| (400, "Content-Length 无效".to_string()))?;
                read_body_bytes(&mut reader, &mut body, len)?;
            }
            body
        };
        Ok(HttpRequest {
            method: method.to_owned(),
            path: target.split('?').next().unwrap_or(target).to_owned(),
            headers,
            body,
        })
    }

    fn is_allowed_origin(origin: &str) -> bool {
        if origin == "null" {
            return true;
        }
        let lowercase = origin.to_ascii_lowercase();
        let Some(host_port) = lowercase.strip_prefix("http://") else {
            return false;
        };
        let host = match host_port.split_once(':') {
            Some((host, port))
                if port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok() =>
            {
                host
            }
            Some(_) => return false,
            None => host_port,
        };
        matches!(host, "localhost" | "127.0.0.1")
    }

    fn extract_auth_token(headers: &HashMap<String, String>) -> Option<&str> {
        if let Some(auth) = headers.get("authorization") {
            let mut parts = auth.splitn(2, ' ');
            let scheme = parts.next().unwrap_or("");
            let value = parts.next().unwrap_or("").trim();
            if scheme.eq_ignore_ascii_case("bearer") && !value.is_empty() {
                return Some(value);
            }
        }
        headers
            .get("x-api-key")
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
    }

    fn write_http_response(
        stream: &mut TcpStream,
        status: &str,
        extra_headers: &[(&str, &str)],
        body: &[u8],
    ) {
        let mut head = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        for (name, value) in extra_headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        let _ = stream.write_all(head.as_bytes());
        if !body.is_empty() {
            let _ = stream.write_all(body);
        }
        let _ = stream.flush();
    }

    fn write_json_response(
        stream: &mut TcpStream,
        status: &str,
        extra_headers: &[(&str, &str)],
        payload: &serde_json::Value,
    ) {
        let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
        let mut headers = Vec::with_capacity(extra_headers.len() + 1);
        headers.push(("Content-Type", "application/json; charset=utf-8"));
        headers.extend_from_slice(extra_headers);
        write_http_response(stream, status, &headers, &body);
    }

    fn jsonrpc_error(id: serde_json::Value, code: i64, message: &str) -> serde_json::Value {
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": code,
                "message": message
            }
        })
    }

    fn negotiate_protocol_version(requested: Option<&str>) -> &'static str {
        match requested {
            Some("2024-11-05") => "2024-11-05",
            Some("2025-06-18") => "2025-06-18",
            _ => "2025-03-26",
        }
    }

    fn handle_connection(
        mut stream: TcpStream,
        live: Arc<Mutex<LiveConfig>>,
        dispatcher: BridgeDispatcher,
        stopped: &AtomicBool,
    ) {
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

        let request = match read_http_request(&mut stream) {
            Ok(req) => req,
            Err((code, message)) => {
                let status = match code {
                    413 => "413 Payload Too Large",
                    431 => "431 Request Header Fields Too Large",
                    _ => "400 Bad Request",
                };
                write_json_response(
                    &mut stream,
                    status,
                    &[],
                    &jsonrpc_error(serde_json::Value::Null, -32700, &message),
                );
                return;
            }
        };

        if stopped.load(Ordering::Acquire) {
            return;
        }
        let mut base_headers = Vec::new();
        if let Some(origin) = request.headers.get("origin") {
            if !is_allowed_origin(origin) {
                write_json_response(
                    &mut stream,
                    "403 Forbidden",
                    &[],
                    &jsonrpc_error(serde_json::Value::Null, -32003, "Origin not allowed"),
                );
                return;
            }
            base_headers.push(("Access-Control-Allow-Origin", origin.as_str()));
            base_headers.push(("Access-Control-Expose-Headers", "Mcp-Session-Id"));
        }

        if request.path != "/mcp" {
            write_json_response(
                &mut stream,
                "404 Not Found",
                &base_headers,
                &jsonrpc_error(
                    serde_json::Value::Null,
                    -32004,
                    "Endpoint not found; use /mcp",
                ),
            );
            return;
        }

        if request.method == "OPTIONS" {
            base_headers.push(("Allow", "POST, DELETE, OPTIONS"));
            base_headers.push(("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS"));
            base_headers.push((
                "Access-Control-Allow-Headers",
                "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, X-API-Key",
            ));
            write_http_response(&mut stream, "204 No Content", &base_headers, &[]);
            return;
        }

        let policy = extract_auth_token(&request.headers)
            .and_then(|token| verify_and_touch_token(&live, token));
        let Some((allow_write, default_scope)) = policy else {
            base_headers.push(("WWW-Authenticate", "Bearer realm=\"KeySkin MCP\""));
            write_json_response(
                &mut stream,
                "401 Unauthorized",
                &base_headers,
                &jsonrpc_error(
                    serde_json::Value::Null,
                    -32001,
                    "Missing, invalid or disabled API key",
                ),
            );
            return;
        };

        if request.method == "GET" {
            base_headers.push(("Allow", "POST, DELETE"));
            write_http_response(&mut stream, "405 Method Not Allowed", &base_headers, &[]);
            return;
        }

        if request.method == "DELETE" {
            if let Some(session_id) = request.headers.get("mcp-session-id") {
                live.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .sessions
                    .remove(session_id);
            }
            write_http_response(&mut stream, "200 OK", &base_headers, &[]);
            return;
        }

        if request.method != "POST" {
            base_headers.push(("Allow", "POST, DELETE, OPTIONS"));
            write_http_response(&mut stream, "405 Method Not Allowed", &base_headers, &[]);
            return;
        }

        let parsed: serde_json::Value = match serde_json::from_slice(&request.body) {
            Ok(value) => value,
            Err(_) => {
                write_json_response(
                    &mut stream,
                    "400 Bad Request",
                    &base_headers,
                    &jsonrpc_error(serde_json::Value::Null, -32700, "Parse error: invalid JSON"),
                );
                return;
            }
        };

        let Some(obj) = parsed.as_object() else {
            write_json_response(
                &mut stream,
                "400 Bad Request",
                &base_headers,
                &jsonrpc_error(serde_json::Value::Null, -32600, "Invalid Request"),
            );
            return;
        };

        let id = obj.get("id").cloned();
        let Some(method) = obj.get("method").and_then(|m| m.as_str()) else {
            write_json_response(
                &mut stream,
                "400 Bad Request",
                &base_headers,
                &jsonrpc_error(
                    id.unwrap_or(serde_json::Value::Null),
                    -32600,
                    "Invalid Request: missing method",
                ),
            );
            return;
        };
        let params = obj
            .get("params")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));

        // JSON-RPC Notification (no id) -> 202 Accepted
        let Some(req_id) = id else {
            write_http_response(&mut stream, "202 Accepted", &base_headers, &[]);
            return;
        };

        match method {
            "initialize" => {
                let requested_version = params.get("protocolVersion").and_then(|v| v.as_str());
                let protocol_version = negotiate_protocol_version(requested_version);
                let session_id = random_bytes::<16>()
                    .map(|b| hex_encode(&b))
                    .unwrap_or_else(|_| format!("session-{}", now_epoch_ms()));
                let instance = {
                    let mut guard = live.lock().unwrap_or_else(|e| e.into_inner());
                    guard.sessions.insert(session_id.clone());
                    guard.instance.clone()
                };
                let instructions = format!(
                    "Connected KeySkin instance: {}. {MCP_INSTRUCTIONS}",
                    format_instance_summary(&instance)
                );
                let mut headers = base_headers;
                headers.push(("Mcp-Session-Id", &session_id));
                let payload = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": protocol_version,
                        "capabilities": {
                            "tools": { "listChanged": false },
                            "resources": { "listChanged": false },
                            "prompts": { "listChanged": false }
                        },
                        "serverInfo": {
                            "name": "keyskin-ai-design",
                            "title": instance.label,
                            "version": instance.version
                        },
                        "instructions": instructions,
                        "_meta": {
                            "instance": instance
                        }
                    }
                });
                write_json_response(&mut stream, "200 OK", &headers, &payload);
            }
            "ping" => {
                let payload = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {}
                });
                write_json_response(&mut stream, "200 OK", &base_headers, &payload);
            }
            "tools/list" | "tools/call" | "resources/list" | "resources/read" | "prompts/list"
            | "prompts/get" => {
                let bridge_id = random_bytes::<12>()
                    .map(|b| hex_encode(&b))
                    .unwrap_or_else(|_| format!("req-{}", now_epoch_ms()));
                let instance = live
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .instance
                    .clone();
                let bridge_req = McpBridgeRequest {
                    request_id: bridge_id,
                    method: method.to_string(),
                    params,
                    allow_write,
                    default_scope,
                    instance: Some(instance),
                };
                if stopped.load(Ordering::Acquire) {
                    return;
                }
                let payload = match dispatcher(bridge_req) {
                    McpBridgeResponse::Ok { ok: true, result } => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": result
                    }),
                    McpBridgeResponse::Ok { ok: false, .. } => {
                        jsonrpc_error(req_id, -32603, "Unexpected bridge response")
                    }
                    McpBridgeResponse::Err { code, message, .. } => {
                        jsonrpc_error(req_id, code, &message)
                    }
                };
                write_json_response(&mut stream, "200 OK", &base_headers, &payload);
            }
            _ => {
                write_json_response(
                    &mut stream,
                    "200 OK",
                    &base_headers,
                    &jsonrpc_error(req_id, -32601, &format!("Method not found: {method}")),
                );
            }
        }
    }

    fn start_http_server(
        port: u16,
        live: Arc<Mutex<LiveConfig>>,
        dispatcher: BridgeDispatcher,
    ) -> Result<RunningServer, (ErrorKind, String)> {
        let listener = TcpListener::bind(("127.0.0.1", port))
            .map_err(|error| (error.kind(), format!("端口 {port} 监听失败：{error}")))?;
        let addr = listener
            .local_addr()
            .map_err(|e| (e.kind(), e.to_string()))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| (e.kind(), e.to_string()))?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let handle = thread::Builder::new()
            .name("mcp-listener".into())
            .spawn(move || {
                // One owner in the listener, plus one per active connection.
                let connections = Arc::new(());
                while !stop_flag.load(Ordering::Acquire) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            if Arc::strong_count(&connections) > 32 {
                                continue;
                            }
                            let slot = Arc::clone(&connections);
                            let live = Arc::clone(&live);
                            let dispatcher = Arc::clone(&dispatcher);
                            let stopped = Arc::clone(&stop_flag);
                            let _ = thread::Builder::new().name("mcp-request".into()).spawn(
                                move || {
                                    let _slot = slot;
                                    handle_connection(stream, live, dispatcher, &stopped);
                                },
                            );
                        }
                        Err(err) if err.kind() == ErrorKind::WouldBlock => {
                            thread::park_timeout(Duration::from_millis(25));
                        }
                        Err(_) => thread::park_timeout(Duration::from_millis(50)),
                    }
                }
            })
            .map_err(|e| (e.kind(), format!("无法启动 MCP 监听线程：{e}")))?;
        Ok(RunningServer {
            addr,
            stop,
            handle: Some(handle),
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use serde_json::{json, Value};

        fn send_raw_http(addr: SocketAddr, request: &str) -> String {
            let mut stream = TcpStream::connect(addr).expect("connect to test MCP server");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("set timeout");
            stream.write_all(request.as_bytes()).expect("write request");
            stream.shutdown(std::net::Shutdown::Write).unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).expect("read response");
            response
        }

        fn split_http_response(raw: &str) -> (String, String) {
            let (head, body) = raw.split_once("\r\n\r\n").expect("valid HTTP response");
            (head.to_string(), body.to_string())
        }

        #[test]
        fn api_key_generation_hashes_secret_and_verifies_constant_time() {
            let (record, secret) = generate_api_key_record("Cursor".into()).expect("generate key");
            assert!(secret.starts_with("ks_mcp_"));
            assert_eq!(record.prefix.len(), 15);
            assert!(secret.starts_with(&record.prefix));
            assert_eq!(URL_SAFE_NO_PAD.decode(&secret[7..]).unwrap().len(), 32);
            assert_eq!(record.salt.len(), 32);
            assert_eq!(
                record.hash,
                format!("{:x}", Sha256::digest(format!("{}:{secret}", record.salt)))
            );
            assert!(constant_time_eq(b"same", b"same"));
            assert!(!constant_time_eq(b"same", b"Same"));
            assert!(!constant_time_eq(b"same", b"samE"));
            assert!(!constant_time_eq(b"same", b"sam"));
            assert_ne!(record.hash, secret);
            assert!(!record.hash.contains(&secret));

            let live = Arc::new(Mutex::new(LiveConfig {
                store: McpStore {
                    settings: McpSettings::default(),
                    keys: vec![record.clone()],
                },
                config_path: None,
                sessions: HashSet::new(),
                instance: default_instance_info(),
            }));

            assert!(verify_and_touch_token(&live, &secret).is_some());
            assert!(verify_and_touch_token(&live, "ks_mcp_wrong").is_none());
            assert!(live.lock().unwrap().store.keys[0].last_used_at.is_some());

            live.lock().unwrap().store.keys[0].enabled = false;
            assert!(verify_and_touch_token(&live, &secret).is_none());
        }

        #[test]
        fn settings_and_key_name_validation_reject_invalid_values() {
            assert!(validate_settings(&McpSettings::default()).is_ok());
            assert!(validate_settings(&McpSettings {
                port: 80,
                ..Default::default()
            })
            .is_err());
            assert!(validate_settings(&McpSettings {
                default_scope: "invalid".into(),
                ..Default::default()
            })
            .is_err());
            assert!(validate_key_name("   ").is_err());
            assert!(validate_key_name(&"a".repeat(65)).is_err());
            assert_eq!(validate_key_name("  Claude  ").unwrap(), "Claude");
        }

        fn temp_config() -> PathBuf {
            let dir = std::env::temp_dir().join(format!(
                "keyskin-mcp-{}",
                hex_encode(&random_bytes::<12>().unwrap())
            ));
            std::fs::create_dir_all(&dir).unwrap();
            dir.join(MCP_CONFIG_FILE)
        }

        fn post(addr: SocketAddr, secret: &str, body: &str) -> (String, Value) {
            let raw = send_raw_http(addr, &format!(
                "POST /mcp HTTP/1.1\r\nHost: localhost\r\nx-aPI-kEy: {secret}\r\ncOnTeNt-LeNgTh: {}\r\n\r\n{body}", body.len()
            ));
            let (head, body) = split_http_response(&raw);
            (head, serde_json::from_str(&body).unwrap())
        }

        #[test]
        fn store_round_trip_hides_secrets_and_persists_revocations() {
            let path = temp_config();
            let state = McpServerState::default();
            let defaults = read_store_path(&path).unwrap();
            assert_eq!(
                serde_json::to_value(&defaults.settings).unwrap(),
                json!({
                    "enabled":false, "port":23579, "allowWrite":true, "defaultScope":"project"
                })
            );
            let ((info, secret), snapshot) = state
                .update(&path, None, None, |store| {
                    store.settings.default_scope = "panel".into();
                    store.settings.allow_write = false;
                    Ok((store.create_key("  设计  ")?, true))
                })
                .unwrap();
            assert_eq!(info.name, "设计");
            assert_eq!(snapshot.keys, vec![info.clone()]);
            assert_eq!(snapshot.config_path, path.to_string_lossy());
            let public = serde_json::to_value(snapshot).unwrap();
            assert!(public["keys"][0].get("salt").is_none());
            assert!(public["keys"][0].get("hash").is_none());
            assert!(public["keys"][0]["lastUsedAt"].is_null());
            assert!(public["keys"][0]["createdAt"].is_u64());
            let file = std::fs::read_to_string(&path).unwrap();
            assert!(!file.contains(&secret));
            let saved = read_store_path(&path).unwrap();
            assert_eq!(saved.keys[0].public_info(), info);
            assert_eq!(saved.settings.default_scope, "panel");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
            assert_eq!(
                verify_and_touch_token(&state.live, &secret),
                Some((false, "panel".into()))
            );
            assert!(read_store_path(&path).unwrap().keys[0]
                .last_used_at
                .is_some());

            let invalid = state.update(&path, None, None, |store| {
                store.settings.port = 1023;
                Ok(((), true))
            });
            assert!(invalid.is_err());
            assert_eq!(read_store_path(&path).unwrap().settings.port, 23579);
            for enabled in [Some(false), Some(true), None] {
                state
                    .update(&path, None, None, |store| {
                        store.change_key(&info.id, enabled)?;
                        Ok(((), true))
                    })
                    .unwrap();
                assert_eq!(
                    verify_and_touch_token(&state.live, &secret).is_some(),
                    enabled == Some(true)
                );
                assert_eq!(
                    read_store_path(&path)
                        .unwrap()
                        .keys
                        .first()
                        .map(|k| k.enabled),
                    enabled
                );
            }
            std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }

        #[test]
        fn store_enforces_key_and_settings_limits() {
            let mut store = McpStore::default();
            for i in 0..MAX_KEYS {
                store.create_key(&format!("client {i}")).unwrap();
            }
            assert!(store.create_key("another").is_err());
            assert!(store.change_key("unknown", None).is_err());
            assert_eq!(store.keys.len(), 50);
            assert!(validate_key_name(&"键".repeat(64)).is_ok());
            assert!(validate_key_name(&"键".repeat(65)).is_err());
            for port in [0, 1023, 1024, 65535] {
                assert_eq!(
                    validate_settings(&McpSettings {
                        port,
                        ..Default::default()
                    })
                    .is_ok(),
                    port >= 1024
                );
            }
            assert!(serde_json::from_value::<McpSettings>(json!({"port":65536})).is_err());
            assert_eq!(
                serde_json::from_value::<McpSettings>(json!({})).unwrap(),
                McpSettings::default()
            );
        }

        #[test]
        fn bridge_cleans_up_after_response_timeout_emit_failure_and_shutdown() {
            let state = McpServerState::default();
            let reply = dispatch_and_wait(&state.pending, "reply", Duration::ZERO, || {
                state.respond(
                    "reply",
                    McpBridgeResponse::Ok {
                        ok: true,
                        result: json!(42),
                    },
                );
                Ok(())
            });
            assert!(matches!(reply, McpBridgeResponse::Ok { result, .. } if result == 42));
            assert!(state.pending.lock().unwrap().is_empty());
            for id in ["timeout", "emit", "shutdown"] {
                let error = dispatch_and_wait(&state.pending, id, Duration::ZERO, || {
                    match id {
                        "emit" => return Err("emit failed".into()),
                        "shutdown" => state.shutdown(),
                        _ => {}
                    }
                    Ok(())
                });
                assert!(matches!(
                    error,
                    McpBridgeResponse::Err {
                        ok: false,
                        code: -32603,
                        ..
                    }
                ));
                assert!(state.pending.lock().unwrap().is_empty());
            }
        }

        #[test]
        fn bridge_response_matches_typescript_union() {
            for value in [
                json!({"ok":true,"result":null}),
                json!({"ok":false,"code":-32602,"message":"invalid"}),
            ] {
                let response = serde_json::from_value::<McpBridgeResponse>(value.clone()).unwrap();
                assert_eq!(serde_json::to_value(response).unwrap(), value);
            }
            for value in [
                json!({"ok":false,"result":{}}),
                json!({"ok":true,"message":"invalid","code":42}),
                json!({"ok":true}),
                json!({"ok":false,"message":"missing code"}),
            ] {
                assert!(serde_json::from_value::<McpBridgeResponse>(value).is_err());
            }
        }

        #[test]
        fn bind_error_is_reported_and_load_retries_then_restarts_and_stops() {
            let path = temp_config();
            let state = McpServerState::default();
            let taken = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let addr = taken.local_addr().unwrap();
            let configure = |settings: Option<McpSettings>| {
                let dispatcher: BridgeDispatcher =
                    Arc::new(|_| panic!("unexpected bridge request"));
                state
                    .update(&path, Some(dispatcher), None, |store| {
                        let changed = settings.is_some();
                        if let Some(settings) = settings {
                            store.settings = settings;
                        }
                        Ok(((), changed))
                    })
                    .unwrap()
                    .1
                    .status
            };
            let mut settings = McpSettings {
                enabled: true,
                port: addr.port(),
                ..Default::default()
            };
            let failed = configure(Some(settings.clone()));
            assert!(!failed.running && failed.error.is_some() && failed.port.is_none());
            drop(taken);
            let running = configure(None);
            assert!(running.running && running.error.is_none());
            assert_eq!(running.endpoint, Some(format!("http://{addr}/mcp")));
            assert_eq!(configure(None), running);
            let next = TcpListener::bind(("127.0.0.1", 0))
                .unwrap()
                .local_addr()
                .unwrap();
            settings.port = next.port();
            assert_eq!(configure(Some(settings.clone())).port, Some(next.port()));
            let _old_port = TcpListener::bind(addr).unwrap();
            settings.enabled = false;
            assert_eq!(configure(Some(settings)), McpStatus::default());
            let _new_port = TcpListener::bind(next).unwrap();
            std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }

        #[test]
        fn active_instance_reports_port_owner_across_instances_and_cleans_up() {
            assert_eq!(
                macos_app_bundle_path(Path::new(
                    "/Applications/键设 KeySkin.app/Contents/MacOS/键设 KeySkin"
                )),
                Some("/Applications/键设 KeySkin.app".into())
            );
            assert_eq!(
                macos_app_bundle_path(Path::new(
                    "/Users/dev/bdi-edit/src-tauri/target/debug/keyskin"
                )),
                None
            );

            let path = temp_config();
            let port = TcpListener::bind(("127.0.0.1", 0))
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            let primary = McpServerState::default();
            let secondary = McpServerState::default();
            let dispatcher: BridgeDispatcher = Arc::new(|_| panic!("unexpected bridge request"));
            let primary_refresh = |info: &mut McpInstanceInfo| {
                info.mode = "release".into();
                info.bundle_path = Some("/Applications/键设 KeySkin.app".into());
                info.webview_origin = Some("tauri://localhost".into());
                info.label =
                    format_instance_label(&info.app_name, &info.version, &info.mode, info.pid);
            };
            let secondary_refresh = |info: &mut McpInstanceInfo| {
                info.mode = "dev".into();
                info.webview_origin = Some("http://localhost:1420".into());
                info.label =
                    format_instance_label(&info.app_name, &info.version, &info.mode, info.pid);
            };

            let (_, primary_state) = primary
                .update(
                    &path,
                    Some(Arc::clone(&dispatcher)),
                    Some(&primary_refresh),
                    |store| {
                        store.settings.enabled = true;
                        store.settings.port = port;
                        Ok(((), true))
                    },
                )
                .unwrap();
            assert!(primary_state.status.running);
            assert_eq!(
                primary_state.active_instance.as_ref(),
                Some(&primary_state.instance)
            );
            assert_eq!(
                primary_state.instance.endpoint.as_deref(),
                Some(format!("http://127.0.0.1:{port}/mcp").as_str())
            );

            let (_, secondary_state) = secondary
                .update(
                    &path,
                    Some(Arc::clone(&dispatcher)),
                    Some(&secondary_refresh),
                    |_| Ok(((), false)),
                )
                .unwrap();
            assert!(!secondary_state.status.running);
            assert_eq!(
                secondary_state
                    .active_instance
                    .as_ref()
                    .map(|item| item.instance_id.as_str()),
                Some(primary_state.instance.instance_id.as_str())
            );
            let error = secondary_state.status.error.as_deref().unwrap_or("");
            assert!(error.contains("已被另一键设实例占用"), "{error}");
            assert!(error.contains("/Applications/键设 KeySkin.app"), "{error}");

            primary.shutdown();
            let active_file = active_instance_path(&path).unwrap();
            assert!(!active_file.exists());

            let (_, recovered) = secondary
                .update(&path, Some(dispatcher), Some(&secondary_refresh), |_| {
                    Ok(((), false))
                })
                .unwrap();
            assert!(recovered.status.running);
            assert_eq!(
                recovered
                    .active_instance
                    .as_ref()
                    .map(|item| item.instance_id.as_str()),
                Some(secondary_state.instance.instance_id.as_str())
            );
            secondary.shutdown();
            std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        }

        #[test]
        fn origin_and_http_framing_limits() {
            for origin in ["http://localhost", "http://127.0.0.1:23579", "null"] {
                assert!(is_allowed_origin(origin));
            }
            for origin in [
                "https://localhost",
                "http://127.1",
                "http://localhost:65536",
                "http://localhost/path",
                "http://remote@localhost",
                "http://localhost.evil",
                "http://localhost?x",
            ] {
                assert!(!is_allowed_origin(origin));
            }
            let live = Arc::new(Mutex::new(LiveConfig::default()));
            let server =
                start_http_server(0, live, Arc::new(|_| panic!("unexpected dispatch"))).unwrap();
            let addr = server.addr;
            let preflight = send_raw_http(
                addr,
                "OPTIONS /mcp HTTP/1.1\r\nOrigin: http://localhost:8080\r\n\r\n",
            );
            assert!(preflight.starts_with("HTTP/1.1 204 No Content"));
            assert!(preflight.contains("Allow: POST, DELETE, OPTIONS\r\n"));
            assert!(preflight.contains("Access-Control-Allow-Origin: http://localhost:8080\r\n"));
            for (framing, code) in [
                ("Content-Length: 16777217\r\n\r\n", 413),
                ("Content-Length: 4\r\n\r\n{}", 400),
                ("Transfer-Encoding: chunked\r\n\r\n1000001\r\n", 413),
                ("Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n", 400),
                (
                    "Transfer-Encoding: chunked\r\nContent-Length: 0\r\n\r\n",
                    400,
                ),
                ("Content-Length: 0\r\nContent-Length: 0\r\n\r\n", 400),
            ] {
                let raw = send_raw_http(addr, &format!("POST /mcp HTTP/1.1\r\n{framing}"));
                assert!(raw.starts_with(&format!("HTTP/1.1 {code} ")), "{raw}");
            }
            let prefix = "POST /mcp HTTP/1.1\r\nX-Pad: ";
            let pad = "a".repeat(MAX_HEADER_BYTES - prefix.len() - 4);
            assert!(
                send_raw_http(addr, &format!("{prefix}{pad}\r\n\r\n")).starts_with("HTTP/1.1 401 ")
            );
            assert!(send_raw_http(addr, &format!("{prefix}{pad}a\r\n\r\n"))
                .starts_with("HTTP/1.1 431 "));
        }

        fn test_server() -> (RunningServer, Arc<Mutex<LiveConfig>>, String) {
            let mut config = LiveConfig::default();
            config.store.settings.enabled = true;
            let (_, secret) = config.store.create_key("Test Client").unwrap();
            let live = Arc::new(Mutex::new(config));
            let dispatcher: BridgeDispatcher = Arc::new(|req| {
                let result = match req.method.as_str() {
                    "tools/list" => json!({"tools":[{"name":"get_skin_context"}]}),
                    "tools/call" => {
                        json!({"content":[{"type":"text", "text":format!("called:{}", req.params["name"].as_str().unwrap())}]})
                    }
                    "prompts/get" => {
                        return McpBridgeResponse::Err {
                            ok: false,
                            code: -32602,
                            message: "unknown prompt".into(),
                        }
                    }
                    _ => serde_json::to_value(req).unwrap(),
                };
                McpBridgeResponse::Ok { ok: true, result }
            });
            let server = start_http_server(0, Arc::clone(&live), dispatcher).unwrap();
            (server, live, secret)
        }

        #[test]
        fn http_auth_origin_revocation_and_shutdown() {
            let (mut server, live, secret) = test_server();
            let addr = server.addr;
            assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
            for method in ["POST", "GET", "DELETE"] {
                let raw = send_raw_http(
                    addr,
                    &format!("{method} /mcp HTTP/1.1\r\nHost: localhost\r\n\r\n"),
                );
                let (head, body) = split_http_response(&raw);
                assert!(head.starts_with("HTTP/1.1 401 Unauthorized"));
                assert!(head.contains("WWW-Authenticate: Bearer realm=\"KeySkin MCP\""));
                assert_eq!(
                    serde_json::from_str::<Value>(&body).unwrap()["jsonrpc"],
                    "2.0"
                );
            }
            let get = send_raw_http(
                addr,
                &format!("GET /mcp HTTP/1.1\r\nAuthorization: Bearer {secret}\r\n\r\n"),
            );
            assert!(get.starts_with("HTTP/1.1 405 Method Not Allowed"));
            assert!(get.contains("Allow: POST, DELETE\r\n"));
            let bad_origin = send_raw_http(addr, &format!(
                "POST /mcp HTTP/1.1\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {secret}\r\nContent-Length: 2\r\n\r\n{{}}"
            ));
            assert!(bad_origin.starts_with("HTTP/1.1 403 Forbidden"));
            let not_found = send_raw_http(addr, "POST /other HTTP/1.1\r\nHost: localhost\r\n\r\n");
            assert!(not_found.starts_with("HTTP/1.1 404 Not Found"));
            assert!(post(addr, "wrong", "{}").0.starts_with("HTTP/1.1 401 "));
            live.lock().unwrap().store.keys[0].enabled = false;
            assert!(post(addr, &secret, "{}").0.starts_with("HTTP/1.1 401 "));
            live.lock().unwrap().store.keys.clear();
            assert!(post(addr, &secret, "{}").0.starts_with("HTTP/1.1 401 "));
            server.stop();
            let _rebound = TcpListener::bind(addr).expect("port must be released after stop");
        }

        #[test]
        fn http_initialize_ping_notifications_and_session_deletion() {
            let (server, live, secret) = test_server();
            let addr = server.addr;
            for version in ["2024-11-05", "2025-03-26", "2025-06-18", "other"] {
                let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":version}});
                let (head, body) = post(addr, &secret, &init.to_string());
                assert!(head.starts_with("HTTP/1.1 200 OK"));
                let session = head
                    .lines()
                    .find_map(|line| line.strip_prefix("Mcp-Session-Id: "))
                    .unwrap();
                assert!(live.lock().unwrap().sessions.contains(session));
                let result = &body["result"];
                assert_eq!(
                    result["protocolVersion"],
                    if version == "other" {
                        "2025-03-26"
                    } else {
                        version
                    }
                );
                assert_eq!(
                    result["serverInfo"],
                    json!({
                        "name": "keyskin-ai-design",
                        "title": live.lock().unwrap().instance.label,
                        "version": env!("CARGO_PKG_VERSION")
                    })
                );
                assert!(result["instructions"]
                    .as_str()
                    .unwrap()
                    .contains(&live.lock().unwrap().instance.label));
                assert_eq!(
                    result["_meta"]["instance"]["instanceId"],
                    live.lock().unwrap().instance.instance_id
                );
                for kind in ["tools", "resources", "prompts"] {
                    assert_eq!(result["capabilities"][kind], json!({"listChanged":false}));
                }
                let raw = send_raw_http(addr, &format!("DELETE /mcp HTTP/1.1\r\nMcp-Session-Id: {session}\r\nX-API-Key: {secret}\r\n\r\n"));
                assert!(raw.starts_with("HTTP/1.1 200 OK"));
                assert!(!live.lock().unwrap().sessions.contains(session));
            }
            let ping = r#"{"jsonrpc":"2.0","id":"1","method":"ping"}"#;
            assert_eq!(
                post(addr, &secret, ping).1,
                json!({"jsonrpc":"2.0","id":"1","result":{}})
            );
            for method in ["notifications/initialized", "notifications/cancelled"] {
                let body = json!({"jsonrpc":"2.0","method":method}).to_string();
                let raw = send_raw_http(addr, &format!(
                    "POST /mcp HTTP/1.1\r\nAuthorization: Bearer {secret}\r\nContent-Length: {}\r\n\r\n{body}", body.len()
                ));
                let (head, response) = split_http_response(&raw);
                assert!(head.starts_with("HTTP/1.1 202 Accepted"));
                assert!(response.is_empty());
            }
        }

        #[test]
        fn http_bridge_receives_current_policy_and_handles_chunked_data_and_errors() {
            let (server, live, secret) = test_server();
            let addr = server.addr;
            let rpc = |method: &str| {
                post(
                    addr,
                    &secret,
                    &json!({"jsonrpc":"2.0","id":7,"method":method}).to_string(),
                )
                .1
            };
            assert_eq!(
                rpc("tools/list")["result"]["tools"][0]["name"],
                "get_skin_context"
            );
            let call = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_skin_context","arguments":{}}}"#;
            let (a, b) = call.split_at(17);
            let raw = send_raw_http(addr, &format!(
                "POST /mcp HTTP/1.1\r\nAuthorization: Bearer {secret}\r\nTransfer-Encoding: Chunked\r\n\r\n{:x};ext=1\r\n{a}\r\n{:x}\r\n{b}\r\n0\r\nX-Trailer: yes\r\n\r\n", a.len(), b.len()
            ));
            let body: Value = serde_json::from_str(&split_http_response(&raw).1).unwrap();
            assert_eq!(
                body["result"]["content"][0]["text"],
                "called:get_skin_context"
            );
            assert_eq!(rpc("resources/list")["result"]["defaultScope"], "project");
            {
                let mut config = live.lock().unwrap();
                config.store.settings.allow_write = false;
                config.store.settings.default_scope = "panel".into();
            }
            for method in ["resources/list", "resources/read", "prompts/list"] {
                let result = &rpc(method)["result"];
                assert_eq!(result["method"], method);
                assert_eq!(result["allowWrite"], false);
                assert_eq!(result["defaultScope"], "panel");
                assert!(result["requestId"].is_string());
                assert_eq!(
                    result["instance"]["instanceId"],
                    live.lock().unwrap().instance.instance_id
                );
            }
            assert_eq!(
                rpc("prompts/get")["error"],
                json!({"code":-32602,"message":"unknown prompt"})
            );
            assert_eq!(rpc("unknown")["error"]["code"], -32601);
            let (head, error) = post(addr, &secret, "{");
            assert!(head.starts_with("HTTP/1.1 400 Bad Request"));
            assert_eq!(error["error"]["code"], -32700);
            let large = json!({"jsonrpc":"2.0","id":9,"method":"ping","params":{"data":"键".repeat(12000)}});
            assert_eq!(
                post(addr, &secret, &large.to_string()).1["result"],
                json!({})
            );
        }
    }
}
