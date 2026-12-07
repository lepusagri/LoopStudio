//! loopstudio-jam: the jam plugin. LoopStudio starts it for a session and ends it afterwards,
//! so that nothing of it stays in memory when nobody plays together.
//!
//! Audio comes and goes through the shared-memory rings (`shared/jam_ring.rs`); the network
//! side speaks JackTrip's UDP protocol, so the other end can be LoopStudio or plain JackTrip.
//!
//! Control: arguments at the start; `stop` or the end of stdin ends the session (also when
//! LoopStudio quits). Status: one JSON object per line on stdout.

mod jacktrip;
#[path = "../../shared/jam_ring.rs"]
mod jam_ring;

use jacktrip::{Header, Packet};
use jam_ring::{Direction, Region, Ring};
use std::{
    io::{BufRead, Write},
    net::{SocketAddr, ToSocketAddrs, UdpSocket},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Debug, PartialEq)]
enum Mode {
    /// Waits for the other side and answers where its packets come from.
    Server,
    /// Sends to `host:port`.
    Client(String),
}

#[derive(Debug)]
struct Options {
    shm: PathBuf,
    mode: Mode,
    port: u16,
    local_port: u16,
    frames: u16,
    bits: u8,
}

fn usage() -> String {
    "usage: loopstudio-jam --shm <file> (--server | --client <host>) [--port 4464] \
     [--local-port 4464] [--frames 128] [--bits 16|32|8]"
        .into()
}

fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut args = args.into_iter();
    let (mut shm, mut mode) = (None, None);
    let (mut port, mut local_port) = (jacktrip::DEFAULT_PORT, None);
    let (mut frames, mut bits) = (128u16, 16u8);
    while let Some(arg) = args.next() {
        let mut value = |name: &str| args.next().ok_or(format!("{name} needs a value"));
        match arg.as_str() {
            "--shm" => shm = Some(PathBuf::from(value("--shm")?)),
            "--server" => mode = Some(Mode::Server),
            "--client" => mode = Some(Mode::Client(value("--client")?)),
            "--port" => port = value("--port")?.parse().map_err(|_| "bad --port")?,
            "--local-port" => {
                local_port = Some(
                    value("--local-port")?
                        .parse()
                        .map_err(|_| "bad --local-port")?,
                )
            }
            "--frames" => frames = value("--frames")?.parse().map_err(|_| "bad --frames")?,
            "--bits" => bits = value("--bits")?.parse().map_err(|_| "bad --bits")?,
            other => return Err(format!("unknown argument {other}\n{}", usage())),
        }
    }
    if !(16..=2048).contains(&frames) {
        return Err("--frames must be 16 to 2048".into());
    }
    if jacktrip::bytes_per_sample(bits).is_none() {
        return Err("--bits must be 8, 16 or 32".into());
    }
    Ok(Options {
        shm: shm.ok_or_else(usage)?,
        mode: mode.ok_or_else(usage)?,
        port,
        local_port: local_port.unwrap_or(port),
        frames,
        bits,
    })
}

/// `host` as `host:port` for resolving; a port in `host` wins over `port`.
fn target_address(host: &str, port: u16) -> String {
    let host = host.trim();
    if host.parse::<SocketAddr>().is_ok() {
        return host.into(); // 1.2.3.4:5000 or [::1]:5000
    }
    if host.parse::<std::net::Ipv6Addr>().is_ok() {
        return format!("[{host}]:{port}");
    }
    match host.rsplit_once(':') {
        Some((_, p)) if p.parse::<u16>().is_ok() => host.into(),
        _ => format!("{host}:{port}"),
    }
}

fn json_string(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn fail(message: &str) -> ! {
    say(&format!(
        "{{\"type\":\"error\",\"message\":{}}}",
        json_string(message)
    ));
    std::process::exit(1);
}

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    peer: Mutex<Option<SocketAddr>>,
    /// Milliseconds since the start when the last packet came.
    last_heard: AtomicU64,
    received: AtomicU64,
    lost: AtomicU64,
    late: AtomicU64,
    overflow: AtomicU64,
    sent: AtomicU64,
    peer_stopped: AtomicBool,
    problem: Mutex<Option<String>>,
}

fn now_micros() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

fn bind(options: &Options, peer: Option<SocketAddr>) -> std::io::Result<UdpSocket> {
    let any = if peer.is_some_and(|p| p.is_ipv6()) {
        "[::]"
    } else {
        "0.0.0.0"
    };
    match UdpSocket::bind(format!("{any}:{}", options.local_port)) {
        Ok(socket) => Ok(socket),
        // A client can send from any port: the other side answers where packets come from.
        Err(_) if peer.is_some() => UdpSocket::bind(format!("{any}:0")),
        Err(error) => Err(error),
    }
}

