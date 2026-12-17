/**
 * Cloudflare's own measures (docs/online-relay-protocol.md §11.5 and §6): the
 * Budget's alarm asks Cloudflare's GraphQL Analytics API two questions every 5
 * minutes while a game, teaching session or call runs.
 *
 * - **The voice egress** (the plan: docs/voice-channel-plan.md §5.2): the bytes
 *   Realtime sent (`callsUsageAdaptiveGroups`, the SFU, plus
 *   `callsTurnUsageAdaptiveGroups`, TURN) in two windows, since the 1st of the
 *   month (UTC) and over the last 30 days; the larger is Cloudflare's figure.
 *   The monthly decision is then the larger of the relay's own meter and that
 *   figure plus what it cannot show yet (calls still on, calls that ended in
 *   the last 15 minutes).
 * - **The day's requests**: the account's Durable Object invocations since
 *   00:00 UTC (`durableObjectsInvocationsAdaptiveGroups`) by type, as
 *   Cloudflare bills them: an event of a hibernated WebSocket (type
 *   `hibernation`, a message coming in) counts MESSAGES_PER_REQUEST to a
 *   request, anything else (a connection, a call to the Budget, an alarm) one
 *   each. The whole account's, since the plan's allowance is the account's.
 *   Cloudflare shows an invocation a minute or two late, and a WebSocket's
 *   connection only once it has closed (measured 2026-12-15).
 *
 * Settings, both Worker secrets and both optional: `CF_ACCOUNT_ID` (the
 * account's 32-hex-character id) and `CF_ANALYTICS_TOKEN` (an API token with
 * Account Analytics: Read only). Without them the meter alone decides; with
 * only one, or one not valid, too (counted `errors.badSetting`). The request
 * holds the account id and times only; the answer is totals only; the token
 * never appears in an error, a number or a row. Pure but for `measureUsage`.
 */

import type { Env } from "./env";
import { MINUTE } from "./protocol";

/** Cloudflare's GraphQL Analytics API. */
export const GRAPHQL_API = "https://api.cloudflare.com/client/v4/graphql";
/** How often the alarm asks, two questions each time (Cloudflare allows 300 queries in 5 minutes). */
export const USAGE_EVERY_MS = 5 * MINUTE;
/** A measurement older than this is not used (the meter alone decides). */
export const USAGE_FRESH_MS = 15 * MINUTE;
/** Calls that ended this long before a measurement are added to it (Cloudflare may not show them yet). */
export const USAGE_LAG_MS = 15 * MINUTE;
/** Ended calls kept for that (bytes and time only): long enough for any fresh measurement. */
export const RECENT_KEEP_MS = USAGE_FRESH_MS + USAGE_LAG_MS;
/** The alarm gives up on an answer after this long (nothing waits on it but the alarm). */
export const USAGE_TIMEOUT_MS = 10_000;

/** Where and as whom to ask. */
export interface Analytics {
  url: string;
  account: string;
  token: string;
}

const ACCOUNT = /^[0-9a-f]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,256}$/;
const URL_OK =
  /^(https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)(\/[A-Za-z0-9._~/-]*)?$/;

/**
 * The analytics settings: null when neither is set (the meter alone decides),
 * "invalid" when only one is, or one (or the test-only `CF_GRAPHQL_URL`) is
 * not valid.
 */
export function readAnalytics(env: Env): Analytics | null | "invalid" {
  const account = env.CF_ACCOUNT_ID;
  const token = env.CF_ANALYTICS_TOKEN;
  if (account === undefined && token === undefined) return null;
  if (!account || !token || !ACCOUNT.test(account) || !TOKEN.test(token)) return "invalid";
  const url = env.CF_GRAPHQL_URL ?? GRAPHQL_API;
  if (!URL_OK.test(url)) return "invalid";
  return { url, account, token };
}

/** The query: four totals, nothing per call or per person. */
export const USAGE_QUERY = `query RelayVoiceEgress($account: string!, $month: Time!, $days30: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      sfuMonth: callsUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $month, datetimeMinute_lt: $end }) { sum { egressBytes } }
      turnMonth: callsTurnUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $month, datetimeMinute_lt: $end }) { sum { egressBytes } }
      sfu30: callsUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $days30, datetimeMinute_lt: $end }) { sum { egressBytes } }
      turn30: callsTurnUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $days30, datetimeMinute_lt: $end }) { sum { egressBytes } }
    }
  }
}`;

const time = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The query's variables at `now`: the 1st of the month (UTC), 30 days back, and now. */
export function usageVariables(account: string, now: number) {
  const d = new Date(now);
  return {
    account,
    month: time(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)),
    days30: time(now - 30 * 24 * 60 * MINUTE),
    end: time(now),
  };
}

