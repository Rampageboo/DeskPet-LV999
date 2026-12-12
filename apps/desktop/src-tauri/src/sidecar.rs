// A long-running helper process that speaks JSON lines on stdin/stdout:
//   requests  {"id":n,"method":"...","params":{...}}
//   responses {"id":n,"result":...} or {"id":n,"error":"..."}
//   events    {"event":"ready"|"fatal"|..., ...}  -> forwarded to every window on the module's channel
// Closing stdin asks the helper to shut down; it is killed if it does not exit in time.
use std::{collections::HashMap, io::{BufRead, BufReader, Write}, process::{Child, ChildStdin, Command, Stdio},
    sync::{atomic::{AtomicU64, Ordering}, mpsc, Arc, Mutex}, time::{Duration, Instant}};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

type Reply = Result<Value, String>;

pub struct Sidecar {
    label: &'static str,
    child: Mutex<Child>,
    input: Mutex<Option<ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, mpsc::Sender<Reply>>>>,
    next: AtomicU64,
    status: Arc<Mutex<Value>>,
}

impl Sidecar {
    pub fn spawn(app: &AppHandle, label: &'static str, channel: &'static str, mut command: Command) -> Result<Arc<Self>, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped());
        let mut child = command.spawn().map_err(|_| format!("{label} could not start."))?;
        let input = child.stdin.take().ok_or(format!("{label} input is unavailable."))?;
        let output = child.stdout.take().ok_or(format!("{label} output is unavailable."))?;
        let sidecar = Arc::new(Self {
            label, child: Mutex::new(child), input: Mutex::new(Some(input)),
            pending: Default::default(), next: AtomicU64::new(0), status: Arc::new(Mutex::new(json!({"state": "starting"}))),
        });
        let (pending, status, app) = (sidecar.pending.clone(), sidecar.status.clone(), app.clone());
        std::thread::Builder::new().name(format!("{label} reader")).spawn(move || {
            for line in BufReader::new(output).lines() {
                let Ok(line) = line else { break };
                let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(id) = message.get("id").and_then(Value::as_u64) {
                    if let Some(reply) = pending.lock().unwrap().remove(&id) {
                        let _ = reply.send(match message.get("error") {
                            Some(error) => Err(error.as_str().unwrap_or("Request failed.").to_string()),
                            None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                        });
                    }
                    continue;
                }
                match message["event"].as_str() {
                    Some("ready") => *status.lock().unwrap() = json!({"state": "ready"}),
                    Some("fatal") => *status.lock().unwrap() = json!({"state": "failed", "code": message["code"], "message": message["message"]}),
                    _ => {}
                }
                if channel == crate::shelf::CHANNEL { crate::native::shelf_event(&app, &message); }
                let _ = app.emit(channel, &message);
            }
            for (_, reply) in pending.lock().unwrap().drain() { let _ = reply.send(Err(format!("{label} stopped."))); }
            let mut current = status.lock().unwrap();
            if current["state"] != "failed" { *current = json!({"state": "stopped", "message": format!("{label} stopped.")}); }
            let _ = app.emit(channel, json!({"event": "stopped", "status": *current}));
        }).map_err(|_| format!("{label} reader could not start."))?;
        Ok(sidecar)
    }

    pub fn status(&self) -> Value { self.status.lock().unwrap().clone() }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Reply {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (send, receive) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, send);
        let line = json!({"id": id, "method": method, "params": params}).to_string();
        let written = match self.input.lock().unwrap().as_mut() {
            Some(input) => writeln!(input, "{line}").and_then(|_| input.flush()).is_ok(),
            None => false,
        };
        if !written {
            self.pending.lock().unwrap().remove(&id);
            return Err(format!("{} is not running.", self.label));
        }
        receive.recv_timeout(timeout).unwrap_or_else(|_| {
            self.pending.lock().unwrap().remove(&id);
            Err(format!("{} did not answer in time.", self.label))
        })
    }

    /// Close stdin so the helper can finish cleanly, then make sure it is gone.
    pub fn stop(&self, grace: Duration) {
        self.input.lock().unwrap().take();
        let deadline = Instant::now() + grace;
        let mut child = self.child.lock().unwrap();
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) { return; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}
