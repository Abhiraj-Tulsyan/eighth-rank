//! A stand-in for Cloudflare Realtime's SFU API on this computer, for the
//! real-app tests (talk::testing::fake_realtime). Never shipped.
//!
//!   fake-realtime --secret <app secret> [--app-id <id>] [--port <n>] [--media-ip <ip>]
//!
//! The secret may come from FAKE_REALTIME_SECRET instead of the command line.
//! The first line on stdout is `listening http://127.0.0.1:<port>`; give the
//! relay `REALTIME_API_BASE=http://127.0.0.1:<port>/v1`. It runs until it is
//! stopped (by its process id). It prints nothing else and logs nothing.

use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use talk::testing::fake_realtime::{Config, Server, default_media_ip};

fn usage() -> ! {
    eprintln!(
        "usage: fake-realtime --secret <app secret> [--app-id <id>] [--port <n>] [--media-ip <ip>]"
    );
    std::process::exit(2);
}

fn main() {
    let mut secret = std::env::var("FAKE_REALTIME_SECRET").ok();
    let mut app_id = None;
    let mut port = 0u16;
    let mut media_ip: Option<IpAddr> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| usage());
        match arg.as_str() {
            "--secret" => secret = Some(value()),
            "--app-id" => app_id = Some(value()),
            "--port" => port = value().parse().unwrap_or_else(|_| usage()),
            "--media-ip" => media_ip = Some(value().parse().unwrap_or_else(|_| usage())),
            _ => usage(),
        }
    }
    let Some(secret) = secret.filter(|s| !s.is_empty()) else {
        usage();
    };
    let config = Config {
        secret,
        app_id,
        media_ip: media_ip.unwrap_or_else(default_media_ip),
    };
    let listen = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    let server = match Server::start(listen, config) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("fake-realtime could not start: {e}");
            std::process::exit(1);
        }
    };
    let mut out = std::io::stdout();
    let _ = writeln!(out, "listening http://{}", server.addr());
    let _ = writeln!(out, "media udp {}", server.sfu().addr());
    let _ = out.flush();
    loop {
        std::thread::park();
    }
}
