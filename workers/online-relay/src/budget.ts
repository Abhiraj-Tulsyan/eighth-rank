/**
 * The Budget object (design §14): one for the whole relay. It keeps one row
 * per UTC day, and decides whether a new game may start today.
 *
 * Why: on the free plan Durable Objects get 100,000 requests a day (opening a
 * WebSocket is one, and so is each incoming message unless Cloudflare's 20:1
 * counting applies on the free plan, which its pricing page does not say). Past
 * the limit, running games would fail. So a new game is refused when either
 *
 *   cap:      games started today >= DAILY_GAME_CAP (owner: 5,000), or
 *   requests: measured requests today + GAME_REQUEST_ESTIMATE × (games still
 *             running + this new one) >= 70% of DAILY_REQUEST_ALLOWANCE.
 *
 * With the default numbers (100,000 a day, 135 requests a game at 1:1), the
 * second rule stops new games at about 70,000 / 135 ≈ 518 games' worth of
 * requests, well before the cap; with 20:1 (about 10 requests a game, set
 * GAME_REQUEST_ESTIMATE and MESSAGES_PER_REQUEST) the cap comes first. The 30%
 * left over is for the games that are still running: they always finish.
 *
 * "Measured" is what the rooms report (connections, incoming messages), plus
 * every call to this object, which is itself a request. A game still running
 * has usually reported part of its use already, so counting it again in the
 * estimate errs on the safe side. Not measured: refusals in a room with no one
 * in it (bounded by the per-address limit), and a room whose object Cloudflare
 * restarted before it reported (its next connection reports again).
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
 *   GET  /state                          today's row and the decision (tests and checks)
 *   GET  /days?from=YYYY-MM-DD&to=…      the rows of those days
 * `used…` is {connections, messages, stats}. Answers to the POSTs:
 * {"ok":true} or {"ok":false,"reason":"cap"|"requests","opensAt":ms}.
 */

import type { BudgetState, Env, SqlStorage } from "./env";
import { nextUtcMidnight } from "./protocol";
import { type Countries, merge, mergeCountries, readCountries, readStats, type Stats } from "./stats";

/** New games stop when the projected use reaches this share of the day's allowance. */
export const STOP_AT = 0.7;
/** Rows (budget and health numbers) older than this many days are deleted. */
export const KEEP_DAYS = 90;
const DAY_MS = 86_400_000;

export interface Limits {
  /** Games a day. */
  cap: number;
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
  /** The day's limits, as they were (the last value seen that day). */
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

export type Verdict = { ok: true } | { ok: false; reason: "cap" | "requests"; opensAt: number };

/** The limits from wrangler.toml's [vars], or null if one is missing or not a positive number. */
export function readLimits(env: Env): Limits | null {
  const read = (value: string | undefined) => {
    const n = Number(value);
    return value !== undefined && value.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
  };
  const cap = read(env.DAILY_GAME_CAP);
  const allowance = read(env.DAILY_REQUEST_ALLOWANCE);
  const perGame = read(env.GAME_REQUEST_ESTIMATE);
  const messagesPerRequest = read(env.MESSAGES_PER_REQUEST);
  if (cap === null || allowance === null || perGame === null || messagesPerRequest === null) return null;
  return { cap, allowance, perGame, messagesPerRequest };
}

/** Requests measured today. */
export function measured(day: Day, limits: Limits): number {
  return day.connections + day.calls + day.messages / limits.messagesPerRequest;
}

/** Whether one more game may start (the rules at the top of this file). */
export function decide(day: Day, limits: Limits, now: number): Verdict {
  const refuse = (reason: "cap" | "requests"): Verdict => ({
    ok: false,
    reason,
    opensAt: nextUtcMidnight(now),
  });
  if (day.games >= limits.cap) return refuse("cap");
  const running = Math.max(0, day.games - day.ended);
  const projected = measured(day, limits) + limits.perGame * (running + 1);
  return projected >= STOP_AT * limits.allowance ? refuse("requests") : { ok: true };
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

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

export class Budget {
  private readonly sql: SqlStorage;

  constructor(
    ctx: BudgetState,
    private readonly env: Env,
  ) {
    this.sql = ctx.storage.sql;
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
  }

  private today(now: number, limits: Limits): Day {
    const [row] = this.sql.exec("SELECT * FROM days WHERE day = ?", utcDay(now)).toArray();
    if (row) return rowToDay(row);
    // A new day: forget the days past the 90 kept.
    this.sql.exec("DELETE FROM days WHERE day < ?", utcDay(now - (KEEP_DAYS - 1) * DAY_MS));
    return {
      games: 0,
      ended: 0,
      connections: 0,
      messages: 0,
      calls: 0,
      cap: limits.cap,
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

  /** The rows from `from` to `to` (inclusive, YYYY-MM-DD), oldest first. */
  private days(from: string, to: string, limits: Limits) {
    return this.sql
      .exec("SELECT * FROM days WHERE day >= ? AND day <= ? ORDER BY day", from, to)
      .toArray()
      .map((row) => {
        const day = rowToDay(row);
        const used = measured(day, limits);
        return {
          day: String(row.day),
          ...day,
          measured: used,
          share: day.allowance ? used / day.allowance : 0,
        };
      });
  }

  async fetch(request: Request): Promise<Response> {
    const limits = readLimits(this.env);
    if (!limits) return answer(500, { error: "not-configured" });
    const url = new URL(request.url);
    const now = Date.now();

    if (request.method === "GET" && url.pathname === "/state") {
      const day = this.today(now, limits);
      return answer(200, {
        day: utcDay(now),
        ...day,
        measured: measured(day, limits),
        verdict: decide(day, limits, now),
      });
    }
    if (request.method === "GET" && url.pathname === "/days") {
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      if (!DAY_PATTERN.test(from) || !DAY_PATTERN.test(to))
        return answer(400, { error: "from and to: YYYY-MM-DD" });
      return answer(200, { days: this.days(from, to, limits) });
    }
    if (request.method !== "POST" || !["/check", "/start", "/report"].includes(url.pathname)) {
      return answer(404, { error: "not found" });
    }
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      // No body (check) or not JSON: nothing to add.
    }
    const used = readBody(body);
    const day = this.today(now, limits);
    day.calls += 1;
    day.connections += used.connections;
    day.messages += used.messages;
    day.cap = limits.cap;
    day.allowance = limits.allowance;
    merge(day.stats, used.stats);
    let verdict: Verdict = { ok: true };
    if (url.pathname === "/report") {
      if (used.end) day.ended += 1;
    } else {
      verdict = decide(day, limits, now);
      if (!verdict.ok) {
        merge(day.stats, { [verdict.reason === "cap" ? "budget.refusedCap" : "budget.refusedRequests"]: 1 });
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
    return answer(200, verdict);
  }
}
