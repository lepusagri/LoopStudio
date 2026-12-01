//! Band session: a small hub on the master device.
//!
//! The hub listens on one TCP port. WebSocket connections come from every interface in the band,
//! including the master's own (through 127.0.0.1). It is the session clock: each `pong` and
//! `heartbeat` carries the hub's monotonic time in milliseconds, so every client can work out its
//! offset to that clock.
//!
//! When the master opens a project, `band_share_project` lists the project folder with SHA-256
//! sums and sends `project.open` to every client (and later to each client that joins). Slaves
//! fetch the files they lack with plain HTTP `GET /files/<sha256>` on the same port; the hub hands
//! out only files of the shared project. Small files are kept as a snapshot in memory, because the
//! master keeps saving the project file while the band plays.
//!
//! One thread per client reads with a short timeout, answers `ping` at once, forwards queued
//! messages and sends a heartbeat every 500 ms, stamped when it is written.

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::Manager;
use tungstenite::{Message, WebSocket};

pub const DEFAULT_PORT: u16 = 47800;
const PROTOCOL: u64 = 1;
const HEARTBEAT: Duration = Duration::from_millis(500);
/// How long one read waits before the thread looks at queued messages, heartbeats and the stop flag.
const POLL: Duration = Duration::from_millis(20);
/// Files up to this size are served from a snapshot taken when the project is shared.
const SNAPSHOT_MAX: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 20_000;

struct PeerEntry {
    name: String,
    address: String,
    rtt: Option<f64>,
    spread: Option<f64>,
    samples: u64,
    last_seen: Instant,
    outbox: mpsc::Sender<String>,
    project_key: Option<String>,
    follow: Option<String>,
    progress: Option<f64>,
    /// Songs of the setlist already on the device, and how many it has.
    setlist_ready: Option<u64>,
    setlist_total: Option<u64>,
    /// Set by the master: the client gets `kicked`, then the connection closes.
    kicked: bool,
}

enum Served {
    Disk(PathBuf),
    Memory(Arc<Vec<u8>>),
}

#[derive(Default)]
struct Shared {
    peers: Mutex<HashMap<u64, PeerEntry>>,
    /// The last `project.open` message, sent again to every client that joins later.
    project: Mutex<Option<String>>,
    /// The master's last playback anchor, likewise sent to clients that join later.
    anchor: Mutex<Option<String>>,
    anchor_seq: AtomicU64,
    /// Files of the shared project by SHA-256: with those of the setlist the only files the hub
    /// hands out.
    files: Mutex<HashMap<String, Served>>,
    /// The last `setlist` message, sent again to every client that joins later.
    setlist: Mutex<Option<String>>,
    /// Files of all songs in the setlist, so devices can load them ahead.
    setlist_files: Mutex<HashMap<String, Served>>,
    /// SHA-256 of large files already hashed, by path, size and modification time.
    hashes: Mutex<HashMap<(PathBuf, u64, SystemTime), String>>,
}

/// A connected client as the master's interface shows it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    id: u64,
    name: String,
    address: String,
    /// Shortest round trip of the client's recent clock measurements, in ms.
    rtt: Option<f64>,
    /// Spread of the client's recent offset estimates, in ms (a measure of its uncertainty).
    spread: Option<f64>,
    samples: u64,
    seen_ms_ago: u64,
    project_key: Option<String>,
    /// `loading`, `ready` or `error` for the shared project.
    follow: Option<String>,
    /// Download progress 0–1 while loading.
    progress: Option<f64>,
    /// Songs of the setlist the device has loaded, of how many.
    setlist_ready: Option<u64>,
    setlist_total: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    port: u16,
    /// This device's addresses in the local network, for joining by hand or by QR code.
    addresses: Vec<String>,
    peers: Vec<Peer>,
    /// Key of the shared project, if any.
    project_key: Option<String>,
}

struct Host {
    port: u16,
    stop: Arc<AtomicBool>,
    shared: Arc<Shared>,
}

