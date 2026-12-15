/**
 * `pnpm relay:stats` (scripts/relay-stats.mjs), the maintainer's view of
 * GET /v1/stats, against a local fake relay: the table it prints, its answers
 * to a wrong or missing key, and that it never prints the key, whatever the
 * relay sends back. The key here is made up; the real one is never read.
 */

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

/** Tests run from the repository's root (`pnpm relay:test`, `pnpm test`). */
const SCRIPT = join(process.cwd(), "scripts", "relay-stats.mjs");
const KEY = "made-up-stats-key-0123456789abcdef0123456789abcdef0123456789abcd";

const DAYS = [
  {
    day: "2026-12-12",
    games: 12,
    ended: 11,
    connections: 40,
    messages: 1500,
    calls: 30,
    measured: 1570,
    cloudflare: 1890.4,
    cloudflareAt: Date.UTC(2026, 11, 12, 23, 57),
    share: 0.0157,
    stats: {
      "closes.1000": 20,
      "closes.1006": 3,
      "closes.4500": 1,
      "closes.4429": 5,
      "closes.4429.resume": 3,
      "closes.4429.create": 2,
      "errors.budgetTimeout": 2,
      "errors.exception.message": 1,
      "games.started": 12,
    },
    countries: { IN: 10 },
  },
  {
    day: "2026-12-13",
    games: 0,
    ended: 0,
    connections: 0,
    messages: 0,
    calls: 0,
    measured: 0,
    cloudflare: null,
    cloudflareAt: null,
    share: 0,
    stats: {},
    countries: {},
  },
];

let server: Server;
let base = "";
let dir = "";
let requests: { url: string; auth: string | undefined }[] = [];
/** How the fake relay answers (the real one: 404 without the right key). */
let answer: (auth: string | undefined) => { status: number; body: string } = (auth) =>
  auth === `Bearer ${KEY}`
    ? { status: 200, body: JSON.stringify({ days: DAYS }) }
    : { status: 404, body: JSON.stringify({ error: "not found" }) };

beforeEach(async () => {
  requests = [];
  // The long spelling of the folder: on Windows the temp folder can come in its 8.3 short form
  // (RUNNER~1), while the script prints the long one (runneradmin): the same folder.
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "relay-stats-")));
  server = createServer((req, res) => {
    requests.push({ url: req.url ?? "", auth: req.headers.authorization });
    const { status, body } = answer(req.headers.authorization);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
  answer = (auth) =>
    auth === `Bearer ${KEY}`
      ? { status: 200, body: JSON.stringify({ days: DAYS }) }
      : { status: 404, body: JSON.stringify({ error: "not found" }) };
});

function keyFile(content = `${KEY}\n`): string {
  const path = join(dir, "key");
  writeFileSync(path, content, { mode: 0o600 });
  return path;
}

function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, ...args],
      { env: { ...process.env, HOME: dir, USERPROFILE: dir } },
      (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
  });
}

test("with the key: one line per day, then closes by code and errors by kind; the key is never printed", async () => {
  const r = await run([
    "--relay",
    base,
    "--key-file",
    keyFile(),
    "--from",
    "2026-12-12",
    "--to",
    "2026-12-13",
  ]);
  expect(r.code).toBe(0);
  expect(requests).toEqual([{ url: "/v1/stats?from=2026-12-12&to=2026-12-13", auth: `Bearer ${KEY}` }]);
  const lines = r.out.split("\n");
  expect(lines[0]).toBe(`8th Rank relay ${base}, 2026-12-12 to 2026-12-13 (UTC)`);
  expect(r.out).toMatch(
    /day\s+games\s+ended\s+connections\s+messages\s+calls\s+measured\s+cloudflare\s+share/,
  );
  expect(r.out).toMatch(/2026-12-12\s+12\s+11\s+40\s+1500\s+30\s+1570\s+1890\s+1\.6%/);
  // A day Cloudflare did not measure: a dash.
  expect(r.out).toMatch(/2026-12-13\s+0\s+0\s+0\s+0\s+0\s+0\s+-\s+0\.0%/);
  // A code counted by endpoint too: its total, then the split.
  expect(r.out).toContain("2026-12-12  closes 1000×20 1006×3 4429×5 (create×2 resume×3) 4500×1");
  expect(r.out).toContain("errors budgetTimeout×2 exception.message×1");
  expect(r.out).toContain("2026-12-13  closes -");
  expect(`${r.out}${r.err}`).not.toContain(KEY);
});

test("the default range is the last 7 days, today included", async () => {
  const r = await run(["--relay", base, "--key-file", keyFile()]);
  expect(r.code).toBe(0);
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10);
  expect(requests[0]?.url).toBe(`/v1/stats?from=${from}&to=${to}`);
});

test("a wrong key: the relay's 404 is told as a refusal, exit 1", async () => {
  const r = await run(["--relay", base, "--key-file", keyFile("not-the-key")]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("The relay refused: the stats key is wrong");
  expect(`${r.out}${r.err}`).not.toContain("not-the-key");
});

test("no key file: it says the tool needs the maintainer's stats key, and asks nothing of the relay", async () => {
  const r = await run(["--relay", base, "--key-file", join(dir, "missing")]);
  expect(r.code).toBe(2);
  expect(r.err).toContain(`No stats key at ${join(dir, "missing")}`);
  expect(r.err).toContain("maintainer");
  expect(requests).toEqual([]);
  // The default place is under the home folder (here a scratch folder with no key).
  const d = await run(["--relay", base]);
  expect(d.code).toBe(2);
  expect(d.err).toContain(join(dir, ".secrets", "eighth-rank", "online-relay-stats-token"));
});

test("whatever the relay sends back, the key is blanked out", async () => {
  answer = (auth) => ({ status: 500, body: JSON.stringify({ error: `you sent ${auth}` }) });
  const r = await run(["--relay", base, "--key-file", keyFile()]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("The relay answered HTTP 500: you sent Bearer [stats key]");
  expect(`${r.out}${r.err}`).not.toContain(KEY);
});

test("an answer that is not the days: HTTP status only; a range over 90 days or not a date is refused before asking", async () => {
  answer = () => ({ status: 200, body: "<html>not json</html>" });
  const r = await run(["--relay", base, "--key-file", keyFile()]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("The relay answered HTTP 200");
  requests = [];
  for (const range of [
    ["--from", "2026-01-01", "--to", "2026-12-13"],
    ["--from", "2026-12-13", "--to", "2026-12-12"],
    ["--from", "yesterday"],
  ]) {
    const bad = await run(["--relay", base, "--key-file", keyFile(), ...range]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("at most 90 days");
  }
  expect(requests).toEqual([]);
});

test("--help: maintainer only, needs the relay's stats key; without it the relay answers not found", async () => {
  const r = await run(["--help"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("Maintainer only");
  expect(r.out).toContain("stats key");
  expect(r.out).toContain('answers "not found" (404)');
});

test("the script holds no key: nothing in it looks like one", () => {
  const source = readFileSync(SCRIPT, "utf8");
  expect(source).not.toMatch(/[0-9a-f]{32,}/i);
  expect(source).not.toMatch(/Bearer [A-Za-z0-9]/);
});
