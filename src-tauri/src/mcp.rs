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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpState {
    pub settings: McpSettings,
    pub keys: Vec<McpApiKeyInfo>,
    pub status: McpStatus,
    pub config_path: String,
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
    const MAX_KEYS: usize = 50;
    const MAX_KEY_NAME_CHARS: usize = 64;
    const MAX_HEADER_BYTES: usize = 32 * 1024;
    const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
    const BRIDGE_TIMEOUT: Duration = Duration::from_secs(120);
    const MCP_INSTRUCTIONS: &str = "KeySkin AI Design MCP Server: inspect and edit the keyboard skin currently open in KeySkin. Call get_skin_context and get_skin_skill first before making edits. After editing, call validate_skin (scope=project) and get_skin_preview to verify real-device compatibility and visual quality, and update_skin_preview after full redesigns. All edits are committed as undoable batches in the editor.";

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
    }

    type BridgeDispatcher = Arc<dyn Fn(McpBridgeRequest) -> McpBridgeResponse + Send + Sync>;
    type Pending = Arc<Mutex<HashMap<String, SyncSender<McpBridgeResponse>>>>;

    #[derive(Default)]
    struct LiveConfig {
        store: McpStore,
        config_path: Option<PathBuf>,
        sessions: HashSet<String>,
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
            live.sessions.clear();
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
            edit: impl FnOnce(&mut McpStore) -> Result<(T, bool), String>,
        ) -> Result<(T, McpState), String> {
            let mut live = self.live.lock().unwrap_or_else(|e| e.into_inner());
            let mut store = read_store_path(path)?;
            let (value, changed) = edit(&mut store)?;
            validate_settings(&store.settings)?;
            if changed {
                crate::write_model_store_path(path, &store)?;
            }
            live.config_path = Some(path.to_owned());
            live.store = store;
            let mut server = self.server.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(dispatcher) = dispatcher {
                let port = live.store.settings.port;
                let enabled = live.store.settings.enabled;
                if !enabled || server.running.as_ref().map(|s| s.addr.port()) != Some(port) {
                    self.stop(&mut server, &mut live);
                    if enabled {
                        match start_http_server(port, Arc::clone(&self.live), dispatcher) {
                            Ok(running) => server.running = Some(running),
                            Err(message) => server.error = Some(message),
                        }
                    }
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
            };
            Ok((value, snapshot))
        }

        pub(super) fn configure(
            &self,
            app: &tauri::AppHandle,
            settings: Option<McpSettings>,
        ) -> Result<McpState, String> {
            let dispatcher = tauri_bridge_dispatcher(app.clone(), Arc::clone(&self.pending));
            self.update(&config_path(app)?, Some(dispatcher), |store| {
                let changed = settings.is_some();
                if let Some(settings) = settings {
                    store.settings = settings;
                }
                Ok(((), changed))
            })
            .map(|(_, state)| state)
        }

        pub(super) fn create(
            &self,
            app: &tauri::AppHandle,
            name: String,
        ) -> Result<CreatedMcpApiKey, String> {
            let ((key, secret), state) = self.update(&config_path(app)?, None, |store| {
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
            self.update(&config_path(app)?, None, |store| {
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
        Arc::new(move |request: McpBridgeRequest| {
            let request_id = request.request_id.clone();
            let (tx, rx) = mpsc::sync_channel(1);
            pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(request_id.clone(), tx);

            if let Err(error) = app.emit_to("main", "mcp-request", &request) {
                pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&request_id);
                return McpBridgeResponse::Err {
                    ok: false,
                    code: -32603,
                    message: format!("无法将 MCP 请求发送到主窗口：{error}"),
                };
            }

            match rx.recv_timeout(BRIDGE_TIMEOUT) {
                Ok(response) => response,
                Err(RecvTimeoutError::Timeout) => {
                    pending
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&request_id);
                    McpBridgeResponse::Err {
                        ok: false,
                        code: -32603,
                        message: "等待键设窗口处理 MCP 请求超时".into(),
                    }
                }
                Err(RecvTimeoutError::Disconnected) => McpBridgeResponse::Err {
                    ok: false,
                    code: -32603,
                    message: "MCP 请求通道已关闭".into(),
                },
            }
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

    fn extract_auth_token(headers: &HashMap<String, String>) -> Option<String> {
        if let Some(auth) = headers.get("authorization") {
            let mut parts = auth.splitn(2, ' ');
            let scheme = parts.next().unwrap_or("");
            let value = parts.next().unwrap_or("").trim();
            if scheme.eq_ignore_ascii_case("bearer") && !value.is_empty() {
                return Some(value.to_string());
            }
        }
        headers
            .get("x-api-key")
            .map(|v| v.trim().to_string())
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
        let mut cors_origin: Option<String> = None;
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
            cors_origin = Some(origin.clone());
        }

        if request.path != "/mcp" {
            write_json_response(
                &mut stream,
                "404 Not Found",
                &[],
                &jsonrpc_error(
                    serde_json::Value::Null,
                    -32004,
                    "Endpoint not found; use /mcp",
                ),
            );
            return;
        }

        if request.method == "OPTIONS" {
            let mut headers = vec![
            ("Allow", "POST, DELETE, OPTIONS"),
            ("Access-Control-Allow-Methods", "POST, DELETE, OPTIONS"),
            (
                "Access-Control-Allow-Headers",
                "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, X-API-Key",
            ),
        ];
            if let Some(origin) = cors_origin.as_deref() {
                headers.push(("Access-Control-Allow-Origin", origin));
            }
            write_http_response(&mut stream, "204 No Content", &headers, &[]);
            return;
        }

        let Some(token) = extract_auth_token(&request.headers) else {
            write_json_response(
                &mut stream,
                "401 Unauthorized",
                &[("WWW-Authenticate", "Bearer realm=\"KeySkin MCP\"")],
                &jsonrpc_error(
                    serde_json::Value::Null,
                    -32001,
                    "Missing API key. Pass Authorization: Bearer <key>",
                ),
            );
            return;
        };

        let Some((allow_write, default_scope)) = verify_and_touch_token(&live, &token) else {
            write_json_response(
                &mut stream,
                "401 Unauthorized",
                &[("WWW-Authenticate", "Bearer realm=\"KeySkin MCP\"")],
                &jsonrpc_error(
                    serde_json::Value::Null,
                    -32001,
                    "Invalid or disabled API key",
                ),
            );
            return;
        };

        let mut base_headers: Vec<(&str, &str)> = Vec::new();
        if let Some(origin) = cors_origin.as_deref() {
            base_headers.push(("Access-Control-Allow-Origin", origin));
            base_headers.push(("Access-Control-Expose-Headers", "Mcp-Session-Id"));
        }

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
                live.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .sessions
                    .insert(session_id.clone());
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
                            "version": env!("CARGO_PKG_VERSION")
                        },
                        "instructions": MCP_INSTRUCTIONS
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
                let bridge_req = McpBridgeRequest {
                    request_id: bridge_id,
                    method: method.to_string(),
                    params,
                    allow_write,
                    default_scope,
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
    ) -> Result<RunningServer, String> {
        let listener = TcpListener::bind(("127.0.0.1", port))
            .map_err(|error| format!("端口 {port} 监听失败：{error}"))?;
        let addr = listener.local_addr().map_err(|e| e.to_string())?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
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
            .map_err(|e| format!("无法启动 MCP 监听线程：{e}"))?;
        Ok(RunningServer {
            addr,
            stop,
            handle: Some(handle),
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn send_raw_http(addr: SocketAddr, request: &str) -> String {
            let mut stream = TcpStream::connect(addr).expect("connect to test MCP server");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("set timeout");
            stream.write_all(request.as_bytes()).expect("write request");
            stream.flush().expect("flush");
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
            assert_ne!(record.hash, secret);
            assert!(!record.hash.contains(&secret));

            let live = Arc::new(Mutex::new(LiveConfig {
                store: McpStore {
                    settings: McpSettings::default(),
                    keys: vec![record.clone()],
                },
                config_path: None,
                sessions: HashSet::new(),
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

        #[test]
        fn mcp_http_server_enforces_auth_origin_and_handles_jsonrpc_and_bridge() {
            let (record, secret) =
                generate_api_key_record("Test Client".into()).expect("generate key");
            let live = Arc::new(Mutex::new(LiveConfig {
                store: McpStore {
                    settings: McpSettings {
                        enabled: true,
                        port: 0,
                        allow_write: true,
                        default_scope: "panel".into(),
                    },
                    keys: vec![record],
                },
                config_path: None,
                sessions: HashSet::new(),
            }));

            let dispatcher: BridgeDispatcher = Arc::new(|req| match req.method.as_str() {
                "tools/list" => McpBridgeResponse::Ok {
                    ok: true,
                    result: serde_json::json!({
                        "tools": [{ "name": "get_skin_context", "description": "context" }]
                    }),
                },
                "tools/call" => McpBridgeResponse::Ok {
                    ok: true,
                    result: serde_json::json!({
                        "content": [{ "type": "text", "text": format!("called:{}", req.params["name"].as_str().unwrap_or("")) }]
                    }),
                },
                _ => McpBridgeResponse::Err {
                    ok: false,
                    code: -32601,
                    message: "unsupported".into(),
                },
            });

            let mut server =
                start_http_server(0, Arc::clone(&live), dispatcher).expect("start server");
            let addr = server.addr;

            // 1. Missing Authorization -> 401
            let unauth = send_raw_http(
                addr,
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\n{}",
            );
            assert!(unauth.starts_with("HTTP/1.1 401 Unauthorized"));

            // 2. Evil Origin -> 403
            let bad_origin = send_raw_http(
            addr,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {secret}\r\nContent-Length: 2\r\n\r\n{{}}"
            ),
        );
            assert!(bad_origin.starts_with("HTTP/1.1 403 Forbidden"));

            // 3. Wrong path -> 404
            let not_found = send_raw_http(
            addr,
            &format!(
                "POST /other HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {secret}\r\nContent-Length: 2\r\n\r\n{{}}"
            ),
        );
            assert!(not_found.starts_with("HTTP/1.1 404 Not Found"));

            // 4. initialize -> 200 + Mcp-Session-Id
            let init_body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}"#;
            let init_raw = send_raw_http(
            addr,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{init_body}",
                init_body.len()
            ),
        );
            let (init_head, init_json_str) = split_http_response(&init_raw);
            assert!(init_head.starts_with("HTTP/1.1 200 OK"));
            assert!(init_head.contains("Mcp-Session-Id:"));
            let init_json: serde_json::Value = serde_json::from_str(&init_json_str).unwrap();
            assert_eq!(init_json["result"]["protocolVersion"], "2025-03-26");
            assert_eq!(
                init_json["result"]["serverInfo"]["name"],
                "keyskin-ai-design"
            );

            // 5. Notification -> 202 Accepted
            let notif_body = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
            let notif_raw = send_raw_http(
            addr,
            &format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {secret}\r\nContent-Length: {}\r\n\r\n{notif_body}",
                notif_body.len()
            ),
        );
            assert!(notif_raw.starts_with("HTTP/1.1 202 Accepted"));

            // 6. Bridged tools/call with Transfer-Encoding: chunked
            let call_body = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_skin_context","arguments":{}}}"#;
            let chunked_req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {secret}\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{call_body}\r\n0\r\n\r\n",
            call_body.len()
        );
            let (_, call_json_str) = split_http_response(&send_raw_http(addr, &chunked_req));
            let call_json: serde_json::Value = serde_json::from_str(&call_json_str).unwrap();
            assert_eq!(
                call_json["result"]["content"][0]["text"],
                "called:get_skin_context"
            );

            // 7. Stop releases port immediately
            server.stop();
            let rebound = TcpListener::bind(addr).expect("port must be released after stop");
            drop(rebound);
        }
    }
}
