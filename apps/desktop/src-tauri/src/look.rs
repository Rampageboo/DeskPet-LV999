// The pet's look: an embedded companion or a character pack from the user's own pets folder.
//
// A pack is `<app local data>/pets/<id>/pack.json` plus one folder of frames per animation (format in
// docs/plans/2026-12-08-pet-character-pack.md). Packs never ship with the app: third-party characters stay on the
// user's machine. The console has static thumbnails and one revocable animated preview.
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::{
    http::{header::CONTENT_TYPE, Response, StatusCode},
    AppHandle, Emitter, Manager, UriSchemeContext, Wry,
};

pub const SCHEME: &str = "petpack";
const STATES: &[&str] =
    &["idle", "fidget", "sleep", "happy", "worried", "poke", "drag", "land", "hover", "petting"];
const IMAGES: &[(&str, &str)] =
    &[("png", "image/png"), ("webp", "image/webp"), ("gif", "image/gif"), ("svg", "image/svg+xml")];
const MAX_FRAMES: usize = 600;
/// Moments the pet may say something about; a pack's `lines` gives its own words for any of them.
const LINE_EVENTS: &[&str] = &["greet", "chat", "night", "happy", "petting", "drag", "land", "wake", "sleep"];
const MAX_LINES: usize = 50;
const MAX_LINE_CHARS: usize = 60;
/// The built-in placeholder's size, in logical pixels.
pub const BUILTIN: (u32, u32) = (150, 140);

pub(crate) struct Pack {
    id: String,
    dir: PathBuf,
    pub width: u32,
    pub height: u32,
    pub view: Value,
}

// Empty ID retains the original cat. The @ prefix cannot collide with a local folder name.
pub static BUILTINS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/pet/builtins.json")).expect("built-in pet catalog")
});

#[derive(Default)]
struct Selection {
    builtin: usize,
    pack: Option<Arc<Pack>>,
}
#[derive(Clone)]
struct Cover {
    dir: PathBuf,
    folder: String,
    file: String,
}

#[derive(Default)]
struct Preview {
    token: String,
    frames: Vec<Cover>,
}

#[derive(Default)]
pub struct Look {
    active: Mutex<Selection>,
    covers: Mutex<HashMap<String, Cover>>,
    preview: Mutex<Preview>,
}

fn select(app: &AppHandle, id: &str) -> Result<Selection, String> {
    if let Some(builtin) = BUILTINS.iter().position(|entry| entry["id"] == id) {
        return Ok(Selection { builtin, pack: None });
    }
    Ok(Selection { builtin: 0, pack: Some(Arc::new(load(app, id)?)) })
}

pub fn builtin(app: &AppHandle) -> &'static str {
    let index = app.state::<Look>().active.lock().unwrap().builtin;
    BUILTINS[index]["id"].as_str().unwrap_or_default()
}

fn packs_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("pets"))
}
fn choice_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("pet-look.json"))
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `idle`, or `idle-<variant>`: an animation's state, if its name is one.
fn state_of(name: &str) -> Option<&'static str> {
    let (state, variant) = name.split_once('-').map_or((name, None), |(s, v)| (s, Some(v)));
    if variant.is_some_and(|v| !safe_name(v)) {
        return None;
    }
    STATES.iter().copied().find(|s| *s == state)
}

pub fn setup(app: &AppHandle) {
    app.manage(Look::default());
    let chosen = choice_path(app)
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["pack"].as_str().map(str::to_string));
    if let Some(id) = chosen {
        // A pack that disappeared or broke falls back to the built-in look.
        *app.state::<Look>().active.lock().unwrap() = select(app, &id).unwrap_or_default();
    }
}

/// The installed packs that load: (id, display name).
pub fn list(app: &AppHandle) -> Vec<(String, String)> {
    installed(app)
        .filter_map(|(id, pack)| pack.ok().map(|p| (id, p.view["name"].as_str().unwrap_or("").to_owned())))
        .collect()
}

fn installed(app: &AppHandle) -> impl Iterator<Item = (String, Result<Pack, String>)> + '_ {
    let mut ids: Vec<String> = packs_dir(app)
        .and_then(|dir| fs::read_dir(dir).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|ty| ty.is_dir()))
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .collect();
    ids.sort();
    ids.into_iter().map(move |id| {
        let result = load(app, &id);
        (id, result)
    })
}

