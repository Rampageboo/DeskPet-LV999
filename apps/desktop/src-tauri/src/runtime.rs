// Bundled helper programs live in `runtime/` beside the app (or in the source tree for debug builds).
use std::{path::PathBuf, process::{Command, Stdio}};
use tauri::{AppHandle, Manager};

pub fn runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) { return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtime")); }
    app.path().resource_dir().map(|dir| dir.join("runtime")).map_err(|_| "Application resources are unavailable.".into())
}

/// A bundled program, if it was staged into the runtime directory.
pub fn bundled(app: &AppHandle, file: &str) -> Option<PathBuf> {
    runtime_dir(app).ok().map(|dir| dir.join(file)).filter(|path| path.is_file())
}

/// A command for a background helper: no console window, no inherited stderr.
pub fn hidden(program: impl Into<PathBuf>) -> Command {
    let mut command = Command::new(program.into());
    command.stderr(Stdio::null());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    command
}
