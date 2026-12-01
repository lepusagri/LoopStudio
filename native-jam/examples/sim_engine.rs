//! Test helper (not shipped): plays the app's part. Creates the shared file, writes a 440 Hz
//! tone into the send ring at real-time pace and reads what comes back for `secs` seconds;
//! prints the received level and the delay of the echo.
#[path = "../../shared/jam_ring.rs"]
mod jam_ring;
use jam_ring::{Direction, Region};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = std::path::PathBuf::from(&args[1]);
    let secs: f64 = args.get(2).map(|s| s.parse().unwrap()).unwrap_or(3.0);
    let region = Region::create(&path, 48000, 2, 2, 48000).unwrap();
    let send = region.ring(Direction::ToNet);
    let recv = region.ring(Direction::FromNet);
    println!("ready");
    // Wait for the jam program to open the file.
    std::thread::sleep(Duration::from_millis(300));
    let start = Instant::now();
    let mut written = 0usize;
    let mut click_sent: Option<Instant> = None;
    let mut click_back: Option<Instant> = None;
    let mut got = vec![0f32; 2 * 4096];
    let mut received = 0usize;
    let mut energy = 0f64;
    while start.elapsed().as_secs_f64() < secs {
        let due = (start.elapsed().as_secs_f64() * 48000.0) as usize;
        let mut block = Vec::new();
        while written < due {
            // A tone, and a click at 1.0 s.
            let t = written as f32 / 48000.0;
            let mut v = 0.3 * (2.0 * std::f32::consts::PI * 440.0 * t).sin();
            if written == 48000 {
                v = 0.99;
                click_sent = Some(Instant::now());
            }
            block.push(v);
            block.push(-v);
            written += 1;
        }
        send.write(&block);
        let n = recv.read(&mut got);
        for i in 0..n {
            let (l, r) = (got[2 * i], got[2 * i + 1]);
            energy += (l * l) as f64;
            if click_back.is_none() && l > 0.9 {
                click_back = Some(Instant::now());
            }
            let _ = r;
        }
        received += n;
        std::thread::sleep(Duration::from_millis(2));
    }
    let rms = (energy / received.max(1) as f64).sqrt();
    println!("written {written} received {received} rms {rms:.3}");
    if let (Some(a), Some(b)) = (click_sent, click_back) {
        println!("click back after {:.1} ms", (b - a).as_secs_f64() * 1000.0);
    } else {
        println!("click not back");
    }
}
