/**
 * The Budget object (design §14; src/budget.ts) on real SQLite (node:sqlite),
 * as Durable Objects' SQL storage is. Numbers come from the design: the owner's
 * cap of 5,000 games, the free plan's 100,000 requests a day, 70% of it for new
 * games, 135 requests per game at 1:1.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FakeSql } from "../test/runtime";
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

const T0 = Date.UTC(2026, 11, 11, 12);
const DAY_MS = 86_400_000;
const LIMITS: Limits = { cap: 5000, allowance: 100_000, perGame: 135, messagesPerRequest: 1 };
const VARS = {
  DAILY_GAME_CAP: "5000",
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
    cap: 5000,
    allowance: 100_000,
    stats: {},
    countries: {},
    ...change,
  };
}

function setUpBudget(vars: Partial<Env> = VARS) {
  const sql = new FakeSql();
  const env = vars as Env;
  let budget = new Budget({ storage: { sql } }, env);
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
    budget = new Budget({ storage: { sql } }, env);
  };
  return { sql, call, rows, restart };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the limits (wrangler.toml [vars])", () => {
  test("read as positive numbers", () => {
    expect(readLimits(VARS as Env)).toEqual(LIMITS);
  });

  test.each([
    ["missing", { ...VARS, DAILY_GAME_CAP: undefined }],
    ["empty", { ...VARS, DAILY_REQUEST_ALLOWANCE: " " }],
    ["zero", { ...VARS, GAME_REQUEST_ESTIMATE: "0" }],
    ["negative", { ...VARS, MESSAGES_PER_REQUEST: "-1" }],
    ["not a number", { ...VARS, DAILY_GAME_CAP: "many" }],
  ])("a value %s: not configured", (_, vars) => {
    expect(readLimits(vars as Env)).toBeNull();
  });
});

describe("the decision (design §14)", () => {
  test("a new day lets a game start", () => {
    expect(decide(day(), LIMITS, T0)).toEqual({ ok: true });
  });

  test("the cap: the 5,000th game may start, the 5,001st may not", () => {
    expect(decide(day({ games: 4999, ended: 4999 }), LIMITS, T0).ok).toBe(true);
    expect(decide(day({ games: 5000, ended: 5000 }), LIMITS, T0)).toEqual({
      ok: false,
      reason: "cap",
      opensAt: Date.UTC(2026, 11, 12),
    });
  });

  test("the measured budget stops new games when measured + estimates reach 70% of 100,000", () => {
    expect(STOP_AT * LIMITS.allowance).toBe(70_000);
    // Nothing running: this game's own estimate (135) is added.
    expect(decide(day({ connections: 69_864 }), LIMITS, T0).ok).toBe(true); // 69,999
    expect(decide(day({ connections: 69_865 }), LIMITS, T0)).toMatchObject({ ok: false, reason: "requests" });
    // 6 games still running (10 started, 4 ended): 7 × 135 = 945 more.
    expect(decide(day({ games: 10, ended: 4, connections: 69_054 }), LIMITS, T0).ok).toBe(true); // 69,999
    expect(decide(day({ games: 10, ended: 4, connections: 69_055 }), LIMITS, T0).ok).toBe(false);
  });

  test("measured requests: connections + budget calls + messages ÷ messages-per-request", () => {
    expect(measured(day({ connections: 10, calls: 5, messages: 100 }), LIMITS)).toBe(115);
    expect(
      measured(day({ connections: 10, calls: 5, messages: 100 }), { ...LIMITS, messagesPerRequest: 20 }),
    ).toBe(20);
  });

  test("more games ended than started (games from yesterday): none running, not fewer", () => {
    expect(decide(day({ games: 1, ended: 5, connections: 69_865 }), LIMITS, T0).ok).toBe(false);
    expect(decide(day({ games: 1, ended: 5, connections: 69_864 }), LIMITS, T0).ok).toBe(true);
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
      cap: 5000,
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

  test("at the cap, check and start refuse with the next 00:00 UTC, and the refusal is counted", async () => {
    const { call, sql } = setUpBudget({ ...VARS, DAILY_GAME_CAP: "2" });
    await call("/start");
    await call("/start");
    const refused = { ok: false, reason: "cap", opensAt: Date.UTC(2026, 11, 12) };
    expect((await call("/check")).body).toEqual(refused);
    expect((await call("/start")).body).toEqual(refused);
    const state = (await call("/state", undefined, "GET")).body;
    expect(state.games).toBe(2);
    expect(state.stats["budget.refusedCap"]).toBe(2);
    expect(sql.queries.some((q) => q.startsWith("CREATE TABLE"))).toBe(true);
  });

  test("the real cap of 5,000: the 5,000th start is counted, the 5,001st refused", async () => {
    const { call, sql } = setUpBudget();
    await call("/check"); // makes today's row
    sql.db.prepare("UPDATE days SET games = 4999, ended = 4999").run();
    expect((await call("/start")).body).toEqual({ ok: true });
    expect((await call("/start")).body).toMatchObject({ ok: false, reason: "cap" });
  });

  test("the measured budget refuses new games but never a report", async () => {
    const { call } = setUpBudget();
    await call("/report", { connections: 69_900 }); // + its call: 69,901; + check's call and 135: 70,037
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
    const { call, rows } = setUpBudget({ ...VARS, DAILY_GAME_CAP: "1" });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 23, 59, 59, 999));
    await call("/start");
    expect((await call("/check")).body).toEqual({
      ok: false,
      reason: "cap",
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
    for (const back of [120, 90, 89, 1]) insert.run(utcDay(T0 - back * DAY_MS));
    await call("/check"); // the first call of a new day prunes
    expect(rows().map((r) => r.day)).toEqual([utcDay(T0 - 89 * DAY_MS), utcDay(T0 - DAY_MS), utcDay(T0)]);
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
    const { call } = setUpBudget({ ...VARS, DAILY_GAME_CAP: "1" });
    await call("/start", { countries: { IN: 1 } });
    await call("/start", { countries: { FR: 1 } }); // refused: the cap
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
    expect(body.days[0]).toMatchObject({ day: "2026-12-11", measured: 1001, share: 0.01001 });
    expect(body.days[1]).toMatchObject({ day: "2026-12-12", measured: 2001 });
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
