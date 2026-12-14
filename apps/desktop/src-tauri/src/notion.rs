// Notion workspaces: the bundled Node management backend (stdin/stdout request-response) and its typed commands.
//
// The backend serves only the console. MCP clients (Claude, Codex) launch their own copies through the managed
// launcher. Existing profiles still prepare the launcher and recover interrupted updates at login.
// A new pet-only installation has no Notion state to maintain until the first console request.
use std::{io::{BufRead, BufReader, Write}, path::{Path, PathBuf}, process::{Child, ChildStdin, Command, Stdio},
    sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, mpsc, Arc, Mutex}, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};

const IDLE: Duration = Duration::from_secs(12);
/// Development override of IDLE, in seconds.
fn idle() -> Duration {
    std::env::var("LV999_NOTION_IDLE_SECS").ok().and_then(|v| v.parse().ok()).map(Duration::from_secs).unwrap_or(IDLE)
}
const IDLE_CHECK: Duration = Duration::from_secs(5);

pub fn setup(app: &AppHandle) -> Result<(), String> {
    let runtime = crate::runtime::runtime_dir(app)?;
    let data = app.path().app_local_data_dir().map_err(|_| "Application data directory unavailable.".to_string())?;
    // A missing helper must not prevent the pet, settings, batteries or file shelf from starting.
    // A request retries spawning it and surfaces the original error on the Notion pages.
    let existing = data.join("registry.db").exists() || data.join("managed-mcp").exists();
    let backend = if existing { Backend::spawn(&runtime, &data, false).ok() } else { None };
    let notion = Arc::new(Notion { backend: Mutex::new(backend), runtime, data,
        last_used: Mutex::new(Instant::now()), holds: AtomicUsize::new(0), active: AtomicBool::new(false) });
    app.manage(notion.clone());
    let app = app.clone();
    std::thread::Builder::new().name("notion-idle".into()).spawn(move || loop {
        std::thread::sleep(IDLE_CHECK);
        if !notion.backend.try_lock().is_ok_and(|slot| slot.is_some()) { continue; }
        let delay=match app.get_webview_window("main") {
            _ if !notion.active.load(Ordering::Acquire) => idle(),
            Some(window) if window.is_visible().unwrap_or(true) => continue,
            // A closed console with unsaved forms retains its former grace period.
            Some(_) => Duration::from_secs(5*60),
            None => idle(),
        };
        notion.stop_if_idle(delay);
    }).map_err(|_| "Backend watcher could not start.".to_string())?;
    Ok(())
}

/// Wry can exit the process without running Rust destructors. Reap the owned child explicitly.
pub fn stop(app: &AppHandle) {
    if let Some(state) = app.try_state::<SharedBackend>() { state.shutdown(); }
}

pub struct Notion {
    runtime: PathBuf,
    data: PathBuf,
    backend: Mutex<Option<Backend>>,
    last_used: Mutex<Instant>,
    /// Work that must keep the backend up between requests (an app update holding its lease).
    holds: AtomicUsize,
    /// Only a Notion page needs to keep the management process running.
    active: AtomicBool,
}
pub type SharedBackend = Arc<Notion>;

/// Keeps the backend running while alive.
pub struct Hold(SharedBackend);
impl Drop for Hold { fn drop(&mut self) { self.0.holds.fetch_sub(1, Ordering::SeqCst); self.0.touch(); } }

impl Notion {
    fn set_active(&self, active: bool) {
        if self.active.swap(active, Ordering::AcqRel) != active { self.touch(); }
    }

    fn touch(&self) { if let Ok(mut at) = self.last_used.lock() { *at = Instant::now(); } }

    pub fn hold(self: &Arc<Self>) -> Hold { self.holds.fetch_add(1, Ordering::SeqCst); Hold(self.clone()) }

