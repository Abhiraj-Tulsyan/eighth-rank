/**
 * Cloudflare's measure of the voice egress (src/usage.ts), and how the Budget
 * object uses it (src/budget.ts, docs/online-relay-protocol.md §11.5): the
 * settings, the question, the answers it can read, and the decision: the
 * larger of the relay's meter and Cloudflare's fresh measure plus what it
 * cannot show yet. On real SQLite (node:sqlite) with a fake GraphQL API.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ACCOUNT_ID,
  ANALYTICS_ENV,
  ANALYTICS_TOKEN,
  FakeGraphql,
  GRAPHQL_TEST_URL,
} from "../test/fake-graphql";
import { FakeRealtime, VOICE_ENV } from "../test/fake-realtime";
import { FakeStorage } from "../test/runtime";
import { Budget } from "./budget";
import type { Env } from "./env";
import {
  GRAPHQL_API,
  readAnalytics,
  readUsage,
  USAGE_EVERY_MS,
  USAGE_QUERY,
  USAGE_TIMEOUT_MS,
  usageVariables,
} from "./usage";
import { LEASE_MS } from "./voice";

const T0 = Date.UTC(2026, 11, 11, 12);
const MIN = 60_000;
/** One lease: 10 minutes × 2 listeners × 10,000 bytes a second (80 kbit/s). */
const LEASE = 12_000_000;
/** The tests' VOICE_MONTHLY_LIMIT_GB (2) in bytes. */
const LIMIT = 2e9;
const VARS = {
  DAILY_GAME_CAP: "5000",
  DAILY_REQUEST_ALLOWANCE: "100000",
  GAME_REQUEST_ESTIMATE: "135",
  MESSAGES_PER_REQUEST: "1",
};

describe("the settings (both Worker secrets, both optional)", () => {
  test("neither: the meter alone (null); both valid: Cloudflare's address, the account, the token", () => {
    expect(readAnalytics({} as Env)).toBeNull();
    expect(readAnalytics({ CF_ACCOUNT_ID: ACCOUNT_ID, CF_ANALYTICS_TOKEN: ANALYTICS_TOKEN } as Env)).toEqual({
      url: GRAPHQL_API,
      account: ACCOUNT_ID,
      token: ANALYTICS_TOKEN,
    });
    expect(GRAPHQL_API).toBe("https://api.cloudflare.com/client/v4/graphql");
  });

  test.each([
    ["only the account", { CF_ACCOUNT_ID: ACCOUNT_ID }],
    ["only the token", { CF_ANALYTICS_TOKEN: ANALYTICS_TOKEN }],
    ["an account id that is not 32 hex characters", { ...ANALYTICS_ENV, CF_ACCOUNT_ID: "0123abc" }],
    ["an upper-case account id", { ...ANALYTICS_ENV, CF_ACCOUNT_ID: ACCOUNT_ID.toUpperCase() }],
    ["a token with a space", { ...ANALYTICS_ENV, CF_ANALYTICS_TOKEN: "a token with spaces in it, really" }],
    ["a short token", { ...ANALYTICS_ENV, CF_ANALYTICS_TOKEN: "short" }],
    ["an address that is not https", { ...ANALYTICS_ENV, CF_GRAPHQL_URL: "http://example.com/graphql" }],
  ])("%s: not valid (the meter alone decides)", (_, env) => {
    expect(readAnalytics(env as Env)).toBe("invalid");
  });
});