/// Receives packets into the ring until stopped.
fn receive(
    socket: UdpSocket,
    ring: Ring,
    rate: u32,
    server: bool,
    shared: Arc<Shared>,
    start: Instant,
) {
    let mut datagram = vec![0u8; 65536];
    let mut audio = Vec::new();
    let mut last_seq: Option<u16> = None;
    let mut wrong_rate_reported = false;
    while !shared.stop.load(Ordering::Relaxed) {
        let (len, from) = match socket.recv_from(&mut datagram) {
            Ok(got) => got,
            Err(_) => continue, // timeout (or an ICMP "unreachable" before the peer runs)
        };
        let bytes = &datagram[..len];
        {
            let mut peer = shared.peer.lock().unwrap();
            match *peer {
                Some(known) if known != from => {
                    // Someone else, while the peer is alive: ignore. After 3 s of silence the
                    // server takes the newcomer (the peer restarted from another port).
                    let silent = start.elapsed().as_millis() as u64
                        - shared.last_heard.load(Ordering::Relaxed);
                    if !server || silent < 3000 {
                        continue;
                    }
                    *peer = Some(from);
                    last_seq = None;
                }
                None if server => {
                    *peer = Some(from);
                    last_seq = None;
                }
                _ => {}
            }
        }
        shared
            .last_heard
            .store(start.elapsed().as_millis() as u64, Ordering::Relaxed);
        match jacktrip::parse(bytes) {
            Ok(Packet::Stop) => {
                shared.peer_stopped.store(true, Ordering::Relaxed);
                if server {
                    *shared.peer.lock().unwrap() = None;
                }
                last_seq = None;
            }
            Ok(Packet::Audio { header, channels }) => {
                shared.peer_stopped.store(false, Ordering::Relaxed);
                if jacktrip::rate_of(header.rate_code) != Some(rate) {
                    if !wrong_rate_reported {
                        wrong_rate_reported = true;
                        let theirs = jacktrip::rate_of(header.rate_code)
                            .map(|r| format!("{r} Hz"))
                            .unwrap_or_else(|| "?".into());
                        *shared.problem.lock().unwrap() = Some(format!("rate:{theirs}:{rate} Hz"));
                    }
                    continue;
                }
                let gap = match last_seq {
                    Some(last) => jacktrip::missing(last, header.seq),
                    None => Some(0),
                };
                let Some(gap) = gap else {
                    shared.late.fetch_add(1, Ordering::Relaxed);
                    continue;
                };
                last_seq = Some(header.seq);
                if gap > 0 {
                    // Silence in place of what was lost keeps the timing.
                    shared.lost.fetch_add(gap as u64, Ordering::Relaxed);
                    let silence = vec![0f32; header.frames as usize * ring.channels];
                    for _ in 0..gap.min(8) {
                        ring.write(&silence);
                    }
                }
                let frames = jacktrip::decode(bytes, &header, channels, ring.channels, &mut audio);
                if ring.write(&audio) < frames {
                    shared.overflow.fetch_add(1, Ordering::Relaxed);
                }
                shared.received.fetch_add(1, Ordering::Relaxed);
            }
            Err(jacktrip::PacketError::UnsupportedBits(bits)) => {
                *shared.problem.lock().unwrap() = Some(format!("bits:{bits}"));
            }
            Err(_) => {}
        }
    }
}

fn status(shared: &Shared, start: Instant) -> String {
    let peer = *shared.peer.lock().unwrap();
    let heard = shared.last_heard.load(Ordering::Relaxed);
    let connected = peer.is_some()
        && heard > 0
        && (start.elapsed().as_millis() as u64).saturating_sub(heard) < 1000;
    let problem = shared.problem.lock().unwrap().clone();
    format!(
        "{{\"type\":\"status\",\"peer\":{},\"connected\":{},\"peerStopped\":{},\"sent\":{},\"received\":{},\"lost\":{},\"late\":{},\"overflow\":{},\"problem\":{}}}",
        peer.map(|p| json_string(&p.to_string()))
            .unwrap_or_else(|| "null".into()),
        connected,
        shared.peer_stopped.load(Ordering::Relaxed),
        shared.sent.load(Ordering::Relaxed),
        shared.received.load(Ordering::Relaxed),
        shared.lost.load(Ordering::Relaxed),
        shared.late.load(Ordering::Relaxed),
        shared.overflow.load(Ordering::Relaxed),
        problem
            .map(|p| json_string(&p))
            .unwrap_or_else(|| "null".into()),
    )
}