/** One alias's total: an empty list or a null sum is 0; anything else not a count is null. */
function total(value: unknown): number | null {
  if (!Array.isArray(value)) return null;
  const first = value[0] as { sum?: { egressBytes?: unknown } | null } | undefined;
  const bytes = first?.sum?.egressBytes ?? 0;
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

/**
 * The two windows' egress (SFU + TURN, bytes) from GraphQL's answer, or null
 * if it holds errors or is not the answer to `USAGE_QUERY`.
 */
export function readUsage(answer: unknown): { month: number; days30: number } | null {
  const a = answer as { data?: { viewer?: { accounts?: unknown } } | null; errors?: unknown } | null;
  if (!a || (Array.isArray(a.errors) && a.errors.length > 0)) return null;
  const accounts = a.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) return null;
  const account = (accounts[0] ?? {}) as Record<string, unknown>;
  const totals = ["sfuMonth", "turnMonth", "sfu30", "turn30"].map((k) => total(account[k]));
  if (totals.some((t) => t === null)) return null;
  const [sfuMonth = 0, turnMonth = 0, sfu30 = 0, turn30 = 0] = totals as number[];
  return { month: sfuMonth + turnMonth, days30: sfu30 + turn30 };
}

/** The day's requests: one total per type of invocation, nothing per object or per person. */
export const REQUESTS_QUERY = `query RelayRequests($account: string!, $day: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      invocations: durableObjectsInvocationsAdaptiveGroups(limit: 100, filter: { datetimeMinute_geq: $day, datetimeMinute_lt: $end }) { dimensions { type } sum { requests } }
    }
  }
}`;

/** The requests question's variables at `now`: 00:00 UTC of that day, and now. */
export function requestsVariables(account: string, now: number) {
  const d = new Date(now);
  return {
    account,
    day: time(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())),
    end: time(now),
  };
}

/**
 * The day's requests as Cloudflare bills them, from GraphQL's answer to
 * `REQUESTS_QUERY` (a hibernated WebSocket's events at `messagesPerRequest`
 * to one), or null if it holds errors or is not that answer.
 */
export function readRequests(answer: unknown, messagesPerRequest: number): number | null {
  const a = answer as { data?: { viewer?: { accounts?: unknown } } | null; errors?: unknown } | null;
  if (!a || (Array.isArray(a.errors) && a.errors.length > 0)) return null;
  const accounts = a.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) return null;
  const groups = (accounts[0] as { invocations?: unknown } | null)?.invocations;
  if (!Array.isArray(groups)) return null;
  let requests = 0;
  for (const group of groups as ({
    dimensions?: { type?: unknown };
    sum?: { requests?: unknown } | null;
  } | null)[]) {
    const type = group?.dimensions?.type;
    const n = group?.sum?.requests ?? 0;
    if (typeof type !== "string" || typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
    requests += type === "hibernation" ? n / messagesPerRequest : n;
  }
  return requests;
}

/** The question was not answered: `timedOut` after `USAGE_TIMEOUT_MS`, else refused or not understood. */
export class UsageError extends Error {
  constructor(readonly timedOut: boolean) {
    super(timedOut ? "analytics: no answer in time" : "analytics: no usable answer");
  }
}

/** Asks Cloudflare one question: its answer, as JSON. Throws `UsageError`. */
async function ask(a: Analytics, query: string, variables: Record<string, string>): Promise<unknown> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), USAGE_TIMEOUT_MS);
  try {
    const response = await fetch(a.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: abort.signal,
    });
    if (!response.ok) throw new UsageError(false);
    return await response.json();
  } catch (error) {
    throw new UsageError(abort.signal.aborted && !(error instanceof UsageError));
  } finally {
    clearTimeout(timer);
  }
}

/** Asks Cloudflare: the larger window's egress, in bytes. Throws `UsageError`. */
export async function measureUsage(a: Analytics, now: number): Promise<number> {
  const usage = readUsage(await ask(a, USAGE_QUERY, usageVariables(a.account, now)));
  if (!usage) throw new UsageError(false);
  return Math.max(usage.month, usage.days30);
}

/** Asks Cloudflare: the day's requests so far, as it bills them. Throws `UsageError`. */
export async function measureRequests(
  a: Analytics,
  now: number,
  messagesPerRequest: number,
): Promise<number> {
  const requests = readRequests(
    await ask(a, REQUESTS_QUERY, requestsVariables(a.account, now)),
    messagesPerRequest,
  );
  if (requests === null) throw new UsageError(false);
  return requests;
}
