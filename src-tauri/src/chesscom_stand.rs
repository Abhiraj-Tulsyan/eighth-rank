//! Tests only: a stand-in for Chess.com's API on this computer, answering
//! like the API (shapes from https://www.chess.com/news/view/published-data-api
//! and live answers of 2026-12-19). Nothing here reaches Chess.com.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const JSON: &str = "application/json";

/// What one path answers: status, content type (for a 301: where it moved,
/// `{base}` standing for the stand's own address) and body.
pub type Route = (&'static str, u16, &'static str, String);

/// A stand-in API: each path answers as its route says, whatever its query
/// (anything else: 404); every request's address and User-Agent are kept, and
/// the most requests in progress at once are counted.
pub struct Stand {
    pub base: String,
    seen: Arc<Mutex<Vec<(String, String)>>>,
    most_at_once: Arc<AtomicUsize>,
}

impl Stand {
    /// Every path asked for (without its query), in order.
    pub fn paths(&self) -> Vec<String> {
        self.targets()
            .iter()
            .map(|t| path_of(t).to_owned())
            .collect()
    }

    /// Every address asked for, with its query, in order.
    pub fn targets(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .map(|(t, _)| t.clone())
            .collect()
    }

    /// Every request's (address, User-Agent), in order.
    pub fn requests(&self) -> Vec<(String, String)> {
        self.seen.lock().unwrap().clone()
    }

    /// The most requests that were in progress at the same moment.
    pub fn most_at_once(&self) -> usize {
        self.most_at_once.load(Ordering::SeqCst)
    }
}

/// "/pub/player/erik/games/2026/11?fresh=1" → "/pub/player/erik/games/2026/11".
fn path_of(target: &str) -> &str {
    target.split_once('?').map_or(target, |(path, _)| path)
}

pub fn stand(routes: Vec<Route>) -> Stand {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let routes: HashMap<String, (u16, String, String)> = routes
        .into_iter()
        .map(|(path, status, kind, body)| {
            let fill = |text: &str| text.replace("{base}", &base);
            (path.to_owned(), (status, fill(kind), fill(&body)))
        })
        .collect();
    let routes = Arc::new(routes);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let most_at_once = Arc::new(AtomicUsize::new(0));
    let now_open = Arc::new(AtomicUsize::new(0));
    let (seen2, most2) = (seen.clone(), most_at_once.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let (routes, seen, most, open) = (
                routes.clone(),
                seen2.clone(),
                most2.clone(),
                now_open.clone(),
            );
            std::thread::spawn(move || {
                let at_once = open.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(at_once, Ordering::SeqCst);
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let path = line.split_whitespace().nth(1).unwrap_or("").to_owned();
                let mut agent = String::new();
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap() == 0 || header == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':')
                        && name.eq_ignore_ascii_case("user-agent")
                    {
                        agent = value.trim().to_owned();
                    }
                }
                seen.lock().unwrap().push((path.clone(), agent));
                // Long enough that two requests at once would overlap here.
                std::thread::sleep(Duration::from_millis(30));
                let (status, kind, body) = routes.get(path_of(&path)).cloned().unwrap_or((
                    404,
                    JSON.into(),
                    r#"{"code":0,"message":"not found"}"#.into(),
                ));
                let kind_header = if status == 301 {
                    format!("Location: {kind}")
                } else {
                    format!("Content-Type: {kind}")
                };
                let head = format!(
                    "HTTP/1.1 {status} X\r\n{kind_header}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                open.fetch_sub(1, Ordering::SeqCst);
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            });
        }
    });
    Stand {
        base,
        seen,
        most_at_once,
    }
}

/// A profile as the API gives it: `username` is the name now in lower case,
/// `shown` as the profile page writes it.
pub fn profile(id: u64, username: &str, shown: &str) -> String {
    format!(
        r#"{{"avatar":"{{base}}/avatar.png","player_id":{id},"@id":"https://api.chess.com/pub/player/{username}",
            "url":"https://www.chess.com/member/{shown}","name":"Erik Allebest","username":"{username}","followers":5,
            "country":"https://api.chess.com/pub/country/IN","last_online":1766000000,"joined":1178556600,"status":"premium"}}"#
    )
}

pub const STATS: &str = r#"{"chess_daily":{"last":{"rating":1028,"date":1,"rd":50}},
    "chess_rapid":{"last":{"rating":1492,"date":1,"rd":50}},"chess_blitz":{"last":{"rating":1301,"date":1,"rd":50}},
    "chess_bullet":{"best":{"rating":1100}}}"#;

/// A finished live game (Scholar's mate) with id `id`, ended at `end` (s).
pub fn game(id: u64, end: i64, rules: &str) -> String {
    format!(
        r#"{{"url":"https://www.chess.com/game/live/{id}","pgn":"[Event \"Live Chess\"]\n[Site \"Chess.com\"]\n[White \"Erik\"]\n[Black \"Mira\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n",
            "time_control":"180+2","end_time":{end},"rated":true,"accuracies":{{"white":91.5,"black":40.25}},
            "tcn":"x","uuid":"0f1d","initial_setup":"","fen":"","time_class":"blitz","rules":"{rules}",
            "white":{{"rating":1301,"result":"win","@id":"x","username":"Erik","uuid":"a"}},
            "black":{{"rating":1288,"result":"checkmated","@id":"y","username":"Mira","uuid":"b"}},
            "eco":"https://www.chess.com/openings/Kings-Pawn-Opening"}}"#
    )
}

pub fn month(games: &[String]) -> String {
    format!(r#"{{"games":[{}]}}"#, games.join(","))
}

/// The archive list of `player`: one address per month ("2026/11").
pub fn archives(player: &str, months: &[&str]) -> String {
    let list: Vec<String> = months
        .iter()
        .map(|m| format!("\"https://api.chess.com/pub/player/{player}/games/{m}\""))
        .collect();
    format!(r#"{{"archives":[{}]}}"#, list.join(","))
}
