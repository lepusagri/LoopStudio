//! Web access: other devices in the local network open LoopStudio in a browser and practise with
//! the projects of this device.
//!
//! A small HTTP server (port 47810) hands out the app's own interface, the project list, project
//! files and note data. Projects are only read, never written: what a browser changes stays in that
//! browser. A browser joins with the code shown on this device (also in the QR code) and gets a
//! token, which every later request carries: as header `X-LoopStudio-Token`, or as `?t=` where a
//! media element cannot send headers. Code and tokens are kept in `web-access.json`, so joined
//! browsers stay joined when the app restarts.
//!
//! Requests: `GET /api/login?code=…`, `/api/ping` and `/api/band` (the band session's hub port,
//! if one runs), `/api/projects`, `/api/projects/<id>`,
//! `/api/projects/<id>/materials/<sha256>`, `/p/<id>/<path in the project>` (with byte ranges);
//! everything else comes from the interface's files.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::hash_map::RandomState,
    fs,
    hash::{BuildHasher, Hasher},
    io::{ErrorKind, Read, Seek, SeekFrom, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

use crate::projects;

pub const DEFAULT_PORT: u16 = 47810;
const MAX_HEAD: usize = 16 * 1024;
const WORDS: [&str; 16] = [
    "FOX", "OWL", "ELK", "BEE", "CAT", "DOG", "EMU", "YAK", "ANT", "BAT", "COD", "EEL", "HEN",
    "JAY", "KOI", "RAM",
];

fn random() -> u64 {
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0),
    );
    hasher.finish()
}

fn new_code() -> String {
    let r = random();
    format!("{}-{}", WORDS[(r % 16) as usize], (r >> 8) % 90 + 10)
}

fn new_token() -> String {
    (0..4).map(|_| format!("{:016x}", random())).collect()
}

/// Codes match regardless of case, dashes and spaces.
fn same_code(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.chars()
            .filter(char::is_ascii_alphanumeric)
            .collect::<String>()
            .to_ascii_uppercase()
    };
    !norm(a).is_empty() && norm(a) == norm(b)
}

/// "iPhone · Safari" and the like, from the browser's User-Agent.
fn device_name(agent: &str) -> String {
    let system = [
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("Windows", "Windows"),
        ("Mac OS", "Mac"),
        ("Linux", "Linux"),
    ]
    .iter()
    .find(|(key, _)| agent.contains(key))
    .map(|(_, name)| *name)
    .unwrap_or("Browser");
    let browser = [
        ("Edg/", "Edge"),
        ("Firefox/", "Firefox"),
        ("CriOS", "Chrome"),
        ("Chrome/", "Chrome"),
        ("Safari/", "Safari"),
    ]
    .iter()
    .find(|(key, _)| agent.contains(key))
    .map(|(_, name)| *name);
    match browser {
        Some(browser) => format!("{system} · {browser}"),
        None => system.to_owned(),
    }
}

/// Short, stable ID of a project for URLs: the start of the SHA-256 of its project file's path.
fn project_id(path: &str) -> String {
    format!("{:x}", Sha256::digest(path.as_bytes()))[..16].to_owned()
}

#[derive(Default, Serialize, Deserialize)]
struct Stored {
    code: String,
    devices: Vec<StoredDevice>,
}
#[derive(Serialize, Deserialize)]
struct StoredDevice {
    token: String,
    name: String,
}

struct Device {
    id: u64,
    token: String,
    name: String,
    address: String,
    last_seen: Option<Instant>,
    /// Name of the project the browser opened last.
    project: Option<String>,
}

struct Shared {
    app: tauri::AppHandle,
    store: PathBuf,
    code: Mutex<String>,
    devices: Mutex<Vec<Device>>,
    next_id: AtomicU64,
}

