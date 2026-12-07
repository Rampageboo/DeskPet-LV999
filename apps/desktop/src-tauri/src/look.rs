// The pet's look: the built-in placeholder, or a character pack from the user's own pets folder.
//
// A pack is `<app local data>/pets/<id>/pack.json` plus one folder of frames per animation (format in
// docs/plans/2026-12-08-pet-character-pack.md). Packs never ship with the app: third-party characters stay on the
// user's machine. Frames are served by the `petpack` protocol, which only reads files inside the active pack.
use std::{fs, path::{Path, PathBuf}, sync::Mutex};
use serde_json::{json, Map, Value};
use tauri::{http::{header::CONTENT_TYPE, Response, StatusCode}, AppHandle, Emitter, Manager, UriSchemeContext, Wry};

pub const SCHEME: &str = "petpack";
const STATES: &[&str] = &["idle", "fidget", "sleep", "happy", "worried", "poke", "drag", "land"];
const IMAGES: &[(&str, &str)] = &[("png", "image/png"), ("webp", "image/webp"), ("gif", "image/gif"), ("svg", "image/svg+xml")];
const MAX_FRAMES: usize = 600;
/// The built-in placeholder's size, in logical pixels.
pub const BUILTIN: (u32, u32) = (150, 140);

#[derive(Clone)]
struct Pack { id: String, dir: PathBuf, width: u32, height: u32, view: Value }

#[derive(Default)]
pub struct Look { active: Mutex<Option<Pack>> }

fn packs_dir(app: &AppHandle) -> Option<PathBuf> { app.path().app_local_data_dir().ok().map(|d| d.join("pets")) }
fn choice_path(app: &AppHandle) -> Option<PathBuf> { app.path().app_local_data_dir().ok().map(|d| d.join("pet-look.json")) }

fn safe_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `idle`, or `idle-<variant>`: an animation's state, if its name is one.
fn state_of(name: &str) -> Option<&'static str> {
    let (state, variant) = name.split_once('-').map_or((name, None), |(s, v)| (s, Some(v)));
    if variant.is_some_and(|v| !safe_name(v)) { return None; }
    STATES.iter().copied().find(|s| *s == state)
}

pub fn setup(app: &AppHandle) {
    app.manage(Look::default());
    let chosen = choice_path(app).and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["pack"].as_str().map(str::to_string));
    if let Some(id) = chosen {
        // A pack that disappeared or broke falls back to the built-in look.
        *app.state::<Look>().active.lock().unwrap() = load(app, &id).ok();
    }
}

/// The installed packs that load: (id, display name).
pub fn list(app: &AppHandle) -> Vec<(String, String)> {
    let Some(dir) = packs_dir(app) else { return Vec::new() };
    let mut packs: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten()
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .filter_map(|id| load(app, &id).ok().map(|pack| (id, pack.view["name"].as_str().unwrap_or("").to_string())))
        .collect();
    packs.sort();
    packs
}

pub fn active_id(app: &AppHandle) -> Option<String> { app.state::<Look>().active.lock().unwrap().as_ref().map(|p| p.id.clone()) }

/// The pet's size in logical pixels for the active look.
pub fn size(app: &AppHandle) -> (u32, u32) {
    app.try_state::<Look>().and_then(|look| look.active.lock().unwrap().as_ref().map(|p| (p.width, p.height))).unwrap_or(BUILTIN)
}

/// Switch to a pack (or the built-in look with `None`), remember the choice and tell the pet window.
pub fn choose(app: &AppHandle, id: Option<&str>) -> Result<(), String> {
    let pack = id.map(|id| load(app, id)).transpose()?;
    *app.state::<Look>().active.lock().unwrap() = pack;
    if let Some(path) = choice_path(app) {
        if let Some(dir) = path.parent() { let _ = fs::create_dir_all(dir); }
        let _ = fs::write(path, json!({"pack": id}).to_string());
    }
    crate::pet::fit_to_look(app);
    let _ = app.emit_to(crate::pet::PET, "pet://look", look_view(app));
    Ok(())
}