impl Host {
    /// Opens the port (0 = any free port) and starts accepting clients.
    fn start(port: u16) -> std::io::Result<Host> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let stop = Arc::new(AtomicBool::new(false));
        let shared: Arc<Shared> = Arc::default();
        let epoch = Instant::now();
        {
            let (stop, shared) = (stop.clone(), shared.clone());
            thread::spawn(move || accept_loop(listener, epoch, stop, shared));
        }
        Ok(Host { port, stop, shared })
    }

    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    fn info(&self) -> HostInfo {
        let peers = self
            .shared
            .peers
            .lock()
            .map(|peers| {
                let mut list: Vec<Peer> = peers
                    .iter()
                    .map(|(id, p)| Peer {
                        id: *id,
                        name: p.name.clone(),
                        address: p.address.clone(),
                        rtt: p.rtt,
                        spread: p.spread,
                        samples: p.samples,
                        seen_ms_ago: p.last_seen.elapsed().as_millis() as u64,
                        project_key: p.project_key.clone(),
                        follow: p.follow.clone(),
                        progress: p.progress,
                        setlist_ready: p.setlist_ready,
                        setlist_total: p.setlist_total,
                    })
                    .collect();
                list.sort_by_key(|p| p.id);
                list
            })
            .unwrap_or_default();
        let project_key = self
            .shared
            .project
            .lock()
            .ok()
            .and_then(|p| p.clone())
            .and_then(|p| serde_json::from_str::<Value>(&p).ok())
            .and_then(|p| p["key"].as_str().map(String::from));
        HostInfo {
            port: self.port,
            addresses: local_addresses(),
            peers,
            project_key,
        }
    }
}

#[derive(Default)]
pub struct BandState {
    host: Mutex<Option<Host>>,
}

fn accept_loop(listener: TcpListener, epoch: Instant, stop: Arc<AtomicBool>, shared: Arc<Shared>) {
    let mut next_id = 1u64;
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, address)) => {
                let id = next_id;
                next_id += 1;
                let (stop, shared) = (stop.clone(), shared.clone());
                thread::spawn(move || {
                    let _ = serve(stream, address, id, epoch, &stop, &shared);
                    if let Ok(mut peers) = shared.peers.lock() {
                        peers.remove(&id);
                    }
                });
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(50)),
            Err(_) => thread::sleep(Duration::from_millis(200)),
        }
    }
}

fn send(ws: &mut WebSocket<TcpStream>, value: Value) -> Result<(), String> {
    ws.send(Message::text(value.to_string()))
        .map_err(|e| e.to_string())
}

fn update(shared: &Shared, id: u64, change: impl FnOnce(&mut PeerEntry)) {
    if let Ok(mut peers) = shared.peers.lock() {
        if let Some(peer) = peers.get_mut(&id) {
            change(peer);
            peer.last_seen = Instant::now();
        }
    }
}

fn broadcast(shared: &Shared, text: &str) {
    broadcast_except(shared, text, None);
}

fn broadcast_except(shared: &Shared, text: &str, sender: Option<u64>) {
    if let Ok(peers) = shared.peers.lock() {
        for (id, peer) in peers.iter() {
            if Some(*id) != sender {
                let _ = peer.outbox.send(text.to_owned());
            }
        }
    }
}

/// True when the connection starts with a file request rather than a WebSocket handshake.
fn is_file_request(stream: &TcpStream) -> bool {
    const PREFIX: &[u8] = b"GET /files/";
    let mut buffer = [0u8; 11];
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match stream.peek(&mut buffer) {
            Ok(n) if n >= PREFIX.len() => return buffer[..] == *PREFIX,
            Ok(0) | Err(_) => return false,
            Ok(n) => {
                if buffer[..n] != PREFIX[..n] || Instant::now() > deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(5));
            }
        }
    }
}

fn read_head(stream: &mut TcpStream) -> Result<String, String> {
    let mut head = Vec::new();
    let mut buffer = [0u8; 1024];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let n = stream.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 || head.len() > 16 * 1024 {
            return Err("bad request".into());
        }
        head.extend_from_slice(&buffer[..n]);
    }
    Ok(String::from_utf8_lossy(&head).into_owned())
}

/// First byte of a `Range: bytes=N-` header, if present.
fn range_start(head: &str) -> Option<u64> {
    head.split("\r\n")
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.trim().eq_ignore_ascii_case("range"))
        .and_then(|(_, value)| value.trim().strip_prefix("bytes="))
        .and_then(|value| value.split('-').next())
        .and_then(|value| value.trim().parse().ok())
}