impl Shared {
    fn load(app: tauri::AppHandle) -> Result<Shared, String> {
        let store = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("web-access.json");
        let stored: Stored = fs::read(&store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let next_id = AtomicU64::new(1);
        let devices = stored
            .devices
            .into_iter()
            .map(|d| Device {
                id: next_id.fetch_add(1, Ordering::SeqCst),
                token: d.token,
                name: d.name,
                address: String::new(),
                last_seen: None,
                project: None,
            })
            .collect();
        let code = if stored.code.is_empty() {
            new_code()
        } else {
            stored.code
        };
        let shared = Shared {
            app,
            store,
            code: Mutex::new(code),
            devices: Mutex::new(devices),
            next_id,
        };
        shared.save();
        Ok(shared)
    }

    /// Best effort: without the file, browsers only have to enter the code again.
    fn save(&self) {
        let stored = Stored {
            code: self.code.lock().map(|c| c.clone()).unwrap_or_default(),
            devices: self
                .devices
                .lock()
                .map(|devices| {
                    devices
                        .iter()
                        .map(|d| StoredDevice {
                            token: d.token.clone(),
                            name: d.name.clone(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        };
        if let (Some(parent), Ok(data)) = (self.store.parent(), serde_json::to_vec_pretty(&stored))
        {
            let _ = fs::create_dir_all(parent);
            let _ = fs::write(&self.store, data);
        }
    }

    /// The device with this token, marked as seen now.
    fn touch(&self, token: &str, address: &SocketAddr) -> Option<u64> {
        let mut devices = self.devices.lock().ok()?;
        let device = devices.iter_mut().find(|d| d.token == token)?;
        device.last_seen = Some(Instant::now());
        device.address = address.ip().to_string();
        Some(device.id)
    }

    fn login(&self, code: &str, name: String, address: &SocketAddr) -> Option<String> {
        if !same_code(code, &self.code.lock().ok()?) {
            return None;
        }
        let token = new_token();
        self.devices.lock().ok()?.push(Device {
            id: self.next_id.fetch_add(1, Ordering::SeqCst),
            token: token.clone(),
            name,
            address: address.ip().to_string(),
            last_seen: Some(Instant::now()),
            project: None,
        });
        self.save();
        Some(token)
    }

    fn opened(&self, id: u64, project: &str) {
        if let Ok(mut devices) = self.devices.lock() {
            if let Some(device) = devices.iter_mut().find(|d| d.id == id) {
                device.project = Some(project.to_owned());
            }
        }
    }
}

struct Server {
    port: u16,
    stop: Arc<AtomicBool>,
    shared: Arc<Shared>,
}

#[derive(Default)]
pub struct WebAccessState {
    server: Mutex<Option<Server>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDevice {
    id: u64,
    name: String,
    address: String,
    /// None when the browser has not been seen since the app started.
    seen_ms_ago: Option<u64>,
    project: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAccessInfo {
    running: bool,
    port: u16,
    /// This device's addresses in the local network.
    addresses: Vec<String>,
    code: String,
    devices: Vec<WebDevice>,
}

impl Server {
    fn start(app: tauri::AppHandle, port: u16) -> Result<Server, String> {
        let listener = TcpListener::bind(("0.0.0.0", port)).map_err(|e| {
            crate::trf!(
                "Web access could not open port {}: {}",
                "Der Web-Zugang konnte Port {} nicht öffnen: {}",
                port,
                e
            )
        })?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let shared = Arc::new(Shared::load(app)?);
        let stop = Arc::new(AtomicBool::new(false));
        {
            let (stop, shared) = (stop.clone(), shared.clone());
            thread::spawn(move || accept_loop(listener, stop, shared));
        }
        Ok(Server { port, stop, shared })
    }

    fn info(&self) -> WebAccessInfo {
        let devices = self
            .shared
            .devices
            .lock()
            .map(|devices| {
                devices
                    .iter()
                    .map(|d| WebDevice {
                        id: d.id,
                        name: d.name.clone(),
                        address: d.address.clone(),
                        seen_ms_ago: d.last_seen.map(|t| t.elapsed().as_millis() as u64),
                        project: d.project.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        WebAccessInfo {
            running: true,
            port: self.port,
            addresses: crate::band_sync::local_addresses(),
            code: self
                .shared
                .code
                .lock()
                .map(|c| c.clone())
                .unwrap_or_default(),
            devices,
        }
    }
}

fn stopped() -> WebAccessInfo {
    WebAccessInfo {
        running: false,
        port: DEFAULT_PORT,
        addresses: vec![],
        code: String::new(),
        devices: vec![],
    }
}

fn accept_loop(listener: TcpListener, stop: Arc<AtomicBool>, shared: Arc<Shared>) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, address)) => {
                let shared = shared.clone();
                thread::spawn(move || {
                    let _ = stream.set_nonblocking(false);
                    let _ = handle(stream, address, &shared);
                });
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(50)),
            Err(_) => thread::sleep(Duration::from_millis(200)),
        }
    }
}

fn read_head(stream: &mut TcpStream) -> Result<String, String> {
    let mut head = Vec::new();
    let mut buffer = [0u8; 2048];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 || head.len() > MAX_HEAD {
            return Err("bad request".into());
        }
        head.extend_from_slice(&buffer[..n]);
    }
    Ok(String::from_utf8_lossy(&head).into_owned())
}

/// Decodes `%XX` escapes (UTF-8) and, in queries, `+` as space.
fn decode(text: &str, plus: bool) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = |b: u8| (b as char).to_digit(16);
                match (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    (Some(high), Some(low)) => {
                        out.push((high * 16 + low) as u8);
                        i += 3;
                        continue;
                    }
                    _ => out.push(b'%'),
                }
            }
            b'+' if plus => out.push(b' '),
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The requested byte range `start..=end` of a file of `size` bytes: None without a Range header,
/// Some(Err) when it cannot be satisfied.
fn byte_range(value: Option<&str>, size: u64) -> Option<Result<(u64, u64), ()>> {
    let spec = value?.trim().strip_prefix("bytes=")?;
    // Only the first range of a list; browsers ask for one.
    let spec = spec.split(',').next()?.trim();
    let (start, end) = spec.split_once('-')?;
    let parsed = match (start.trim(), end.trim()) {
        ("", "") => return Some(Err(())),
        ("", suffix) => suffix
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0)
            .map(|n| (size.saturating_sub(n), size.saturating_sub(1))),
        (start, "") => start
            .parse::<u64>()
            .ok()
            .map(|s| (s, size.saturating_sub(1))),
        (start, end) => match (start.parse::<u64>(), end.parse::<u64>()) {
            (Ok(s), Ok(e)) => Some((s, e.min(size.saturating_sub(1)))),
            _ => None,
        },
    };
    Some(match parsed {
        Some((s, e)) if size > 0 && s <= e && s < size => Ok((s, e)),
        _ => Err(()),
    })
}

fn mime(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "loopstudio" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "ogg" | "oga" => "audio/ogg",
        "opus" => "audio/opus",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "m4a" | "aac" => "audio/mp4",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "sf2" | "sf3" => "application/octet-stream",
        _ => "application/octet-stream",
    }
}

struct Reply<'a> {
    stream: &'a mut TcpStream,
    head_only: bool,
}

impl Reply<'_> {
    fn head(&mut self, status: &str, mime: &str, length: u64, extra: &str) -> std::io::Result<()> {
        self.stream.write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {length}\r\n{extra}Connection: close\r\n\r\n"
            )
            .as_bytes(),
        )
    }

    fn bytes(&mut self, status: &str, mime: &str, body: &[u8], extra: &str) -> std::io::Result<()> {
        self.head(status, mime, body.len() as u64, extra)?;
        if !self.head_only {
            self.stream.write_all(body)?;
        }
        self.stream.flush()
    }

    fn json(&mut self, value: &Value) -> std::io::Result<()> {
        self.bytes(
            "200 OK",
            "application/json",
            value.to_string().as_bytes(),
            "Cache-Control: no-store\r\n",
        )
    }

    fn error(&mut self, status: &str, message: &str) -> std::io::Result<()> {
        self.bytes(
            status,
            "application/json",
            json!({ "error": message }).to_string().as_bytes(),
            "Cache-Control: no-store\r\n",
        )
    }

    fn file(&mut self, path: &Path, range: Option<&str>) -> std::io::Result<()> {
        let mut file = fs::File::open(path)?;
        let size = file.metadata()?.len();
        let kind = mime(&path.to_string_lossy());
        let cache = "Accept-Ranges: bytes\r\nCache-Control: private, max-age=86400\r\n";
        let (status, start, length, extra) = match byte_range(range, size) {
            None => ("200 OK", 0, size, cache.to_owned()),
            Some(Ok((start, end))) => (
                "206 Partial Content",
                start,
                end - start + 1,
                format!("{cache}Content-Range: bytes {start}-{end}/{size}\r\n"),
            ),
            Some(Err(())) => {
                return self.bytes(
                    "416 Range Not Satisfiable",
                    "text/plain",
                    b"",
                    &format!("Content-Range: bytes */{size}\r\n"),
                )
            }
        };
        self.head(status, kind, length, &extra)?;
        if self.head_only {
            return self.stream.flush();
        }
        file.seek(SeekFrom::Start(start))?;
        std::io::copy(&mut file.take(length), &mut *self.stream)?;
        self.stream.flush()
    }
}