fn cover(pack: &Pack) -> Option<Cover> {
    let url = pack.view["animations"]["idle"]["frames"][0].as_str()?;
    let (folder, file) = url.strip_prefix(&base_url(&pack.id))?.split_once('/')?;
    frame_path(&pack.dir, folder, file)?;
    Some(Cover { dir: pack.dir.clone(), folder: folder.into(), file: file.into() })
}

/// Issue expiring thumbnail URLs for the first idle image of each valid local pack.
/// The grid doesn't receive the animation manifests.
pub fn library(app: &AppHandle) -> Value {
    let mut covers = HashMap::new();
    let mut cards = Vec::new();
    let mut errors = Vec::new();
    let mut labels = Vec::new();
    for (id, result) in installed(app) {
        let pack = match result {
            Ok(pack) => pack,
            Err(e) => {
                errors.push(json!({"id":id,"reason":e}));
                continue;
            }
        };
        let name = pack.view["name"].as_str().unwrap_or(&id).to_owned();
        let preview = cover(&pack).map(|cover| {
            let token = uuid::Uuid::new_v4().simple().to_string();
            let url = format!("{}{}", base_url("cover"), token);
            covers.insert(token, cover);
            url
        });
        let idle = &pack.view["animations"]["idle"];
        cards.push(json!({"id":id,"name":name,"frame":preview,"width":pack.width,"height":pack.height,
            "frames":idle["frames"].as_array().map_or(0,Vec::len),"group":pack.view["group"],
            "animations":pack.view["animations"].as_object().map_or(0,Map::len),
            "transitions":pack.view["transitions"].as_object().map_or(0,Map::len),"png":pack.png_only()}));
        labels.push((id, name));
    }
    *app.state::<Look>().covers.lock().unwrap() = covers;
    crate::native::tray::update_packs(app, labels);
    json!({"packs":cards,"errors":errors})
}

pub fn active(app: &AppHandle) -> Option<Arc<Pack>> {
    app.state::<Look>().active.lock().unwrap().pack.clone()
}

impl Pack {
    pub fn png_only(&self) -> bool {
        ["animations", "transitions"].iter().all(|field| {
            self.view[*field].as_object().unwrap().values().all(|clip| {
                clip["frames"].as_array().is_some_and(|frames| {
                    frames.iter().all(|url| url.as_str().and_then(mime_of) == Some("image/png"))
                })
            })
        })
    }

    /// Use the very same constrained paths as the web renderer. Limit input before decoding.
    pub fn png_bytes(&self, url: &str) -> Option<Vec<u8>> {
        let (folder, file) = url.strip_prefix(&base_url(&self.id))?.split_once('/')?;
        if mime_of(file) != Some("image/png") {
            return None;
        }
        let mut bytes = Vec::new();
        const LIMIT: u64 = 16 * 1024 * 1024;
        fs::File::open(frame_path(&self.dir, folder, file)?)
            .ok()?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        (bytes.len() as u64 <= LIMIT).then_some(bytes)
    }
}

/// The settings page and tray only need one thumbnail.
pub fn preview(app: &AppHandle) -> Value {
    let look = app.state::<Look>();
    let active = look.active.lock().unwrap();
    match active.pack.as_ref() {
        Some(pack) => {
            json!({"id": pack.id, "name": pack.view["name"], "frame": pack.view["animations"]["idle"]["frames"][0],
            "width": pack.width, "height": pack.height, "lighting":pack.view["lighting"]})
        }
        None => {
            json!({"id": BUILTINS[active.builtin]["id"], "name": BUILTINS[active.builtin]["name"], "frame": null,
            "width": BUILTIN.0, "height": BUILTIN.1})
        }
    }
}

/// The pet's size in logical pixels for the active look.
pub fn size(app: &AppHandle) -> (u32, u32) {
    app.try_state::<Look>()
        .and_then(|look| look.active.lock().unwrap().pack.as_ref().map(|p| (p.width, p.height)))
        .unwrap_or(BUILTIN)
}

