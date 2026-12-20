/**
 * The Budget object (design §14): one for the whole relay. It keeps one row
 * per UTC day, and decides whether a new game may start today.
 *
 * Why: the relay may use DAILY_REQUEST_ALLOWANCE Durable Object requests a day
 * (opening a WebSocket is one; incoming messages count MESSAGES_PER_REQUEST to a
 * request: 20 on Workers Paid, the account's plan since 2026-12-15). Past what
 * the plan includes, requests cost money. So a new game is refused when
 *
 *   used today + GAME_REQUEST_ESTIMATE × (games still running + this new one)
 *     >= 85% of DAILY_REQUEST_ALLOWANCE (owner).
 *
 * A teaching session reserves STUDENTS (25) game estimates for its lifetime,
 * one per possible student, whatever class size its teacher's app asked for: a
 * rough estimate on the safe side (375 requests at 15 a game; 150 with ten
 * students before 2026-12-20). Its anonymous lease survives midnight and
 * expires after 12 hours even if the room never reports its end.
 *
 * The 15% left over is for the games that are still running: they always
 * finish. Requests are the only limit: the number of games is not capped
 * (owner, 2026-12-15; at most 5,000 games a day before).
 *
 * "Used today" is the larger of two counts of the day's requests (UTC):
 *
 * - **The relay's own** (`measured`): what the rooms report (connections and
 *   incoming messages, at a game's start, every 30 minutes and at its end),
 *   plus every call to this object and every run of its alarm, each itself a
 *   request. It sees a game the moment it starts. A game still running has
 *   usually reported part of its use already, so counting it again in the
 *   estimate errs on the safe side. Not counted: refusals in a room with no one
 *   in it (bounded by the per-address limit), and a room whose object
 *   Cloudflare restarted before it reported (its next connection reports again).
 * - **Cloudflare's** (src/usage.ts), when `CF_ACCOUNT_ID` and
 *   `CF_ANALYTICS_TOKEN` are set: the account's Durable Object requests since
 *   00:00 UTC as Cloudflare bills them, asked by the alarm every 5 minutes while
 *   a game, session or call runs. Cloudflare shows a request some minutes late, and a
 *   connection only once it has closed, so what the relay counted since the
 *   measure is added to it. A measure older than 15 minutes, or of another
 *   day, is not used (the relay's own count decides alone).
 *
 * The same row keeps the day's health numbers (src/stats.ts,
 * docs/online-relay-stats.md): totals only, under fixed names, and games per
 * country code. Rows are kept for 90 days.
 *
 * Only rooms call this object (and the Worker, for GET /days behind the stats
 * token); the Worker never routes the public to it.
 *   POST /check                          may a game start? (create)
 *   POST /start  {used…, countries}      count a new game if it may start
 *   POST /report {used…, end}            add a room's use and numbers; `end`: no seat left
 *   GET  /state                          today's row, Cloudflare's measure and the decision (tests and checks)
 *   GET  /days?from=YYYY-MM-DD&to=…      the rows of those days, each with Cloudflare's last measure of it
 * `used…` is {connections, messages, stats}. Answers to the POSTs:
 * {"ok":true} or {"ok":false,"reason":"requests","opensAt":ms} (`"cap"`, for a
 * day's number of games, was answered until 2026-12-15).
 *
 * **The monthly voice budget** (docs/online-relay-protocol.md §11). Cloudflare
 * documents no stop past Realtime's free 1,000 GB a month, so the relay keeps
 * its own estimate of the voice egress and refuses new calls before
 * VOICE_MONTHLY_LIMIT_GB. A call takes a *lease*: 10 minutes for both
 * listeners at the estimated rate (VOICE_ESTIMATE_KBITS, 80 kbit/s: 12 MB);
 * its room renews it while the call goes on (always granted, up to
 * VOICE_MAX_CALL_MINUTES), and at the end the period keeps what the call really
 * used (its time × 2 listeners × the rate) instead of what it reserved. A lease
 * nobody renews (the room vanished, a modified app) is ended by this object's
 * alarm, which also closes the call's tracks at Cloudflare. The used part of a
 * period is `reserved` (the leases still open) + `ended` (calls that ended).
 *   POST /voice/check                    could a call start now? (nothing reserved)
 *   POST /voice/start {room, call}       take the call's lease (once: the second seat finds it)
 *   POST /voice/sessions {room, call, seat, session, mids}   what the alarm must close
 *   POST /voice/renew {room, call}       extend the lease 10 minutes from now
 *   POST /voice/end {room, call, closed} the call ended: keep what it used, forget the rest;
 *                                        the tracks of sessions not in `closed` (a seat away) are closed here
 *   POST /voice/seat {room, seat}        a seat back on a new connection: its part of the room's call
 *                                        (`call`, `session`, `mids`, `leaseEnd`), or {"ok":false}
 * Answers: {"ok":true} (with `leaseEnd` for start and renew) or
 * {"ok":false,"reason":"off"|"month"|"expired"|"max-length"}. Rows keep no
 * address and nothing of a call once it has ended: only the period's totals.
 *
 * **Cloudflare's own measure** (src/usage.ts), when `CF_ACCOUNT_ID` and
 * `CF_ANALYTICS_TOKEN` are set: the alarm (with its question about the day's
 * requests, above) asks Cloudflare every 5 minutes while a game or a call runs for
 * the bytes Realtime sent (since the 1st of the month and over the last 30
 * days, the larger), and a new call fits only if both the meter (reserved +
 * ended) and that measure, plus what it cannot show yet (the open leases'
 * reservations and the calls that ended from 15 minutes before it on), leave
 * room for one more lease. A measure older than 15 minutes, a failed or late
 * answer (counted), or no settings: the meter alone decides.
 *
 * **No lost updates.** Durable Objects let another request in while one waits
 * on the network (Cloudflare: "Input gates only protect during storage
 * operations"). So every request reads, changes and writes its rows with no
 * wait in between, and only then calls Cloudflare (closing the tracks of a call
 * that ended); what that call fails at is counted afterwards with a fresh read
 * of the day's row. The alarm ends every lease past its end before it closes
 * any track: a renewal that comes later finds the lease ended, never undone.
 */