/// A file of the app's interface. During development the interface is not built into the app;
/// then it comes from `dist/` (`npm run build`).
fn interface_file(app: &tauri::AppHandle, path: &str) -> Option<(Vec<u8>, String)> {
    if path.contains("..") || path.contains('\\') {
        return None;
    }
    let key = if path == "/" { "/index.html" } else { path };
    if let Some(asset) = app.asset_resolver().get(key.to_owned()) {
        return Some((asset.bytes, asset.mime_type));
    }
    if cfg!(debug_assertions) {
        let dist = std::env::var("LOOPSTUDIO_WEB_DIST")
            .map(PathBuf::from)
            .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist"));
        let file = dist.join(key.trim_start_matches('/'));
        if let Ok(bytes) = fs::read(&file) {
            return Some((bytes, mime(key).to_owned()));
        }
    }
    None
}

/// Root folder and project file of the listed project with this ID.
fn find_project(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(PathBuf, projects::Project, String), String> {
    let listed = projects::existing_projects(app)?
        .into_iter()
        .find(|p| project_id(&p.path) == id)
        .ok_or(crate::tr!("Project not found", "Projekt nicht gefunden"))?;
    let (manifest, project) = projects::project_at(Path::new(&listed.path))?;
    let root = manifest
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    Ok((root, project, listed.name))
}

fn handle(mut stream: TcpStream, address: SocketAddr, shared: &Shared) -> Result<(), String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
    let head = read_head(&mut stream)?;
    let mut lines = head.split("\r\n");
    let mut request = lines.next().unwrap_or("").split(' ');
    let method = request.next().unwrap_or("").to_owned();
    let target = request.next().unwrap_or("/").to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned()))
        .collect();
    let header = |name: &str| {
        headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    };
    let (raw_path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    let path = decode(raw_path, false);
    let param = |name: &str| {
        query
            .split('&')
            .filter_map(|pair| pair.split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| decode(v, true))
    };
    let mut reply = Reply {
        stream: &mut stream,
        head_only: method == "HEAD",
    };
    let io = |e: std::io::Error| e.to_string();
    if method != "GET" && method != "HEAD" {
        return reply
            .error("405 Method Not Allowed", "GET only")
            .map_err(io);
    }

    if path == "/api/login" {
        let name = param("name")
            .filter(|n| !n.trim().is_empty())
            .map(|n| n.trim().chars().take(40).collect())
            .unwrap_or_else(|| device_name(header("user-agent").unwrap_or("")));
        return match shared.login(&param("code").unwrap_or_default(), name, &address) {
            Some(token) => reply.json(&json!({ "token": token })),
            None => reply.error("403 Forbidden", crate::tr!("Wrong code", "Falscher Code")),
        }
        .map_err(io);
    }
    if path == "/api/info" {
        return reply
            .json(&json!({
                "app": "LoopStudio",
                "version": shared.app.package_info().version.to_string(),
                // For "Connected to …" in the browser; without a name it shows the address.
                "name": std::env::var("COMPUTERNAME")
                    .or_else(|_| std::env::var("HOSTNAME"))
                    .ok(),
            }))
            .map_err(io);
    }
    if path.starts_with("/api/") || path.starts_with("/p/") {
        let token = header("x-loopstudio-token")
            .map(String::from)
            .or_else(|| param("t"));
        let Some(device) = token.and_then(|t| shared.touch(&t, &address)) else {
            return reply
                .error(
                    "401 Unauthorized",
                    crate::tr!(
                        "Please join with the code shown on the master.",
                        "Bitte mit dem Code beitreten, den der Master anzeigt."
                    ),
                )
                .map_err(io);
        };
        let result = route(shared, device, &path, header("range"), &mut reply);
        return match result {
            Ok(()) => Ok(()),
            Err(Failure::Io(e)) => Err(e.to_string()),
            Err(Failure::NotFound(message)) => reply.error("404 Not Found", &message).map_err(io),
        };
    }

    match interface_file(&shared.app, &path).or_else(|| {
        // Paths without a file extension belong to the app itself.
        let last = path.rsplit('/').next().unwrap_or("");
        (!last.contains('.'))
            .then(|| interface_file(&shared.app, "/index.html"))
            .flatten()
    }) {
        Some((bytes, kind)) if kind.starts_with("text/html") => {
            let page = String::from_utf8_lossy(&bytes).replacen(
                "<head>",
                "<head><meta name=\"loopstudio-web\" content=\"1\">",
                1,
            );
            reply
                .bytes(
                    "200 OK",
                    &kind,
                    page.as_bytes(),
                    "Cache-Control: no-cache\r\n",
                )
                .map_err(io)
        }
        Some((bytes, kind)) => {
            let cache = if path.starts_with("/assets/") {
                "Cache-Control: public, max-age=31536000, immutable\r\n"
            } else {
                "Cache-Control: no-cache\r\n"
            };
            reply.bytes("200 OK", &kind, &bytes, cache).map_err(io)
        }
        None => reply.error("404 Not Found", "not found").map_err(io),
    }
}

