#!/usr/bin/env node
/**
 * Two live, read-only questions to Cloudflare's GraphQL Analytics API, the
 * ones the relay's Budget object asks every 5 minutes while games run
 * (workers/online-relay/src/usage.ts), exactly as the Worker asks them, so the
 * maintainer can check the queries against the real account: the Realtime
 * voice egress, and the day's Durable Object requests as Cloudflare bills them:
 *
 *   pnpm relay:usage-live [--account-file PATH] [--token-file PATH]
 *
 * Maintainer only: it needs the account's id and an API token with Account
 * Analytics: Read, each in a file of the maintainer's own. It prints totals
 * only; it never prints the token (nor the account id), and blanks both out of
 * anything Cloudflare sends back. Nothing is changed anywhere.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";
const SECRETS = join(homedir(), ".secrets", "eighth-rank");

const HELP = `pnpm relay:usage-live [--account-file PATH] [--token-file PATH] [--url URL]

Asks Cloudflare's GraphQL Analytics API, read-only, for the Realtime voice
egress since the 1st of the month (UTC) and over the last 30 days, and for the
day's Durable Object requests (UTC), with the very queries the relay's Budget
object uses (workers/online-relay/src/usage.ts).

Maintainer only: it needs the Cloudflare account's id and an API token with
Account Analytics: Read, each in a file of your own. It prints totals only and
never prints the token or the account id.

  --account-file PATH  default: ${join(SECRETS, "cf-account-id")}
  --token-file PATH    default: ${join(SECRETS, "cf-analytics-token")}
  --url URL            another GraphQL address (default: ${GRAPHQL})
  --help               this text`;

/** One of the Worker's queries (`USAGE_QUERY`, `REQUESTS_QUERY`), read from its source (one copy only). */
export function workerQuery(
  name = "USAGE_QUERY",
  source = readFileSync(join(ROOT, "workers", "online-relay", "src", "usage.ts"), "utf8"),
) {
  const query = new RegExp(`export const ${name} = \`([^\`]+)\`;`).exec(source)?.[1];
  if (!query) throw new Error(`${name} not found in workers/online-relay/src/usage.ts`);
  return query;
}

const time = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The query's variables at `now`, as the Worker's usageVariables makes them. */
export function variables(account, now) {
  const d = new Date(now);
  return {
    account,
    month: time(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)),
    days30: time(now - 30 * 86_400_000),
    end: time(now),
  };
}

/** The requests question's variables at `now`, as the Worker's requestsVariables makes them. */
export function requestsVariables(account, now) {
  const d = new Date(now);
  return {
    account,
    day: time(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())),
    end: time(now),
  };
}

const total = (groups) => (Array.isArray(groups) ? Number(groups[0]?.sum?.egressBytes ?? 0) : Number.NaN);
const gb = (bytes) => `${(bytes / 1e9).toFixed(3)} GB`;

async function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        "account-file": { type: "string" },
        "token-file": { type: "string" },
        url: { type: "string" },
        help: { type: "boolean" },
      },
    }).values;
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${HELP}\n`);
    process.exit(2);
  }
  if (args.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  const read = (path, what) => {
    try {
      const value = readFileSync(path, "utf8").trim();
      if (value) return value;
    } catch {
      // Said below.
    }
    process.stderr.write(`No ${what} at ${path} (see --help).\n`);
    process.exit(2);
  };
  const account = read(args["account-file"] ?? join(SECRETS, "cf-account-id"), "account id");
  const token = read(args["token-file"] ?? join(SECRETS, "cf-analytics-token"), "analytics token");
  const blank = (text) => String(text).split(token).join("[token]").split(account).join("[account]");
  const say = (stream, text) => stream.write(`${blank(text)}\n`);

  const now = Date.now();
  /** One question; its answer, or exit 1 with what went wrong (blanked). */
  const ask = async (query, vars) => {
    let response;
    try {
      response = await fetch(args.url ?? GRAPHQL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables: vars }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      say(process.stderr, `Cloudflare could not be reached (${error.message}).`);
      process.exit(1);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      // Said below.
    }
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (!response.ok || errors.length > 0) {
      say(process.stderr, `Cloudflare answered HTTP ${response.status}.`);
      for (const e of errors.slice(0, 5)) say(process.stderr, `  ${String(e?.message ?? e).slice(0, 300)}`);
      process.exit(1);
    }
    return body;
  };

  const vars = variables(account, now);
  const a = (await ask(workerQuery("USAGE_QUERY"), vars))?.data?.viewer?.accounts?.[0];
  const parts = {
    sfuMonth: total(a?.sfuMonth),
    turnMonth: total(a?.turnMonth),
    sfu30: total(a?.sfu30),
    turn30: total(a?.turn30),
  };
  if (!a || Object.values(parts).some((n) => !Number.isFinite(n))) {
    say(process.stderr, "Cloudflare's answer is not the totals the relay reads.");
    process.exit(1);
  }
  const month = parts.sfuMonth + parts.turnMonth;
  const days30 = parts.sfu30 + parts.turn30;
  say(process.stdout, `Realtime egress, as Cloudflare measures it (asked at ${vars.end}):`);
  say(
    process.stdout,
    `  since ${vars.month}: ${gb(month)} (SFU ${gb(parts.sfuMonth)}, TURN ${gb(parts.turnMonth)})`,
  );
  say(
    process.stdout,
    `  last 30 days:            ${gb(days30)} (SFU ${gb(parts.sfu30)}, TURN ${gb(parts.turn30)})`,
  );
  say(process.stdout, `  the relay takes the larger: ${gb(Math.max(month, days30))}`);

  // The day's Durable Object requests: a hibernated WebSocket's events at MESSAGES_PER_REQUEST to one.
  const perRequest = messagesPerRequest();
  const day = requestsVariables(account, now);
  const groups = (await ask(workerQuery("REQUESTS_QUERY"), day))?.data?.viewer?.accounts?.[0]?.invocations;
  const byType = new Map();
  for (const g of Array.isArray(groups) ? groups : []) {
    const type = g?.dimensions?.type;
    const n = g?.sum?.requests ?? 0;
    if (typeof type !== "string" || typeof n !== "number" || !Number.isFinite(n) || n < 0) {
      say(process.stderr, "Cloudflare's answer about the day's requests is not the totals the relay reads.");
      process.exit(1);
    }
    byType.set(type, (byType.get(type) ?? 0) + n);
  }
  if (!Array.isArray(groups)) {
    say(process.stderr, "Cloudflare's answer about the day's requests is not the totals the relay reads.");
    process.exit(1);
  }
  let billed = 0;
  for (const [type, n] of byType) billed += type === "hibernation" ? n / perRequest : n;
  const shown = [...byType.keys()].sort().map((type) => `${type} ${byType.get(type)}`);
  say(
    process.stdout,
    `Durable Object requests since ${day.day}, as Cloudflare bills them (asked at ${day.end}):`,
  );
  say(
    process.stdout,
    `  ${Math.round(billed)} (by type: ${shown.length > 0 ? shown.join(", ") : "none"}; hibernation at ${perRequest} to one)`,
  );
}

/** MESSAGES_PER_REQUEST from the relay's wrangler.toml (one copy). */
function messagesPerRequest(
  toml = readFileSync(join(ROOT, "workers", "online-relay", "wrangler.toml"), "utf8"),
) {
  const n = Number(/^MESSAGES_PER_REQUEST = "(\d+)"$/m.exec(toml)?.[1]);
  if (!Number.isFinite(n) || n <= 0) throw new Error("MESSAGES_PER_REQUEST not found in wrangler.toml");
  return n;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