/// Switch to a pack (or the built-in look with `None`), remember the choice and tell the pet window.
pub fn choose(app: &AppHandle, id: Option<&str>) -> Result<(), String> {
    let selection = select(app, id.unwrap_or_default())?;
    let path = choice_path(app).ok_or("无法找到桌宠数据目录。")?;
    let temporary = path.with_extension("tmp");
    fs::create_dir_all(path.parent().unwrap())
        .and_then(|_| fs::write(&temporary, json!({"pack": id}).to_string()))
        .and_then(|_| fs::rename(temporary, path))
        .map_err(|_| "无法保存形象选择。")?;
    activate(app, selection);
    Ok(())
}

fn activate(app: &AppHandle, selection: Selection) {
    *app.state::<Look>().active.lock().unwrap() = selection;
    if app.get_webview_window(crate::pet::PET).is_some() {
        let _ = app.emit_to(crate::pet::PET, "pet://look", look_view(app));
    }
}

/// Validate the alternate set before persisting the preference or switching renderers.
pub fn relight(app: &AppHandle, original: bool) -> Result<impl FnOnce(), String> {
    let current = active(app).filter(|p| !p.view["lighting"].is_null()).ok_or("这个形象没有备用光照。")?;
    let next = load_style(app, &current.id, original)?;
    let app = app.clone();
    Ok(move || activate(&app, Selection { builtin: 0, pack: Some(Arc::new(next)) }))
}

/// Open the pets folder in Explorer, creating it first.
pub fn open_folder(app: &AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = packs_dir(app).ok_or("无法找到角色包目录。")?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建角色包目录。")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|_| "无法打开角色包目录。".into())
}

fn look_view(app: &AppHandle) -> Value {
    active(app).map(|p| p.view.clone()).unwrap_or(Value::Null)
}

/// The active pack for the pet window, or null for the built-in look.
#[tauri::command]
pub fn pet_look(app: AppHandle) -> Value {
    look_view(&app)
}

impl Preview {
    /// Replace declared URLs with opaque indexes. Neither the ID nor a guessed
    /// relative path can be used to read a file through this endpoint.
    fn scope(&mut self, mut pack: Pack) -> Result<Value, String> {
        let base = base_url(&pack.id);
        let sample = base_url("sample");
        for field in ["animations", "transitions"] {
            for clip in pack.view[field].as_object_mut().unwrap().values_mut() {
                for frame in clip["frames"].as_array_mut().unwrap() {
                    let (folder, file) = frame
                        .as_str()
                        .and_then(|s| s.strip_prefix(&base))
                        .and_then(|s| s.split_once('/'))
                        .ok_or("无效的预览帧。")?;
                    let url = format!("{sample}{}-{}", self.token, self.frames.len());
                    self.frames.push(Cover {
                        dir: pack.dir.clone(),
                        folder: folder.into(),
                        file: file.into(),
                    });
                    *frame = Value::String(url);
                }
            }
        }
        Ok(pack.view)
    }

    fn get(&self, key: &str) -> Option<Cover> {
        let (token, index) = key.split_once('-')?;
        if token != self.token {
            return None;
        }
        self.frames.get(index.parse::<usize>().ok()?).cloned()
    }
}

#[tauri::command]
pub async fn pet_preview(app: AppHandle, window: tauri::WebviewWindow, id: String) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("请从图鉴预览桌宠。".into());
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    *app.state::<Look>().preview.lock().unwrap() = Preview { token: token.clone(), frames: Vec::new() };
    tauri::async_runtime::spawn_blocking(move || {
        let mut sample = Preview { token, frames: Vec::new() };
        let view = sample.scope(load(&app, &id)?)?;
        let look = app.state::<Look>();
        let mut slot = look.preview.lock().unwrap();
        if slot.token != sample.token {
            return Err("预览已关闭。".to_string());
        }
        let result = json!({"token":sample.token, "look":view});
        *slot = sample;
        Ok(result)
    })
    .await
    .map_err(|_| "无法加载角色预览。")?
}

#[tauri::command]
pub fn pet_preview_close(app: AppHandle, window: tauri::WebviewWindow, token: String) {
    if window.label() != "main" {
        return;
    }
    let look = app.state::<Look>();
    let mut slot = look.preview.lock().unwrap();
    if slot.token == token {
        *slot = Preview::default();
    }
}

pub fn clear_previews(app: &AppHandle) {
    let look = app.state::<Look>();
    *look.preview.lock().unwrap() = Preview::default();
    look.covers.lock().unwrap().clear();
}