describe("the question and the answers", () => {
  test("the variables: the 1st of the month at 00:00 UTC, 30 days back, now (whole seconds, UTC)", () => {
    expect(usageVariables(ACCOUNT_ID, Date.UTC(2026, 11, 11, 12, 0, 0, 500))).toEqual({
      account: ACCOUNT_ID,
      month: "2026-12-01T00:00:00Z",
      days30: "2026-11-11T12:00:00Z",
      end: "2026-12-11T12:00:00Z",
    });
    // At 00:00 on the 1st the month's window is empty; the 30 days reach back into December.
    expect(usageVariables(ACCOUNT_ID, Date.UTC(2027, 0, 1))).toMatchObject({
      month: "2027-01-01T00:00:00Z",
      days30: "2026-12-02T00:00:00Z",
    });
  });

  test("the query asks totals only: SFU and TURN egress, for both windows, nothing per call", () => {
    expect(USAGE_QUERY).toContain("callsUsageAdaptiveGroups");
    expect(USAGE_QUERY).toContain("callsTurnUsageAdaptiveGroups");
    expect(USAGE_QUERY.match(/sum \{ egressBytes \}/g)).toHaveLength(4);
    expect(USAGE_QUERY).not.toMatch(/dimensions|sessionId|trackName/);
  });

  const answer = (account: Record<string, unknown>) => ({
    data: { viewer: { accounts: [account] } },
    errors: null,
  });
  const group = (bytes: unknown) => [{ sum: { egressBytes: bytes } }];

  test("SFU + TURN per window; empty lists and null sums are 0", () => {
    expect(
      readUsage(
        answer({ sfuMonth: group(900), turnMonth: group(100), sfu30: group(1800), turn30: group(200) }),
      ),
    ).toEqual({ month: 1000, days30: 2000 });
    expect(readUsage(answer({ sfuMonth: [], turnMonth: [], sfu30: [], turn30: [] }))).toEqual({
      month: 0,
      days30: 0,
    });
    expect(
      readUsage(answer({ sfuMonth: [{ sum: null }], turnMonth: group(null), sfu30: [{}], turn30: group(5) })),
    ).toEqual({ month: 0, days30: 5 });
  });

  test.each([
    ["GraphQL errors", { data: null, errors: [{ message: "no" }] }],
    [
      "errors next to data",
      { ...answer({ sfuMonth: [], turnMonth: [], sfu30: [], turn30: [] }), errors: [{}] },
    ],
    ["no accounts", { data: { viewer: { accounts: [] } } }],
    ["two accounts", { data: { viewer: { accounts: [{}, {}] } } }],
    ["a window missing", answer({ sfuMonth: [], turnMonth: [], sfu30: [] })],
    ["a negative total", answer({ sfuMonth: group(-1), turnMonth: [], sfu30: [], turn30: [] })],
    ["a total that is text", answer({ sfuMonth: group("12"), turnMonth: [], sfu30: [], turn30: [] })],
    ["not an object", "<html>"],
    ["null", null],
  ])("%s: not read (the meter alone decides)", (_, value) => {
    expect(readUsage(value)).toBeNull();
  });
});