import { STUDENTS } from "./classroom";
import type { BudgetState, Env, SqlStorage } from "./env";
import { nextUtcMidnight, ROOM_LIFE_MS, ROOM_PATTERN } from "./protocol";
import { closeTracks, RealtimeError } from "./realtime";
import {
  add,
  type Countries,
  merge,
  mergeCountries,
  readCountries,
  readStats,
  type StatKey,
  type Stats,
} from "./stats";
import {
  measureRequests,
  measureUsage,
  RECENT_KEEP_MS,
  readAnalytics,
  USAGE_EVERY_MS,
  USAGE_FRESH_MS,
  USAGE_LAG_MS,
  UsageError,
} from "./usage";
import {
  CALL_PATTERN,
  DEFAULT_MAX_CALL_MINUTES,
  LEASE_MS,
  leaseBytes,
  periodOf,
  readVoiceSettings,
  usedBytes,
  type VoiceSettings,
} from "./voice";

/** New games stop when the projected use reaches this share of the day's allowance (owner). */
export const STOP_AT = 0.85;
/** Rows (budget and health numbers) older than this many days are deleted. */
export const KEEP_DAYS = 90;
const DAY_MS = 86_400_000;

export interface Limits {
  /** Durable Object requests a day. */
  allowance: number;
  /** Requests one whole game is expected to use. */
  perGame: number;
  /** Incoming messages that count as one request (1 or 20). */
  messagesPerRequest: number;
}

export interface Day {
  games: number;
  ended: number;
  connections: number;
  messages: number;
  /** Calls to this object (each one a request). */
  calls: number;
  /** The day's game cap (0: none; there is none since 2026-12-15) and allowance, as they were. */
  cap: number;
  allowance: number;
  /** Health numbers (src/stats.ts). */
  stats: Stats;
  /** Games with a player from each country. */
  countries: Countries;
}

/** What a room reports: requests it caused that it has not reported yet. */
export interface Used {
  connections: number;
  messages: number;
}

export type Verdict = { ok: true } | { ok: false; reason: "requests"; opensAt: number };

/** Cloudflare's last measure of a day's requests (src/usage.ts), and the relay's own count then. */
export interface Measure {
  /** When it was taken (ms). */
  at: number;
  requests: number;
  /** The relay's own count (`measured`) as the question left. */
  relayThen: number;
}

/** The limits from wrangler.toml's [vars], or null if one is missing or not a positive number. */
export function readLimits(env: Env): Limits | null {
  const read = (value: string | undefined) => {
    const n = Number(value);
    return value !== undefined && value.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
  };
  const allowance = read(env.DAILY_REQUEST_ALLOWANCE);
  const perGame = read(env.GAME_REQUEST_ESTIMATE);
  const messagesPerRequest = read(env.MESSAGES_PER_REQUEST);
  if (allowance === null || perGame === null || messagesPerRequest === null) return null;
  return { allowance, perGame, messagesPerRequest };
}

/** The day's requests as the relay counted them itself. */
export function measured(day: Day, limits: Limits): number {
  return day.connections + day.calls + day.messages / limits.messagesPerRequest;
}

/**
 * The day's requests used (the rules at the top of this file): the relay's own
 * count, or Cloudflare's measure plus what the relay counted since, the
 * larger. A measure older than 15 minutes is not used.
 */
export function usedToday(day: Day, limits: Limits, measure: Measure | null, now: number): number {
  const own = measured(day, limits);
  if (!measure || now - measure.at > USAGE_FRESH_MS) return own;
  return Math.max(own, measure.requests + Math.max(0, own - measure.relayThen));
}

