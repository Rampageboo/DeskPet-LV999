// Local executor: MCP clients run the bundled Node backend themselves (`executor-mcp`); jobs outlive this app.
// The host only adds two things: a loopback notice port so a job runner or a pending confirmation can make the
// pet speak, and one-shot commands for the console page.
use std::{io::{BufRead, BufReader, Read, Write}, net::TcpListener, process::Stdio, time::Duration};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

const COMMANDS: &[&str] = &["status", "stop-all", "resume", "stop", "set-root", "remove-root", "confirm-run",
    "set-token", "clear-token", "token-status", "registration", "register", "unregister"];

pub fn setup(app: &AppHandle) {
    let Ok(data) = app.path().app_local_data_dir() else { return };
    let directory = data.join("executor");
    let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) else { return };
    let Ok(port) = listener.local_addr().map(|address| address.port()) else { return };
    // Only processes of this Windows account can read the token; anything else on the port is ignored.
    let token = uuid::Uuid::new_v4().to_string();
    if std::fs::create_dir_all(&directory).is_err()
        || std::fs::write(directory.join("host.json"), json!({ "port": port, "token": token }).to_string()).is_err() { return }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("executor-notices".into()).spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut line = String::new();
            if BufReader::new(stream.take(4096)).read_line(&mut line).is_err() { continue }
            let Ok(notice) = serde_json::from_str::<Value>(&line) else { continue };
            if notice["token"].as_str() != Some(token.as_str()) { continue }
            if let Some(text) = notice["text"].as_str() { crate::pet::alert(&app, text); }
        }
    });
}

/// Runs `backend.mjs executor <command>` once and returns its JSON. `input` is piped to stdin (the token to store).
#[tauri::command]
pub async fn executor_request(app: AppHandle, command: String, args: Vec<String>, input: Option<String>) -> Result<Value, String> {
    if !COMMANDS.contains(&command.as_str()) { return Err("Unknown executor command.".into()); }
    let runtime = crate::runtime::runtime_dir(&app)?;
    let data = app.path().app_local_data_dir().map_err(|_| "Application data directory unavailable.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut node = crate::runtime::hidden(runtime.join("lv999-node.exe"));
        node.arg(runtime.join("backend.mjs")).args(["executor", "--data-dir"]).arg(&data).arg(&command).args(&args)
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH").stdin(Stdio::piped()).stdout(Stdio::piped());
        let mut child = node.spawn().map_err(|_| "执行器组件无法启动，请重新安装 DeskPet LV999。".to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            if let Some(text) = &input { let _ = stdin.write_all(text.as_bytes()); }
        }
        let output = child.wait_with_output().map_err(|_| "执行器没有返回结果。".to_string())?;
        let value: Value = serde_json::from_slice(&output.stdout).map_err(|_| "执行器返回了无法识别的结果。".to_string())?;
        match value["error"].as_str() { Some(error) => Err(error.to_string()), None => Ok(value) }
    }).await.map_err(|_| "执行器请求被中断。".to_string())?
}
