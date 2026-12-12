/**
 * The error-report relay (docs/error-reports.md): takes a report from 8th Rank
 * at POST /report, checks it, scrubs it again, limits how many come from one
 * sender and how many new issues a day may open, and files it as a GitHub
 * issue, or counts it in the issue it already has. At POST /issue it takes
 * what a person wrote in "Report an issue" or "Request a feature" and files
 * it, as plain text, as a new issue.
 *
 * The sender's address is used only in memory, salted and hashed, as the rate
 * limit's key; it is never stored or forwarded. For the daily limit on
 * "Report an issue" and "Request a feature", a salted hash of the address and
 * the day (which cannot be turned back into the address) is kept for two days.
 */

import type { Env } from "./env";
import { type Fetch, GitHub, GitHubError, type TokenCache } from "./github";
import { countRepeat, issueBody, issueLabels, issueTitle } from "./issue";
import { MAX_BODY_BYTES, type Report, validate } from "./report";
import { scrub } from "./scrub";
import { userIssueBody, userIssueLabels, userIssueTitle, validateUserReport } from "./userReport";

/** New issues a day (UTC) at most; repeats of known errors do not count. */
export const DAILY_NEW_ISSUES = 100;
/**
 * "Report an issue" and "Request a feature" together: issues a day (UTC) from
 * one sender, and from everyone.
 */
export const USER_REPORTS_PER_SENDER = 3;
export const USER_REPORTS_PER_DAY = 50;
const DAY_KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

/** What the relay keeps for each fingerprint (KV "fp:<fingerprint>"). */
interface Known {
  issue: number;
  state: "open" | "closed";
}

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const tooMany = () => answer(429, { error: "too many reports" });
const tooLarge = () => answer(413, { error: "too large" });

/** Which limit a user report met: per minute, per sender per day, or everyone's per day. */
type Limit = "minute" | "sender" | "day";
const LIMITS: Record<Limit, string> = {
  minute: "too many reports",
  sender: "too many reports from you today",
  day: "too many reports today",
};
const limited = (limit: Limit) => answer(429, { error: LIMITS[limit], limit });

