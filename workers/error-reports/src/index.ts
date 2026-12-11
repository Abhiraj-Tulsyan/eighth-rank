/**
 * The error-report relay (docs/error-reports.md): takes a report from 8th Rank
 * at POST /report, checks it, scrubs it again, limits how many come from one
 * sender and how many new issues a day may open, and files it as a GitHub
 * issue, or counts it in the issue it already has.
 *
 * The sender's address is used only in memory, salted and hashed, as the rate
 * limit's key; it is never stored or forwarded.
 */

import type { Env } from "./env";
import { type Fetch, GitHub, GitHubError, type TokenCache } from "./github";
import { countRepeat, issueBody, issueLabels, issueTitle } from "./issue";
import { MAX_BODY_BYTES, type Report, validate } from "./report";
import { scrub } from "./scrub";

/** New issues a day (UTC) at most; repeats of known errors do not count. */
export const DAILY_NEW_ISSUES = 100;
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

async function handle(request: Request, env: Env, tokens: TokenCache, fetch: Fetch, now: () => number) {
  if (new URL(request.url).pathname !== "/report") return answer(404, { error: "not found" });
  if (request.method !== "POST") return answer(405, { error: "method not allowed" }, { Allow: "POST" });

  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) return tooLarge();
  const bytes = await readAtMost(request, MAX_BODY_BYTES);
  if (!bytes) return tooLarge();
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return answer(400, { error: "not JSON" });
  }
  const checked = validate(data);
  if ("error" in checked) return answer(400, { error: checked.error });

  const config = settings(env);
  if (!config) {
    console.error("the relay is missing a setting or secret (see README.md)");
    return answer(503, { error: "the relay is not set up" });
  }
  const sender = await sha256Hex(`${config.salt}\n${request.headers.get("CF-Connecting-IP") ?? ""}`);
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