fn main() {
    let options = parse_args(std::env::args().skip(1)).unwrap_or_else(|e| fail(&e));
    let region = Region::open(&options.shm).unwrap_or_else(|e| fail(&format!("shm: {e}")));
    let rate = region.rate;
    let rate_code = jacktrip::rate_code(rate)
        .unwrap_or_else(|| fail(&format!("rate:{rate} Hz is not a JackTrip rate")));
    let send_ring = region.ring(Direction::ToNet);
    let receive_ring = region.ring(Direction::FromNet);

    let peer = match &options.mode {
        Mode::Server => None,
        Mode::Client(host) => {
            let target = target_address(host, options.port);
            let addresses: Vec<SocketAddr> = target
                .to_socket_addrs()
                .unwrap_or_else(|e| fail(&format!("host:{host}: {e}")))
                .collect();
            Some(
                addresses
                    .iter()
                    .find(|a| a.is_ipv4())
                    .or(addresses.first())
                    .copied()
                    .unwrap_or_else(|| fail(&format!("host:{host}"))),
            )
        }
    };
    let socket =
        bind(&options, peer).unwrap_or_else(|e| fail(&format!("port:{}: {e}", options.local_port)));
    let local_port = socket.local_addr().map(|a| a.port()).unwrap_or(0);
    let _ = socket.set_read_timeout(Some(Duration::from_millis(100)));

    let incoming = receive_ring.channels as u8;
    let shared = Arc::new(Shared::default());
    *shared.peer.lock().unwrap() = peer;
    let start = Instant::now();
    {
        let socket = socket.try_clone().unwrap_or_else(|e| fail(&e.to_string()));
        let shared = shared.clone();
        let server = options.mode == Mode::Server;
        thread::Builder::new()
            .name("jam-receive".into())
            .spawn(move || receive(socket, receive_ring, rate, server, shared, start))
            .unwrap_or_else(|e| fail(&e.to_string()));
    }
    {
        let shared = shared.clone();
        thread::spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                match line {
                    Ok(line) if line.trim() == "stop" => break,
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
            shared.stop.store(true, Ordering::Relaxed);
        });
    }
    say(&format!(
        "{{\"type\":\"ready\",\"localPort\":{local_port},\"rate\":{rate},\"frames\":{},\"bits\":{}}}",
        options.frames, options.bits
    ));

    let frames = options.frames as usize;
    let channels = send_ring.channels;
    let mut block = vec![0f32; frames * channels];
    let mut packet = Vec::with_capacity(jacktrip::HEADER + block.len() * 4);
    let mut seq: u16 = 0;
    let mut reported = Instant::now();
    // What the other side should send us, and what we send.
    let outgoing = if channels == incoming as usize {
        0
    } else {
        channels as u8
    };
    while !shared.stop.load(Ordering::Relaxed) {
        let peer = *shared.peer.lock().unwrap();
        while send_ring.available() >= frames {
            send_ring.read(&mut block);
            let Some(peer) = peer else {
                continue; // nobody to send to yet: keep the ring empty
            };
            let header = Header {
                timestamp: now_micros(),
                seq,
                frames: options.frames,
                rate_code,
                bits: options.bits,
                incoming,
                outgoing,
            };
            seq = seq.wrapping_add(1);
            jacktrip::encode(&header, &block, channels, &mut packet);
            if socket.send_to(&packet, peer).is_ok() {
                shared.sent.fetch_add(1, Ordering::Relaxed);
            }
        }
        if reported.elapsed() >= Duration::from_millis(500) {
            reported = Instant::now();
            say(&status(&shared, start));
        }
        thread::sleep(Duration::from_micros(500));
    }
    if let Some(peer) = *shared.peer.lock().unwrap() {
        let _ = socket.send_to(&jacktrip::STOP, peer);
    }
    say(&status(&shared, start));
    say("{\"type\":\"stopped\"}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(text: &str) -> Vec<String> {
        text.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn arguments() {
        let o = parse_args(args("--shm x --client 10.0.0.2 --frames 64 --bits 32")).unwrap();
        assert_eq!(o.mode, Mode::Client("10.0.0.2".into()));
        assert_eq!(
            (o.port, o.local_port, o.frames, o.bits),
            (4464, 4464, 64, 32)
        );
        let o = parse_args(args("--server --shm x --port 5000")).unwrap();
        assert_eq!((o.mode, o.local_port), (Mode::Server, 5000));
        assert!(parse_args(args("--server")).is_err());
        assert!(parse_args(args("--shm x --server --bits 24")).is_err());
        assert_eq!(json_string("a\"b\n"), "\"a\\\"b\\u000a\"");
        assert_eq!(target_address("10.0.0.2", 4464), "10.0.0.2:4464");
        assert_eq!(
            target_address("jam.example.org:5000", 4464),
            "jam.example.org:5000"
        );
        assert_eq!(target_address("::1", 4464), "[::1]:4464");
        assert_eq!(target_address("[::1]:6000", 4464), "[::1]:6000");
    }
}