fn serve_file(mut stream: TcpStream, shared: &Shared) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    stream
        .set_write_timeout(Some(Duration::from_secs(30)))
        .map_err(err)?;
    let head = read_head(&mut stream)?;
    let sha = head
        .split(' ')
        .nth(1)
        .and_then(|path| path.strip_prefix("/files/"))
        .unwrap_or("")
        .to_owned();
    let lookup = |map: &Mutex<HashMap<String, Served>>| {
        map.lock().ok().and_then(|files| match files.get(&sha) {
            Some(Served::Disk(path)) => Some(Served::Disk(path.clone())),
            Some(Served::Memory(bytes)) => Some(Served::Memory(bytes.clone())),
            None => None,
        })
    };
    let served = lookup(&shared.files).or_else(|| lookup(&shared.setlist_files));
    let Some(served) = served else {
        let body = "not shared";
        return stream
            .write_all(
                format!(
                    "HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .map_err(err);
    };
    let (mut reader, size): (Box<dyn Read>, u64) = match served {
        Served::Disk(path) => {
            let file = fs::File::open(path).map_err(err)?;
            let size = file.metadata().map_err(err)?.len();
            (Box::new(file), size)
        }
        Served::Memory(bytes) => {
            let size = bytes.len() as u64;
            (Box::new(std::io::Cursor::new(bytes.as_ref().clone())), size)
        }
    };
    let start = range_start(&head)
        .filter(|start| *start < size)
        .unwrap_or(0);
    let status = if start > 0 {
        // Box<dyn Read> cannot seek; skip the bytes the client already has.
        std::io::copy(&mut (&mut reader).take(start), &mut std::io::sink()).map_err(err)?;
        format!(
            "206 Partial Content\r\nContent-Range: bytes {start}-{}/{size}",
            size - 1
        )
    } else {
        "200 OK".to_owned()
    };
    stream
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                size - start
            )
            .as_bytes(),
        )
        .map_err(err)?;
    std::io::copy(&mut reader, &mut stream).map_err(err)?;
    stream.flush().map_err(err)
}

fn serve(
    stream: TcpStream,
    address: SocketAddr,
    id: u64,
    epoch: Instant,
    stop: &AtomicBool,
    shared: &Shared,
) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    // Accepted sockets inherit the listener's non-blocking mode on some systems.
    stream.set_nonblocking(false).map_err(err)?;
    // Small messages must leave at once, not wait for more data (Nagle).
    stream.set_nodelay(true).map_err(err)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    if is_file_request(&stream) {
        return serve_file(stream, shared);
    }
    let mut ws = tungstenite::accept(stream).map_err(|e| e.to_string())?;
    ws.get_ref().set_read_timeout(Some(POLL)).map_err(err)?;
    let (outbox, inbox) = mpsc::channel::<String>();
    if let Ok(mut peers) = shared.peers.lock() {
        peers.insert(
            id,
            PeerEntry {
                name: String::new(),
                address: address.ip().to_string(),
                rtt: None,
                spread: None,
                samples: 0,
                last_seen: Instant::now(),
                outbox,
                project_key: None,
                follow: None,
                progress: None,
                setlist_ready: None,
                setlist_total: None,
                kicked: false,
            },
        );
    }
    let now = || epoch.elapsed().as_secs_f64() * 1000.0;
    send(
        &mut ws,
        json!({ "type": "welcome", "v": PROTOCOL, "hubTime": now() }),
    )?;
    if let Some(setlist) = shared.setlist.lock().ok().and_then(|p| p.clone()) {
        ws.send(Message::text(setlist)).map_err(|e| e.to_string())?;
    }
    if let Some(project) = shared.project.lock().ok().and_then(|p| p.clone()) {
        ws.send(Message::text(project)).map_err(|e| e.to_string())?;
    }
    if let Some(anchor) = shared.anchor.lock().ok().and_then(|a| a.clone()) {
        ws.send(Message::text(anchor)).map_err(|e| e.to_string())?;
    }
    // Only the master's own interface (on this device) may steer playback.
    let master = address.ip().is_loopback();
    let mut seq = 0u64;
    let mut next_beat = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        match ws.read() {
            Ok(Message::Text(text)) => {
                // Stamped on arrival; the reply leaves right after.
                let ts = now();
                handle(&mut ws, text.as_str(), ts, id, master, shared)?;
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
        while let Ok(text) = inbox.try_recv() {
            ws.send(Message::text(text)).map_err(|e| e.to_string())?;
        }
        let kicked = shared
            .peers
            .lock()
            .map(|peers| peers.get(&id).is_some_and(|p| p.kicked))
            .unwrap_or(false);
        if kicked {
            break;
        }
        if Instant::now() >= next_beat {
            seq += 1;
            send(
                &mut ws,
                json!({ "type": "heartbeat", "v": PROTOCOL, "seq": seq, "ts": now() }),
            )?;
            next_beat += HEARTBEAT;
        }
    }
    let _ = ws.close(None);
    let _ = ws.flush();
    Ok(())
}

