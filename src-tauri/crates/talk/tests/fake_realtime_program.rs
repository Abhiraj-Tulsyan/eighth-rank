//! The `fake-realtime` program as the real-app tests start it: its first line,
//! its bearer check, and its usage.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Command, Stdio};

const PROGRAM: &str = env!("CARGO_BIN_EXE_fake-realtime");
const SECRET: &str = "program-test-secret-0123456789";

/// One HTTP request (Connection: close): the status line's code and the body.
fn http(addr: &str, method: &str, path: &str, auth: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).unwrap();
    write!(
        s,
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {auth}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut text = String::new();
    s.read_to_string(&mut text).unwrap();
    let code = text[9..12].parse().unwrap();
    let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_owned();
    (code, body)
}

#[test]
fn it_says_where_it_listens_and_checks_the_bearer() {
    let mut child = Command::new(PROGRAM)
        .args([
            "--secret",
            SECRET,
            "--app-id",
            "app1",
            "--media-ip",
            "127.0.0.1",
        ])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let first = lines.next().unwrap().unwrap();
    let addr = first
        .strip_prefix("listening http://127.0.0.1:")
        .map(|port| format!("127.0.0.1:{port}"))
        .unwrap_or_else(|| panic!("first line: {first}"));
    let media = lines.next().unwrap().unwrap();
    assert!(media.starts_with("media udp 127.0.0.1:"), "{media}");
    assert!(!first.contains(SECRET) && !media.contains(SECRET));
    let (code, body) = http(&addr, "POST", "/v1/apps/app1/sessions/new", "wrong");
    assert_eq!(code, 401);
    assert!(body.contains("\"errorCode\":\"unauthorized\""), "{body}");
    assert!(!body.contains(SECRET));
    let (code, body) = http(&addr, "POST", "/v1/apps/app1/sessions/new", SECRET);
    assert_eq!(code, 201, "{body}");
    assert!(body.contains("sessionId"));
    let (code, _) = http(&addr, "POST", "/v1/apps/other/sessions/new", SECRET);
    assert_eq!(code, 404);
    // Stopped by its own handle (its process id), as the harness does.
    child.kill().unwrap();
    child.wait().unwrap();
}

#[test]
fn without_a_secret_it_says_how_to_use_it() {
    let out = Command::new(PROGRAM)
        .env_remove("FAKE_REALTIME_SECRET")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("usage: fake-realtime --secret"));
    let out = Command::new(PROGRAM)
        .args(["--port", "x"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
}