enum Failure {
    Io(std::io::Error),
    NotFound(String),
}
impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        Failure::Io(e)
    }
}
impl From<String> for Failure {
    fn from(e: String) -> Self {
        Failure::NotFound(e)
    }
}

fn route(
    shared: &Shared,
    device: u64,
    path: &str,
    range: Option<&str>,
    reply: &mut Reply,
) -> Result<(), Failure> {
    let app = &shared.app;
    if path == "/api/ping" || path == "/api/band" {
        // The band session's hub, if one runs: browsers join it like the tablets.
        let band = crate::band_sync::running_port(app).map(|port| json!({ "port": port }));
        return Ok(reply.json(&json!({ "ok": true, "band": band }))?);
    }
    if path == "/api/projects" {
        let list: Vec<Value> = projects::existing_projects(app)?
            .into_iter()
            .map(|p| {
                json!({
                    "path": format!("web:{}", project_id(&p.path)),
                    "name": p.name,
                    "mediaName": p.media_name,
                    "loopCount": p.loop_count,
                    "updatedAt": p.updated_at,
                })
            })
            .collect();
        return Ok(reply.json(&Value::Array(list))?);
    }
    if let Some(rest) = path.strip_prefix("/api/projects/") {
        let (id, material) = match rest.split_once("/materials/") {
            Some((id, material)) => (id, Some(material)),
            None => (rest, None),
        };
        let (root, project, name) = find_project(app, id)?;
        if let Some(material) = material {
            let mut value = projects::read_material(&root, material)?;
            if let Some(stems) = value
                .get_mut("analysis")
                .and_then(|v| v.get_mut("stems"))
                .and_then(Value::as_array_mut)
            {
                for stem in stems {
                    if let Some(relative) = stem["path"].as_str().map(str::to_owned) {
                        stem["path"] = json!(format!("web:{id}/{relative}"));
                    }
                }
            }
            return Ok(reply.bytes(
                "200 OK",
                "application/json",
                value.to_string().as_bytes(),
                "Cache-Control: private, max-age=31536000, immutable\r\n",
            )?);
        }
        let snapshot = serde_json::to_value(&project).map_err(|e| e.to_string())?;
        let media = snapshot["media"]["file"].as_str().unwrap_or("").to_owned();
        let mut warnings = vec![];
        if projects::inside(&root, &media).is_err() {
            warnings.push(crate::trf!(
                "The recording {} is missing on the master.",
                "Die Aufnahme {} fehlt auf dem Master.",
                media
            ));
        }
        shared.opened(device, &name);
        return Ok(reply.json(&json!({
            "path": format!("web:{id}"),
            "mediaPath": format!("web:{id}/{media}"),
            "snapshot": snapshot,
            "warnings": warnings,
        }))?);
    }
    if let Some(rest) = path.strip_prefix("/p/") {
        let (id, relative) = rest
            .split_once('/')
            .ok_or(crate::tr!("File not found", "Datei nicht gefunden").to_owned())?;
        let (root, _, _) = find_project(app, id)?;
        let file = projects::inside(&root, relative)?;
        return Ok(reply.file(&file, range)?);
    }
    Err(Failure::NotFound("not found".into()))
}