fn handle(
    ws: &mut WebSocket<TcpStream>,
    text: &str,
    ts: f64,
    id: u64,
    master: bool,
    shared: &Shared,
) -> Result<(), String> {
    let Ok(message) = serde_json::from_str::<Value>(text) else {
        return Ok(());
    };
    match message.get("type").and_then(Value::as_str) {
        Some("ping") => {
            let t0 = message.get("t0").cloned().unwrap_or(Value::Null);
            send(
                ws,
                json!({ "type": "pong", "v": PROTOCOL, "t0": t0, "ts": ts }),
            )?;
        }
        Some("hello") => {
            let name: String = message
                .get("deviceName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(60)
                .collect();
            update(shared, id, |peer| peer.name = name);
        }
        Some("status") => update(shared, id, |peer| {
            let text = |key: &str| {
                message
                    .get(key)
                    .and_then(Value::as_str)
                    .map(|s| s.chars().take(80).collect::<String>())
            };
            peer.rtt = message.get("rtt").and_then(Value::as_f64);
            peer.spread = message.get("spread").and_then(Value::as_f64);
            peer.samples = message.get("samples").and_then(Value::as_u64).unwrap_or(0);
            peer.project_key = text("projectKey");
            peer.follow = text("follow");
            peer.progress = message.get("progress").and_then(Value::as_f64);
            peer.setlist_ready = message.get("setlistReady").and_then(Value::as_u64);
            peer.setlist_total = message.get("setlistTotal").and_then(Value::as_u64);
        }),
        Some("anchor") if master => {
            let mut anchor = message.clone();
            anchor["seq"] = json!(shared.anchor_seq.fetch_add(1, Ordering::SeqCst) + 1);
            let text = anchor.to_string();
            if let Ok(mut last) = shared.anchor.lock() {
                *last = Some(text.clone());
            }
            broadcast_except(shared, &text, Some(id));
        }
        _ => update(shared, id, |_| {}),
    }
    Ok(())
}

fn hex_sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Regular files below `root` with paths relative to it ('/' separated). Hidden entries (temporary
/// files of the autosave, the band cache index), links and recorded takes are left out.
fn collect(
    root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), String> {
    if depth > 8 {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".part") {
            continue;
        }
        let path = entry.path();
        let kind = fs::symlink_metadata(&path)
            .map_err(|e| e.to_string())?
            .file_type();
        if kind.is_dir() {
            // Recorded takes stay on the device that recorded them.
            if path == root.join("assets").join("takes") {
                continue;
            }
            collect(root, &path, depth + 1, out)?;
        } else if kind.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            out.push((relative, path));
            if out.len() > MAX_FILES {
                return Err(crate::tr!(
                    "The project folder contains too many files to share.",
                    "Der Projektordner enthält zu viele Dateien zum Teilen."
                )
                .into());
            }
        }
    }
    Ok(())
}

fn hash_large(
    shared: &Shared,
    path: &Path,
    size: u64,
    modified: SystemTime,
) -> Result<String, String> {
    let key = (path.to_path_buf(), size, modified);
    if let Some(sha) = shared.hashes.lock().ok().and_then(|h| h.get(&key).cloned()) {
        return Ok(sha);
    }
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
    let sha = format!("{:x}", hasher.finalize());
    if let Ok(mut hashes) = shared.hashes.lock() {
        hashes.insert(key, sha.clone());
    }
    Ok(sha)
}

/// A project folder as the hub offers it: its file list for the devices and the files by SHA-256.
struct Manifest {
    key: String,
    name: String,
    project_file: String,
    list: Vec<Value>,
    files: HashMap<String, Served>,
    bytes: u64,
}