/**
 * Whether one more game may start (the rules at the top of this file), with
 * Cloudflare's measure of the day, if there is one.
 */
export function decide(
  day: Day,
  limits: Limits,
  now: number,
  measure: Measure | null = null,
  extra = 0,
): Verdict {
  const running = Math.max(0, day.games - day.ended);
  const projected = usedToday(day, limits, measure, now) + limits.perGame * (running + 1 + extra);
  return projected >= STOP_AT * limits.allowance
    ? { ok: false, reason: "requests", opensAt: nextUtcMidnight(now) }
    : { ok: true };
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The voice requests a room may make (see the top of this file). */
const VOICE_PATHS = [
  "/voice/check",
  "/voice/start",
  "/voice/sessions",
  "/voice/renew",
  "/voice/end",
  "/voice/seat",
];

const EMPTY_DAY: Day = {
  games: 0,
  ended: 0,
  connections: 0,
  messages: 0,
  calls: 0,
  cap: 0,
  allowance: 0,
  stats: {},
  countries: {},
};

/** A count from a room's report: a whole number from 0 to a million, or 0. */
function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : 0;
}

function readBody(body: unknown) {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  return {
    connections: count(b.connections),
    messages: count(b.messages),
    end: b.end === true,
    session: typeof b.session === "string" && /^[a-f0-9-]{36}$/.test(b.session) ? b.session : null,
    stats: readStats(b.stats),
    countries: readCountries(b.countries),
  };
}

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseJson(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}

function rowToDay(row: Record<string, unknown>): Day {
  return {
    games: Number(row.games),
    ended: Number(row.ended),
    connections: Number(row.connections),
    messages: Number(row.messages),
    calls: Number(row.calls),
    cap: Number(row.cap),
    allowance: Number(row.allowance),
    stats: readStats(parseJson(row.stats)),
    countries: readCountries(parseJson(row.countries)),
  };
}

/** A voice period's totals (bytes). */
export interface VoicePeriod {
  period: string;
  reserved: number;
  ended: number;
  calls: number;
}

/** What the alarm must close of one seat's call: its SFU session and the mids of its tracks. */
interface SeatTracks {
  session: string;
  mids: string[];
}

interface Lease {
  room: string;
  call: string;
  period: string;
  started: number;
  leaseEnd: number;
  reserved: number;
  /** Bytes a second per listener, as estimated when the call started. */
  rate: number;
  sessions: Record<string, SeatTracks>;
}

/** What a voice request did (see `voice`). */
interface VoiceOutcome {
  verdict: VoiceVerdict | null;
  /** The leases changed: the alarm moves. */
  leases: boolean;
  /** Tracks to close at Cloudflare once the rows are written. */
  closing: SeatTracks[];
}

type VoiceVerdict =
  | { ok: true; leaseEnd?: number; call?: string; session?: string; mids?: string[] }
  | { ok: false; reason: "off" | "month" | "expired" | "max-length" | "none" };

export const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MID = /^[A-Za-z0-9_-]{1,32}$/;

/** A `{room, call}` body, or null. */
function readCall(body: unknown): { room: string; call: string } | null {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const room = typeof b.room === "string" && ROOM_PATTERN.test(b.room) ? b.room : null;
  const call = typeof b.call === "string" && CALL_PATTERN.test(b.call) ? b.call : null;
  return room && call ? { room, call } : null;
}

/** A `/voice/sessions` body's seat and tracks, or null. */
function readTracks(body: unknown): { seat: "0" | "1"; tracks: SeatTracks } | null {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const seat = b.seat === 0 || b.seat === 1 ? (String(b.seat) as "0" | "1") : null;
  const session = typeof b.session === "string" && SESSION_ID.test(b.session) ? b.session : null;
  const mids =
    Array.isArray(b.mids) &&
    b.mids.length >= 1 &&
    b.mids.length <= 4 &&
    b.mids.every((m) => typeof m === "string" && MID.test(m))
      ? (b.mids as string[])
      : null;
  return seat && session && mids ? { seat, tracks: { session, mids } } : null;
}

function rowToLease(row: Record<string, unknown>): Lease {
  let sessions: Record<string, SeatTracks> = {};
  try {
    sessions = JSON.parse(String(row.sessions)) as Record<string, SeatTracks>;
  } catch {
    // Written only by this object: always JSON.
  }
  return {
    room: String(row.room),
    call: String(row.call),
    period: String(row.period),
    started: Number(row.started),
    leaseEnd: Number(row.lease_end),
    reserved: Number(row.reserved),
    rate: Number(row.rate),
    sessions,
  };
}

export class Budget {
  private readonly sql: SqlStorage;
  private readonly storage: BudgetState["storage"];

