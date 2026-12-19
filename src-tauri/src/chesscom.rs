//! Chess.com's Published-Data API: a player's public profile and finished
//! games (https://www.chess.com/news/view/published-data-api).
//!
//! Asked from Rust only (the window's content policy allows no web requests),
//! one request at a time (Chess.com asks for that), with 8th Rank's own
//! User-Agent and contact and nothing about the person. Nothing is asked
//! unless the person looks an account up, connects it or presses Sync.
//!
//! Chess.com files a game under the month it ENDED (UTC), so "games after the
//! newest one we have" means: the months from that game's month on, and in
//! them the games that ended later.

use std::io::Read;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Where the API is; tests and the real-app tests point it elsewhere.
pub const API_URL: &str = "https://api.chess.com";
pub const API_URL_ENV: &str = "EIGHTH_RANK_CHESSCOM_URL";
/// Chess.com asks every program to say who made it and how to reach them
/// (requests without it may be refused). The project's, never the person's.
pub const CONTACT: &str = "+https://github.com/Abhiraj-Tulsyan/eighth-rank";
const TIMEOUT: Duration = Duration::from_secs(30);
/// A month of a very busy player's games is a few MB; far above that is not an answer.
const MAX_BODY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_AVATAR_BYTES: u64 = 1024 * 1024;
/// One request at a time, whatever asks (Chess.com's rule).
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// The API's address: [`API_URL`], or EIGHTH_RANK_CHESSCOM_URL when set.
pub fn api_url() -> String {
    std::env::var(API_URL_ENV)
        .ok()
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| API_URL.to_owned())
}

pub fn user_agent(version: &str) -> String {
    format!("8th-Rank/{version} ({CONTACT})")
}

/// `url` with a mark no copy has seen, so the answer comes from Chess.com
/// itself. Its lists sit behind Cloudflare, whose copy was served over a
/// minute old (Cache-Control max-age=5, Age 66 to 83 s, 2026-12-19), so a
/// game that had just ended came later than Chess.com listed it. Only the two
/// lists that change as games end are asked for this way, still one request
/// per list.
fn fresh(url: String) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    format!("{url}?fresh={now}")
}

/// A Chess.com player, as their public profile shows them.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename = "ChesscomPlayer")]
#[serde(rename_all = "camelCase")]
pub struct Player {
    /// Chess.com's id for the account: it never changes, even when the player renames.
    pub account_id: String,
    /// The username as the profile shows it ("Hikaru").
    pub username: String,
    pub name: Option<String>,
    /// Their picture as a data: URL (the window shows no picture from the web).
    pub avatar: Option<String>,
    /// The country code ("IN").
    pub country: Option<String>,
    pub title: Option<String>,
    /// When the account was made and last online (ms).
    pub joined: Option<i64>,
    pub last_online: Option<i64>,
    pub ratings: Ratings,
    /// Chess.com's word for the account: "basic", "premium", … or "closed",
    /// "closed:fair_play_violations" for a closed one.
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename = "ChesscomRatings")]
#[serde(rename_all = "camelCase")]
pub struct Ratings {
    pub rapid: Option<u32>,
    pub blitz: Option<u32>,
    pub bullet: Option<u32>,
    pub daily: Option<u32>,
}

/// One side of a game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename = "ChesscomSide")]
#[serde(rename_all = "camelCase")]
pub struct Side {
    pub username: String,
    pub rating: Option<u32>,
    /// Chess.com's result code for this side: "win", "checkmated", "resigned",
    /// "timeout", "agreed", "repetition", "stalemate", "insufficient",
    /// "50move", "timevsinsufficient", "abandoned", …
    pub result: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename = "ChesscomAccuracies")]
pub struct Accuracies {
    pub white: Option<f64>,
    pub black: Option<f64>,
}

/// A finished game, as Chess.com gives it.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename = "ChesscomGame")]
#[serde(rename_all = "camelCase")]
pub struct Game {
    /// Its address on Chess.com, and its id there ("live/1500000001").
    pub url: String,
    pub source_id: String,
    pub pgn: String,
    /// "180+2"; a daily game "1/259200".
    pub time_control: String,
    /// "bullet", "blitz", "rapid" or "daily".
    pub time_class: String,
    /// "chess" for standard chess; "chess960" and others for variants.
    pub rules: String,
    pub rated: bool,
    /// When it started (ms; Chess.com says so for daily games only) and ended.
    pub start_time: Option<i64>,
    pub end_time: i64,
    pub white: Side,
    pub black: Side,
    pub accuracies: Option<Accuracies>,
    /// The opening's page on Chess.com.
    pub eco: Option<String>,
}