/// Lists the project folder and hashes its files.
fn manifest(shared: &Shared, project_file: &Path) -> Result<Manifest, String> {
    let project_file = fs::canonicalize(project_file).map_err(|e| e.to_string())?;
    let root = project_file
        .parent()
        .ok_or(crate::tr!("Project folder missing", "Projektordner fehlt"))?
        .to_path_buf();
    let project_name = project_file
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| n.ends_with(".loopstudio"))
        .ok_or(crate::tr!(
            "Please choose a .loopstudio project file.",
            "Bitte eine .loopstudio-Projektdatei wählen."
        ))?
        .to_owned();
    let mut found = Vec::new();
    collect(&root, &root, 0, &mut found)?;
    let mut files = HashMap::new();
    let mut list = Vec::new();
    let mut total = 0u64;
    let mut name = String::new();
    for (relative, path) in found {
        let metadata = fs::metadata(&path).map_err(|e| e.to_string())?;
        let (sha, size, served) = if metadata.len() <= SNAPSHOT_MAX {
            let bytes = fs::read(&path).map_err(|e| e.to_string())?;
            if relative == project_name {
                name = serde_json::from_slice::<Value>(&bytes)
                    .ok()
                    .and_then(|v| v["name"].as_str().map(String::from))
                    .unwrap_or_default();
            }
            (
                hex_sha256(&bytes),
                bytes.len() as u64,
                Served::Memory(Arc::new(bytes)),
            )
        } else {
            let modified = metadata.modified().map_err(|e| e.to_string())?;
            let sha = hash_large(shared, &path, metadata.len(), modified)?;
            (sha, metadata.len(), Served::Disk(path))
        };
        total += size;
        list.push(json!({ "path": relative, "size": size, "sha256": sha }));
        files.insert(sha, served);
    }
    Ok(Manifest {
        key: hex_sha256(project_file.to_string_lossy().as_bytes())[..16].to_owned(),
        name,
        project_file: project_name,
        list,
        files,
        bytes: total,
    })
}

/// Lists the project folder, makes its files available for download and tells every client.
fn share(shared: &Shared, project_file: &Path) -> Result<Value, String> {
    let song = manifest(shared, project_file)?;
    let message = json!({
        "type": "project.open",
        "v": PROTOCOL,
        "key": song.key,
        "name": song.name,
        "projectFile": song.project_file,
        "files": song.list,
    })
    .to_string();
    if let Ok(mut served) = shared.files.lock() {
        *served = song.files;
    }
    if let Ok(mut project) = shared.project.lock() {
        *project = Some(message.clone());
    }
    // An anchor of the previous song must not steer the new one.
    if let Ok(mut anchor) = shared.anchor.lock() {
        *anchor = None;
    }
    broadcast(shared, &message);
    Ok(json!({ "key": song.key, "files": song.list.len(), "bytes": song.bytes }))
}

/// Offers every song of the setlist for download and tells every client, so devices can load the
/// songs ahead in this order. An empty list ends the setlist.
fn share_setlist(shared: &Shared, name: &str, paths: &[String]) -> Result<Value, String> {
    let mut files = HashMap::new();
    let mut songs = Vec::new();
    for path in paths.iter().take(200) {
        let song = manifest(shared, Path::new(path))?;
        songs.push(json!({
            "key": song.key,
            "name": song.name,
            "projectFile": song.project_file,
            "files": song.list,
        }));
        files.extend(song.files);
    }
    let name: String = name.chars().take(80).collect();
    let message =
        json!({ "type": "setlist", "v": PROTOCOL, "name": name, "songs": songs }).to_string();
    if let Ok(mut served) = shared.setlist_files.lock() {
        *served = files;
    }
    if let Ok(mut setlist) = shared.setlist.lock() {
        *setlist = (!songs.is_empty()).then(|| message.clone());
    }
    broadcast(shared, &message);
    Ok(json!({ "songs": songs.len() }))
}

/// The addresses other devices in the local network reach this one at. A UDP "connection"
/// sends nothing; it only asks the system which interface it would route through.
pub(crate) fn local_addresses() -> Vec<String> {
    let mut found = Vec::new();
    for probe in ["192.168.0.1:9", "10.0.0.1:9", "172.16.0.1:9", "8.8.8.8:53"] {
        let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
            continue;
        };
        if socket.connect(probe).is_err() {
            continue;
        }
        if let Ok(local) = socket.local_addr() {
            let ip = local.ip();
            let text = ip.to_string();
            if !ip.is_loopback() && !ip.is_unspecified() && !found.contains(&text) {
                found.push(text);
            }
        }
    }
    found
}

