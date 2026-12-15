#!/usr/bin/env node
/**
 * The online relay's daily health numbers (docs/online-relay-stats.md), as a
 * short table: `pnpm relay:stats [--from YYYY-MM-DD] [--to YYYY-MM-DD]`.
 *
 * For the relay's maintainer only: GET /v1/stats needs the relay's stats key
 * (the Worker secret STATS_TOKEN), which only the maintainer holds, in a file
 * of their own. Without it the relay refuses: it answers 404, as for an
 * address that does not exist. This script contains no key and never prints
 * the one it reads (anything the relay sends back is printed with the key
 * blanked out, in case it ever came back).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const RELAY = "https://relay.8thrank.app";
const DEFAULT_KEY_FILE = join(homedir(), ".secrets", "eighth-rank", "online-relay-stats-token");
const DAY_MS = 86_400_000;
/** The longest range the relay answers (src/index.ts STATS_MAX_DAYS). */
const MAX_DAYS = 90;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const HELP = `pnpm relay:stats [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--key-file PATH] [--relay URL]

The online relay's daily health numbers (docs/online-relay-stats.md): games,
connections, messages, calls to the Budget object, the day's requests as the
relay counted them and as Cloudflare did (its last measure of the day; "-" when
none), closes by code and errors by kind, one line per UTC day. Default: the
last 7 days, today included.

Maintainer only. It needs the relay's stats key (the Worker secret STATS_TOKEN),
which only the relay's maintainer holds. Without the key the relay refuses: it
answers "not found" (404), the same as for an address that does not exist.
This script contains no key and never prints the one it reads.

  --key-file PATH  the file with the stats key (default: ${DEFAULT_KEY_FILE})
  --relay URL      another relay (default: ${RELAY})
  --from, --to     the first and last day (UTC), at most ${MAX_DAYS} days
  --help           this text`;

/** What the script prints, with the key blanked out wherever it might appear. */
function say(stream, text, key) {
  stream.write(`${key ? text.split(key).join("[stats key]") : text}\n`);
}

function fail(message, code, key) {
  say(process.stderr, message, key);
  process.exit(code);
}

const utc = (ms) => new Date(ms).toISOString().slice(0, 10);

function parse() {
  try {
    return parseArgs({
      options: {
        from: { type: "string" },
        to: { type: "string" },
        "key-file": { type: "string" },
        relay: { type: "string" },
        help: { type: "boolean" },
      },
    }).values;
  } catch (error) {
    return fail(`${error.message}\n\n${HELP}`, 2);
  }
}

/** "1000×20 1006×3" from the counters under `prefix` (zeros left out), or "-". */
function counts(stats, prefix) {
  const parts = Object.entries(stats ?? {})
    .filter(([name, n]) => name.startsWith(prefix) && n > 0)
    .map(([name, n]) => `${name.slice(prefix.length)}×${n}`)
    .sort();
  return parts.length > 0 ? parts.join(" ") : "-";
}

/**
 * The closes by code, "1000×20 4429×3 (create×1 resume×2)": a code counted by
 * endpoint too (closes.4429.resume) shows its split after its total.
 */
function closes(stats) {
  const all = Object.entries(stats ?? {}).filter(([name, n]) => name.startsWith("closes.") && n > 0);
  const codes = new Map();
  for (const [name, n] of all) {
    const [code, part] = name.slice("closes.".length).split(".", 2);
    const entry = codes.get(code) ?? { total: 0, parts: [] };
    if (part === undefined) entry.total = n;
    else entry.parts.push(`${part}×${n}`);
    codes.set(code, entry);
  }
  const shown = [...codes.keys()].sort().map((code) => {
    const { total, parts } = codes.get(code);
    return parts.length > 0 ? `${code}×${total} (${parts.sort().join(" ")})` : `${code}×${total}`;
  });
  return shown.length > 0 ? shown.join(" ") : "-";
}

function table(days) {
  const head = [
    "day",
    "games",
    "ended",
    "connections",
    "messages",
    "calls",
    "measured",
    "cloudflare",
    "share",
  ];
  const rows = days.map((d) => [
    d.day,
    d.games,
    d.ended,
    d.connections,
    d.messages,
    d.calls,
    Math.round(d.measured ?? 0),
    typeof d.cloudflare === "number" ? Math.round(d.cloudflare) : "-",
    `${((d.share ?? 0) * 100).toFixed(1)}%`,
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    cells.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join("  ");
  return [line(head), ...rows.map(line)].join("\n");
}

async function main() {
  const args = parse();
  if (args.help) {
    say(process.stdout, HELP);
    return;
  }
  const today = utc(Date.now());
  const to = args.to ?? today;
  const from = args.from ?? utc(Date.parse(to) - 6 * DAY_MS);
  const span = (Date.parse(to) - Date.parse(from)) / DAY_MS;
  if (!DAY.test(from) || !DAY.test(to) || !(span >= 0 && span < MAX_DAYS)) {
    fail(`--from and --to: YYYY-MM-DD, from <= to, at most ${MAX_DAYS} days.`, 2);
  }
  const keyFile = args["key-file"] ?? DEFAULT_KEY_FILE;
  let key;
  try {
    key = readFileSync(keyFile, "utf8").trim();
  } catch {
    fail(
      `No stats key at ${keyFile}.\nThis is a tool for the relay's maintainer: it needs the relay's stats key (see --help).`,
      2,
    );
  }
  if (!key) fail(`The file ${keyFile} is empty: it should hold the relay's stats key.`, 2);

  const relay = (args.relay ?? RELAY).replace(/\/+$/, "");
  let response;
  try {
    response = await fetch(`${relay}/v1/stats?from=${from}&to=${to}`, {
      headers: { Authorization: `Bearer ${key}`, "User-Agent": "8th-Rank-relay-stats" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    fail(
      `The relay could not be reached (${error.name === "TimeoutError" ? "no answer in 20 s" : error.message}).`,
      1,
      key,
    );
  }
  const text = await response.text();
  if (response.status === 404) {
    fail(
      "The relay refused: the stats key is wrong (it answers 404, as for an address that does not exist).",
      1,
      key,
    );
  }
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: said below.
  }
  if (!response.ok || !Array.isArray(body?.days)) {
    const why = typeof body?.error === "string" ? `: ${body.error.slice(0, 200)}` : "";
    fail(`The relay answered HTTP ${response.status}${why}`, 1, key);
  }
  const days = body.days;
  say(process.stdout, `8th Rank relay ${relay}, ${from} to ${to} (UTC)\n`, key);
  if (days.length === 0) {
    say(process.stdout, "No numbers for these days.", key);
    return;
  }
  say(process.stdout, table(days), key);
  say(process.stdout, "", key);
  for (const d of days) {
    say(process.stdout, `${d.day}  closes ${closes(d.stats)}`, key);
    say(process.stdout, `${" ".repeat(d.day.length)}  errors ${counts(d.stats, "errors.")}`, key);
  }
}

await main();