/// Open the pets folder in Explorer, creating it first.
pub fn open_folder(app: &AppHandle) {
    use tauri_plugin_opener::OpenerExt;
    if let Some(dir) = packs_dir(app) {
        let _ = fs::create_dir_all(&dir);
        let _ = app.opener().open_path(dir.to_string_lossy(), None::<&str>);
    }
}

fn look_view(app: &AppHandle) -> Value {
    app.state::<Look>().active.lock().unwrap().as_ref().map(|p| p.view.clone()).unwrap_or(Value::Null)
}

/// The active pack for the pet window, or null for the built-in look.
#[tauri::command]
pub fn pet_look(app: AppHandle) -> Value { look_view(&app) }

fn load(app: &AppHandle, id: &str) -> Result<Pack, String> {
    if !safe_name(id) { return Err("Pack folder names may only use letters, digits, - and _.".into()); }
    let dir = packs_dir(app).ok_or("App data folder unavailable.")?.join(id);
    let dir = dir.canonicalize().map_err(|_| format!("Pack {id} not found."))?;
    let manifest: Value = serde_json::from_slice(&fs::read(dir.join("pack.json")).map_err(|_| format!("{id}: pack.json missing."))?)
        .map_err(|e| format!("{id}: pack.json is not valid JSON ({e})."))?;
    parse(id, &dir, &manifest, &base_url(id))
}

#[cfg(windows)]
fn base_url(id: &str) -> String { format!("http://{SCHEME}.localhost/{id}/") }
#[cfg(not(windows))]
fn base_url(id: &str) -> String { format!("{SCHEME}://localhost/{id}/") }

/// Validate a manifest and list each animation's frames, as URLs under `base`.
fn parse(id: &str, dir: &Path, manifest: &Value, base: &str) -> Result<Pack, String> {
    if manifest["format"].as_u64() != Some(1) { return Err(format!("{id}: unsupported pack format (expected 1).")); }
    let size = |key: &str, default: u32| match manifest.get(key) {
        None => Ok(default),
        Some(v) => v.as_u64().filter(|n| (60..=320).contains(n)).map(|n| n as u32).ok_or(format!("{id}: {key} must be 60–320.")),
    };
    let (width, height) = (size("width", BUILTIN.0)?, size("height", BUILTIN.1)?);
    let name = manifest["name"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or(id).trim().to_string();
    let animations = manifest["animations"].as_object().ok_or(format!("{id}: animations missing."))?;
    let mut out = Map::new();
    for (key, spec) in animations {
        if state_of(key).is_none() { return Err(format!("{id}: unknown animation {key}.")); }
        let folder = spec["frames"].as_str().filter(|f| safe_name(f)).ok_or(format!("{id}: {key}.frames must be a folder name."))?;
        let fps = match spec.get("fps") { None => 12, Some(v) => v.as_u64().filter(|n| (1..=60).contains(n)).ok_or(format!("{id}: {key}.fps must be 1–60."))? };
        let frames = frames_in(&dir.join(folder));
        if frames.is_empty() { return Err(format!("{id}: no frames in {folder}.")); }
        if frames.len() > MAX_FRAMES { return Err(format!("{id}: {folder} has more than {MAX_FRAMES} frames.")); }
        let urls: Vec<String> = frames.iter().map(|f| format!("{base}{folder}/{f}")).collect();
        let mut entry = json!({"fps": fps, "frames": urls});
        if let Some(looped) = spec.get("loop") { entry["loop"] = Value::Bool(looped.as_bool().ok_or(format!("{id}: {key}.loop must be true or false."))?); }
        out.insert(key.clone(), entry);
    }
    if !out.contains_key("idle") { return Err(format!("{id}: an idle animation is required.")); }
    let view = json!({"id": id, "name": name, "width": width, "height": height, "animations": out});
    Ok(Pack { id: id.to_string(), dir: dir.to_path_buf(), width, height, view })
}

/// Image files in a folder, sorted by name.
fn frames_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder).into_iter().flatten().flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|n| mime_of(n).is_some() && safe_file(n))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

