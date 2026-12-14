//! Subscription sign-in (Claude Pro/Max, ChatGPT Plus/Pro): PKCE with a local callback, the same
//! flow and client ids pi-ai uses. The WebView makes the PKCE pair; this side opens the browser,
//! catches the redirect, exchanges and refreshes tokens, and keeps them in their own 0600 file.
use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};

const OAUTH_FILE: &str = "model-oauth.json";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
// Refresh a little early so a long AI run does not start with a token about to lapse.
const REFRESH_MARGIN_MS: u64 = 5 * 60 * 1000;

/// Bumped by every login and by cancel; a waiting login wakes via Condvar and stops immediately.
static LOGIN_GENERATION: LazyLock<(Mutex<u64>, Condvar)> =
    LazyLock::new(|| (Mutex::new(0), Condvar::new()));
/// Serializes local callback listener lifetime so retries wait for the prior listener to drop.
static LISTENER_LOCK: LazyLock<tauri::async_runtime::Mutex<()>> =
    LazyLock::new(|| tauri::async_runtime::Mutex::new(()));
/// Refresh tokens rotate, so parallel AI runs must not refresh the same account twice.
static STORE_LOCK: LazyLock<tauri::async_runtime::Mutex<()>> =
    LazyLock::new(|| tauri::async_runtime::Mutex::new(()));

static TOKEN_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent("KeySkin")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("build OAuth token HTTP client")
});

static CATALOG_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("build OAuth catalog HTTP client")
});

fn bump_login_generation() -> u64 {
    let (lock, wake) = &*LOGIN_GENERATION;
    let mut generation = lock.lock().unwrap_or_else(|error| error.into_inner());
    *generation = generation.wrapping_add(1);
    let next = *generation;
    wake.notify_all();
    next
}

fn current_login_generation() -> u64 {
    *LOGIN_GENERATION
        .0
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

struct Vendor {
    authorize_url: &'static str,
    token_url: &'static str,
    client_id: &'static str,
    port: u16,
    path: &'static str,
    scope: &'static str,
    /// Claude's token endpoint takes JSON and expects the authorize `state` in the token request; OpenAI takes a form.
    claude: bool,
    extra: &'static [(&'static str, &'static str)],
}

fn vendor(provider: &str) -> Result<Vendor, String> {
    match provider {
        "claude-subscription" => Ok(Vendor {
            authorize_url: "https://claude.ai/oauth/authorize",
            token_url: "https://platform.claude.com/v1/oauth/token",
            client_id: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
            port: 53692,
            path: "/callback",
            scope: "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload",
            claude: true,
            extra: &[("code", "true")],
        }),
        "chatgpt-subscription" => Ok(Vendor {
            authorize_url: "https://auth.openai.com/oauth/authorize",
            token_url: "https://auth.openai.com/oauth/token",
            client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
            port: 1455,
            path: "/auth/callback",
            scope: "openid profile email offline_access",
            claude: false,
            extra: &[
                ("id_token_add_organizations", "true"),
                ("codex_cli_simplified_flow", "true"),
                ("originator", "pi"),
            ],
        }),
        _ => Err("该服务商不支持账号登录".into()),
    }
}

impl Vendor {
    fn redirect_uri(&self) -> String {
        format!("http://localhost:{}{}", self.port, self.path)
    }
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct Credential {
    access: String,
    refresh: String,
    /// Unix milliseconds.
    expires: u64,
    #[serde(default)]
    email: String,
}

type Store = BTreeMap<String, Credential>;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OAuthAccount {
    provider: String,
    email: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}

fn store_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join(OAUTH_FILE))
}

fn read_store(app: &tauri::AppHandle) -> Result<Store, String> {
    let path = store_path(app)?;
    if !path.exists() {
        return Ok(Store::new());
    }
    serde_json::from_slice(&std::fs::read(&path).map_err(|error| error.to_string())?)
        .map_err(|error| format!("订阅账号文件无效：{error}"))
}

fn write_store(app: &tauri::AppHandle, store: &Store) -> Result<(), String> {
    super::write_model_store_path(&store_path(app)?, store)
}

fn jwt_claims(token: &str) -> Option<serde_json::Value> {
    let payload = token.split('.').nth(1)?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?).ok()
}

#[derive(Debug, PartialEq, Eq)]
enum CallbackOutcome {
    Code(String),
    StateMismatch,
    Error(String),
}

