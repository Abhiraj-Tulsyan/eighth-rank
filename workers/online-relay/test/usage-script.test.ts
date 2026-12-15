/**
 * `pnpm relay:usage-live` (scripts/relay-usage-live.mjs): two read-only
 * questions to Cloudflare's GraphQL Analytics API, the Worker's own (one copy
 * of each query), against a local fake: the totals it prints, its answer to
 * errors, and that it never prints the token or the account id. The settings
 * here are made up; the real ones are never read.
 */

import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
// @ts-expect-error: a plain JavaScript module without types
import * as script from "../../../scripts/relay-usage-live.mjs";
import { REQUESTS_QUERY, requestsVariables, USAGE_QUERY, usageVariables } from "../src/usage";
import { ACCOUNT_ID, ANALYTICS_TOKEN } from "./fake-graphql";

/** Tests run from the repository's root (`pnpm relay:test`, `pnpm test`). */
const SCRIPT = join(process.cwd(), "scripts", "relay-usage-live.mjs");

let server: Server;
let url = "";
let dir = "";
let questions: { auth: string | undefined; body: { query: string; variables: Record<string, string> } }[] =
  [];
let answer: (query: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} });

/** The day's invocations by type, as Cloudflare answers REQUESTS_QUERY. */
const invocations = (byType: Record<string, number>) => ({
  data: {
    viewer: {
      accounts: [
        {
          invocations: Object.entries(byType).map(([type, n]) => ({
            dimensions: { type },
            sum: { requests: n },
          })),
        },
      ],
    },
  },
  errors: null,
});

const totals = (sfuMonth: number, turnMonth: number, sfu30: number, turn30: number) => ({
  data: {
    viewer: {
      accounts: [
        {
          sfuMonth: [{ sum: { egressBytes: sfuMonth } }],
          turnMonth: [{ sum: { egressBytes: turnMonth } }],
          sfu30: [{ sum: { egressBytes: sfu30 } }],
          turn30: turn30 ? [{ sum: { egressBytes: turn30 } }] : [],
        },
      ],
    },
  },
  errors: null,
});

beforeEach(async () => {
  questions = [];
  dir = mkdtempSync(join(tmpdir(), "relay-usage-"));
  writeFileSync(join(dir, "account"), `${ACCOUNT_ID}\n`, { mode: 0o600 });
  writeFileSync(join(dir, "token"), `${ANALYTICS_TOKEN}\n`, { mode: 0o600 });
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      questions.push({ auth: req.headers.authorization, body: JSON.parse(text) });
      const { status, body } = answer(JSON.parse(text).query);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const files = ["--account-file", join(dir, "account"), "--token-file", join(dir, "token")];
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, "--url", url, ...files, ...args], (error, out, err) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
  });
}

test("the Worker's own queries and variables (one copy of each query)", () => {
  expect(script.workerQuery()).toBe(USAGE_QUERY);
  expect(script.workerQuery("REQUESTS_QUERY")).toBe(REQUESTS_QUERY);
  const now = Date.UTC(2026, 11, 13, 1, 2, 3, 456);
  expect(script.variables(ACCOUNT_ID, now)).toEqual(usageVariables(ACCOUNT_ID, now));
  expect(script.requestsVariables(ACCOUNT_ID, now)).toEqual(requestsVariables(ACCOUNT_ID, now));
});

test("the totals: each window SFU + TURN, and the larger; the day's requests as billed; neither the token nor the account id printed", async () => {
  answer = (query) =>
    query === REQUESTS_QUERY
      ? // 14 Dec 2026 as Cloudflare counted it.
        { status: 200, body: invocations({ http: 57, hibernation: 327, alarm: 288 }) }
      : { status: 200, body: totals(900_000_000, 100_000_000, 1_800_000_000, 0) };
  const r = await run([]);
  expect(r.code).toBe(0);
  expect(questions).toHaveLength(2);
  expect(questions[0]?.auth).toBe(`Bearer ${ANALYTICS_TOKEN}`);
  expect(questions[0]?.body.query).toBe(USAGE_QUERY);
  expect(questions[0]?.body.variables.account).toBe(ACCOUNT_ID);
  expect(questions[1]?.body.query).toBe(REQUESTS_QUERY);
  expect(questions[1]?.body.variables.account).toBe(ACCOUNT_ID);
  expect(r.out).toContain("1.000 GB (SFU 0.900 GB, TURN 0.100 GB)");
  expect(r.out).toContain("last 30 days:            1.800 GB (SFU 1.800 GB, TURN 0.000 GB)");
  expect(r.out).toContain("the relay takes the larger: 1.800 GB");
  // 57 + 327 ÷ 20 + 288 = 361.35, at wrangler.toml's 20 messages a request.
  expect(r.out).toContain("361 (by type: alarm 288, hibernation 327, http 57; hibernation at 20 to one)");
  expect(`${r.out}${r.err}`).not.toContain(ANALYTICS_TOKEN);
  expect(`${r.out}${r.err}`).not.toContain(ACCOUNT_ID);
});

test("GraphQL errors (and anything echoed back) are printed with the token and the account id blanked", async () => {
  answer = () => ({
    status: 200,
    body: { data: null, errors: [{ message: `bad token ${ANALYTICS_TOKEN} for account ${ACCOUNT_ID}` }] },
  });
  const r = await run([]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("bad token [token] for account [account]");
  expect(`${r.out}${r.err}`).not.toContain(ANALYTICS_TOKEN);
});

test("an answer that is not the totals, or an HTTP error: exit 1", async () => {
  answer = () => ({ status: 200, body: { data: { viewer: { accounts: [] } } } });
  expect((await run([])).err).toContain("not the totals the relay reads");
  answer = (query) =>
    query === REQUESTS_QUERY
      ? { status: 200, body: invocations({ http: -1 }) }
      : { status: 200, body: totals(1, 0, 1, 0) };
  const bad = await run([]);
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("the day's requests is not the totals the relay reads");
  answer = () => ({ status: 403, body: { errors: [{ message: "forbidden" }] } });
  const r = await run([]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("HTTP 403");
});

test("a missing file: nothing is asked; --help says it is for the maintainer", async () => {
  const r = await new Promise<{ code: number; err: string }>((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, "--url", url, "--account-file", join(dir, "nothing"), "--token-file", join(dir, "token")],
      (error, _out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, err }),
    );
  });
  expect(r.code).toBe(2);
  expect(r.err).toContain("No account id at");
  expect(questions).toEqual([]);
  const help = await run(["--help"]);
  expect(help.out).toContain("Maintainer only");
  expect(help.out).toContain("read-only");
});