#[tauri::command]
pub fn band_host_start(
    state: tauri::State<BandState>,
    port: Option<u16>,
) -> Result<HostInfo, String> {
    let mut host = state.host.lock().map_err(|e| e.to_string())?;
    if let Some(running) = host.as_ref() {
        return Ok(running.info());
    }
    let port = port.unwrap_or(DEFAULT_PORT);
    let started = Host::start(port).map_err(|e| {
        crate::trf!(
            "The band session could not open port {}: {}",
            "Die Band-Session konnte Port {} nicht öffnen: {}",
            port,
            e
        )
    })?;
    let info = started.info();
    *host = Some(started);
    Ok(info)
}

#[tauri::command]
pub fn band_host_stop(state: tauri::State<BandState>) -> Result<(), String> {
    if let Some(host) = state.host.lock().map_err(|e| e.to_string())?.take() {
        host.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn band_host_status(state: tauri::State<BandState>) -> Result<Option<HostInfo>, String> {
    Ok(state
        .host
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(Host::info))
}

/// Master: ask one device to check and reopen the song (`reload`) or remove it (`kick`).
#[tauri::command]
pub fn band_peer_command(
    state: tauri::State<BandState>,
    id: u64,
    action: String,
) -> Result<(), String> {
    let host = state.host.lock().map_err(|e| e.to_string())?;
    let shared = host.as_ref().map(|h| h.shared.clone()).ok_or(crate::tr!(
        "No band session is running.",
        "Es läuft keine Band-Session."
    ))?;
    peer_command(&shared, id, &action)
}

fn peer_command(shared: &Shared, id: u64, action: &str) -> Result<(), String> {
    let mut peers = shared.peers.lock().map_err(|e| e.to_string())?;
    let peer = peers.get_mut(&id).ok_or(crate::tr!(
        "This device is no longer connected.",
        "Dieses Gerät ist nicht mehr verbunden."
    ))?;
    let message = match action {
        "reload" => json!({ "type": "reload", "v": PROTOCOL }),
        "kick" => {
            peer.kicked = true;
            json!({ "type": "kicked", "v": PROTOCOL })
        }
        _ => return Err("unknown action".into()),
    };
    let _ = peer.outbox.send(message.to_string());
    Ok(())
}

/// Shares the project the master has just opened with every device in the session.
#[tauri::command]
pub async fn band_share_project(app: tauri::AppHandle, path: String) -> Result<Value, String> {
    let shared = {
        let state = app.state::<BandState>();
        let host = state.host.lock().map_err(|e| e.to_string())?;
        host.as_ref().map(|h| h.shared.clone())
    }
    .ok_or(crate::tr!(
        "No band session is running.",
        "Es läuft keine Band-Session."
    ))?;
    tauri::async_runtime::spawn_blocking(move || share(&shared, Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Shares the setlist the master has opened (or an empty one to end it) with every device.
#[tauri::command]
pub async fn band_share_setlist(
    app: tauri::AppHandle,
    name: String,
    paths: Vec<String>,
) -> Result<Value, String> {
    let shared = {
        let state = app.state::<BandState>();
        let host = state.host.lock().map_err(|e| e.to_string())?;
        host.as_ref().map(|h| h.shared.clone())
    }
    .ok_or(crate::tr!(
        "No band session is running.",
        "Es läuft keine Band-Session."
    ))?;
    tauri::async_runtime::spawn_blocking(move || share_setlist(&shared, &name, &paths))
        .await
        .map_err(|e| e.to_string())?
}

/// Port of the band session's hub while this device is the master; for browsers to join it.
pub(crate) fn running_port(app: &tauri::AppHandle) -> Option<u16> {
    let state = app.state::<BandState>();
    let host = state.host.lock().ok()?;
    host.as_ref().map(|h| h.port)
}

pub fn stop(state: tauri::State<BandState>) {
    if let Ok(mut host) = state.host.lock() {
        if let Some(host) = host.take() {
            host.stop();
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn read_json<S: Read + Write>(ws: &mut WebSocket<S>) -> Value {
        let message = ws.read().unwrap();
        serde_json::from_str(message.to_text().unwrap()).unwrap()
    }

    #[test]
    fn hub_answers_ping_registers_client_and_sends_heartbeats() {
        let host = Host::start(0).unwrap();
        let url = format!("ws://127.0.0.1:{}/session", host.port);
        let (mut ws, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(read_json(&mut ws)["type"], "welcome");
        ws.send(Message::text(
            json!({ "type": "hello", "deviceName": "Bass" }).to_string(),
        ))
        .unwrap();
        ws.send(Message::text(
            json!({ "type": "ping", "t0": 12.5 }).to_string(),
        ))
        .unwrap();
        let (mut pong, mut beats) = (false, 0);
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !(pong && beats >= 2) {
            let message = read_json(&mut ws);
            match message["type"].as_str() {
                Some("pong") => {
                    assert_eq!(message["t0"], 12.5);
                    assert!(message["ts"].as_f64().unwrap() >= 0.0);
                    pong = true;
                }
                Some("heartbeat") => beats += 1,
                _ => {}
            }
        }
        assert!(pong, "no pong");
        assert!(beats >= 2, "fewer than two heartbeats");
        let info = host.info();
        assert_eq!(info.peers.len(), 1);
        assert_eq!(info.peers[0].name, "Bass");
        host.stop();
    }

    #[test]
    fn range_header_is_read() {
        assert_eq!(
            range_start("GET /files/x HTTP/1.1\r\nRange: bytes=100-\r\n\r\n"),
            Some(100)
        );
        assert_eq!(
            range_start("GET /files/x HTTP/1.1\r\nHost: a\r\n\r\n"),
            None
        );
    }

    /// Writes a small project: manifest, a "recording" larger than the snapshot limit, a note file.
    pub(crate) fn sample_project(dir: &Path) -> PathBuf {
        fs::create_dir_all(dir.join("materials")).unwrap();
        let manifest = dir.join("project.loopstudio");
        fs::write(&manifest, br#"{"name":"Testsong"}"#).unwrap();
        let recording: Vec<u8> = (0..(SNAPSHOT_MAX as usize + 1000))
            .map(|i| (i % 251) as u8)
            .collect();
        fs::write(dir.join("song.wav"), recording).unwrap();
        fs::write(dir.join("materials/abc.json"), b"{\"version\":1}").unwrap();
        fs::write(dir.join(".tmp123"), b"autosave in flight").unwrap();
        fs::create_dir_all(dir.join("assets/takes")).unwrap();
        fs::write(dir.join("assets/takes/1-in1.flac"), b"take").unwrap();
        manifest
    }

    #[test]
    fn shared_project_reaches_late_clients_and_files_are_served() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = sample_project(dir.path());
        let host = Host::start(0).unwrap();
        let summary = share(&host.shared, &manifest).unwrap();
        assert_eq!(summary["files"], 3, "hidden temp file and takes left out");

        let url = format!("ws://127.0.0.1:{}/session", host.port);
        let (mut ws, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(read_json(&mut ws)["type"], "welcome");
        let open = read_json(&mut ws);
        assert_eq!(open["type"], "project.open");
        assert_eq!(open["name"], "Testsong");
        assert_eq!(open["projectFile"], "project.loopstudio");
        let files = open["files"].as_array().unwrap();
        let wav = files.iter().find(|f| f["path"] == "song.wav").unwrap();
        assert!(files.iter().any(|f| f["path"] == "materials/abc.json"));

        // The master keeps saving; the snapshot still serves the shared version.
        fs::write(&manifest, br#"{"name":"changed"}"#).unwrap();
        let small = files
            .iter()
            .find(|f| f["path"] == "project.loopstudio")
            .unwrap();
        let body = http_get(host.port, small["sha256"].as_str().unwrap(), None);
        assert_eq!(body, br#"{"name":"Testsong"}"#);

        let sha = wav["sha256"].as_str().unwrap();
        let full = http_get(host.port, sha, None);
        assert_eq!(full.len() as u64, wav["size"].as_u64().unwrap());
        let rest = http_get(host.port, sha, Some(1000));
        assert_eq!(rest, full[1000..]);
        assert!(http_get(host.port, &"0".repeat(64), None) == b"not shared");
        host.stop();
    }

    #[test]
    fn setlist_songs_are_offered_ahead_and_reach_late_clients() {
        let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let first = sample_project(one.path());
        let second = sample_project(two.path());
        fs::write(&second, br#"{"name":"Zweiter Song"}"#).unwrap();
        let host = Host::start(0).unwrap();
        share(&host.shared, &first).unwrap();
        let paths = [first, second].map(|p| p.to_string_lossy().into_owned());
        assert_eq!(
            share_setlist(&host.shared, "Probe", &paths).unwrap()["songs"],
            2
        );

        let url = format!("ws://127.0.0.1:{}/session", host.port);
        let (mut ws, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(read_json(&mut ws)["type"], "welcome");
        let setlist = read_json(&mut ws);
        assert_eq!(setlist["type"], "setlist");
        assert_eq!(setlist["name"], "Probe");
        let songs = setlist["songs"].as_array().unwrap();
        assert_eq!(songs[1]["name"], "Zweiter Song");
        assert_ne!(songs[0]["key"], songs[1]["key"]);
        assert_eq!(read_json(&mut ws)["type"], "project.open");

        // The second song is not open, yet its files can be loaded.
        let manifest = songs[1]["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == "project.loopstudio")
            .unwrap();
        let body = http_get(host.port, manifest["sha256"].as_str().unwrap(), None);
        assert_eq!(body, br#"{"name":"Zweiter Song"}"#);

        // An empty setlist ends it: late clients no longer get one, its files are gone.
        share_setlist(&host.shared, "", &[]).unwrap();
        assert!(host.shared.setlist.lock().unwrap().is_none());
        assert!(http_get(host.port, manifest["sha256"].as_str().unwrap(), None) == b"not shared");
        host.stop();
    }

    /// Starts a hub, shares the project and returns the port and the `project.open` message.
    /// The hub keeps running for the rest of the test process.
    pub(crate) fn share_for_test(manifest: &Path) -> (u16, Value) {
        let host = Host::start(0).unwrap();
        share(&host.shared, manifest).unwrap();
        let message = host.shared.project.lock().unwrap().clone().unwrap();
        let port = host.port;
        std::mem::forget(host);
        (port, serde_json::from_str(&message).unwrap())
    }

    #[test]
    fn anchors_from_the_master_reach_slaves_and_late_joiners() {
        let host = Host::start(0).unwrap();
        let url = format!("ws://127.0.0.1:{}/session", host.port);
        let (mut slave, _) = tungstenite::connect(url.as_str()).unwrap();
        let (mut master, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(read_json(&mut slave)["type"], "welcome");
        assert_eq!(read_json(&mut master)["type"], "welcome");
        let anchor = json!({ "type": "anchor", "key": "k", "T": 1.0, "P": 2.0, "rate": 1, "playing": true, "loop": null });
        master.send(Message::text(anchor.to_string())).unwrap();
        let next_anchor = |ws: &mut WebSocket<_>| loop {
            let message = read_json(ws);
            if message["type"] == "anchor" {
                break message;
            }
        };
        let received = next_anchor(&mut slave);
        assert_eq!(received["P"], 2.0);
        assert_eq!(received["seq"], 1);
        let (mut late, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(next_anchor(&mut late)["seq"], 1);
        host.stop();
    }

    #[test]
    fn the_master_can_reload_and_remove_a_device() {
        let host = Host::start(0).unwrap();
        let url = format!("ws://127.0.0.1:{}/session", host.port);
        let (mut ws, _) = tungstenite::connect(url.as_str()).unwrap();
        assert_eq!(read_json(&mut ws)["type"], "welcome");
        let id = *host.shared.peers.lock().unwrap().keys().next().unwrap();
        peer_command(&host.shared, id, "reload").unwrap();
        peer_command(&host.shared, id, "kick").unwrap();
        let mut seen = Vec::new();
        loop {
            match ws.read() {
                Ok(Message::Text(text)) => {
                    let message: Value = serde_json::from_str(text.as_str()).unwrap();
                    if message["type"] != "heartbeat" {
                        seen.push(message["type"].as_str().unwrap().to_owned());
                    }
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
        assert_eq!(seen, ["reload", "kicked"]);
        assert!(peer_command(&host.shared, 999, "reload").is_err());
        host.stop();
    }

    pub(crate) fn http_get(port: u16, sha: &str, from: Option<u64>) -> Vec<u8> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let range = from
            .map(|f| format!("Range: bytes={f}-\r\n"))
            .unwrap_or_default();
        write!(
            stream,
            "GET /files/{sha} HTTP/1.1\r\nHost: x\r\n{range}\r\n"
        )
        .unwrap();
        let mut response = Vec::new();
        stream.read_to_end(&mut response).unwrap();
        let split = response.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        response[split..].to_vec()
    }
}
