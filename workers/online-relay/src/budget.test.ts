/**
 * The Budget object (design §14; src/budget.ts) on real SQLite (node:sqlite),
 * as Durable Objects' SQL storage is. Numbers come from the design: 100,000
 * requests a day, 85% of it for new games (owner), no cap on the number of games
 * (owner, 2026-12-15), and 135 requests per game (the logic is the same at any
 * estimate). Cloudflare's measure of the day's requests: src/usage.test.ts.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { APP_SECRET, FakeRealtime, VOICE_ENV } from "../test/fake-realtime";
import { FakeStorage } from "../test/runtime";
import {
  Budget,
  type Day,
  decide,
  KEEP_DAYS,
  type Limits,
  measured,
  readLimits,
  STOP_AT,
  utcDay,
} from "./budget";
import type { Env } from "./env";
import { LEASE_MS } from "./voice";

const T0 = Date.UTC(2026, 11, 11, 12);
const DAY_MS = 86_400_000;
const LIMITS: Limits = { allowance: 100_000, perGame: 135, messagesPerRequest: 1 };
const VARS = {
  DAILY_REQUEST_ALLOWANCE: "100000",
  GAME_REQUEST_ESTIMATE: "135",
  MESSAGES_PER_REQUEST: "1",
};

function day(change: Partial<Day> = {}): Day {
  return {
    games: 0,
    ended: 0,
    connections: 0,
    messages: 0,
    calls: 0,
    cap: 0,
    allowance: 100_000,
    stats: {},
    countries: {},
    ...change,
  };
}

function setUpBudget(vars: Partial<Env> = VARS) {
  const storage = new FakeStorage();
  const sql = storage.sql;
  const env = vars as Env;
  let budget = new Budget({ storage }, env);
  const call = async (path: string, body?: unknown, method = "POST") => {
    const response = await budget.fetch(
      new Request(`https://budget${path}`, {
        method,
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  };
  const rows = () => sql.db.prepare("SELECT * FROM days ORDER BY day").all() as Record<string, unknown>[];
  const restart = () => {
    budget = new Budget({ storage }, env);
  };
  /** Runs the alarm if it is due (as the runtime would at its time), or anyway with `force`. */
  const alarm = async (force = false) => {
    if (!force && (storage.alarm === null || storage.alarm > Date.now())) return false;
    storage.alarm = null;
    await budget.alarm();
    return true;
  };
  return { sql, call, rows, restart, storage, alarm };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the limits (wrangler.toml [vars])", () => {
  test("read as positive numbers; a DAILY_GAME_CAP left over is not read (no cap since 2026-12-15)", () => {
    expect(readLimits(VARS as Env)).toEqual(LIMITS);
    expect(readLimits({ ...VARS, DAILY_GAME_CAP: "1" } as unknown as Env)).toEqual(LIMITS);
  });

  test.each([
    ["missing", { ...VARS, DAILY_REQUEST_ALLOWANCE: undefined }],
    ["empty", { ...VARS, DAILY_REQUEST_ALLOWANCE: " " }],
    ["zero", { ...VARS, GAME_REQUEST_ESTIMATE: "0" }],
    ["negative", { ...VARS, MESSAGES_PER_REQUEST: "-1" }],
    ["not a number", { ...VARS, GAME_REQUEST_ESTIMATE: "many" }],
  ])("a value %s: not configured", (_, vars) => {
    expect(readLimits(vars as Env)).toBeNull();
  });
});

describe("the decision (design §14)", () => {
  test("a new day lets a game start", () => {
    expect(decide(day(), LIMITS, T0)).toEqual({ ok: true });
  });

  test("no cap on games (owner, 2026-12-15): the 5,001st and the 50,001st game start while the requests fit", () => {
    expect(decide(day({ games: 5000, ended: 5000, connections: 10_000 }), LIMITS, T0)).toEqual({ ok: true });
    expect(decide(day({ games: 50_000, ended: 50_000, connections: 10_000 }), LIMITS, T0)).toEqual({
      ok: true,
    });
  });

  test("a refusal says why (requests) and when the day opens again: the next 00:00 UTC", () => {
    expect(decide(day({ connections: 90_000 }), LIMITS, T0)).toEqual({
      ok: false,
      reason: "requests",
      opensAt: Date.UTC(2026, 11, 12),
    });
  });

  test("the measured budget stops new games when measured + estimates reach 85% of 100,000", () => {
    expect(STOP_AT * LIMITS.allowance).toBe(85_000);
    // Nothing running: this game's own estimate (135) is added.
    expect(decide(day({ connections: 84_864 }), LIMITS, T0).ok).toBe(true); // 84,999
    expect(decide(day({ connections: 84_865 }), LIMITS, T0)).toMatchObject({ ok: false, reason: "requests" });
    // 6 games still running (10 started, 4 ended): 7 × 135 = 945 more.
    expect(decide(day({ games: 10, ended: 4, connections: 84_054 }), LIMITS, T0).ok).toBe(true); // 84,999
    expect(decide(day({ games: 10, ended: 4, connections: 84_055 }), LIMITS, T0).ok).toBe(false);
  });

  test("measured requests: connections + budget calls + messages ÷ messages-per-request", () => {
    expect(measured(day({ connections: 10, calls: 5, messages: 100 }), LIMITS)).toBe(115);
    expect(
      measured(day({ connections: 10, calls: 5, messages: 100 }), { ...LIMITS, messagesPerRequest: 20 }),
    ).toBe(20);
  });

  test("more games ended than started (games from yesterday): none running, not fewer", () => {
    expect(decide(day({ games: 1, ended: 5, connections: 84_865 }), LIMITS, T0).ok).toBe(false);
    expect(decide(day({ games: 1, ended: 5, connections: 84_864 }), LIMITS, T0).ok).toBe(true);
  });
});