/// How many of a player's most recent games come in when the account is
/// connected (from the newest month Chess.com lists, never from an older one).
pub const CONNECT_GAMES: usize = 30;

/// What a lookup finds: the player, their latest finished game (if any), and
/// their most recent games: the last [`CONNECT_GAMES`] of the newest month
/// Chess.com lists (fewer if it has fewer), oldest first, the latest last. They
/// come in when the account is connected.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename = "ChesscomLookup")]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub player: Player,
    pub latest: Option<Game>,
    pub recent: Vec<Game>,
}

/// What a sync will read: the account (checked to be the one connected), its
/// name now, and the months from the newest kept game's month on, oldest
/// first. The window then asks for one month at a time ([`month_games`]) and
/// saves it before the next, so only one month is ever held, and a sync
/// stopped part way has saved every month before it.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename = "ChesscomSyncPlan")]
#[serde(rename_all = "camelCase")]
pub struct SyncPlan {
    /// The account the months are read for (Chess.com's player id): a month,
    /// or a save, is refused if another account was connected meanwhile.
    pub account_id: String,
    /// The account's name now (the months are asked for under it).
    pub username: String,
    /// The account's name now, when it was renamed on Chess.com.
    pub renamed_to: Option<String>,
    /// A sync reaches back two months: games that ended before this (ms) are
    /// not brought in, nor asked for.
    pub from_time: i64,
    /// When the newest kept game ended, if that is before `from_time`: the games
    /// played between it and `from_time` were not brought in (the window says so).
    pub gap_from: Option<i64>,
    pub months: Vec<Month>,
}

/// A month of games, as Chess.com files them (by when they ended, in UTC).
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(rename = "ChesscomMonth")]
pub struct Month {
    pub year: u32,
    pub month: u32,
}

/// A month's games that come after the newest one kept, in order (by when
/// they ended, then by id), and those Chess.com lists that 8th Rank cannot
/// read (no moves, an odd shape): counted, and the next sync starts after
/// them all the same.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename = "ChesscomMonthGames")]
#[serde(rename_all = "camelCase")]
pub struct MonthGames {
    pub games: Vec<Game>,
    pub left_out: Vec<LeftOut>,
}

/// A game Chess.com lists that 8th Rank cannot read: its id there and when it ended (ms).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename = "ChesscomLeftOut")]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    pub source_id: String,
    pub end_time: i64,
}

fn failed(msg: impl Into<String>) -> AppError {
    AppError::Import(msg.into())
}

/// A request's answer: the body; not there now (404); or never again (410).
enum Got {
    Body(Vec<u8>),
    Missing,
    Gone,
}

/// A JSON answer: the data, or [`Got::Missing`] / [`Got::Gone`].
enum Answer<T> {
    Data(T),
    Missing,
    Gone,
}

impl<T> Answer<T> {
    fn data(self) -> Option<T> {
        match self {
            Answer::Data(t) => Some(t),
            Answer::Missing | Answer::Gone => None,
        }
    }
}

struct Client {
    agent: ureq::Agent,
    base: String,
}