  constructor(
    ctx: BudgetState,
    private readonly env: Env,
  ) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    // A random lease reference only. No room code, names or positions.
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS session_reserve (lease TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS voice_period (
        period TEXT PRIMARY KEY,
        reserved INTEGER NOT NULL,
        ended INTEGER NOT NULL,
        calls INTEGER NOT NULL
      )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS voice_lease (
        room TEXT NOT NULL,
        call TEXT NOT NULL,
        period TEXT NOT NULL,
        started INTEGER NOT NULL,
        lease_end INTEGER NOT NULL,
        reserved INTEGER NOT NULL,
        rate INTEGER NOT NULL,
        sessions TEXT NOT NULL,
        PRIMARY KEY (room, call)
      )`,
    );
    // Cloudflare's last measure of the voice egress (one row), and calls that ended lately
    // (bytes and time only, kept 30 minutes) to add to it while Cloudflare cannot show them yet.
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS voice_usage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        polled_at INTEGER NOT NULL,
        measured_at INTEGER,
        bytes INTEGER
      )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS voice_recent (
        ended_at INTEGER NOT NULL,
        bytes INTEGER NOT NULL
      )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS days (
        day TEXT PRIMARY KEY,
        games INTEGER NOT NULL,
        ended INTEGER NOT NULL,
        connections INTEGER NOT NULL,
        messages INTEGER NOT NULL,
        calls INTEGER NOT NULL,
        cap INTEGER NOT NULL,
        allowance INTEGER NOT NULL,
        stats TEXT NOT NULL,
        countries TEXT NOT NULL
      )`,
    );
    // Cloudflare's last measure of each day's requests (src/usage.ts), with the relay's own count then.
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS request_usage (
        day TEXT PRIMARY KEY,
        measured_at INTEGER NOT NULL,
        requests REAL NOT NULL,
        relay_then REAL NOT NULL
      )`,
    );
  }

  private today(now: number, limits: Limits): Day {
    const [row] = this.sql.exec("SELECT * FROM days WHERE day = ?", utcDay(now)).toArray();
    if (row) return rowToDay(row);
    // A new day: forget the days past the 90 kept.
    const oldest = utcDay(now - (KEEP_DAYS - 1) * DAY_MS);
    this.sql.exec("DELETE FROM days WHERE day < ?", oldest);
    this.sql.exec("DELETE FROM request_usage WHERE day < ?", oldest);
    return {
      games: 0,
      ended: 0,
      connections: 0,
      messages: 0,
      calls: 0,
      cap: 0,
      allowance: limits.allowance,
      stats: {},
      countries: {},
    };
  }

  private save(now: number, day: Day): void {
    this.sql.exec(
      `INSERT INTO days (day, games, ended, connections, messages, calls, cap, allowance, stats, countries)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET games = excluded.games, ended = excluded.ended,
         connections = excluded.connections, messages = excluded.messages, calls = excluded.calls,
         cap = excluded.cap, allowance = excluded.allowance, stats = excluded.stats,
         countries = excluded.countries`,
      utcDay(now),
      day.games,
      day.ended,
      day.connections,
      day.messages,
      day.calls,
      day.cap,
      day.allowance,
      JSON.stringify(day.stats),
      JSON.stringify(day.countries),
    );
  }

  /** Cloudflare's measure of the day `now` falls in, if it was taken. */
  private requestMeasure(now: number): Measure | null {
    const [row] = this.sql.exec("SELECT * FROM request_usage WHERE day = ?", utcDay(now)).toArray();
    return row
      ? { at: Number(row.measured_at), requests: Number(row.requests), relayThen: Number(row.relay_then) }
      : null;
  }

  /**
   * The rows from `from` to `to` (inclusive, YYYY-MM-DD), oldest first, each with
   * Cloudflare's last measure of that day (`cloudflare`, null if none) and the
   * share of the allowance used, by the larger count.
   */
  private days(from: string, to: string, limits: Limits) {
    const measures = new Map(
      this.sql
        .exec("SELECT day, measured_at, requests FROM request_usage WHERE day >= ? AND day <= ?", from, to)
        .toArray()
        .map((m) => [String(m.day), { requests: Number(m.requests), at: Number(m.measured_at) }]),
    );
    return this.sql
      .exec("SELECT * FROM days WHERE day >= ? AND day <= ? ORDER BY day", from, to)
      .toArray()
      .map((row) => {
        const day = rowToDay(row);
        const used = measured(day, limits);
        const cloudflare = measures.get(String(row.day)) ?? null;
        return {
          day: String(row.day),
          ...day,
          measured: used,
          cloudflare: cloudflare?.requests ?? null,
          cloudflareAt: cloudflare?.at ?? null,
          share: day.allowance ? Math.max(used, cloudflare?.requests ?? 0) / day.allowance : 0,
        };
      });
  }

  /** One game estimate per possible teacher/student link. Leases span UTC midnight. */
  private reserved(now: number): number {
    const [row] = this.sql.exec("SELECT count(*) AS n FROM session_reserve WHERE expires > ?", now).toArray();
    return Number(row?.n ?? 0) * STUDENTS;
  }

  /** Whether a game or session is running. */
  private running(now: number): boolean {
    const [row] = this.sql.exec("SELECT games, ended FROM days WHERE day = ?", utcDay(now)).toArray();
    return (row !== undefined && Number(row.games) > Number(row.ended)) || this.reserved(now) > 0;
  }

  async fetch(request: Request): Promise<Response> {
    const limits = readLimits(this.env);
    if (!limits) return answer(500, { error: "not-configured" });
    const url = new URL(request.url);
    const now = Date.now();

    if (request.method === "GET" && url.pathname === "/state") {
      const day = this.today(now, limits);
      const measure = this.requestMeasure(now);
      return answer(200, {
        day: utcDay(now),
        ...day,
        measured: measured(day, limits),
        // Cloudflare's last measure of today (null: none yet), and what a check now takes as used.
        cloudflare: measure,
        used: usedToday(day, limits, measure, now),
        verdict: decide(day, limits, now, measure, this.reserved(now)),
        voice: this.voiceState(now),
      });
    }
    if (request.method === "GET" && url.pathname === "/days") {
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      if (!DAY_PATTERN.test(from) || !DAY_PATTERN.test(to))
        return answer(400, { error: "from and to: YYYY-MM-DD" });
      return answer(200, { days: this.days(from, to, limits) });
    }
    const voicePath = VOICE_PATHS.includes(url.pathname);
    if (
      request.method !== "POST" ||
      (!["/check", "/start", "/report"].includes(url.pathname) && !voicePath)
    ) {
      return answer(404, { error: "not found" });
    }
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      // No body (check) or not JSON: nothing to add.
    }
    if (voicePath) {
      // Read, changed and written with no wait in between; Cloudflare after.
      const day = this.today(now, limits);
      day.calls += 1;
      const { verdict, leases, closing } = this.voice(url.pathname, body, now, day);
      this.save(now, day);
      // The alarm moves with the leases; it is also set when Cloudflare's measure is due.
      if (leases || this.usageDue(now)) await this.reschedule(true);
      await this.closeAll(closing);
      return verdict === null ? answer(400, { error: "bad request" }) : answer(200, verdict);
    }
    const used = readBody(body);
    const day = this.today(now, limits);
    day.calls += 1;
    day.connections += used.connections;
    day.messages += used.messages;
    day.allowance = limits.allowance;
    merge(day.stats, used.stats);
    let verdict: Verdict = { ok: true };
    if (url.pathname === "/report") {
      if (used.end && used.session)
        this.sql.exec("DELETE FROM session_reserve WHERE lease = ?", used.session);
      else if (used.end) day.ended += 1;
    } else {
      const measure = this.requestMeasure(now);
      verdict = decide(day, limits, now, measure, this.reserved(now) + (used.session ? STUDENTS - 1 : 0));
      if (usedToday(day, limits, measure, now) > measured(day, limits)) {
        merge(day.stats, { "budget.usage.higher": 1 });
      }
      if (!verdict.ok) {
        merge(day.stats, { "budget.refusedRequests": 1 });
      } else if (url.pathname === "/start" && used.session) {
        this.sql.exec("DELETE FROM session_reserve WHERE expires <= ?", now);
        this.sql.exec("INSERT INTO session_reserve VALUES (?, ?)", used.session, now + ROOM_LIFE_MS);
      } else if (url.pathname === "/start") {
        day.games += 1;
        merge(day.stats, {
          "games.started": 1,
          "joins.succeeded": 1,
          // Rooms with a game at the same moment, as far as the day's starts and ends tell.
          "rooms.peak": Math.max(0, day.games - day.ended),
        });
        mergeCountries(day.countries, used.countries);
      }
    }
    this.save(now, day);
    // With Cloudflare's measures on, they are asked once after any request (at once if due),
    // and every 5 minutes while games run.
    if (readAnalytics(this.env) !== null) await this.reschedule(true);
    return answer(200, verdict);
  }

  // ------------------------------------------------------------ the monthly voice budget

  private voicePeriod(period: string): VoicePeriod {
    const [row] = this.sql.exec("SELECT * FROM voice_period WHERE period = ?", period).toArray();
    return row
      ? { period, reserved: Number(row.reserved), ended: Number(row.ended), calls: Number(row.calls) }
      : { period, reserved: 0, ended: 0, calls: 0 };
  }

  private saveVoicePeriod(p: VoicePeriod): void {
    this.sql.exec(
      `INSERT INTO voice_period (period, reserved, ended, calls) VALUES (?, ?, ?, ?)
       ON CONFLICT(period) DO UPDATE SET reserved = excluded.reserved, ended = excluded.ended,
         calls = excluded.calls`,
      p.period,
      p.reserved,
      p.ended,
      p.calls,
    );
  }

  private lease(room: string, call: string): Lease | null {
    const [row] = this.sql
      .exec("SELECT * FROM voice_lease WHERE room = ? AND call = ?", room, call)
      .toArray();
    return row ? rowToLease(row) : null;
  }

  private saveLease(l: Lease): void {
    this.sql.exec(
      `INSERT INTO voice_lease (room, call, period, started, lease_end, reserved, rate, sessions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(room, call) DO UPDATE SET lease_end = excluded.lease_end,
         reserved = excluded.reserved, sessions = excluded.sessions`,
      l.room,
      l.call,
      l.period,
      l.started,
      l.leaseEnd,
      l.reserved,
      l.rate,
      JSON.stringify(l.sessions),
    );
  }

  /**
   * Whether one more call fits in this period: the used part and a first lease
   * stay within the limit. The used part is the meter's (reserved + ended),
   * or Cloudflare's fresh measure plus what it cannot show yet, the larger
   * (`voice.usage.higher` when Cloudflare's is).
   */
  private fits(settings: VoiceSettings, now: number, day: Day): boolean {
    const p = this.voicePeriod(periodOf(now, settings.startDay));
    const meter = p.reserved + p.ended;
    const measured = this.measured(now);
    if (measured > meter) merge(day.stats, { "voice.usage.higher": 1 });
    return Math.max(meter, measured) + leaseBytes(settings.rate) <= settings.limitBytes;
  }

  /**
   * Cloudflare's measure, if fresh (at most 15 minutes old), plus what it
   * cannot show yet: every open lease's reservation and the calls that ended
   * from 15 minutes before it on. 0 without a fresh measure.
   */
  private measured(now: number): number {
    const [row] = this.sql.exec("SELECT measured_at, bytes FROM voice_usage WHERE id = 1").toArray();
    const at = row?.measured_at;
    const bytes = row?.bytes;
    if (typeof at !== "number" || typeof bytes !== "number" || now - at > USAGE_FRESH_MS) return 0;
    const [open] = this.sql.exec("SELECT COALESCE(SUM(reserved), 0) AS n FROM voice_lease").toArray();
    const [recent] = this.sql
      .exec("SELECT COALESCE(SUM(bytes), 0) AS n FROM voice_recent WHERE ended_at >= ?", at - USAGE_LAG_MS)
      .toArray();
    return bytes + Number(open?.n ?? 0) + Number(recent?.n ?? 0);
  }

  /** When Cloudflare was last asked (0: never). */
  private polledAt(): number {
    const [row] = this.sql.exec("SELECT polled_at FROM voice_usage WHERE id = 1").toArray();
    return typeof row?.polled_at === "number" ? row.polled_at : 0;
  }

  /** Whether Cloudflare's measure is due (its settings are there and 5 minutes have passed). */
  private usageDue(now: number): boolean {
    return readAnalytics(this.env) !== null && now >= this.polledAt() + USAGE_EVERY_MS;
  }

  /**
   * Asks Cloudflare for its measures, if they are due: the voice egress, and the
   * day's requests with the relay's own count as the questions leave. The time
   * of asking is written first (so a second alarm does not ask again
   * meanwhile), the answers after; what was read and what failed is counted in
   * the day's row, read again then.
   */
  private async measureIfDue(now: number): Promise<void> {
    const analytics = readAnalytics(this.env);
    if (analytics === null || now < this.polledAt() + USAGE_EVERY_MS) return;
    this.sql.exec(
      `INSERT INTO voice_usage (id, polled_at) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET polled_at = excluded.polled_at`,
      now,
    );
    const limits = readLimits(this.env);
    const counted: Stats = {};
    const failed = (error: unknown): StatKey =>
      error instanceof UsageError && error.timedOut ? "errors.analyticsTimeout" : "errors.analytics";
    if (analytics === "invalid") add(counted, "errors.badSetting");
    else {
      // Cloudflare's answer covers what came before the question: what the relay counts after it is added.
      const relayThen = limits ? measured(this.today(now, limits), limits) : 0;
      const [voice, requests] = await Promise.allSettled([
        measureUsage(analytics, now),
        limits ? measureRequests(analytics, now, limits.messagesPerRequest) : null,
      ]);
      if (voice.status === "fulfilled") {
        this.sql.exec(
          "UPDATE voice_usage SET measured_at = ?, bytes = ? WHERE id = 1",
          now,
          Math.round(voice.value),
        );
        add(counted, "voice.usage.measured");
      } else add(counted, failed(voice.reason));
      if (requests.status === "rejected") add(counted, failed(requests.reason));
      else if (requests.value !== null) {
        this.sql.exec(
          `INSERT INTO request_usage (day, measured_at, requests, relay_then) VALUES (?, ?, ?, ?)
           ON CONFLICT(day) DO UPDATE SET measured_at = excluded.measured_at,
             requests = excluded.requests, relay_then = excluded.relay_then`,
          utcDay(now),
          now,
          requests.value,
          relayThen,
        );
        add(counted, "budget.usage.measured");
      }
    }
    if (!limits) return;
    const at = Date.now();
    const day = this.today(at, limits);
    merge(day.stats, counted);
    this.save(at, day);
  }

  /**
   * Sets the alarm to the earliest lease's end (or none). Tests in workerd,
   * whose clock is frozen in the past, replace this (test/workerd/entry.ts).
   */
  protected async schedule(at: number | null): Promise<void> {
    if (at === null) await this.storage.deleteAlarm();
    else await this.storage.setAlarm(at);
  }

  /**
   * The alarm: at the earliest lease's end, or when Cloudflare's measures are
   * next due, whichever is first. They are asked for once after a request
   * (`requested`), and again every 5 minutes while a game or a call runs; with
   * nothing running, no alarm (each run is itself a request).
   */
  private async reschedule(requested = false): Promise<void> {
    const [row] = this.sql.exec("SELECT MIN(lease_end) AS next FROM voice_lease").toArray();
    const lease = typeof row?.next === "number" ? row.next : null;
    const wanted = requested || lease !== null || this.running(Date.now());
    const usage = readAnalytics(this.env) === null || !wanted ? null : this.polledAt() + USAGE_EVERY_MS;
    const times = [lease, usage].filter((t): t is number => t !== null);
    await this.schedule(times.length > 0 ? Math.min(...times) : null);
  }

  /** Ends a lease: the period keeps what the call used, not what it reserved; nothing of the call stays. */
  private endLease(l: Lease, now: number, day: Day): void {
    const p = this.voicePeriod(l.period);
    const used = usedBytes(now - l.started, l.rate);
    p.reserved = Math.max(0, p.reserved - l.reserved);
    p.ended += used;
    this.saveVoicePeriod(p);
    // For Cloudflare's measure, which may not show it yet: its bytes and when it ended.
    this.sql.exec("DELETE FROM voice_recent WHERE ended_at < ?", now - RECENT_KEEP_MS);
    this.sql.exec("INSERT INTO voice_recent (ended_at, bytes) VALUES (?, ?)", now, used);
    this.sql.exec("DELETE FROM voice_lease WHERE room = ? AND call = ?", l.room, l.call);
    const minutes = Math.round((Math.max(0, now - l.started) / 60_000) * 2);
    if (minutes > 0) merge(day.stats, { "voice.listenerMinutes": minutes });
  }

  /**
   * A voice request (the paths at the top): its answer (null for a body that is
   * not valid), whether the leases changed (the alarm moves), and the tracks
   * Cloudflare must close once the rows are written. Never waits.
   */
  private voice(path: string, body: unknown, now: number, day: Day): VoiceOutcome {
    const answer = (verdict: VoiceVerdict | null, leases = false, closing: SeatTracks[] = []) => ({
      verdict,
      leases,
      closing,
    });
    const settings = readVoiceSettings(this.env);
    if (path === "/voice/check") {
      if (!settings) return answer({ ok: false, reason: "off" });
      return answer(this.fits(settings, now, day) ? { ok: true } : { ok: false, reason: "month" });
    }
    if (path === "/voice/seat") {
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      const room = typeof b.room === "string" && ROOM_PATTERN.test(b.room) ? b.room : null;
      const seat = b.seat === 0 || b.seat === 1 ? String(b.seat) : null;
      if (!room || !seat) return answer(null);
      const leases = this.sql
        .exec("SELECT * FROM voice_lease WHERE room = ? AND lease_end > ?", room, now)
        .toArray()
        .map(rowToLease);
      for (const l of leases) {
        const part = l.sessions[seat];
        if (part)
          return answer({
            ok: true,
            call: l.call,
            session: part.session,
            mids: part.mids,
            leaseEnd: l.leaseEnd,
          });
      }
      return answer({ ok: false, reason: "none" });
    }
    const id = readCall(body);
    if (!id) return answer(null);
    const lease = this.lease(id.room, id.call);
    switch (path) {
      case "/voice/start": {
        if (lease) return answer({ ok: true, leaseEnd: lease.leaseEnd });
        if (!settings) return answer({ ok: false, reason: "off" });
        if (!this.fits(settings, now, day)) return answer({ ok: false, reason: "month" });
        const reserved = leaseBytes(settings.rate);
        const period = periodOf(now, settings.startDay);
        const p = this.voicePeriod(period);
        p.reserved += reserved;
        p.calls += 1;
        this.saveVoicePeriod(p);
        const created: Lease = {
          ...id,
          period,
          started: now,
          leaseEnd: now + LEASE_MS,
          reserved,
          rate: settings.rate,
          sessions: {},
        };
        this.saveLease(created);
        merge(day.stats, { "voice.calls": 1 });
        return answer({ ok: true, leaseEnd: created.leaseEnd }, true);
      }
      case "/voice/sessions": {
        const tracks = readTracks(body);
        if (!tracks) return answer(null);
        if (!lease) return answer({ ok: false, reason: "expired" });
        lease.sessions[tracks.seat] = tracks.tracks;
        this.saveLease(lease);
        return answer({ ok: true });
      }
      case "/voice/renew": {
        if (!lease) return answer({ ok: false, reason: "expired" });
        const maxMs = settings?.maxCallMs ?? DEFAULT_MAX_CALL_MINUTES * 60_000;
        if (now - lease.started >= maxMs) return answer({ ok: false, reason: "max-length" });
        const leaseEnd = Math.max(lease.leaseEnd, now + LEASE_MS);
        const extra = usedBytes(leaseEnd - lease.leaseEnd, lease.rate);
        lease.leaseEnd = leaseEnd;
        lease.reserved += extra;
        this.saveLease(lease);
        const p = this.voicePeriod(lease.period);
        p.reserved += extra;
        this.saveVoicePeriod(p);
        return answer({ ok: true, leaseEnd }, true);
      }
      default: {
        // /voice/end: the room closed the tracks of the seats it holds; a
        // seat away (its connection lost, its part only here) is closed
        // after the lease has ended, so nothing of the call is left sending.
        if (!lease) return answer({ ok: true });
        const b = body as Record<string, unknown>;
        const closed = Array.isArray(b.closed) ? b.closed.filter((x) => typeof x === "string") : [];
        const away = Object.values(lease.sessions).filter((part) => !closed.includes(part.session));
        this.endLease(lease, now, day);
        return answer({ ok: true }, true, away);
      }
    }
  }

  /**
   * Closes these tracks at Cloudflare (best effort: closing twice is
   * harmless), after the rows were written. Failures are counted in the day's
   * row, read again now (other requests may have changed it meanwhile).
   */
  private async closeAll(closing: SeatTracks[]): Promise<void> {
    const settings = readVoiceSettings(this.env);
    // Without the secret nothing can be closed: Cloudflare's own 30 s rule ends idle tracks.
    if (!settings || closing.length === 0) return;
    const failed: Stats = {};
    for (const tracks of closing) {
      try {
        await closeTracks(settings.realtime, tracks.session, tracks.mids);
      } catch (error) {
        const key =
          error instanceof RealtimeError && error.timedOut ? "errors.realtimeTimeout" : "errors.realtime";
        merge(failed, { [key]: 1 });
      }
    }
    const limits = readLimits(this.env);
    if (!limits || Object.keys(failed).length === 0) return;
    const now = Date.now();
    const day = this.today(now, limits);
    merge(day.stats, failed);
    this.save(now, day);
  }

  /**
   * The alarm: every lease past its end belongs to a call nobody renewed. Its
   * tracks are closed at Cloudflare (best effort: closing twice is harmless)
   * and the lease ends. Run again (at-least-once delivery), it finds nothing.
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    // Every lease past its end is ended now, before anything waits on the network.
    const expired = this.sql
      .exec("SELECT * FROM voice_lease WHERE lease_end <= ?", now)
      .toArray()
      .map(rowToLease);
    const limits = readLimits(this.env);
    const day = limits ? this.today(now, limits) : null;
    // The alarm's run is itself a request: one of the day's calls.
    if (day) day.calls += 1;
    const closing: SeatTracks[] = [];
    for (const lease of expired) {
      closing.push(...Object.values(lease.sessions));
      const scratch: Day = day ?? { ...EMPTY_DAY, stats: {}, countries: {} };
      this.endLease(lease, now, scratch);
      merge(scratch.stats, { "voice.ended.expired": 1 });
    }
    if (day) this.save(now, day);
    // Cloudflare's measure, when due (its time of asking is written before the question).
    const measuring = this.measureIfDue(now);
    await this.reschedule();
    // Then their tracks at Cloudflare (already closed, or Cloudflare unreachable: the leases ended all the same).
    await Promise.all([this.closeAll(closing), measuring]);
  }

  /** The voice numbers for GET /state (tests and checks): this period's totals and the open leases. */
  private voiceState(now: number) {
    const settings = readVoiceSettings(this.env);
    const p = this.voicePeriod(periodOf(now, settings?.startDay ?? 1));
    const [count] = this.sql.exec("SELECT COUNT(*) AS n FROM voice_lease").toArray();
    const [usage] = this.sql.exec("SELECT measured_at, bytes FROM voice_usage WHERE id = 1").toArray();
    return {
      ...p,
      leases: Number(count?.n ?? 0),
      limitBytes: settings?.limitBytes ?? null,
      // Cloudflare's last measure (bytes, when), and what a check now takes as used (0: no fresh measure).
      measuredBytes: typeof usage?.bytes === "number" ? usage.bytes : null,
      measuredAt: typeof usage?.measured_at === "number" ? usage.measured_at : null,
      measuredNow: this.measured(now),
    };
  }
}