describe("the Budget object", () => {
  test("check counts its own call; start counts a game, its call and the room's use", async () => {
    const { call } = setUpBudget();
    expect(await call("/check")).toEqual({ status: 200, body: { ok: true } });
    expect(
      await call("/start", {
        connections: 2,
        messages: 9,
        stats: { "codes.created": 1 },
        countries: { IN: 1 },
      }),
    ).toEqual({ status: 200, body: { ok: true } });
    const state = (await call("/state", undefined, "GET")).body;
    expect(state).toMatchObject({
      day: "2026-12-11",
      games: 1,
      ended: 0,
      connections: 2,
      messages: 9,
      calls: 2,
      measured: 13,
      // Without Cloudflare's settings the relay's own count is all there is.
      cloudflare: null,
      used: 13,
      cap: 0,
      allowance: 100000,
      countries: { IN: 1 },
      verdict: { ok: true },
    });
    expect(state.stats).toEqual({
      "codes.created": 1,
      "games.started": 1,
      "joins.succeeded": 1,
      "rooms.peak": 1,
    });
  });

  test("report adds a room's use and numbers; `end` counts a game over", async () => {
    const { call } = setUpBudget();
    await call("/start", { connections: 2 });
    await call("/report", { connections: 1, messages: 40, end: false, stats: { "frames.forwarded": 30 } });
    await call("/report", {
      messages: 5,
      end: true,
      stats: { "frames.forwarded": 2, "games.ended.left": 1 },
    });
    const state = (await call("/state", undefined, "GET")).body;
    expect(state).toMatchObject({ games: 1, ended: 1, connections: 3, messages: 45, calls: 3 });
    expect(state.stats).toMatchObject({ "frames.forwarded": 32, "games.ended.left": 1 });
  });

  test("no cap on games: the 5,001st start of a day is counted while the requests fit", async () => {
    const { call, sql } = setUpBudget();
    await call("/check"); // makes today's row
    sql.db.prepare("UPDATE days SET games = 5000, ended = 5000").run();
    expect((await call("/start")).body).toEqual({ ok: true });
    const state = (await call("/state", undefined, "GET")).body;
    expect(state.games).toBe(5001);
    expect(state.stats).not.toHaveProperty("budget.refusedCap");
  });

  test("the measured budget refuses new games but never a report", async () => {
    const { call } = setUpBudget();
    await call("/report", { connections: 84_900 }); // + its call: 84,901; + check's call and 135: 85,037
    expect((await call("/check")).body).toMatchObject({ ok: false, reason: "requests" });
    expect((await call("/start")).body).toMatchObject({ ok: false, reason: "requests" });
    expect((await call("/report", { messages: 10 })).body).toEqual({ ok: true });
    const state = (await call("/state", undefined, "GET")).body;
    expect(state.games).toBe(0);
    expect(state.stats["budget.refusedRequests"]).toBe(2);
  });

  test("with 20 messages per request, the same messages use a twentieth of the budget", async () => {
    const { call } = setUpBudget({ ...VARS, MESSAGES_PER_REQUEST: "20" });
    await call("/report", { messages: 1_000_000 }); // 50,000 requests
    expect((await call("/check")).body).toEqual({ ok: true });
  });

  test("a new UTC day starts from zero; yesterday's row stays", async () => {
    // 85% of 200 is 170: one game's 135 fits, a second's does not.
    const { call, rows } = setUpBudget({ ...VARS, DAILY_REQUEST_ALLOWANCE: "200" });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 23, 59, 59, 999));
    await call("/start");
    expect((await call("/check")).body).toEqual({
      ok: false,
      reason: "requests",
      opensAt: Date.UTC(2026, 11, 12),
    });
    vi.setSystemTime(Date.UTC(2026, 11, 12));
    expect((await call("/start")).body).toEqual({ ok: true });
    expect(rows().map((r) => [r.day, r.games])).toEqual([
      ["2026-12-11", 1],
      ["2026-12-12", 1],
    ]);
  });

  test(`rows are kept for ${KEEP_DAYS} days: today and the 89 before`, async () => {
    const { call, rows, sql } = setUpBudget();
    const insert = sql.db.prepare("INSERT INTO days VALUES (?, 1, 0, 0, 0, 0, 5000, 100000, '{}', '{}')");
    const measure = sql.db.prepare("INSERT INTO request_usage VALUES (?, 0, 1, 0)");
    for (const back of [120, 90, 89, 1]) {
      insert.run(utcDay(T0 - back * DAY_MS));
      measure.run(utcDay(T0 - back * DAY_MS));
    }
    await call("/check"); // the first call of a new day prunes
    expect(rows().map((r) => r.day)).toEqual([utcDay(T0 - 89 * DAY_MS), utcDay(T0 - DAY_MS), utcDay(T0)]);
    // Cloudflare's measures of those days with them.
    expect(
      sql.db
        .prepare("SELECT day FROM request_usage ORDER BY day")
        .all()
        .map((r) => r.day),
    ).toEqual([utcDay(T0 - 89 * DAY_MS), utcDay(T0 - DAY_MS)]);
  });

  test("the stored row holds only the date and numbers, whatever a report sends", async () => {
    const { call, rows } = setUpBudget();
    await call("/report", {
      connections: 1,
      messages: "lots",
      stats: { "codes.created": 2, room: "7KQ2M", ip: "203.0.113.7", "codes.expired": -3, ticket: 1 },
      countries: { IN: 1 }, // countries only come with a counted start
    });
    await call("/start", {
      stats: { "frames.forwarded": 1.5, "resumes.ok": 1 },
      countries: { IN: 1, FR: 1, "7KQ2M": 1, in: 1, "203.0.113.7": 1 },
      room: "7KQ2M",
      ip: "203.0.113.7",
    });
    const [row] = rows();
    expect(Object.keys(row ?? {}).sort()).toEqual(
      [
        "allowance",
        "calls",
        "cap",
        "connections",
        "countries",
        "day",
        "ended",
        "games",
        "messages",
        "stats",
      ].sort(),
    );
    expect(row?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const [column, value] of Object.entries(row ?? {})) {
      if (column === "day") continue;
      if (column === "stats" || column === "countries") {
        for (const n of Object.values(JSON.parse(String(value))))
          expect(Number.isInteger(n), column).toBe(true);
      } else {
        expect(typeof value, column).toBe("number");
      }
    }
    expect(JSON.parse(String(row?.stats))).toEqual({
      "codes.created": 2,
      "resumes.ok": 1,
      "games.started": 1,
      "joins.succeeded": 1,
      "rooms.peak": 1,
    });
    expect(JSON.parse(String(row?.countries))).toEqual({ IN: 1, FR: 1 });
    expect(JSON.stringify(row)).not.toMatch(/7KQ2M|203\.0\.113/);
  });

  test("countries are added only when a start is counted", async () => {
    const { call } = setUpBudget({ ...VARS, DAILY_REQUEST_ALLOWANCE: "200" });
    await call("/start", { countries: { IN: 1 } });
    await call("/start", { countries: { FR: 1 } }); // refused: one game fits in 200's 85%, not two
    expect((await call("/state", undefined, "GET")).body.countries).toEqual({ IN: 1 });
  });

  test("the peak is the most games running at once, as starts and ends tell", async () => {
    const { call } = setUpBudget();
    await call("/start");
    await call("/start");
    await call("/start");
    await call("/report", { end: true });
    await call("/report", { end: true });
    await call("/start");
    expect((await call("/state", undefined, "GET")).body.stats["rooms.peak"]).toBe(3);
  });

  test("the row survives the object being built again (it is in storage)", async () => {
    const { call, restart } = setUpBudget();
    await call("/start");
    restart();
    expect((await call("/state", undefined, "GET")).body.games).toBe(1);
  });

  test("GET /days answers the rows of a range, with measured requests and the share of the allowance", async () => {
    const { call } = setUpBudget();
    await call("/report", { connections: 1000 });
    vi.setSystemTime(T0 + DAY_MS);
    await call("/report", { connections: 2000 });
    const { body } = await call("/days?from=2026-12-01&to=2026-12-31", undefined, "GET");
    expect(body.days).toHaveLength(2);
    // Without Cloudflare's settings, no measure of its own for any day.
    expect(body.days[0]).toMatchObject({
      day: "2026-12-11",
      measured: 1001,
      cloudflare: null,
      cloudflareAt: null,
      share: 0.01001,
    });
    expect(body.days[1]).toMatchObject({ day: "2026-12-12", measured: 2001, cloudflare: null });
    expect((await call("/days?from=2026-12-12&to=2026-12-12", undefined, "GET")).body.days).toHaveLength(1);
    expect((await call("/days?from=12/01/2026&to=2026-12-12", undefined, "GET")).status).toBe(400);
  });

  test("anything else: 404; not configured: 500; a body that is not JSON adds nothing", async () => {
    const { call } = setUpBudget();
    expect((await call("/state")).status).toBe(404);
    expect((await call("/start", undefined, "GET")).status).toBe(404);
    expect((await call("/other")).status).toBe(404);
    expect((await call("/report", "not json")).body).toEqual({ ok: true });
    expect((await call("/state", undefined, "GET")).body).toMatchObject({ connections: 0, calls: 1 });
    expect((await setUpBudget({}).call("/check")).status).toBe(500);
  });

  test("counts in a report are whole numbers up to a million; anything else adds nothing", async () => {
    const { call } = setUpBudget();
    await call("/report", { connections: 1_000_001, messages: -5 });
    await call("/report", { connections: 2.5, messages: 7 });
    expect((await call("/state", undefined, "GET")).body).toMatchObject({ connections: 0, messages: 7 });
  });
});