impl Client {
    fn new(version: &str, base: String) -> Client {
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(TIMEOUT))
            .timeout_connect(Some(crate::install::CONNECT_TIMEOUT))
            .http_status_as_error(false)
            .user_agent(user_agent(version))
            .build()
            .into();
        Client {
            agent,
            base: base.trim_end_matches('/').to_owned(),
        }
    }

    /// GET `url` (one request at a time), within `limit` bytes.
    fn get(&self, url: &str, limit: u64) -> AppResult<Got> {
        let _one = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut response = self.agent.get(url).call().map_err(|e| {
            log::warn!("chess.com: request failed: {e}");
            failed("Chess.com could not be reached. Check your internet connection and try again.")
        })?;
        match response.status().as_u16() {
            200 => {
                let mut body = Vec::new();
                response
                    .body_mut()
                    .as_reader()
                    .take(limit + 1)
                    .read_to_end(&mut body)
                    .map_err(|_| failed("Chess.com's answer was cut off. Try again."))?;
                if body.len() as u64 > limit {
                    return Err(failed("Chess.com's answer was too large."));
                }
                Ok(Got::Body(body))
            }
            404 => Ok(Got::Missing),
            410 => Ok(Got::Gone),
            429 => Err(failed(
                "Chess.com is busy right now. Try again in a minute.",
            )),
            403 => Err(failed(
                "Chess.com refused the request from this network (a VPN or a work network can cause this). Try again from another network.",
            )),
            status => {
                log::warn!("chess.com: {url} answered {status}");
                Err(failed(
                    "Chess.com is having trouble right now. Try again later.",
                ))
            }
        }
    }

    fn json<T: for<'de> Deserialize<'de>>(&self, url: &str) -> AppResult<Answer<T>> {
        match self.get(url, MAX_BODY_BYTES)? {
            Got::Missing => Ok(Answer::Missing),
            Got::Gone => Ok(Answer::Gone),
            Got::Body(body) => serde_json::from_slice(&body)
                .map(Answer::Data)
                .map_err(|e| {
                    log::warn!("chess.com: unexpected answer from {url}: {e}");
                    failed("Chess.com answered something 8th Rank does not understand.")
                }),
        }
    }

    fn player_url(&self, username: &str) -> String {
        format!("{}/pub/player/{}", self.base, username.to_lowercase())
    }

    fn profile(&self, username: &str) -> AppResult<Option<RawProfile>> {
        Ok(self.json(&self.player_url(username))?.data())
    }

    fn stats(&self, username: &str) -> AppResult<Ratings> {
        let stats: Answer<RawStats> = self.json(&format!("{}/stats", self.player_url(username)))?;
        Ok(stats.data().map(RawStats::ratings).unwrap_or_default())
    }

    /// The months with games, oldest first, as (year, month). A list that is
    /// not there now (404) is an error, never "no games".
    fn months(&self, username: &str) -> AppResult<Vec<(u32, u32)>> {
        let archives = match self.json::<RawArchives>(&fresh(format!(
            "{}/games/archives",
            self.player_url(username)
        )))? {
            Answer::Data(a) => a.archives,
            Answer::Gone => Vec::new(),
            Answer::Missing => {
                return Err(failed(
                    "Chess.com could not give the list of your games right now. Try again later.",
                ));
            }
        };
        let mut months: Vec<(u32, u32)> = archives.iter().filter_map(|url| month_of(url)).collect();
        months.sort_unstable();
        months.dedup();
        Ok(months)
    }

    /// A month's finished games that 8th Rank can read, and those it cannot.
    /// A month the list names that is not there now (404) is an error: its
    /// games would be skipped for good if it counted as empty.
    fn games(&self, username: &str, (year, month): (u32, u32)) -> AppResult<MonthGames> {
        let raw = match self.json::<RawMonth>(&fresh(format!(
            "{}/games/{year}/{month:02}",
            self.player_url(username)
        )))? {
            Answer::Data(m) => m.games,
            Answer::Gone => Vec::new(),
            Answer::Missing => {
                return Err(failed(format!(
                    "Chess.com could not give your games of {} {year} right now. Try again later.",
                    MONTH_NAMES[(month as usize).clamp(1, 12) - 1]
                )));
            }
        };
        let mut found = MonthGames {
            games: Vec::new(),
            left_out: Vec::new(),
        };
        for value in raw {
            match RawGame::into_game(value) {
                Ok(game) => found.games.push(game),
                Err(Some(left_out)) => found.left_out.push(left_out),
                Err(None) => log::warn!("chess.com: a game with no end time or id was left out"),
            }
        }
        Ok(found)
    }

    /// The picture as a data: URL, if it can be had (a picture is never worth an error).
    fn avatar(&self, url: &str) -> Option<String> {
        let _one = ONE_AT_A_TIME
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut response = self.agent.get(url).call().ok()?;
        if response.status().as_u16() != 200 {
            return None;
        }
        let kind = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .filter(|t| matches!(*t, "image/png" | "image/jpeg" | "image/gif" | "image/webp"))?
            .to_owned();
        let mut body = Vec::new();
        response
            .body_mut()
            .as_reader()
            .take(MAX_AVATAR_BYTES + 1)
            .read_to_end(&mut body)
            .ok()?;
        if body.len() as u64 > MAX_AVATAR_BYTES {
            return None;
        }
        Some(format!(
            "data:{kind};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(body)
        ))
    }
}

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// "https://api.chess.com/pub/player/erik/games/2026/11" → (2026, 11).
fn month_of(url: &str) -> Option<(u32, u32)> {
    let mut parts = url.trim_end_matches('/').rsplit('/');
    let month: u32 = parts.next()?.parse().ok()?;
    let year: u32 = parts.next()?.parse().ok()?;
    (1..=12).contains(&month).then_some((year, month))
}