/// The answer's `code` once the browser lands on the callback; anything else is an error to show.
fn parse_callback(request_line: &str, path: &str, state: &str) -> Option<CallbackOutcome> {
    let target = request_line.split_whitespace().nth(1)?;
    let url = reqwest::Url::parse(&format!("http://localhost{target}")).ok()?;
    if url.path() != path {
        return None;
    }
    let query: BTreeMap<_, _> = url.query_pairs().into_owned().collect();
    let returned_state = query.get("state").map(String::as_str);
    if let Some(error) = query.get("error") {
        if returned_state.is_some() && returned_state != Some(state) {
            return Some(CallbackOutcome::StateMismatch);
        }
        return Some(CallbackOutcome::Error(format!("授权未完成：{error}")));
    }
    if returned_state != Some(state) {
        return Some(CallbackOutcome::StateMismatch);
    }
    Some(match query.get("code") {
        Some(code) if !code.is_empty() => CallbackOutcome::Code(code.clone()),
        _ => CallbackOutcome::Error("授权回调缺少 code".into()),
    })
}

fn escape_html(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn format_answer(status: &str, message: &str) -> String {
    let escaped = escape_html(message);
    let body =
        format!("<!doctype html><meta charset=\"utf-8\"><title>键设</title><p>{escaped}</p>");
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn answer(mut stream: TcpStream, status: &str, message: &str) {
    let response = format_answer(status, message);
    let _ = stream.write_all(response.as_bytes());
}

fn wait_for_code(
    listener: TcpListener,
    path: &str,
    state: &str,
    generation: u64,
) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let started = Instant::now();
    loop {
        if current_login_generation() != generation {
            return Err("已取消登录".into());
        }
        if started.elapsed() > LOGIN_TIMEOUT {
            return Err("登录超时，请重试".into());
        }
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                let (lock, wake) = &*LOGIN_GENERATION;
                let guard = lock.lock().unwrap_or_else(|error| error.into_inner());
                if *guard != generation {
                    return Err("已取消登录".into());
                }
                let _ = wake.wait_timeout(guard, Duration::from_millis(50));
                continue;
            }
            Err(error) => return Err(error.to_string()),
        };
        // Accepted sockets inherit non-blocking mode on macOS; browsers also open idle preconnects.
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut buffer = [0u8; 8192];
        let read = stream.read(&mut buffer).unwrap_or(0);
        if read == 0 {
            continue;
        }
        let request = String::from_utf8_lossy(&buffer[..read]);
        match parse_callback(request.lines().next().unwrap_or(""), path, state) {
            None => answer(stream, "404 Not Found", "未找到页面"),
            Some(CallbackOutcome::StateMismatch) => {
                answer(stream, "400 Bad Request", "授权回调的 state 不匹配");
                continue;
            }
            Some(CallbackOutcome::Code(code)) => {
                answer(stream, "200 OK", "登录成功，可以关闭此页面回到键设。");
                return Ok(code);
            }
            Some(CallbackOutcome::Error(message)) => {
                answer(stream, "400 Bad Request", &message);
                return Err(message);
            }
        }
    }
}