fn safe_file(name: &str) -> bool { !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) }

fn mime_of(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    IMAGES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

/// `petpack` protocol: `<id>/<folder>/<file>` from the active pack only.
pub fn serve(ctx: UriSchemeContext<'_, Wry>, request: tauri::http::Request<Vec<u8>>) -> Response<Vec<u8>> {
    let refuse = |status: StatusCode| Response::builder().status(status).body(Vec::new()).unwrap();
    let path = request.uri().path().trim_start_matches('/').to_string();
    let parts: Vec<&str> = path.split('/').collect();
    let [id, folder, file] = parts[..] else { return refuse(StatusCode::NOT_FOUND) };
    let Some(pack) = ctx.app_handle().try_state::<Look>().and_then(|look| look.active.lock().unwrap().clone()) else { return refuse(StatusCode::NOT_FOUND) };
    if pack.id != id || !safe_name(folder) || !safe_file(file) { return refuse(StatusCode::NOT_FOUND); }
    let Some(mime) = mime_of(file) else { return refuse(StatusCode::NOT_FOUND) };
    let target = pack.dir.join(folder).join(file);
    // Refuse anything that resolves outside the pack (links included).
    match target.canonicalize() {
        Ok(real) if real.starts_with(&pack.dir) => match fs::read(&real) {
            Ok(bytes) => Response::builder().header(CONTENT_TYPE, mime).header("Cache-Control", "max-age=3600").body(bytes).unwrap(),
            Err(_) => refuse(StatusCode::NOT_FOUND),
        },
        _ => refuse(StatusCode::NOT_FOUND),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lv999-look-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("idle")).unwrap();
        for f in ["0002.png", "0001.png", "notes.txt"] { fs::write(dir.join("idle").join(f), b"x").unwrap(); }
        dir
    }

    #[test]
    fn reads_a_minimal_pack() {
        let dir = pack_dir("ok");
        let manifest = json!({"format": 1, "name": "Test", "width": 180, "animations": {"idle": {"frames": "idle", "fps": 10}}});
        let pack = parse("test", &dir, &manifest, "http://petpack.localhost/test/").unwrap();
        assert_eq!((pack.width, pack.height), (180, BUILTIN.1));
        assert_eq!(pack.view["animations"]["idle"]["frames"], json!(["http://petpack.localhost/test/idle/0001.png", "http://petpack.localhost/test/idle/0002.png"]));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_bad_packs() {
        let dir = pack_dir("bad");
        let base = "http://petpack.localhost/t/";
        let without_idle = json!({"format": 1, "animations": {"sleep": {"frames": "idle"}}});
        assert!(parse("t", &dir, &without_idle, base).is_err());
        let escaping = json!({"format": 1, "animations": {"idle": {"frames": "../idle"}}});
        assert!(parse("t", &dir, &escaping, base).is_err());
        let unknown = json!({"format": 1, "animations": {"idle": {"frames": "idle"}, "dance": {"frames": "idle"}}});
        assert!(parse("t", &dir, &unknown, base).is_err());
        let huge = json!({"format": 1, "width": 2000, "animations": {"idle": {"frames": "idle"}}});
        assert!(parse("t", &dir, &huge, base).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn knows_states_and_variants() {
        assert_eq!(state_of("idle"), Some("idle"));
        assert_eq!(state_of("idle-2"), Some("idle"));
        assert_eq!(state_of("fidget-stretch"), Some("fidget"));
        assert_eq!(state_of("idle-../x"), None);
        assert_eq!(state_of("walk"), None);
    }
}