describe("the Budget with Cloudflare's measure (every 5 minutes, at its alarm)", () => {
  let api: FakeRealtime;
  let graphql: FakeGraphql;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    api = new FakeRealtime();
    graphql = new FakeGraphql();
    vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url === GRAPHQL_TEST_URL ? graphql.handle(request) : api.handle(request);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setUpBudget(change: Partial<Env> = {}) {
    const storage = new FakeStorage();
    const env = { ...VARS, ...VOICE_ENV, ...ANALYTICS_ENV, ...change } as Env;
    const budget = new Budget({ storage }, env);
    const call = async (path: string, body?: unknown, method = "POST") => {
      const response = await budget.fetch(
        new Request(`https://budget${path}`, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      return (await response.json()) as Record<string, unknown> & { stats?: Record<string, number> };
    };
    const state = () => call("/state", undefined, "GET");
    const voice = async () => (await state()).voice as Record<string, number | null>;
    /** Runs the alarm if it is due (as the runtime would at its time). */
    const alarm = async () => {
      if (storage.alarm === null || storage.alarm > Date.now()) return false;
      storage.alarm = null;
      await budget.alarm();
      return true;
    };
    return { storage, call, state, voice, alarm, sql: storage.sql };
  }

  const ROOM = "7KQ2M";
  const call = (n: number) => `call${String(n).padStart(4, "0")}xxxxxxxxxxxxxx`;

  test("a voice check sets the alarm; the alarm asks once, then every 5 minutes; the larger window counts", async () => {
    const b = setUpBudget();
    expect(b.storage.alarm).toBeNull();
    expect(await b.call("/voice/check")).toEqual({ ok: true });
    expect(b.storage.alarm).not.toBeNull();
    graphql.month = 1_000_000;
    graphql.days30 = 3_000_000;
    expect(await b.alarm()).toBe(true);
    expect(graphql.questions).toHaveLength(1);
    expect(graphql.questions[0]).toEqual({
      auth: `Bearer ${ANALYTICS_TOKEN}`,
      query: USAGE_QUERY,
      variables: usageVariables(ACCOUNT_ID, T0),
    });
    expect(await b.voice()).toMatchObject({
      measuredBytes: 3_000_000,
      measuredAt: T0,
      measuredNow: 3_000_000,
    });
    expect(b.storage.alarm).toBe(T0 + USAGE_EVERY_MS);
    // Not before its time.
    vi.setSystemTime(T0 + USAGE_EVERY_MS - 1);
    expect(await b.alarm()).toBe(false);
    vi.setSystemTime(T0 + USAGE_EVERY_MS);
    graphql.month = 4_000_000;
    expect(await b.alarm()).toBe(true);
    expect(graphql.questions).toHaveLength(2);
    expect(await b.voice()).toMatchObject({ measuredBytes: 4_000_000 });
    expect((await b.state()).stats).toMatchObject({ "voice.usage.measured": 2 });
    // A lease's end earlier than the next question moves the alarm to it.
    await b.call("/voice/start", { room: ROOM, call: call(1) });
    expect(b.storage.alarm).toBe(T0 + 2 * USAGE_EVERY_MS);
    vi.setSystemTime(T0 + 2 * USAGE_EVERY_MS + 1);
    await b.call("/voice/renew", { room: ROOM, call: call(1) });
    expect(b.storage.alarm).toBe(T0 + 2 * USAGE_EVERY_MS); // the question is due first
  });

  test("measured above the meter decides: a call the meter would let in is refused (month)", async () => {
    const b = setUpBudget();
    await b.call("/voice/check");
    graphql.month = LIMIT - LEASE + 1; // one more lease would pass the limit
    await b.alarm();
    expect(await b.voice()).toMatchObject({ reserved: 0, ended: 0, measuredNow: LIMIT - LEASE + 1 });
    expect(await b.call("/voice/check")).toEqual({ ok: false, reason: "month" });
    expect(await b.call("/voice/start", { room: ROOM, call: call(1) })).toEqual({
      ok: false,
      reason: "month",
    });
    expect((await b.state()).stats).toMatchObject({ "voice.usage.higher": 2 });
    // Exactly at the edge a call still fits.
    graphql.month = LIMIT - LEASE;
    vi.setSystemTime(T0 + USAGE_EVERY_MS);
    await b.alarm();
    expect(await b.call("/voice/check")).toEqual({ ok: true });
  });

  test("measured below the meter: the meter decides", async () => {
    const b = setUpBudget();
    b.sql.exec(
      "INSERT INTO voice_period (period, reserved, ended, calls) VALUES ('2026-12', 0, ?, 9)",
      LIMIT - LEASE + 1,
    );
    await b.call("/voice/check");
    graphql.month = 1_000; // Cloudflare saw far less than the relay counted
    await b.alarm();
    expect(await b.call("/voice/check")).toEqual({ ok: false, reason: "month" });
    expect((await b.state()).stats).not.toHaveProperty("voice.usage.higher");
  });

  test("what Cloudflare cannot show yet is added: the open leases and the calls that ended from 15 minutes before its measure", async () => {
    const b = setUpBudget();
    // A call that ended 20 minutes before the measure (Cloudflare has it), one 10 minutes before (it may not).
    await b.call("/voice/start", { room: ROOM, call: call(1) });
    vi.setSystemTime(T0 + 5 * MIN);
    await b.call("/voice/end", { room: ROOM, call: call(1), closed: [] }); // 5 min: 6 MB
    await b.call("/voice/start", { room: ROOM, call: call(2) });
    vi.setSystemTime(T0 + 15 * MIN);
    await b.call("/voice/end", { room: ROOM, call: call(2), closed: [] }); // 10 min: 12 MB
    // A call still on at the measure (started at +20: its lease reserved 12 MB, to +30).
    vi.setSystemTime(T0 + 20 * MIN);
    await b.call("/voice/start", { room: ROOM, call: call(3) });
    vi.setSystemTime(T0 + 25 * MIN);
    graphql.month = 100_000_000;
    // The alarm (due: the first question) measures at T0 + 25 min.
    b.storage.alarm = Date.now();
    await b.alarm();
    // 100 MB + the call ended at +15 (within 15 minutes before the measure) + the open lease; not the one at +5.
    expect(await b.voice()).toMatchObject({
      measuredBytes: 100_000_000,
      measuredNow: 100_000_000 + 12_000_000 + LEASE,
    });
    // The relay's meter is below that: 6 + 12 ended, 12 reserved.
    expect(await b.voice()).toMatchObject({ ended: 18_000_000, reserved: LEASE });
  });

  test("a measure older than 15 minutes is not used; a failed question leaves the meter to decide", async () => {
    const b = setUpBudget();
    await b.call("/voice/check");
    graphql.month = LIMIT; // Cloudflare says the month is used up
    await b.alarm();
    expect(await b.call("/voice/check")).toEqual({ ok: false, reason: "month" });
    // Then Cloudflare stops answering usefully: once the measure is 15 minutes old, the meter decides.
    graphql.mode = "errors";
    for (let i = 1; i <= 3; i++) {
      vi.setSystemTime(T0 + i * USAGE_EVERY_MS);
      await b.alarm();
    }
    expect(await b.call("/voice/check")).toEqual({ ok: false, reason: "month" }); // 15 minutes: still fresh
    vi.setSystemTime(T0 + 15 * MIN + 1);
    expect(await b.call("/voice/check")).toEqual({ ok: true });
    expect((await b.state()).stats).toMatchObject({ "voice.usage.measured": 1, "errors.analytics": 3 });
  });

  test.each([
    ["an empty month (no calls)", "empty" as const, { "voice.usage.measured": 1 }, 0],
    ["sums of null", "null" as const, { "voice.usage.measured": 1 }, 0],
    ["GraphQL errors", "errors" as const, { "errors.analytics": 1 }, null],
    ["an HTTP error", "http" as const, { "errors.analytics": 1 }, null],
    ["an answer of another shape", "shape" as const, { "errors.analytics": 1 }, null],
  ])("%s", async (_, mode, stats, measured) => {
    const b = setUpBudget();
    await b.call("/voice/check");
    graphql.mode = mode;
    await b.alarm();
    expect((await b.state()).stats).toMatchObject(stats);
    expect(await b.voice()).toMatchObject({ measuredBytes: measured });
    expect(await b.call("/voice/check")).toEqual({ ok: true });
  });

  test("no answer in 10 s: given up, counted; the meter decides", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
    const b = setUpBudget();
    await b.call("/voice/check");
    graphql.mode = "hang";
    const running = b.alarm();
    await vi.advanceTimersByTimeAsync(USAGE_TIMEOUT_MS);
    expect(await running).toBe(true);
    expect((await b.state()).stats).toMatchObject({ "errors.analyticsTimeout": 1 });
    expect(await b.voice()).toMatchObject({ measuredBytes: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  test("settings not valid: never asked, counted; neither set: never asked, no alarm for it", async () => {
    const bad = setUpBudget({ CF_ACCOUNT_ID: "not-an-account" });
    await bad.call("/voice/check");
    await bad.alarm();
    expect(graphql.questions).toEqual([]);
    expect((await bad.state()).stats).toMatchObject({ "errors.badSetting": 1 });
    const none = setUpBudget({
      CF_ACCOUNT_ID: undefined,
      CF_ANALYTICS_TOKEN: undefined,
      CF_GRAPHQL_URL: undefined,
    });
    await none.call("/voice/check");
    expect(none.storage.alarm).toBeNull();
    expect(graphql.questions).toEqual([]);
  });

  test("the token and the account id are never kept: storage holds times and totals only", async () => {
    const b = setUpBudget();
    await b.call("/voice/check");
    graphql.month = 7_000;
    await b.alarm();
    await b.call("/voice/start", { room: ROOM, call: call(1) });
    await b.call("/voice/end", { room: ROOM, call: call(1), closed: [] });
    const tables = b.sql.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[];
    const everything = JSON.stringify(
      tables.map(({ name }) => b.sql.db.prepare(`SELECT * FROM "${name}"`).all()),
    );
    expect(everything).not.toContain(ANALYTICS_TOKEN);
    expect(everything).not.toContain(ACCOUNT_ID);
    expect(b.sql.db.prepare("SELECT * FROM voice_usage").all()).toEqual([
      { id: 1, polled_at: T0, measured_at: T0, bytes: 7_000 },
    ]);
    expect(b.sql.db.prepare("SELECT * FROM voice_recent").all()).toEqual([{ ended_at: T0, bytes: 0 }]);
    expect(LEASE_MS).toBe(10 * MIN);
  });
});