/// The (year, month) a moment (ms since 1970) falls in, in UTC.
pub(crate) fn month_at(ms: i64) -> (u32, u32) {
    let (year, month, _) = civil(ms.div_euclid(DAY_MS));
    (year as u32, month as u32)
}

const DAY_MS: i64 = 86_400_000;

/// The (year, month, day) of a day counted from 1970-01-01 (Howard Hinnant's
/// days-to-civil, https://howardhinnant.github.io/date_algorithms.html).
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

/// The day counted from 1970-01-01 of (year, month, day) (Hinnant's days-from-civil).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The first month to read for games that ended after `ms`. Chess.com files a
/// game under the month it ended in its own time (seen in its archives: games
/// that ended in the first hours of a UTC month, up to 04:15 on 1 August 2025,
/// are in the month before; the US Pacific clock fits), never a later one. So
/// from the first day of a UTC month, the month before is read too.
fn filed_from(ms: i64) -> (u32, u32) {
    let (year, month) = month_at(ms);
    let month_start = days_from_civil(i64::from(year), i64::from(month), 1) * DAY_MS;
    if ms - month_start >= DAY_MS {
        (year, month)
    } else if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    }
}

/// How far back a sync reaches: the start (UTC) of the same day two calendar
/// months before `now_ms` (31 December → 31 October; 30 April → 28 February).
pub fn reach(now_ms: i64) -> i64 {
    let (year, month, day) = civil(now_ms.div_euclid(DAY_MS));
    let (y, m) = if month > 2 {
        (year, month - 2)
    } else {
        (year - 1, month + 10)
    };
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    let last_day = days_from_civil(ny, nm, 1) - days_from_civil(y, m, 1);
    days_from_civil(y, m, day.min(last_day)) * DAY_MS
}

#[derive(Deserialize)]
struct RawProfile {
    player_id: u64,
    username: String,
    url: Option<String>,
    name: Option<String>,
    avatar: Option<String>,
    country: Option<String>,
    title: Option<String>,
    joined: Option<i64>,
    last_online: Option<i64>,
    status: Option<String>,
}

impl RawProfile {
    /// The username as the profile page shows it (the API's own field is lower case).
    fn shown_name(&self) -> String {
        self.url
            .as_deref()
            .and_then(|u| u.trim_end_matches('/').rsplit('/').next())
            .filter(|n| n.eq_ignore_ascii_case(&self.username))
            .map_or_else(|| self.username.clone(), str::to_owned)
    }
}

#[derive(Deserialize)]
struct RawRating {
    last: Option<RawLast>,
}

#[derive(Deserialize)]
struct RawLast {
    rating: u32,
}

#[derive(Deserialize)]
struct RawStats {
    chess_rapid: Option<RawRating>,
    chess_blitz: Option<RawRating>,
    chess_bullet: Option<RawRating>,
    chess_daily: Option<RawRating>,
}

impl RawStats {
    fn ratings(self) -> Ratings {
        let last = |r: Option<RawRating>| r.and_then(|r| r.last).map(|l| l.rating);
        Ratings {
            rapid: last(self.chess_rapid),
            blitz: last(self.chess_blitz),
            bullet: last(self.chess_bullet),
            daily: last(self.chess_daily),
        }
    }
}

#[derive(Deserialize)]
struct RawArchives {
    archives: Vec<String>,
}

