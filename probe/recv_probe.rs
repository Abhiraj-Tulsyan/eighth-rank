// THROWAWAY PROBE (#36): does a blocking UDP recv_from with a short read
// timeout on Windows write into the stack after it has returned?
use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const PATTERN: u64 = 0xA5A5_A5A5_A5A5_A5A5;

#[inline(never)]
fn canary(round: u64, who: usize) -> u64 {
    let mut area = [PATTERN; 512];
    std::hint::black_box(&mut area);
    std::thread::sleep(Duration::from_micros(300));
    std::hint::black_box(&mut area);
    let bad: Vec<(usize, u64)> = area
        .iter()
        .enumerate()
        .filter(|(_, v)| **v != PATTERN)
        .map(|(i, v)| (i, *v))
        .take(6)
        .collect();
    if !bad.is_empty() {
        println!("CORRUPTED thread {who} round {round}: {bad:x?}");
    }
    bad.len() as u64
}

#[inline(never)]
fn receive_once(sock: &UdpSocket, timeout_ms: u64, drain: bool, dead: Option<std::net::SocketAddr>) {
    // Windows: a datagram to a port nobody listens on comes back as an ICMP
    // "port unreachable", and the next recvfrom fails with WSAECONNRESET.
    if let Some(dead) = dead {
        let _ = sock.send_to(&[1u8; 60], dead);
    }
    let mut buf = [0u8; 2048];
    let _ = sock.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
    if sock.recv_from(&mut buf).is_ok() && drain {
        let _ = sock.set_nonblocking(true);
        while sock.recv_from(&mut buf).is_ok() {}
        let _ = sock.set_nonblocking(false);
    }
    std::hint::black_box(&buf);
}

fn main() {
    let drain = std::env::args().any(|a| a == "drain");
    let icmp = std::env::args().any(|a| a == "icmp");
    let dead = if icmp {
        let gone = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = gone.local_addr().unwrap();
        drop(gone);
        Some(addr)
    } else {
        None
    };
    let secs: u64 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(120);
    let stop = Arc::new(AtomicBool::new(false));
    let corrupt = Arc::new(AtomicU64::new(0));
    let rounds = Arc::new(AtomicU64::new(0));
    let mut handles = Vec::new();
    let mut targets = Vec::new();
    for who in 0..6 {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        targets.push(sock.local_addr().unwrap());
        let (stop, corrupt, rounds) = (stop.clone(), corrupt.clone(), rounds.clone());
        handles.push(std::thread::spawn(move || {
            let mut r = 0u64;
            while !stop.load(Ordering::Relaxed) {
                receive_once(&sock, 1 + (r % 3), drain, if r % 2 == 0 { dead } else { None });
                corrupt.fetch_add(canary(r, who), Ordering::Relaxed);
                r += 1;
            }
            rounds.fetch_add(r, Ordering::Relaxed);
        }));
    }
    for s in 0..3 {
        let targets = targets.clone();
        let stop = stop.clone();
        handles.push(std::thread::spawn(move || {
            let out = UdpSocket::bind("127.0.0.1:0").unwrap();
            let mut x: u64 = 0x9E37_79B9_7F4A_7C15 ^ s;
            let data = [7u8; 120];
            while !stop.load(Ordering::Relaxed) {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                let to = targets[(x % targets.len() as u64) as usize];
                let len = 40 + (x >> 8) as usize % 81;
                let _ = out.send_to(&data[..len], to);
                std::thread::sleep(Duration::from_micros(200 + (x >> 20) % 1800));
            }
        }));
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(secs) {
        std::thread::sleep(Duration::from_millis(500));
    }
    stop.store(true, Ordering::Relaxed);
    for h in handles {
        let _ = h.join();
    }
    println!(
        "drain={drain} icmp={icmp}: {} rounds, {} corrupted words",
        rounds.load(Ordering::Relaxed),
        corrupt.load(Ordering::Relaxed)
    );
}