#[tauri::command]
pub fn web_access_start(
    app: tauri::AppHandle,
    state: tauri::State<WebAccessState>,
    port: Option<u16>,
) -> Result<WebAccessInfo, String> {
    let mut server = state.server.lock().map_err(|e| e.to_string())?;
    if let Some(running) = server.as_ref() {
        return Ok(running.info());
    }
    let started = Server::start(app, port.unwrap_or(DEFAULT_PORT))?;
    let info = started.info();
    *server = Some(started);
    Ok(info)
}

#[tauri::command]
pub fn web_access_stop(state: tauri::State<WebAccessState>) -> Result<(), String> {
    stop(state);
    Ok(())
}

pub fn stop(state: tauri::State<WebAccessState>) {
    if let Some(server) = state.server.lock().ok().and_then(|mut s| s.take()) {
        server.stop.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn web_access_status(state: tauri::State<WebAccessState>) -> Result<WebAccessInfo, String> {
    let server = state.server.lock().map_err(|e| e.to_string())?;
    Ok(server.as_ref().map(Server::info).unwrap_or_else(stopped))
}

/// A new code for joining; browsers that joined already stay.
#[tauri::command]
pub fn web_access_new_code(state: tauri::State<WebAccessState>) -> Result<WebAccessInfo, String> {
    let server = state.server.lock().map_err(|e| e.to_string())?;
    let server = server
        .as_ref()
        .ok_or(crate::tr!("Web access is off.", "Der Web-Zugang ist aus."))?;
    if let Ok(mut code) = server.shared.code.lock() {
        *code = new_code();
    }
    server.shared.save();
    Ok(server.info())
}

/// Removes a browser; it has to join with the code again.
#[tauri::command]
pub fn web_access_remove(
    state: tauri::State<WebAccessState>,
    id: u64,
) -> Result<WebAccessInfo, String> {
    let server = state.server.lock().map_err(|e| e.to_string())?;
    let server = server
        .as_ref()
        .ok_or(crate::tr!("Web access is off.", "Der Web-Zugang ist aus."))?;
    if let Ok(mut devices) = server.shared.devices.lock() {
        devices.retain(|d| d.id != id);
    }
    server.shared.save();
    Ok(server.info())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_match_loosely() {
        assert!(same_code("fox 27", "FOX-27"));
        assert!(!same_code("FOX-28", "FOX-27"));
        assert!(!same_code("", ""));
    }

    #[test]
    fn ranges() {
        assert_eq!(byte_range(None, 100), None);
        assert_eq!(byte_range(Some("bytes=0-1"), 100), Some(Ok((0, 1))));
        assert_eq!(byte_range(Some("bytes=10-"), 100), Some(Ok((10, 99))));
        assert_eq!(byte_range(Some("bytes=-10"), 100), Some(Ok((90, 99))));
        assert_eq!(byte_range(Some("bytes=50-500"), 100), Some(Ok((50, 99))));
        assert_eq!(byte_range(Some("bytes=100-"), 100), Some(Err(())));
        assert_eq!(byte_range(Some("bytes=0-0"), 0), Some(Err(())));
    }

    #[test]
    fn decoding() {
        assert_eq!(
            decode("Hotel%20California.mp4", false),
            "Hotel California.mp4"
        );
        assert_eq!(decode("%C3%9Cbung+1", true), "Übung 1");
        assert_eq!(decode("100%", false), "100%");
    }

    #[test]
    fn names() {
        assert_eq!(
            device_name("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"),
            "iPhone · Safari"
        );
        assert_eq!(
            device_name("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"),
            "Android · Chrome"
        );
    }
}