    /// One request at a time, as before; starts the backend when it is not running.
    pub fn request(&self, method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
        let mut slot = self.backend.lock().map_err(|_| "Backend lock unavailable.")?;
        self.touch();
        let alive = slot.as_mut().is_some_and(|b| matches!(b.child.try_wait(), Ok(None)));
        if !alive { *slot = Some(Backend::spawn(&self.runtime, &self.data, self.data.join("registry.db").exists())?); }
        let backend = slot.as_mut().expect("backend started above");
        let result = backend.request(method, params);
        // A backend that stopped answering is replaced on the next request instead of asking for an app restart.
        if backend.broken { *slot = None; }
        self.touch();
        result
    }

    pub fn shutdown(&self) {
        if let Ok(mut slot) = self.backend.lock() { slot.take(); }
    }

    fn stop_if_idle(&self, delay:Duration) {
        if self.holds.load(Ordering::SeqCst) > 0 { return; }
        if self.last_used.lock().map(|at| at.elapsed() < delay).unwrap_or(true) { return; }
        let Ok(mut slot) = self.backend.try_lock() else { return }; // a request is running
        if self.holds.load(Ordering::SeqCst) > 0 ||
            self.last_used.lock().map(|at| at.elapsed() < delay).unwrap_or(true) { return; }
        let Some(backend) = slot.as_mut() else { return };
        // A Notion sign-in waits for the browser on the backend's local callback port.
        let phase = backend.request("oauth_status", serde_json::Value::Null).ok().and_then(|v| v["data"]["phase"].as_str().map(String::from));
        if matches!(phase.as_deref(), Some("awaiting" | "exchanging")) { drop(slot); self.touch(); return; }
        if self.holds.load(Ordering::SeqCst) == 0 &&
            self.last_used.lock().is_ok_and(|at| at.elapsed() >= delay) { slot.take(); }
    }
}

pub struct Backend {
    child: Child,
    input: ChildStdin,
    output: mpsc::Receiver<String>,
    sequence: u64,
    broken: bool,
}
impl Backend {
    fn spawn(runtime: &Path, data: &Path, resumed: bool) -> Result<Self, String> {
        let mut command = Command::new(runtime.join("lv999-node.exe"));
        command.arg(runtime.join("backend.mjs")).args(["management", "--data-dir"]).arg(data)
            .env("LV999_DESKTOP_PID",std::process::id().to_string())
            .env("LV999_BACKEND_RESUMED", if resumed { "1" } else { "0" })
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_| "Bundled backend could not start. Reinstall DeskPet LV999.".to_string())?;
        let input = child.stdin.take().ok_or("Backend input pipe unavailable.")?;
        let output = child.stdout.take().ok_or("Backend output pipe unavailable.")?;
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                match line { Ok(line) => { if send.send(line).is_err() { break; } }, Err(_) => break }
            }
        });
        Ok(Self { child, input, output: receive, sequence: 0, broken: false })
    }
    /// A failure that leaves the conversation out of step marks the backend broken.
    fn request(&mut self, method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
        self.sequence += 1;
        let request = serde_json::json!({"id": self.sequence, "method": method, "params": params});
        if writeln!(self.input, "{request}").and_then(|_| self.input.flush()).is_err() {
            self.broken = true;
            return Err("The Notion backend had stopped. Retry; it starts again automatically.".into());
        }
        // Identity + read probe + vault round-trip + compensation each have bounded waits.
        let timeout = if matches!(method, "execute_mutation" | "prepare_mutation" | "content_read" | "setup_message_board") { 180 }
            else if matches!(method, "connect_workspace" | "reauthorize_workspace" | "test_client" | "refresh_oauth") { 120 } else { 60 };
        let Ok(line) = self.output.recv_timeout(Duration::from_secs(timeout)) else {
            self.broken = true;
            return Err("Backend response timed out. The operation result is unknown; refresh before retrying.".into());
        };
        let Ok(response) = serde_json::from_str::<serde_json::Value>(&line) else { self.broken = true; return Err("Backend protocol error. Retry.".into()) };
        if response["id"].as_u64() != Some(self.sequence) { self.broken = true; return Err("Backend response mismatch. Retry.".into()); }
        response.get("result").cloned().ok_or("Backend rejected the management request.".into())
    }
}
impl Drop for Backend {
    fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}