fn load(app: &AppHandle, id: &str) -> Result<Pack, String> {
    let original = crate::pet::options(app)["originalLighting"] == true;
    match load_style(app, id, original) {
        Err(_) if original => load_style(app, id, false),
        result => result,
    }
}

fn load_style(app: &AppHandle, id: &str, original: bool) -> Result<Pack, String> {
    if !safe_name(id) {
        return Err("Pack folder names may only use letters, digits, - and _.".into());
    }
    let root = packs_dir(app).and_then(|d| d.canonicalize().ok()).ok_or("App data folder unavailable.")?;
    let dir = root.join(id).canonicalize().map_err(|_| format!("Pack {id} not found."))?;
    if dir.parent() != Some(root.as_path()) {
        return Err(format!("{id}: 无效的角色包路径。"));
    }
    load_manifest(id, &dir, original)
}

// Older installations reject new animation names. Keep their pack.json and
// frames intact so both versions can safely share a local library.
fn load_manifest(id: &str, dir: &Path, original: bool) -> Result<Pack, String> {
    let file = if dir.join("pack.v2.json").is_file() { "pack.v2.json" } else { "pack.json" };
    let path = dir.join(file).canonicalize().map_err(|_| format!("{id}: 缺少 {file}。"))?;
    if !path.starts_with(dir) {
        return Err(format!("{id}: 无效的角色包描述路径。"));
    }
    let manifest: Value =
        serde_json::from_slice(&fs::read(path).map_err(|_| format!("{id}: 无法读取 {file}。"))?)
            .map_err(|e| format!("{id}: {file} is not valid JSON ({e})."))?;
    parse_style(id, dir, &manifest, &base_url(id), original)
}

#[cfg(windows)]
fn base_url(id: &str) -> String {
    format!("http://{SCHEME}.localhost/{id}/")
}
#[cfg(not(windows))]
fn base_url(id: &str) -> String {
    format!("{SCHEME}://localhost/{id}/")
}

#[cfg(test)]
fn parse(id: &str, dir: &Path, manifest: &Value, base: &str) -> Result<Pack, String> {
    parse_style(id, dir, manifest, base, false)
}

/// Only enumerate and cache the active set. A package can opt in to a
/// second lighting style by supplying an originalFrames folder per clip.
fn parse_style(id: &str, dir: &Path, manifest: &Value, base: &str, original: bool) -> Result<Pack, String> {
    if !matches!(manifest["format"].as_u64(), Some(1 | 2)) {
        return Err(format!("{id}: unsupported pack format (expected 1 or 2)."));
    }
    let size = |key: &str, default: u32| match manifest.get(key) {
        None => Ok(default),
        Some(v) => v
            .as_u64()
            .filter(|n| (60..=320).contains(n))
            .map(|n| n as u32)
            .ok_or(format!("{id}: {key} must be 60–320.")),
    };
    let (width, height) = (size("width", BUILTIN.0)?, size("height", BUILTIN.1)?);
    let name = manifest["name"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or(id).trim().to_string();
    let animations = manifest["animations"].as_object().ok_or(format!("{id}: animations missing."))?;
    let dual = animations
        .values()
        .chain(manifest["transitions"].as_object().into_iter().flat_map(Map::values))
        .all(|clip| clip["originalFrames"].as_str().is_some_and(safe_name));
    let lighting = dual.then_some(if original { "original" } else { "toon" });
    let field = if dual && original { "originalFrames" } else { "frames" };
    let root = dir.canonicalize().map_err(|_| format!("{id}: invalid pack folder."))?;
    let read_clip = |key: &str, spec: &Value, transition: bool| -> Result<Value, String> {
        let folder = spec[field]
            .as_str()
            .filter(|f| safe_name(f))
            .ok_or(format!("{id}: {key}.{field} must be a folder name."))?;
        let fps = match spec.get("fps") {
            None => 12,
            Some(v) => {
                v.as_u64().filter(|n| (1..=60).contains(n)).ok_or(format!("{id}: {key}.fps must be 1–60."))?
            }
        };
        let path = dir.join(folder);
        if !path.canonicalize().is_ok_and(|p| p.parent() == Some(root.as_path())) {
            return Err(format!("{id}: invalid frame folder {folder}."));
        }
        let frames = frames_in(&path);
        if frames.is_empty() {
            return Err(format!("{id}: no frames in {folder}."));
        }
        if frames.len() > MAX_FRAMES {
            return Err(format!("{id}: {folder} has more than {MAX_FRAMES} frames."));
        }
        if transition && (spec["loop"] == true || frames.len() > 4 * fps as usize) {
            return Err(format!("{id}: {key} must play once and take at most 4 seconds."));
        }
        let urls: Vec<String> = frames.iter().map(|f| format!("{base}{folder}/{f}")).collect();
        let mut entry = json!({"fps": fps, "frames": urls});
        if let Some(looped) = spec.get("loop") {
            entry["loop"] =
                Value::Bool(looped.as_bool().ok_or(format!("{id}: {key}.loop must be true or false."))?);
        }
        Ok(entry)
    };
    let mut out = Map::new();
    for (key, spec) in animations {
        if state_of(key).is_none() {
            return Err(format!("{id}: unknown animation {key}."));
        }
        out.insert(key.clone(), read_clip(key, spec, false)?);
    }
    if !out.contains_key("idle") {
        return Err(format!("{id}: an idle animation is required."));
    }
    let mut transitions = Map::new();
    if let Some(edges) = manifest.get("transitions") {
        let edges = edges.as_object().ok_or_else(|| format!("{id}: transitions must be an object."))?;
        let has = |state: &str| animations.keys().any(|k| state_of(k) == Some(state));
        for (key, spec) in edges {
            if !key.split_once('>').is_some_and(|(a, b)| a != b && has(a) && has(b)) {
                return Err(format!("{id}: {key} must connect two different declared states (from>to)."));
            }
            transitions.insert(key.clone(), read_clip(key, spec, true)?);
        }
    }
    let lines = parse_lines(id, manifest.get("lines"))?;
    let group =
        manifest["group"].as_str().map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= 32);
    let view = json!({"id": id, "name": name, "width": width, "height": height, "animations": out,
        "transitions":transitions, "lines": lines,"group":group, "lighting":lighting});
    Ok(Pack { id: id.to_string(), dir: dir.to_path_buf(), width, height, view })
}