pub(crate) fn open_browser(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("rundll32");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = std::process::Command::new("xdg-open");
    let mut child = command.arg(url).spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

async fn token_request(
    vendor: &Vendor,
    fields: &[(&str, &str)],
) -> Result<serde_json::Value, String> {
    let mut request = TOKEN_CLIENT
        .post(vendor.token_url)
        .header("Accept", "application/json");
    request = if vendor.claude {
        let body: serde_json::Map<_, _> = fields
            .iter()
            .map(|(key, value)| (key.to_string(), serde_json::Value::from(*value)))
            .collect();
        request
            .header("Content-Type", "application/json")
            .body(serde_json::Value::Object(body).to_string())
    } else {
        // reqwest's form feature is off; Url encodes the pairs the same way.
        let mut encoder =
            reqwest::Url::parse("http://localhost/").map_err(|error| error.to_string())?;
        encoder.query_pairs_mut().extend_pairs(fields);
        request
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(encoder.query().unwrap_or_default().to_string())
    };
    let response = request
        .send()
        .await
        .map_err(|error| format!("连接授权服务失败：{}", error.without_url()))?;
    let status = response.status();
    let bytes = super::read_response_bytes_capped(
        response,
        super::MAX_MODEL_RESPONSE_BYTES,
        "授权服务响应过大",
        |error| error.to_string(),
    )
    .await?;
    let text = String::from_utf8_lossy(&bytes);
    if !status.is_success() {
        return Err(format!(
            "授权服务返回 HTTP {status}：{}",
            text.chars().take(400).collect::<String>()
        ));
    }
    serde_json::from_slice(&bytes).map_err(|_| "授权服务的响应不是有效 JSON".into())
}

/// Turns a token response into a stored credential, keeping what the response leaves out.
fn credential(
    vendor: &Vendor,
    json: &serde_json::Value,
    previous: Option<&Credential>,
) -> Result<Credential, String> {
    let text = |key: &str| {
        json.get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
    };
    let access = text("access_token").ok_or("授权服务没有返回访问令牌")?;
    let refresh = text("refresh_token")
        .or_else(|| previous.map(|credential| credential.refresh.clone()))
        .ok_or("授权服务没有返回刷新令牌")?;
    let expires_in = json
        .get("expires_in")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(3600);
    let claims = jwt_claims(&access);
    if !vendor.claude
        && claims
            .as_ref()
            .and_then(|claims| claims.pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id"))
            .is_none()
    {
        return Err("令牌里没有 ChatGPT 账号信息".into());
    }
    let email = json
        .pointer("/account/email_address")
        .or_else(|| {
            claims
                .as_ref()?
                .pointer("/https:~1~1api.openai.com~1profile/email")
        })
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .or_else(|| previous.map(|credential| credential.email.clone()))
        .unwrap_or_default();
    Ok(Credential {
        access,
        refresh,
        expires: now_ms().saturating_add(expires_in.saturating_mul(1000)),
        email,
    })
}

#[tauri::command]
pub(crate) async fn model_oauth_accounts(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Vec<OAuthAccount>, String> {
    super::ensure_main_window(&window)?;
    let _guard = STORE_LOCK.lock().await;
    let store = tauri::async_runtime::spawn_blocking(move || read_store(&app))
        .await
        .map_err(|error| error.to_string())??;
    Ok(store
        .into_iter()
        .map(|(provider, credential)| OAuthAccount {
            provider,
            email: credential.email,
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn model_oauth_login(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    provider: String,
    verifier: String,
    challenge: String,
    state: String,
) -> Result<OAuthAccount, String> {
    super::ensure_main_window(&window)?;
    let vendor = vendor(&provider)?;
    if verifier.is_empty() || challenge.is_empty() || state.is_empty() || state == verifier {
        return Err("无效的 PKCE 授权参数".into());
    }
    let generation = bump_login_generation();
    let redirect_uri = vendor.redirect_uri();
    let code = {
        let _listener_guard = LISTENER_LOCK.lock().await;
        if current_login_generation() != generation {
            return Err("已取消登录".into());
        }
        let listener = TcpListener::bind(("127.0.0.1", vendor.port)).map_err(|error| {
            format!(
                "无法使用本机端口 {}（{error}），请关闭其他正在登录的程序后重试",
                vendor.port
            )
        })?;
        let mut params = vec![
            ("response_type", "code"),
            ("client_id", vendor.client_id),
            ("redirect_uri", redirect_uri.as_str()),
            ("scope", vendor.scope),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("state", state.as_str()),
        ];
        params.extend_from_slice(vendor.extra);
        let url = reqwest::Url::parse_with_params(vendor.authorize_url, &params)
            .map_err(|error| error.to_string())?;
        open_browser(url.as_str()).map_err(|error| format!("无法打开浏览器：{error}"))?;
        let path = vendor.path;
        let expected = state.clone();
        tauri::async_runtime::spawn_blocking(move || {
            wait_for_code(listener, path, &expected, generation)
        })
        .await
        .map_err(|error| error.to_string())??
    };
    let mut fields = vec![
        ("grant_type", "authorization_code"),
        ("client_id", vendor.client_id),
        ("code", code.as_str()),
        ("code_verifier", verifier.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
    ];
    if vendor.claude {
        fields.push(("state", state.as_str()));
    }
    let credential = credential(&vendor, &token_request(&vendor, &fields).await?, None)?;
    let _guard = STORE_LOCK.lock().await;
    let email = credential.email.clone();
    let provider_key = provider.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = read_store(&app)?;
        store.insert(provider_key, credential);
        write_store(&app, &store)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(OAuthAccount { provider, email })
}

#[tauri::command]
pub(crate) fn model_oauth_cancel(window: tauri::WebviewWindow) {
    if window.label() != "main" {
        return;
    }
    bump_login_generation();
}

#[tauri::command]
pub(crate) async fn model_oauth_logout(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    provider: String,
) -> Result<(), String> {
    super::ensure_main_window(&window)?;
    let _guard = STORE_LOCK.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = read_store(&app)?;
        if store.remove(&provider).is_some() {
            write_store(&app, &store)?;
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A usable access token for a signed-in subscription, refreshed and saved when it is about to lapse.
#[tauri::command]
pub(crate) async fn model_oauth_token(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    provider: String,
) -> Result<String, String> {
    super::ensure_main_window(&window)?;
    oauth_token_inner(app, provider).await
}

async fn oauth_token_inner(app: tauri::AppHandle, provider: String) -> Result<String, String> {
    let vendor = vendor(&provider)?;
    let _guard = STORE_LOCK.lock().await;
    let read_app = app.clone();
    let mut store = tauri::async_runtime::spawn_blocking(move || read_store(&read_app))
        .await
        .map_err(|error| error.to_string())??;
    let current = store
        .get(&provider)
        .ok_or("订阅账号未登录，请在设置 › AI 模型中登录")?;
    if current.expires > now_ms().saturating_add(REFRESH_MARGIN_MS) {
        return Ok(current.access.clone());
    }
    let fields = [
        ("grant_type", "refresh_token"),
        ("client_id", vendor.client_id),
        ("refresh_token", current.refresh.as_str()),
    ];
    let json = token_request(&vendor, &fields)
        .await
        .map_err(|error| format!("订阅登录已失效，请在设置 › AI 模型中重新登录（{error}）"))?;
    let refreshed = credential(&vendor, &json, Some(current))?;
    let access = refreshed.access.clone();
    store.insert(provider, refreshed);
    tauri::async_runtime::spawn_blocking(move || write_store(&app, &store))
        .await
        .map_err(|error| error.to_string())??;
    Ok(access)
}

/// Model ids the signed-in account can use right now, from the vendor's own listing.
pub(crate) async fn subscription_models(
    app: tauri::AppHandle,
    provider: String,
    image: bool,
) -> Result<Vec<String>, String> {
    let claude = vendor(&provider)?.claude;
    let bytes = subscription_catalog(app, provider, image).await?;
    parse_subscription_models(claude, &bytes)
}

pub(crate) async fn subscription_thinking_levels(
    app: tauri::AppHandle,
    provider: String,
    model: &str,
) -> Result<Option<Vec<String>>, String> {
    let bytes = subscription_catalog(app, provider, false).await?;
    parse_thinking_levels(model, &bytes)
}

fn parse_thinking_levels(model: &str, bytes: &[u8]) -> Result<Option<Vec<String>>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "模型列表响应不是有效 JSON")?;
    let entry = value
        .get("models")
        .and_then(serde_json::Value::as_array)
        .ok_or("响应中没有模型列表")?
        .iter()
        .find(|entry| {
            entry
                .get("slug")
                .or_else(|| entry.get("id"))
                .and_then(serde_json::Value::as_str)
                == Some(model)
        });
    let Some(levels) = entry
        .and_then(|entry| entry.get("supported_reasoning_levels"))
        .and_then(serde_json::Value::as_array)
    else {
        return Ok(None);
    };
    let mut supported = Vec::new();
    for level in levels {
        let effort = level
            .as_str()
            .or_else(|| level.get("effort").and_then(serde_json::Value::as_str));
        let effort = match effort {
            Some("none") => "off",
            Some(value @ ("off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max")) => {
                value
            }
            _ => continue,
        };
        if !supported.iter().any(|value| value == effort) {
            supported.push(effort.to_string());
        }
    }
    Ok(if supported.is_empty() {
        None
    } else {
        Some(supported)
    })
}

async fn subscription_catalog(
    app: tauri::AppHandle,
    provider: String,
    image: bool,
) -> Result<Vec<u8>, String> {
    let claude = vendor(&provider)?.claude;
    let token = oauth_token_inner(app, provider).await?;
    // Same identity headers pi-ai sends when it streams with these tokens.
    let request = if claude {
        CATALOG_CLIENT
            .get("https://api.anthropic.com/v1/models?limit=1000")
            .header("anthropic-version", "2023-06-01")
            .header("anthropic-beta", "claude-code-20250219,oauth-2025-04-20")
            .header("x-app", "cli")
            .header("user-agent", "claude-cli/2.1.75")
    } else {
        let account = jwt_claims(&token)
            .and_then(|claims| {
                claims
                    .pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id")?
                    .as_str()
                    .map(str::to_string)
            })
            .ok_or("令牌里没有 ChatGPT 账号信息")?;
        // The endpoint rejects requests without client_version; this Codex CLI release lists current models.
        CATALOG_CLIENT
            .get(if image {
                "https://chatgpt.com/backend-api/models"
            } else {
                "https://chatgpt.com/backend-api/codex/models?client_version=0.159.2"
            })
            .header("chatgpt-account-id", account)
            .header("originator", "pi")
    };
    let response = request
        .bearer_auth(token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("连接模型服务失败：{}", error.without_url()))?;
    let status = response.status();
    let bytes = super::read_response_bytes_capped(
        response,
        super::MAX_MODEL_RESPONSE_BYTES,
        "模型服务响应过大",
        |error| error.to_string(),
    )
    .await?;
    if !status.is_success() {
        let detail = String::from_utf8_lossy(&bytes)
            .chars()
            .take(400)
            .collect::<String>();
        return Err(format!("模型服务返回 HTTP {status}：{detail}"));
    }
    Ok(bytes)
}

fn parse_subscription_models(claude: bool, bytes: &[u8]) -> Result<Vec<String>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "模型列表响应不是有效 JSON".to_string())?;
    let entries = value
        .get(if claude { "data" } else { "models" })
        .and_then(serde_json::Value::as_array)
        .ok_or("响应中没有模型列表")?;
    // Claude lists newest first; ChatGPT marks models it does not offer in pickers as hidden.
    Ok(entries
        .iter()
        .filter(|entry| {
            !matches!(
                entry.get("visibility").and_then(serde_json::Value::as_str),
                Some("hide" | "hidden")
            )
        })
        .filter_map(|entry| {
            entry
                .get(if claude { "id" } else { "slug" })
                .or_else(|| entry.get("id"))?
                .as_str()
        })
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .map(str::to_string)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::{
        bump_login_generation, credential, escape_html, format_answer, parse_callback,
        parse_subscription_models, parse_thinking_levels, vendor, wait_for_code, CallbackOutcome,
    };
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn thinking_levels_belong_to_the_selected_model() {
        let bytes = br#"{"models":[{"slug":"gpt-6.1-sol","supported_reasoning_levels":[{"effort":"low"},{"effort":"medium"},{"effort":"xhigh"},{"effort":"ultra"}]},{"slug":"plain","supported_reasoning_levels":["none","none"]}]}"#;
        assert_eq!(
            parse_thinking_levels("gpt-6.1-sol", bytes)
                .unwrap()
                .unwrap(),
            ["low", "medium", "xhigh"]
        );
        assert_eq!(
            parse_thinking_levels("plain", bytes).unwrap().unwrap(),
            ["off"]
        );
        assert_eq!(parse_thinking_levels("missing", bytes).unwrap(), None);
        assert_eq!(
            parse_thinking_levels(
                "by-id",
                br#"{"models":[{"id":"by-id","supported_reasoning_levels":["medium"]}]}"#
            )
            .unwrap()
            .unwrap(),
            ["medium"]
        );
        assert!(parse_thinking_levels("x", b"{}").is_err());
    }

    #[test]
    fn subscription_model_lists_keep_order_and_skip_hidden_models() {
        let claude = br#"{"data":[{"id":"claude-opus-5"},{"id":"claude-sonnet-5"}]}"#;
        assert_eq!(
            parse_subscription_models(true, claude).unwrap(),
            ["claude-opus-5", "claude-sonnet-5"]
        );
        let codex = br#"{"models":[{"slug":"gpt-6"},{"slug":"codex-auto-review","visibility":"hide"},{"slug":"gpt-5.5","visibility":"list"}]}"#;
        assert_eq!(
            parse_subscription_models(false, codex).unwrap(),
            ["gpt-6", "gpt-5.5"]
        );
        assert!(parse_subscription_models(false, claude).is_err());
        assert_eq!(
            parse_subscription_models(false, br#"{"models":[{"id":"gpt-image-1"}]}"#).unwrap(),
            ["gpt-image-1"]
        );
    }

    #[test]
    fn callback_accepts_only_the_expected_path_and_state() {
        let line = "GET /auth/callback?code=abc&state=s1 HTTP/1.1";
        assert_eq!(
            parse_callback(line, "/auth/callback", "s1"),
            Some(CallbackOutcome::Code("abc".into()))
        );
        assert_eq!(
            parse_callback(line, "/auth/callback", "s2"),
            Some(CallbackOutcome::StateMismatch)
        );
        assert_eq!(
            parse_callback("GET /favicon.ico HTTP/1.1", "/auth/callback", "s1"),
            None
        );
        assert!(matches!(
            parse_callback("GET /callback?error=access_denied HTTP/1.1", "/callback", "s1"),
            Some(CallbackOutcome::Error(message)) if message.contains("access_denied")
        ));
        assert_eq!(
            parse_callback(
                "GET /callback?error=access_denied&state=wrong HTTP/1.1",
                "/callback",
                "s1"
            ),
            Some(CallbackOutcome::StateMismatch)
        );
    }

    #[test]
    fn callback_answer_escapes_html_and_sets_strict_csp() {
        let response = format_answer("400 Bad Request", "<script>alert('x&\"y')</script>");
        assert!(response.contains("Content-Security-Policy: default-src 'none'\r\n"));
        assert!(!response.contains("<script>"));
        assert!(response.contains("&lt;script&gt;alert(&#39;x&amp;&quot;y&#39;)&lt;/script&gt;"));
        assert_eq!(
            escape_html("a<b&c>d\"e'f"),
            "a&lt;b&amp;c&gt;d&quot;e&#39;f"
        );
    }

    static TEST_LOGIN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn wait_for_code_ignores_state_mismatch_and_completes_on_valid_callback() {
        let _guard = TEST_LOGIN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let generation = bump_login_generation();
        let handle = std::thread::spawn(move || {
            wait_for_code(listener, "/callback", "expected-state", generation)
        });
        let send = |request: &str| {
            let mut stream = TcpStream::connect(addr).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            let mut response = String::new();
            let _ = stream.read_to_string(&mut response);
            response
        };
        let bad = send("GET /callback?code=evil&state=wrong HTTP/1.1\r\nHost: localhost\r\n\r\n");
        assert!(bad.starts_with("HTTP/1.1 400 Bad Request\r\n"), "{bad}");
        let ok = send(
            "GET /callback?code=real-code&state=expected-state HTTP/1.1\r\nHost: localhost\r\n\r\n",
        );
        assert!(ok.starts_with("HTTP/1.1 200 OK\r\n"), "{ok}");
        assert_eq!(handle.join().unwrap().unwrap(), "real-code");
    }

    #[test]
    fn cancel_wakes_listener_immediately_and_releases_port() {
        let _guard = TEST_LOGIN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let generation = bump_login_generation();
        let handle =
            std::thread::spawn(move || wait_for_code(listener, "/callback", "state-1", generation));
        std::thread::sleep(std::time::Duration::from_millis(20));
        let started = std::time::Instant::now();
        bump_login_generation();
        let err = handle.join().unwrap().unwrap_err();
        assert_eq!(err, "已取消登录");
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
        // Port must be free for immediate re-bind.
        let _rebound = TcpListener::bind(addr).expect("port must be free for immediate re-bind");
    }

    #[test]
    fn credential_expiry_saturates_on_huge_expires_in() {
        let claude = vendor("claude-subscription").unwrap();
        let cred = credential(
            &claude,
            &serde_json::json!({
                "access_token": "tok",
                "refresh_token": "ref",
                "expires_in": u64::MAX
            }),
            None,
        )
        .unwrap();
        assert_eq!(cred.expires, u64::MAX);
    }

    #[test]
    fn chatgpt_credential_needs_an_account_and_keeps_the_old_refresh_token() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
        let claims = serde_json::json!({
            "https://api.openai.com/auth": { "chatgpt_account_id": "acct" },
            "https://api.openai.com/profile": { "email": "me@example.com" },
        });
        let token = format!("h.{}.s", URL_SAFE_NO_PAD.encode(claims.to_string()));
        let chatgpt = vendor("chatgpt-subscription").unwrap();
        let first = credential(
            &chatgpt,
            &serde_json::json!({ "access_token": token, "refresh_token": "r1", "expires_in": 60 }),
            None,
        )
        .unwrap();
        assert_eq!(first.email, "me@example.com");
        let next = credential(
            &chatgpt,
            &serde_json::json!({ "access_token": token }),
            Some(&first),
        )
        .unwrap();
        assert_eq!(next.refresh, "r1");
        assert!(credential(
            &chatgpt,
            &serde_json::json!({ "access_token": "plain", "refresh_token": "r" }),
            None
        )
        .is_err());
        let claude = vendor("claude-subscription").unwrap();
        let account = serde_json::json!({ "access_token": "sk-ant-oat01-x", "refresh_token": "r", "expires_in": 60, "account": { "email_address": "c@example.com" } });
        assert_eq!(
            credential(&claude, &account, None).unwrap().email,
            "c@example.com"
        );
    }
}