#[derive(Deserialize)]
struct RawMonth {
    games: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct RawSide {
    username: String,
    rating: Option<u32>,
    result: String,
}

#[derive(Deserialize)]
struct RawGame {
    url: String,
    pgn: Option<String>,
    // What Chess.com says about a game besides its moves, players and result
    // is optional: a missing or odd one never leaves the game out.
    #[serde(default)]
    time_control: String,
    #[serde(default)]
    time_class: String,
    rules: String,
    #[serde(default)]
    rated: bool,
    start_time: Option<i64>,
    end_time: i64,
    white: RawSide,
    black: RawSide,
    #[serde(default)]
    accuracies: Option<serde_json::Value>,
    eco: Option<String>,
}

/// A game's id from its address ("https://www.chess.com/game/live/1500000001"
/// → "live/1500000001"). A live or daily game always gets the same id, however
/// its address is written (a query, a trailing slash, leading zeros, a page
/// after the number), so it is never saved twice; another kind of address
/// keeps its path as its id.
fn source_id_of(url: &str) -> Option<String> {
    let (_, path) = url.split_once("/game/")?;
    let path = path.split(['?', '#']).next().unwrap_or("");
    let mut parts = path.split('/').filter(|p| !p.is_empty());
    let (kind, number) = (parts.next()?, parts.next());
    if matches!(kind, "live" | "daily") {
        let number: u64 = number?.parse().ok()?;
        return Some(format!("{kind}/{number}"));
    }
    let id = path.trim_matches('/');
    (!id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_')))
    .then(|| id.to_owned())
}

impl RawGame {
    /// A game 8th Rank can store: it has moves (PGN) and an id in its address.
    /// One game Chess.com gives oddly is left out, never the whole month:
    /// `Err(Some(..))` when its id and end time are known (it is counted and
    /// the next sync starts after it), `Err(None)` when not even those are.
    fn into_game(value: serde_json::Value) -> Result<Game, Option<LeftOut>> {
        let left_out = || {
            let source_id = source_id_of(value.get("url")?.as_str()?)?;
            let end_time = value.get("end_time")?.as_i64()?.checked_mul(1000)?;
            Some(LeftOut {
                source_id,
                end_time,
            })
        };
        let Ok(raw) = serde_json::from_value::<RawGame>(value.clone()) else {
            return Err(left_out());
        };
        let (Some(pgn), Some(source_id)) = (
            raw.pgn.filter(|p| !p.trim().is_empty()),
            source_id_of(&raw.url),
        ) else {
            return Err(left_out());
        };
        Ok(Game {
            url: raw.url,
            source_id,
            pgn,
            time_control: raw.time_control,
            time_class: raw.time_class,
            rules: raw.rules,
            rated: raw.rated,
            start_time: raw.start_time.map(|s| s * 1000),
            end_time: raw.end_time * 1000,
            white: Side {
                username: raw.white.username,
                rating: raw.white.rating,
                result: raw.white.result,
            },
            black: Side {
                username: raw.black.username,
                rating: raw.black.rating,
                result: raw.black.result,
            },
            accuracies: raw.accuracies.and_then(|a| {
                let side = |name: &str| a.get(name).and_then(serde_json::Value::as_f64);
                let (white, black) = (side("white"), side("black"));
                (white.is_some() || black.is_some()).then_some(Accuracies { white, black })
            }),
            eco: raw.eco,
        })
    }
}

fn check_username(username: &str) -> AppResult<String> {
    let name = username.trim();
    // Chess.com usernames: letters, digits, '_' and '-', 3-25 characters.
    if name.is_empty()
        || name.len() > 25
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(failed(
            "That is not a Chess.com username (letters, digits, '_' and '-' only).",
        ));
    }
    Ok(name.to_owned())
}

fn no_player(username: &str) -> AppError {
    failed(format!(
        "No Chess.com player called {username}, or the account was closed."
    ))
}

/// Looks `username` up on the API at `base`: the public profile and
/// ratings, and the latest finished game (the newest month with a game 8th
/// Rank can read, the newest game in it).
pub fn lookup(base: &str, version: &str, username: &str) -> AppResult<Lookup> {
    let username = check_username(username)?;
    let client = Client::new(version, base.to_owned());
    let profile = client
        .profile(&username)?
        .ok_or_else(|| no_player(&username))?;
    // The account's name now (Chess.com may have sent an old name on to it).
    let name = profile.username.clone();
    let ratings = client.stats(&name)?;
    // Only the newest month (one request): its last games, never an older month's.
    let mut recent: Vec<Game> = match client.months(&name)?.last() {
        Some(month) => client.games(&name, *month)?.games,
        None => Vec::new(),
    };
    recent.sort_by(|a, b| (a.end_time, &a.source_id).cmp(&(b.end_time, &b.source_id)));
    let recent = recent.split_off(recent.len().saturating_sub(CONNECT_GAMES));
    let latest = recent.last().cloned();
    let avatar = profile.avatar.as_deref().and_then(|u| client.avatar(u));
    Ok(Lookup {
        player: Player {
            account_id: profile.player_id.to_string(),
            username: profile.shown_name(),
            name: profile.name.clone().filter(|n| !n.trim().is_empty()),
            avatar,
            country: profile
                .country
                .as_deref()
                .and_then(|c| c.rsplit('/').next())
                .map(str::to_owned),
            title: profile.title.clone(),
            joined: profile.joined.map(|s| s * 1000),
            last_online: profile.last_online.map(|s| s * 1000),
            ratings,
            status: profile.status.clone(),
        },
        latest,
        recent,
    })
}

/// What to do when a name no longer leads to the connected account.
const LOOK_UP_AGAIN: &str = "If you renamed your account, look up your new name in Settings → Accounts: your games stay, and Sync goes on from where it was.";

/// The plan of a sync, at `now_ms`, for the account `account_id` (`username`),
/// whose newest kept game ended at `after` (ms), from the API at `base`: the
/// months (year and month, UTC) from that game's month or from two months
/// before now ([`reach`]), whichever is later, oldest first. Refuses if the
/// username now belongs to a different account (a freed name can be taken by
/// someone else); follows a rename (Chess.com sends the old name on).
pub fn sync_plan(
    base: &str,
    version: &str,
    username: &str,
    account_id: &str,
    after: Option<i64>,
    now_ms: i64,
) -> AppResult<SyncPlan> {
    let username = check_username(username)?;
    let client = Client::new(version, base.to_owned());
    let profile = client.profile(&username)?.ok_or_else(|| {
        failed(format!(
            "No Chess.com player called {username} now, so nothing was synced. {LOOK_UP_AGAIN}"
        ))
    })?;
    if profile.player_id.to_string() != account_id {
        return Err(failed(format!(
            "The username {username} now belongs to a different Chess.com account, so nothing was synced. {LOOK_UP_AGAIN}"
        )));
    }
    let shown = profile.shown_name();
    let renamed_to = (!shown.eq_ignore_ascii_case(&username)).then(|| shown.clone());
    let from_time = reach(now_ms);
    let from = filed_from(after.map_or(from_time, |a| a.max(from_time)));
    let months = client
        .months(&profile.username)?
        .into_iter()
        .filter(|month| *month >= from)
        .map(|(year, month)| Month { year, month })
        .collect();
    Ok(SyncPlan {
        account_id: account_id.to_owned(),
        username: shown,
        renamed_to,
        from_time,
        gap_from: after.filter(|a| *a < from_time),
        months,
    })
}

/// The games of `month` of the player `username` that ended at or after
/// `from_time` (a sync's reach) and come after the newest one kept, `after`
/// (when it ended, ms, and its id), from the API at `base`.
/// Games are in one order everywhere: by when they ended, then by id (two can
/// end in the same second), so each game is new exactly once and a sync
/// stopped part way goes on where it stopped.
pub fn month_games(
    base: &str,
    version: &str,
    username: &str,
    Month { year, month }: Month,
    from_time: i64,
    after: Option<(i64, &str)>,
) -> AppResult<MonthGames> {
    let username = check_username(username)?;
    if !(1..=12).contains(&month) {
        return Err(AppError::InvalidInput(format!("not a month: {month}")));
    }
    let client = Client::new(version, base.to_owned());
    let later = |end_time: i64, id: &str| {
        end_time >= from_time
            && after.is_none_or(|(kept_end, kept_id)| (end_time, id) > (kept_end, kept_id))
    };
    let found = client.games(&username, (year, month))?;
    let mut games: Vec<Game> = found
        .games
        .into_iter()
        .filter(|g| later(g.end_time, &g.source_id))
        .collect();
    let mut left_out: Vec<LeftOut> = found
        .left_out
        .into_iter()
        .filter(|g| later(g.end_time, &g.source_id))
        .collect();
    games.sort_by(|a, b| (a.end_time, &a.source_id).cmp(&(b.end_time, &b.source_id)));
    left_out.sort_by(|a, b| (a.end_time, &a.source_id).cmp(&(b.end_time, &b.source_id)));
    Ok(MonthGames { games, left_out })
}

#[cfg(test)]
#[path = "chesscom_stand.rs"]
pub(crate) mod stand;

#[cfg(test)]
#[path = "chesscom_tests.rs"]
mod tests;