/// `lines`: optional, `{ "<event>": ["…", …] }` for the events in LINE_EVENTS.
fn parse_lines(id: &str, lines: Option<&Value>) -> Result<Value, String> {
    let Some(lines) = lines else { return Ok(json!({})) };
    let lines = lines.as_object().ok_or(format!("{id}: lines must be an object."))?;
    let mut out = Map::new();
    for (event, list) in lines {
        if !LINE_EVENTS.contains(&event.as_str()) {
            return Err(format!("{id}: unknown line event {event}."));
        }
        let list = list
            .as_array()
            .filter(|l| l.len() <= MAX_LINES)
            .ok_or(format!("{id}: lines.{event} must be a list of at most {MAX_LINES}."))?;
        let texts = list
            .iter()
            .map(|t| {
                t.as_str()
                    .map(str::trim)
                    .filter(|t| !t.is_empty() && t.chars().count() <= MAX_LINE_CHARS)
                    .map(|t| Value::String(t.to_string()))
                    .ok_or(format!(
                        "{id}: each line in lines.{event} must be text of 1–{MAX_LINE_CHARS} characters."
                    ))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if !texts.is_empty() {
            out.insert(event.clone(), Value::Array(texts));
        }
    }
    Ok(Value::Object(out))
}

/// Image files in a folder, sorted by name.
fn frames_in(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|n| mime_of(n).is_some() && safe_file(n))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

fn safe_file(name: &str) -> bool {
    !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

fn mime_of(name: &str) -> Option<&'static str> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    IMAGES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

fn frame_path(dir: &Path, folder: &str, file: &str) -> Option<PathBuf> {
    if !safe_name(folder) || !safe_file(file) {
        return None;
    }
    let real = dir.join(folder).join(file).canonicalize().ok()?;
    real.starts_with(dir).then_some(real)
}

/// A cover token carries no filesystem path. Only the console may use one.
fn read_cover(cover: &Cover) -> Option<(&'static str, Vec<u8>)> {
    let file = frame_path(&cover.dir, &cover.folder, &cover.file)?;
    let mime = mime_of(&cover.file)?;
    const LIMIT: u64 = 16 * 1024 * 1024;
    let mut bytes = Vec::new();
    fs::File::open(file).ok()?.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= LIMIT).then_some((mime, bytes))
}

/// Only the active pack supports direct URLs. Preview tokens are console-only.
pub fn serve(ctx: UriSchemeContext<'_, Wry>, request: tauri::http::Request<Vec<u8>>) -> Response<Vec<u8>> {
    let refuse = |status: StatusCode| Response::builder().status(status).body(Vec::new()).unwrap();
    let path = request.uri().path().trim_start_matches('/').to_string();
    let parts: Vec<&str> = path.split('/').collect();
    if let [kind @ ("cover" | "sample"), token] = parts[..] {
        if ctx.webview_label() != "main" {
            return refuse(StatusCode::NOT_FOUND);
        }
        let image = ctx.app_handle().try_state::<Look>().and_then(|look| {
            let cover = if kind == "cover" {
                look.covers.lock().unwrap().get(token)?.clone()
            } else {
                look.preview.lock().unwrap().get(token)?
            };
            read_cover(&cover)
        });
        return match image {
            Some((mime, bytes)) => Response::builder()
                .header(CONTENT_TYPE, mime)
                .header("Cache-Control", "no-store")
                .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
                .body(bytes)
                .unwrap(),
            None => refuse(StatusCode::NOT_FOUND),
        };
    }
    let [id, folder, file] = parts[..] else { return refuse(StatusCode::NOT_FOUND) };
    // Cloning Pack for every frame also cloned every URL and every line in the pack.
    let Some(dir) = ctx.app_handle().try_state::<Look>().and_then(|look| {
        look.active.lock().unwrap().pack.as_ref().filter(|p| p.id == id).map(|p| p.dir.clone())
    }) else {
        return refuse(StatusCode::NOT_FOUND);
    };
    let Some(mime) = mime_of(file) else { return refuse(StatusCode::NOT_FOUND) };
    match frame_path(&dir, folder, file).and_then(|file| fs::read(file).ok()) {
        Some(bytes) => Response::builder()
            .header(CONTENT_TYPE, mime)
            .header("Cache-Control", "max-age=3600")
            .body(bytes)
            .unwrap(),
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
        for f in ["0002.png", "0001.png", "notes.txt"] {
            fs::write(dir.join("idle").join(f), b"x").unwrap();
        }
        dir
    }

    #[test]
    fn a_sibling_manifest_can_add_interactions_without_rewriting_the_legacy_pack() {
        let dir = pack_dir("v2").canonicalize().unwrap();
        let mut manifest = json!({"format":1,"animations":{"idle":{"frames":"idle"}}});
        fs::write(dir.join("pack.json"), manifest.to_string()).unwrap();
        assert!(load_manifest("demo", &dir, false).unwrap().view["animations"]["hover"].is_null());
        manifest["format"] = 2.into();
        for state in ["hover", "petting"] {
            manifest["animations"][state] = json!({"frames":"idle","fps":30});
        }
        fs::write(dir.join("pack.v2.json"), manifest.to_string()).unwrap();
        let active = load_manifest("demo", &dir, false).unwrap();
        assert_eq!(active.view["animations"]["petting"]["fps"], 30);
        assert_eq!(active.view["animations"]["hover"]["frames"].as_array().unwrap().len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_cover_serves_only_the_first_idle_frame() {
        let dir = pack_dir("cover").canonicalize().unwrap();
        let data = json!({"format":1,"animations":{"idle":{"frames":"idle"}}});
        let pack = parse("sample", &dir, &data, &base_url("sample")).unwrap();
        let card = cover(&pack).unwrap();
        assert_eq!(card.file, "0001.png");
        assert_eq!(read_cover(&card), Some(("image/png", vec![b'x'])));
        assert!(!safe_name("@fox"));
        assert!(frame_path(&dir, "..", "photo.png").is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn transitions_are_bounded_and_scoped_to_a_single_preview() {
        let dir = pack_dir("bridges").canonicalize().unwrap();
        fs::create_dir_all(dir.join("down")).unwrap();
        fs::write(dir.join("down/01.webp"), b"sample").unwrap();
        let mut data = json!({"format":1, "animations":{"idle":{"frames":"idle"}, "sleep-1":{"frames":"idle"}},
            "transitions":{"idle>sleep":{"frames":"down", "fps":10}}});
        let read = |manifest: &Value| parse("sample", &dir, manifest, &base_url("sample"));
        let pack = read(&data).unwrap();
        assert!(!pack.png_only());
        let mut sample = Preview { token: "test".into(), frames: vec![] };
        let view = sample.scope(pack).unwrap();
        let frame = view["transitions"]["idle>sleep"]["frames"][0].as_str().unwrap();
        let key = frame.strip_prefix(&base_url("sample")).unwrap();
        assert_eq!(read_cover(&sample.get(key).unwrap()).unwrap().1, b"sample");
        assert!(sample.get("other-0").is_none());
        assert!(sample.get("test-../file").is_none());
        assert!(Preview::default().get(key).is_none());
        for edge in ["idle", "idle>idle", "idle>sleep-1", "drag>sleep", "a>b>c"] {
            data["transitions"] = json!({(edge):{"frames":"idle"}});
            assert!(read(&data).is_err());
        }
        data["transitions"] = json!({"sleep>idle":{"frames":"idle", "loop":true}});
        assert!(read(&data).is_err());
        for i in 3..=5 {
            fs::write(dir.join(format!("idle/{i}.png")), b"x").unwrap();
        }
        data["transitions"] = json!({"idle>sleep":{"frames":"idle", "fps":1}});
        assert!(read(&data).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn lighting_selects_one_complete_set_and_keeps_legacy_packs_usable() {
        let dir = pack_dir("styles").canonicalize().unwrap();
        fs::create_dir_all(dir.join("old")).unwrap();
        fs::write(dir.join("old/01.png"), b"original").unwrap();
        let mut spec = json!({"format":1, "animations":{"idle":{"frames":"idle","originalFrames":"old"}}});
        let read = |data: &Value, old| parse_style("style", &dir, data, &base_url("style"), old);
        assert_eq!(read(&spec, false).unwrap().view["lighting"], "toon");
        let old = read(&spec, true).unwrap();
        assert_eq!(old.view["lighting"], "original");
        assert_eq!(cover(&old).unwrap().folder, "old");
        spec["transitions"] = json!({});
        spec["animations"]["idle"]["originalFrames"] = "../escape".into();
        assert!(read(&spec, true).unwrap().view["lighting"].is_null());
        assert_eq!(cover(&read(&spec, true).unwrap()).unwrap().folder, "idle");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_a_minimal_pack() {
        let dir = pack_dir("ok");
        let manifest = json!({"format": 1, "name": "Test", "width": 180, "animations": {"idle": {"frames": "idle", "fps": 10}}});
        let pack = parse("test", &dir, &manifest, "http://petpack.localhost/test/").unwrap();
        assert_eq!((pack.width, pack.height), (180, BUILTIN.1));
        assert!(pack.png_only());
        assert_eq!(pack.png_bytes("http://petpack.localhost/test/../notes.png"), None);
        assert_eq!(pack.png_bytes("http://petpack.localhost/other/idle/0001.png"), None);
        assert_eq!(pack.view["lines"], json!({}));
        assert_eq!(
            pack.view["animations"]["idle"]["frames"],
            json!([
                "http://petpack.localhost/test/idle/0001.png",
                "http://petpack.localhost/test/idle/0002.png"
            ])
        );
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
        let unknown =
            json!({"format": 1, "animations": {"idle": {"frames": "idle"}, "dance": {"frames": "idle"}}});
        assert!(parse("t", &dir, &unknown, base).is_err());
        let huge = json!({"format": 1, "width": 2000, "animations": {"idle": {"frames": "idle"}}});
        assert!(parse("t", &dir, &huge, base).is_err());
        let idle = json!({"idle": {"frames": "idle"}});
        let bad_event = json!({"format": 1, "animations": idle, "lines": {"shout": ["hi"]}});
        assert!(parse("t", &dir, &bad_event, base).is_err());
        let long = json!({"format": 1, "animations": idle, "lines": {"chat": ["x".repeat(61)]}});
        assert!(parse("t", &dir, &long, base).is_err());
        let ok = json!({"format": 1, "animations": idle, "lines": {"chat": [" 你好 "], "wake": []}});
        assert_eq!(parse("t", &dir, &ok, base).unwrap().view["lines"], json!({"chat": ["你好"]}));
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