describe("the monthly voice budget (protocol §11)", () => {
  const ROOM = "7KQ2M";
  const CALL = "call0001xxxxxxxxxxxxxx";
  const OTHER = "call0002xxxxxxxxxxxxxx";
  const LEASE = 12_000_000; // 10 minutes × 2 listeners × 10,000 bytes a second (80 kbit/s)
  const MIN = 60_000;
  let api: FakeRealtime;

  beforeEach(() => {
    api = new FakeRealtime();
    vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) =>
      api.handle(new Request(input, init)),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const voiceBudget = (change: Partial<Env> = {}) => setUpBudget({ ...VARS, ...VOICE_ENV, ...change });
  const voice = async (b: ReturnType<typeof setUpBudget>) =>
    (await b.call("/state", undefined, "GET")).body.voice;

  test("a call: check, start (the lease), sessions, renew, end; the period keeps what it used", async () => {
    const b = voiceBudget();
    expect((await b.call("/voice/check")).body).toEqual({ ok: true });
    expect((await b.call("/voice/start", { room: ROOM, call: CALL })).body).toEqual({
      ok: true,
      leaseEnd: T0 + LEASE_MS,
    });
    // The second seat's start finds the lease: nothing more is reserved.
    expect((await b.call("/voice/start", { room: ROOM, call: CALL })).body).toEqual({
      ok: true,
      leaseEnd: T0 + LEASE_MS,
    });
    expect(await voice(b)).toEqual({
      period: "2026-12",
      reserved: LEASE,
      ended: 0,
      calls: 1,
      leases: 1,
      limitBytes: 2e9,
      // Without CF_ACCOUNT_ID and CF_ANALYTICS_TOKEN, Cloudflare is never asked.
      measuredBytes: null,
      measuredAt: null,
      measuredNow: 0,
    });
    expect(b.storage.alarm).toBe(T0 + LEASE_MS);
    const tracks = { room: ROOM, call: CALL, seat: 0, session: "s-a", mids: ["0", "r1"] };
    expect((await b.call("/voice/sessions", tracks)).body).toEqual({ ok: true });
    vi.setSystemTime(T0 + 6 * MIN);
    expect((await b.call("/voice/renew", { room: ROOM, call: CALL })).body).toEqual({
      ok: true,
      leaseEnd: T0 + 16 * MIN,
    });
    // The extra 6 minutes are reserved too, and the alarm moves with the lease.
    expect((await voice(b)).reserved).toBe(LEASE + 6 * MIN * 0.001 * 2 * 10_000);
    expect(b.storage.alarm).toBe(T0 + 16 * MIN);
    vi.setSystemTime(T0 + 7 * MIN);
    expect((await b.call("/voice/end", { room: ROOM, call: CALL })).body).toEqual({ ok: true });
    // 7 minutes, 2 listeners, 10,000 bytes a second.
    expect(await voice(b)).toMatchObject({ reserved: 0, ended: 7 * 60 * 2 * 10_000, calls: 1, leases: 0 });
    expect(b.storage.alarm).toBeNull();
    const state = (await b.call("/state", undefined, "GET")).body;
    expect(state.stats).toMatchObject({ "voice.calls": 1, "voice.listenerMinutes": 14 });
    // Every voice request is a request to this object.
    expect(state.calls).toBe(6);
    // Nothing of the call is kept once it ended: no lease, no session id anywhere in storage.
    expect(b.sql.db.prepare("SELECT * FROM voice_lease").all()).toEqual([]);
    const everything = JSON.stringify([
      b.sql.db.prepare("SELECT * FROM voice_period").all(),
      b.sql.db.prepare("SELECT * FROM days").all(),
    ]);
    expect(everything).not.toContain("s-a");
    expect(everything).not.toContain(CALL);
    expect(everything).not.toContain(ROOM);
    // Ending again is harmless.
    expect((await b.call("/voice/end", { room: ROOM, call: CALL })).body).toEqual({ ok: true });
    expect((await voice(b)).ended).toBe(7 * 60 * 2 * 10_000);
  });

  test("the limit: a call that would pass it is refused (month); a call in progress still renews", async () => {
    // The tests' usual 2 GB is 166 leases of 12 MB: set the limit to 3 leases' worth instead.
    const b = voiceBudget({ VOICE_MONTHLY_LIMIT_GB: "0.036" });
    for (const call of ["call0001xxxxxxxxxxxxxx", "call0002xxxxxxxxxxxxxx", "call0003xxxxxxxxxxxxxx"]) {
      expect((await b.call("/voice/start", { room: ROOM, call })).body.ok).toBe(true);
    }
    expect((await b.call("/voice/check")).body).toEqual({ ok: false, reason: "month" });
    expect((await b.call("/voice/start", { room: ROOM, call: "call0004xxxxxxxxxxxxxx" })).body).toEqual({
      ok: false,
      reason: "month",
    });
    // One ends before any time passed: its whole lease comes back, and a new call fits again.
    await b.call("/voice/end", { room: ROOM, call: "call0002xxxxxxxxxxxxxx" });
    expect((await b.call("/voice/check")).body).toEqual({ ok: true });
    expect((await b.call("/voice/start", { room: ROOM, call: "call0004xxxxxxxxxxxxxx" })).body.ok).toBe(true);
    // Past the limit, a call in progress still renews (calls in progress finish); new ones wait.
    vi.setSystemTime(T0 + 6 * MIN);
    expect((await b.call("/voice/renew", { room: ROOM, call: "call0001xxxxxxxxxxxxxx" })).body.ok).toBe(true);
    expect((await voice(b)).reserved).toBeGreaterThan(36_000_000);
    expect((await b.call("/voice/check")).body).toEqual({ ok: false, reason: "month" });
  });

  test("exactly at the limit a call still fits; one byte less and it does not", async () => {
    const b = voiceBudget({ VOICE_MONTHLY_LIMIT_GB: "0.012" });
    expect((await b.call("/voice/check")).body).toEqual({ ok: true });
    const c = voiceBudget({ VOICE_MONTHLY_LIMIT_GB: "0.011" });
    expect((await c.call("/voice/check")).body).toEqual({ ok: false, reason: "month" });
  });

  test("voice off (a setting missing or not valid): check and start say off; a call in progress finishes", async () => {
    const b = voiceBudget();
    await b.call("/voice/start", { room: ROOM, call: CALL });
    const off = setUpBudget({ ...VARS, ...VOICE_ENV, VOICE_MONTHLY_LIMIT_GB: "5GB" });
    expect((await off.call("/voice/check")).body).toEqual({ ok: false, reason: "off" });
    expect((await off.call("/voice/start", { room: ROOM, call: OTHER })).body).toEqual({
      ok: false,
      reason: "off",
    });
    expect((await voice(off)).limitBytes).toBeNull();
    // The same storage once the secrets are gone: the call in progress still renews and ends.
    const gone = new Budget({ storage: b.storage }, { ...VARS } as Env);
    const ask = async (path: string, body: unknown) =>
      (
        await gone.fetch(new Request(`https://budget${path}`, { method: "POST", body: JSON.stringify(body) }))
      ).json();
    vi.setSystemTime(T0 + 6 * MIN);
    expect(await ask("/voice/check", {})).toEqual({ ok: false, reason: "off" });
    expect(await ask("/voice/renew", { room: ROOM, call: CALL })).toEqual({
      ok: true,
      leaseEnd: T0 + 16 * MIN,
    });
    expect(await ask("/voice/end", { room: ROOM, call: CALL })).toEqual({ ok: true });
    expect(b.sql.db.prepare("SELECT * FROM voice_lease").all()).toEqual([]);
  });

  test("renewing past the longest call: max-length; a lease that is gone: expired", async () => {
    const b = voiceBudget({ VOICE_MAX_CALL_MINUTES: "30" });
    await b.call("/voice/start", { room: ROOM, call: CALL });
    for (let m = 5; m < 30; m += 5) {
      vi.setSystemTime(T0 + m * MIN);
      expect((await b.call("/voice/renew", { room: ROOM, call: CALL })).body.ok).toBe(true);
    }
    vi.setSystemTime(T0 + 30 * MIN);
    expect((await b.call("/voice/renew", { room: ROOM, call: CALL })).body).toEqual({
      ok: false,
      reason: "max-length",
    });
    expect((await b.call("/voice/renew", { room: ROOM, call: OTHER })).body).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(
      (await b.call("/voice/sessions", { room: ROOM, call: OTHER, seat: 1, session: "x", mids: ["0"] })).body,
    ).toEqual({ ok: false, reason: "expired" });
  });

  test("the alarm ends a lease nobody renewed and closes its tracks at Cloudflare, once", async () => {
    const b = voiceBudget();
    // Two sessions with tracks at the (fake) SFU, as the room made them.
    const make = async () => {
      const response = await fetch(
        "https://realtime.test/v1/apps/test-app-id-0123456789abcdef0123/sessions/new",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${APP_SECRET}` },
        },
      );
      return ((await response.json()) as { sessionId: string }).sessionId;
    };
    const s0 = await make();
    const s1 = await make();
    api.sessions.get(s0)?.push({ mid: "0", location: "local", trackName: "s0", closed: false });
    api.sessions.get(s1)?.push({ mid: "a1", location: "local", trackName: "s1", closed: false });
    await b.call("/voice/start", { room: ROOM, call: CALL });
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 0, session: s0, mids: ["0"] });
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 1, session: s1, mids: ["a1"] });
    vi.setSystemTime(T0 + LEASE_MS - 1);
    expect(await b.alarm()).toBe(false); // not yet
    vi.setSystemTime(T0 + LEASE_MS);
    api.requests.length = 0;
    expect(await b.alarm()).toBe(true);
    expect(api.lines()).toEqual([`PUT sessions/${s0}/tracks/close`, `PUT sessions/${s1}/tracks/close`]);
    expect(api.requests.map((r) => r.body)).toEqual([
      { tracks: [{ mid: "0" }], force: true },
      { tracks: [{ mid: "a1" }], force: true },
    ]);
    expect(api.openTracks()).toEqual([]);
    expect(await voice(b)).toMatchObject({ reserved: 0, ended: LEASE, leases: 0 });
    expect((await b.call("/state", undefined, "GET")).body.stats).toMatchObject({
      "voice.ended.expired": 1,
      "voice.listenerMinutes": 20,
    });
    // Alarms run at least once: a second run finds nothing and closes nothing.
    expect(await b.alarm(true)).toBe(true);
    expect(api.requests).toHaveLength(2);
    expect(b.storage.alarm).toBeNull();
    expect(b.sql.db.prepare("SELECT * FROM voice_lease").all()).toEqual([]);
  });

  test("a seat back on a new connection finds its part (/voice/seat); the end closes what the room did not (a seat away)", async () => {
    const b = voiceBudget();
    expect((await b.call("/voice/seat", { room: ROOM, seat: 0 })).body).toEqual({
      ok: false,
      reason: "none",
    });
    await b.call("/voice/start", { room: ROOM, call: CALL });
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 0, session: "s-a", mids: ["0", "r1"] });
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 1, session: "s-b", mids: ["a1"] });
    expect((await b.call("/voice/seat", { room: ROOM, seat: 0 })).body).toEqual({
      ok: true,
      call: CALL,
      session: "s-a",
      mids: ["0", "r1"],
      leaseEnd: T0 + LEASE_MS,
    });
    // A replacement records the seat's new session in place of the old one.
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 1, session: "s-c", mids: ["n1"] });
    expect((await b.call("/voice/seat", { room: ROOM, seat: 1 })).body).toMatchObject({
      session: "s-c",
      mids: ["n1"],
    });
    expect((await b.call("/voice/seat", { room: "9ZZZZ", seat: 1 })).body).toEqual({
      ok: false,
      reason: "none",
    });
    for (const bad of [{ room: ROOM }, { room: ROOM, seat: 2 }, { room: "x", seat: 0 }]) {
      expect((await b.call("/voice/seat", bad)).status).toBe(400);
    }
    // A lease past its end is no part to come back to.
    vi.setSystemTime(T0 + LEASE_MS);
    expect((await b.call("/voice/seat", { room: ROOM, seat: 0 })).body).toEqual({
      ok: false,
      reason: "none",
    });
    vi.setSystemTime(T0 + 1);
    // The room closed s-a itself; s-c (the seat away) is closed here, once.
    api.requests.length = 0;
    await b.call("/voice/end", { room: ROOM, call: CALL, closed: ["s-a"] });
    expect(api.lines()).toEqual(["PUT sessions/s-c/tracks/close"]);
    expect(api.requests[0]?.body).toEqual({ tracks: [{ mid: "n1" }], force: true });
    expect((await b.call("/voice/seat", { room: ROOM, seat: 1 })).body).toEqual({
      ok: false,
      reason: "none",
    });
  });

  test("the alarm with the API failing, or the secret gone: the lease ends all the same", async () => {
    const b = voiceBudget();
    await b.call("/voice/start", { room: ROOM, call: CALL });
    await b.call("/voice/sessions", { room: ROOM, call: CALL, seat: 0, session: "s-x", mids: ["0"] });
    vi.setSystemTime(T0 + LEASE_MS);
    api.fail(/tracks\/close/, 500);
    expect(await b.alarm()).toBe(true);
    expect(api.lines()).toEqual(["PUT sessions/s-x/tracks/close"]);
    expect(await voice(b)).toMatchObject({ leases: 0 });
    // Without the secret nothing can be closed (Cloudflare's own 30 s rule ends idle tracks): nothing is fetched.
    await b.call("/voice/start", { room: ROOM, call: OTHER });
    await b.call("/voice/sessions", { room: ROOM, call: OTHER, seat: 1, session: "s-y", mids: ["a1"] });
    vi.setSystemTime(T0 + 2 * LEASE_MS);
    api.requests.length = 0;
    await new Budget({ storage: b.storage }, { ...VARS } as Env).alarm();
    expect(api.requests).toEqual([]);
    expect(b.sql.db.prepare("SELECT * FROM voice_lease").all()).toEqual([]);
  });

  test("the alarm with the game settings missing still ends the lease (its numbers then go nowhere)", async () => {
    const b = voiceBudget();
    await b.call("/voice/start", { room: ROOM, call: CALL });
    vi.setSystemTime(T0 + LEASE_MS);
    const broken = new Budget({ storage: b.storage }, { ...VOICE_ENV } as Env);
    await broken.alarm();
    expect(b.sql.db.prepare("SELECT * FROM voice_lease").all()).toEqual([]);
  });

  describe("no lost updates: requests that come in while another waits on Cloudflare", () => {
    const rooms = Array.from({ length: 8 }, (_, i) => `R${"ABCDEFGH"[i]}${"23456789"[i]}KQ`);
    const callOf = (i: number) => `call${String(i).padStart(4, "0")}xxxxxxxxxxxxxx`;
    /** The period's reserved bytes are exactly the open leases' (nothing left over, nothing twice). */
    const exact = (b: ReturnType<typeof setUpBudget>) => {
      const open = b.sql.db.prepare("SELECT COALESCE(SUM(reserved), 0) AS n FROM voice_lease").get() as {
        n: number;
      };
      const period = b.sql.db.prepare("SELECT * FROM voice_period").get() as { reserved: number };
      expect(period.reserved).toBe(open.n);
    };

    test("ends whose seats' tracks close slowly, with starts, reports, renewals and ends again meanwhile: an exact day and ledger", async () => {
      const b = voiceBudget();
      for (const [i, room] of rooms.entries()) {
        await b.call("/voice/start", { room, call: callOf(i) });
        await b.call("/voice/sessions", {
          room,
          call: callOf(i),
          seat: 1,
          session: `away-${i}`,
          mids: ["a1"],
        });
      }
      vi.setSystemTime(T0 + 3 * MIN);
      // Half the calls end with a seat away: the Budget closes its tracks, and Cloudflare is slow.
      const releases = rooms.slice(0, 4).map(() => api.hold(/tracks\/close/));
      const ends = rooms
        .slice(0, 4)
        .map((room, i) => b.call("/voice/end", { room, call: callOf(i), closed: [] }));
      await vi.waitFor(() => expect(api.holding).toBe(4));
      // Meanwhile: games start and report, the other calls renew, and the same calls end again.
      const meanwhile = await Promise.all([
        ...rooms.map(() => b.call("/start", { connections: 2, messages: 10 })),
        ...rooms.map(() => b.call("/report", { connections: 1, messages: 5, end: true })),
        ...rooms.slice(4).map((room, i) => b.call("/voice/renew", { room, call: callOf(i + 4) })),
        ...rooms.slice(0, 4).map((room, i) => b.call("/voice/end", { room, call: callOf(i), closed: [] })),
      ]);
      expect(meanwhile.every((r) => r.status === 200 && r.body.ok)).toBe(true);
      for (const release of releases) release();
      await Promise.all(ends);
      const state = (await b.call("/state", undefined, "GET")).body;
      // Every request counted once: 8 voice starts and 8 sessions, 4 + 4 ends, 8 starts, 8 reports, 4 renewals.
      expect(state).toMatchObject({
        games: 8,
        ended: 8,
        connections: 24,
        messages: 120,
        calls: 16 + 8 + 8 + 8 + 4,
      });
      // Four calls ended once each (3 minutes × 2 listeners × 10,000 bytes a second), four still on.
      const used = 3 * 60 * 2 * 10_000;
      expect(await voice(b)).toMatchObject({ ended: 4 * used, calls: 8, leases: 4 });
      exact(b);
      expect(state.stats).toMatchObject({
        "games.started": 8,
        "voice.calls": 8,
        "voice.listenerMinutes": 4 * 6,
      });
      // Each away seat's tracks closed once (the second end found the lease ended).
      expect(api.count(/tracks\/close/)).toBe(4);
    });

    test("the alarm and a renewal at the same time: a lease the alarm ended stays ended, never half-renewed", async () => {
      const b = voiceBudget();
      await b.call("/voice/start", { room: rooms[0], call: callOf(0) });
      await b.call("/voice/sessions", {
        room: rooms[0],
        call: callOf(0),
        seat: 0,
        session: "s-0",
        mids: ["0"],
      });
      vi.setSystemTime(T0 + LEASE_MS);
      const release = api.hold(/tracks\/close/);
      const running = b.alarm();
      await vi.waitFor(() => expect(api.holding).toBe(1));
      // The room's renewal arrives while the alarm waits on Cloudflare: the lease has ended.
      expect((await b.call("/voice/renew", { room: rooms[0], call: callOf(0) })).body).toEqual({
        ok: false,
        reason: "expired",
      });
      release();
      expect(await running).toBe(true);
      expect(await voice(b)).toMatchObject({ reserved: 0, ended: LEASE, leases: 0 });
      exact(b);
    });

    test("the alarm and a room's end at the same time: the lease ends once", async () => {
      const b = voiceBudget();
      await b.call("/voice/start", { room: rooms[0], call: callOf(0) });
      await b.call("/voice/sessions", {
        room: rooms[0],
        call: callOf(0),
        seat: 0,
        session: "s-0",
        mids: ["0"],
      });
      vi.setSystemTime(T0 + LEASE_MS);
      const release = api.hold(/tracks\/close/);
      const running = b.alarm();
      await vi.waitFor(() => expect(api.holding).toBe(1));
      expect((await b.call("/voice/end", { room: rooms[0], call: callOf(0), closed: ["s-0"] })).body).toEqual(
        {
          ok: true,
        },
      );
      release();
      await running;
      expect(await voice(b)).toMatchObject({ reserved: 0, ended: LEASE, leases: 0 });
      exact(b);
      const stats = (await b.call("/state", undefined, "GET")).body.stats;
      expect(stats).toMatchObject({ "voice.ended.expired": 1, "voice.listenerMinutes": 20 });
    });

    test("tracks Cloudflare fails to close are counted in the day's row by kind", async () => {
      const b = voiceBudget();
      await b.call("/voice/start", { room: rooms[0], call: callOf(0) });
      await b.call("/voice/sessions", {
        room: rooms[0],
        call: callOf(0),
        seat: 0,
        session: "s-0",
        mids: ["0"],
      });
      await b.call("/voice/sessions", {
        room: rooms[0],
        call: callOf(0),
        seat: 1,
        session: "s-1",
        mids: ["a1"],
      });
      api.fail(/tracks\/close/, 500);
      api.failWith(/tracks\/close/, { throw: true });
      await b.call("/voice/end", { room: rooms[0], call: callOf(0), closed: [] });
      const stats = (await b.call("/state", undefined, "GET")).body.stats;
      expect(stats).toMatchObject({ "errors.realtime": 2 });
      expect(await voice(b)).toMatchObject({ leases: 0 });
    });
  });

  test("periods: the calendar month in UTC, or from VOICE_PERIOD_START_DAY", async () => {
    const b = voiceBudget({ VOICE_MONTHLY_LIMIT_GB: "0.012" }); // one lease a period
    vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 59, 59, 999));
    expect((await b.call("/voice/start", { room: ROOM, call: CALL })).body.ok).toBe(true);
    expect((await b.call("/voice/check")).body.ok).toBe(false);
    vi.setSystemTime(Date.UTC(2027, 0, 1));
    expect((await b.call("/voice/check")).body.ok).toBe(true);
    expect(await voice(b)).toMatchObject({ period: "2027-01", reserved: 0, calls: 0 });
    // A call that started in December ends in January: its bytes go to December.
    await b.call("/voice/end", { room: ROOM, call: CALL });
    expect(await voice(b)).toMatchObject({ period: "2027-01", ended: 0 });
    const dec = b.sql.db.prepare("SELECT * FROM voice_period WHERE period = '2026-12'").get() as Record<
      string,
      number
    >;
    expect(dec).toMatchObject({ reserved: 0, ended: 2 * 10_000 * 0 + Math.round(0.001 * 2 * 10_000) });

    const s = voiceBudget({ VOICE_MONTHLY_LIMIT_GB: "0.012", VOICE_PERIOD_START_DAY: "15" });
    vi.setSystemTime(Date.UTC(2027, 0, 14, 23, 59));
    expect((await s.call("/voice/start", { room: ROOM, call: CALL })).body.ok).toBe(true);
    expect(await voice(s)).toMatchObject({ period: "2026-12" });
    vi.setSystemTime(Date.UTC(2027, 0, 15));
    expect((await s.call("/voice/check")).body.ok).toBe(true);
    expect(await voice(s)).toMatchObject({ period: "2027-01", reserved: 0 });
  });

  test("bodies that are not valid: 400, and nothing stored", async () => {
    const b = voiceBudget();
    for (const body of [
      {},
      { room: "lower", call: CALL },
      { room: ROOM, call: "short" },
      { room: ROOM, call: 5 },
      "not json",
    ]) {
      expect((await b.call("/voice/start", body)).status).toBe(400);
    }
    await b.call("/voice/start", { room: ROOM, call: CALL });
    for (const extra of [
      { seat: 2, session: "s", mids: ["0"] },
      { seat: 0, session: "a b", mids: ["0"] },
      { seat: 0, session: "s", mids: [] },
      { seat: 0, session: "s", mids: ["0", "1", "2", "3", "4"] },
      { seat: 0, session: "s", mids: ["bad mid"] },
      { seat: 0, session: "s", mids: "0" },
    ]) {
      expect((await b.call("/voice/sessions", { room: ROOM, call: CALL, ...extra })).status).toBe(400);
    }
    expect((await b.call("/voice/other", {})).status).toBe(404);
    expect((await b.call("/voice/check", undefined, "GET")).status).toBe(404);
    const row = b.sql.db.prepare("SELECT sessions FROM voice_lease").get() as { sessions: string };
    expect(row.sessions).toBe("{}");
  });
});
