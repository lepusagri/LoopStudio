//! Band session, prototype stage: a small hub on the master device.
//!
//! The hub listens on one TCP port for WebSocket connections from every interface in the band,
//! including the master's own (through 127.0.0.1). It is the session clock: each `pong` and
//! `heartbeat` carries the hub's monotonic time in milliseconds, so every client can work out
//! its offset to that clock. This stage only measures; transport control and project
//! distribution follow in the next phases (see the band sync concept).
//!
//! One thread per client reads with a short timeout, answers `ping` at once and sends a
//! heartbeat every 500 ms, stamped when it is written.

use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::ErrorKind,
    net::{SocketAddr, TcpListener, TcpStream, UdpSocket},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tungstenite::{Message, WebSocket};

pub const DEFAULT_PORT: u16 = 47800;
const PROTOCOL: u64 = 1;
const HEARTBEAT: Duration = Duration::from_millis(500);
/// How long one read waits before the thread looks at heartbeats and the stop flag.
const POLL: Duration = Duration::from_millis(20);

struct PeerEntry {
    name: String,
    address: String,
    rtt: Option<f64>,
    spread: Option<f64>,
    samples: u64,
    last_seen: Instant,
}

type Peers = Arc<Mutex<HashMap<u64, PeerEntry>>>;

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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    port: u16,
    /// This device's addresses in the local network, for joining by hand or by QR code.
    addresses: Vec<String>,
    peers: Vec<Peer>,
}

struct Host {
    port: u16,
    stop: Arc<AtomicBool>,
    peers: Peers,
}

impl Host {
    /// Opens the port (0 = any free port) and starts accepting clients.
    fn start(port: u16) -> std::io::Result<Host> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        let port = listener.local_addr()?.port();
        listener.set_nonblocking(true)?;
        let stop = Arc::new(AtomicBool::new(false));
        let peers: Peers = Arc::default();
        let epoch = Instant::now();
        {
            let (stop, peers) = (stop.clone(), peers.clone());
            thread::spawn(move || accept_loop(listener, epoch, stop, peers));
        }
        Ok(Host { port, stop, peers })
    }

    fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    fn info(&self) -> HostInfo {
        let peers = self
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
                    })
                    .collect();
                list.sort_by_key(|p| p.id);
                list
            })
            .unwrap_or_default();
        HostInfo {
            port: self.port,
            addresses: local_addresses(),
            peers,
        }
    }
}

#[derive(Default)]
pub struct BandState {
    host: Mutex<Option<Host>>,
}

fn accept_loop(listener: TcpListener, epoch: Instant, stop: Arc<AtomicBool>, peers: Peers) {
    let mut next_id = 1u64;
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, address)) => {
                let id = next_id;
                next_id += 1;
                let (stop, peers) = (stop.clone(), peers.clone());
                thread::spawn(move || {
                    let _ = serve(stream, address, id, epoch, &stop, &peers);
                    if let Ok(mut peers) = peers.lock() {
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

fn update(peers: &Peers, id: u64, change: impl FnOnce(&mut PeerEntry)) {
    if let Ok(mut peers) = peers.lock() {
        if let Some(peer) = peers.get_mut(&id) {
            change(peer);
            peer.last_seen = Instant::now();
        }
    }
}

fn serve(
    stream: TcpStream,
    address: SocketAddr,
    id: u64,
    epoch: Instant,
    stop: &AtomicBool,
    peers: &Peers,
) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    // Accepted sockets inherit the listener's non-blocking mode on some systems.
    stream.set_nonblocking(false).map_err(err)?;
    // Small messages must leave at once, not wait for more data (Nagle).
    stream.set_nodelay(true).map_err(err)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    let mut ws = tungstenite::accept(stream).map_err(|e| e.to_string())?;
    ws.get_ref().set_read_timeout(Some(POLL)).map_err(err)?;
    if let Ok(mut list) = peers.lock() {
        list.insert(
            id,
            PeerEntry {
                name: String::new(),
                address: address.ip().to_string(),
                rtt: None,
                spread: None,
                samples: 0,
                last_seen: Instant::now(),
            },
        );
    }
    let now = || epoch.elapsed().as_secs_f64() * 1000.0;
    send(&mut ws, json!({ "type": "welcome", "v": PROTOCOL, "hubTime": now() }))?;
    let mut seq = 0u64;
    let mut next_beat = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        match ws.read() {
            Ok(Message::Text(text)) => {
                // Stamped on arrival; the reply leaves right after.
                let ts = now();
                handle(&mut ws, text.as_str(), ts, id, peers)?;
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => break,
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
    peers: &Peers,
) -> Result<(), String> {
    let Ok(message) = serde_json::from_str::<Value>(text) else {
        return Ok(());
    };
    match message.get("type").and_then(Value::as_str) {
        Some("ping") => {
            let t0 = message.get("t0").cloned().unwrap_or(Value::Null);
            send(ws, json!({ "type": "pong", "v": PROTOCOL, "t0": t0, "ts": ts }))?;
        }
        Some("hello") => {
            let name: String = message
                .get("deviceName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(60)
                .collect();
            update(peers, id, |peer| peer.name = name);
        }
        Some("status") => update(peers, id, |peer| {
            peer.rtt = message.get("rtt").and_then(Value::as_f64);
            peer.spread = message.get("spread").and_then(Value::as_f64);
            peer.samples = message.get("samples").and_then(Value::as_u64).unwrap_or(0);
        }),
        _ => update(peers, id, |_| {}),
    }
    Ok(())
}

/// The addresses other devices in the local network reach this one at. A UDP "connection"
/// sends nothing; it only asks the system which interface it would route through.
fn local_addresses() -> Vec<String> {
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

pub fn stop(state: tauri::State<BandState>) {
    if let Ok(mut host) = state.host.lock() {
        if let Some(host) = host.take() {
            host.stop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_json<S: std::io::Read + std::io::Write>(ws: &mut WebSocket<S>) -> Value {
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
        ws.send(Message::text(json!({ "type": "ping", "t0": 12.5 }).to_string()))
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
}