/** The body's bytes, or null past `max` (whatever Content-Length said). */
async function readAtMost(request: Request, max: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function settings(env: Env) {
  const { GITHUB_APP_ID: appId, GITHUB_INSTALLATION_ID: installationId, GITHUB_REPO: repo } = env;
  const { GITHUB_APP_KEY: key, RATE_SALT: salt } = env;
  if (!appId || !installationId || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !key || !salt) return null;
  return { github: { appId, installationId, repo, key }, salt };
}

function readKnown(stored: string | null): Known | null {
  try {
    const known = JSON.parse(stored ?? "null") as Partial<Known> | null;
    return known && Number.isInteger(known.issue) ? (known as Known) : null;
  } catch {
    return null;
  }
}

/** Files `report`: counted in its open issue, or a new issue (linking a closed one). */
async function file(report: Report, env: Env, github: GitHub, repo: string, now: number): Promise<Response> {
  const fpKey = `fp:${report.error.fingerprint}`;
  const known = readKnown(await env.REPORTS.get(fpKey));
  let previous: number | undefined;
  if (known) {
    const issue = await github.getIssue(known.issue);
    if (issue?.state === "open") {
      // An edit, not a comment: nobody is notified of repeats.
      await github.setIssueBody(
        issue.number,
        countRepeat(issue.body ?? "", report.app.version, report.app.os),
      );
      return answer(200, { issue: issue.number, url: issue.html_url, repeat: true });
    }
    if (issue) previous = issue.number;
  }

  const dayKey = `day:${new Date(now).toISOString().slice(0, 10)}`;
  const today = Number(await env.REPORTS.get(dayKey)) || 0;
  if (today >= DAILY_NEW_ISSUES) return tooMany();

  const issue = await github.createIssue(
    issueTitle(report),
    issueBody(report, repo, previous),
    issueLabels(report),
  );
  const entry: Known = { issue: issue.number, state: "open" };
  await env.REPORTS.put(fpKey, JSON.stringify(entry));
  try {
    await env.REPORTS.put(dayKey, String(today + 1), { expirationTtl: DAY_KEY_TTL_SECONDS });
  } catch (error) {
    // The issue is filed; a missed count only loosens today's cap a little.
    console.error("the day's count could not be saved", error);
  }
  return answer(201, { issue: issue.number, url: issue.html_url, repeat: false });
}

/** The request's JSON (at most MAX_BODY_BYTES), or the answer that refuses it. */
async function readJson(request: Request): Promise<{ data: unknown } | { refused: Response }> {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) return { refused: tooLarge() };
  const bytes = await readAtMost(request, MAX_BODY_BYTES);
  if (!bytes) return { refused: tooLarge() };
  try {
    return { data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { refused: answer(400, { error: "not JSON" }) };
  }
}

function notSetUp(): Response {
  console.error("the relay is missing a setting or secret (see README.md)");
  return answer(503, { error: "the relay is not set up" });
}

const senderAddress = (request: Request) => request.headers.get("CF-Connecting-IP") ?? "";

async function handle(request: Request, env: Env, tokens: TokenCache, fetch: Fetch, now: () => number) {
  const path = new URL(request.url).pathname;
  if (path !== "/report" && path !== "/issue") return answer(404, { error: "not found" });
  if (request.method !== "POST") return answer(405, { error: "method not allowed" }, { Allow: "POST" });
  return path === "/issue"
    ? handleUserReport(request, env, tokens, fetch, now)
    : handleReport(request, env, tokens, fetch, now);
}

async function handleReport(request: Request, env: Env, tokens: TokenCache, fetch: Fetch, now: () => number) {
  const read = await readJson(request);
  if ("refused" in read) return read.refused;
  const checked = validate(read.data);
  if ("error" in checked) return answer(400, { error: checked.error });

  const config = settings(env);
  if (!config) return notSetUp();
  const sender = await sha256Hex(`${config.salt}\n${senderAddress(request)}`);
  if (!(await env.RATE_LIMITER.limit({ key: sender })).success) return tooMany();

  const report: Report = {
    ...checked.report,
    error: {
      ...checked.report.error,
      message: scrub(checked.report.error.message),
      stack: scrub(checked.report.error.stack),
    },
  };
  const github = new GitHub(config.github, tokens, fetch, now);
  return file(report, env, github, config.github.repo, now());
}

/** A count kept in KV for two days (a failed write is logged: the issue is filed already). */
async function count(env: Env, key: string, value: number): Promise<void> {
  try {
    await env.REPORTS.put(key, String(value), { expirationTtl: DAY_KEY_TTL_SECONDS });
  } catch (error) {
    console.error("a count could not be saved", error);
  }
}

/**
 * "Report an issue" and "Request a feature": what a person wrote becomes a new
 * issue, labelled `user report` (a feature request also `enhancement`), as
 * plain text. At most USER_REPORTS_PER_SENDER a day from one sender and
 * USER_REPORTS_PER_DAY from everyone (UTC days), both kinds counted together.
 */
async function handleUserReport(
  request: Request,
  env: Env,
  tokens: TokenCache,
  fetch: Fetch,
  now: () => number,
) {
  const read = await readJson(request);
  if ("refused" in read) return read.refused;
  const checked = validateUserReport(read.data);
  if ("error" in checked) return answer(400, { error: checked.error });

  const config = settings(env);
  if (!config) return notSetUp();
  const address = senderAddress(request);
  const sender = await sha256Hex(`${config.salt}\n${address}`);
  if (!(await env.RATE_LIMITER.limit({ key: sender })).success) return limited("minute");

  const day = new Date(now()).toISOString().slice(0, 10);
  // A new hash each day, so one day's key says nothing about another's.
  const senderKey = `user-sender:${day}:${(await sha256Hex(`${config.salt}\n${day}\n${address}`)).slice(0, 32)}`;
  const dayKey = `user-day:${day}`;
  const mine = Number(await env.REPORTS.get(senderKey)) || 0;
  if (mine >= USER_REPORTS_PER_SENDER) return limited("sender");
  const today = Number(await env.REPORTS.get(dayKey)) || 0;
  if (today >= USER_REPORTS_PER_DAY) return limited("day");

  const report = checked.report;
  const github = new GitHub(config.github, tokens, fetch, now);
  const issue = await github.createIssue(
    userIssueTitle(report),
    userIssueBody(report, config.github.repo),
    userIssueLabels(report),
  );
  await count(env, senderKey, mine + 1);
  await count(env, dayKey, today + 1);
  return answer(201, { issue: issue.number, url: issue.html_url });
}

export interface RelayOptions {
  /** How GitHub is reached (tests: a fake GitHub). */
  fetch?: Fetch;
  /** The time in milliseconds (tests: a fake clock). */
  now?: () => number;
}

/** The Worker. Its installation token lives as long as the relay object. */
export function createRelay(options: RelayOptions = {}) {
  const tokens: TokenCache = {};
  const fetchGitHub: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        return await handle(request, env, tokens, fetchGitHub, now);
      } catch (error) {
        // GitHub (or KV) failed: nothing new was filed; the app keeps the report and tries later.
        console.error(error instanceof GitHubError ? error.message : error);
        return answer(503, { error: error instanceof GitHubError ? error.message : "the relay failed" });
      }
    },
  };
}

export default createRelay();