#[tauri::command]
pub fn notion_active(window: tauri::WebviewWindow, state: tauri::State<'_, SharedBackend>, active: bool) {
    if window.label() == "main" { state.set_active(active); }
}

pub fn console_closed(app: &AppHandle) {
    if let Some(state) = app.try_state::<SharedBackend>() { state.set_active(false); }
}

#[tauri::command]
pub async fn backend_snapshot(state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut snapshot = backend.request("snapshot", serde_json::Value::Null)?;
        if let Some(diagnostics) = snapshot["diagnostics"].as_array_mut() {
            diagnostics.push(serde_json::json!({"key":"webview", "label":"Windows WebView2", "status":"pass", "detail":"Native IPC handshake received from the desktop webview"}));
        }
        Ok(snapshot)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn verify_workspace(workspace_id: String, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request("verify_workspace", serde_json::json!({"workspace_id":workspace_id}))
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn connect_workspace(input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request("connect_workspace", input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn reauthorize_workspace(input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request("reauthorize_workspace", input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn page_route_request(method: String, input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    if !matches!(method.as_str(), "browse_pages" | "inspect_page" | "save_project" | "resolve_project") {
        return Err("Unsupported page/routing operation.".into());
    }
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request(&method, input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn client_request(method: String, input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    if !matches!(method.as_str(), "detect_clients" | "generate_client_config" | "preview_client_config" | "apply_client_config" | "test_client") {
        return Err("Unsupported client operation.".into());
    }
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request(&method, input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub async fn oauth_request(method: String, input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    if !matches!(method.as_str(), "oauth_status" | "configure_oauth" | "start_oauth" | "cancel_oauth" | "refresh_oauth") {
        return Err("Unsupported OAuth operation.".into());
    }
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request(&method, input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}

#[tauri::command]
pub fn open_notion_authorization(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|_| "Invalid Notion authorization URL.")?;
    let pairs: Vec<_> = parsed.query_pairs().collect();
    let value = |key: &str| pairs.iter().find(|(name, _)| name.as_ref() == key).map(|(_, value)| value.as_ref());
    if parsed.scheme() != "https" || parsed.host_str() != Some("api.notion.com") || parsed.port().is_some()
        || parsed.path() != "/v1/oauth/authorize" || !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some()
        || pairs.len() != 5 || value("response_type") != Some("code") || value("owner") != Some("user")
        || value("redirect_uri") != Some("http://localhost:8765/oauth/notion/callback")
        || !value("client_id").is_some_and(|v| v.len() == 36 && v.chars().all(|c| c.is_ascii_hexdigit() || c == '-'))
        || !value("state").is_some_and(|v| v.len() == 43 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')) {
        return Err("Invalid Notion authorization URL.".into());
    }
    let system = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows"));
    let mut command = Command::new(system.join("System32").join("rundll32.exe"));
    command.args(["url.dll,FileProtocolHandler", &url]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    command.spawn().map(|_| ()).map_err(|_| "The browser could not be opened. Retry from DeskPet LV999.".into())
}

#[tauri::command]
pub async fn content_request(method: String, input: serde_json::Value, state: tauri::State<'_, SharedBackend>) -> Result<serde_json::Value, String> {
    if !matches!(method.as_str(), "content_read" | "set_workspace_writes" | "prepare_mutation" | "approve_mutation" | "execute_mutation" | "mutation_status" | "pending_mutations" | "list_message_boards" | "setup_message_board" | "set_board_posting") {
        return Err("Unsupported content operation.".into());
    }
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        backend.request(&method, input)
    }).await.map_err(|_| "Backend worker failed.".to_string())?
}
