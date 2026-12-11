#!/usr/bin/env node
/**
 * The live error-report test (docs/error-reports.md): a test report goes to
 * the real relay, becomes a real issue in the repository (labelled `test`),
 * a repeat adds to its count instead of opening another, and the issue is
 * then closed. Run by hand, never in CI (it files a real issue):
 *
 *   GH_TOKEN=<a token that may close issues> pnpm error-report:live
 *
 * --relay <url> sends to another relay (the address built into the app by default).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { relay: { type: "string" } } });
const source = readFileSync(join(ROOT, "src-tauri", "src", "error_reports.rs"), "utf8");
const relay = values.relay ?? source.match(/pub const RELAY_URL: &str = "([^"]+)";/)?.[1];
const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const repo = "Abhiraj-Tulsyan/eighth-rank";
const token = process.env.GH_TOKEN;
if (!relay) throw new Error("no relay address (RELAY_URL in src-tauri/src/error_reports.rs)");
if (!token) throw new Error("GH_TOKEN is needed to read and close the test issue");

let failures = 0;
function check(ok, what) {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures += 1;
}

const fingerprint = randomBytes(8).toString("hex");
const report = {
  schema: 1,
  app: { version, os: "linux", osVersion: "live test", arch: "x86_64", installKind: "other" },
  error: {
    kind: "js",
    module: "live-test",
    message: `the live error-report test ${fingerprint}`,
    stack: "at liveTest (scripts/error-report-live-test.mjs:1:1)",
    fingerprint,
  },
  test: true,
};

async function send() {
  const res = await fetch(relay, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": `8th-Rank/${version}` },
    body: JSON.stringify(report),
  });
  return { status: res.status, body: await res.json() };
}

async function github(path, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "eighth-rank-live-test",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

console.log(`relay: ${relay}`);
console.log("== 1. a new error becomes an issue");
const first = await send();
check(first.status === 201, `201 Created (${first.status} ${JSON.stringify(first.body)})`);
const number = first.body.issue;
check(first.body.repeat === false, "not a repeat");
check(
  first.body.url === `https://github.com/${repo}/issues/${number}`,
  `the issue's page (${first.body.url})`,
);

const issue = await github(`/issues/${number}`);
const labels = issue.labels.map((l) => l.name).sort();
check(JSON.stringify(labels) === JSON.stringify(["error report", "test"]), `labels ${labels.join(", ")}`);
check(issue.title.startsWith("js in live-test: the live error-report test"), `title "${issue.title}"`);
check(issue.body.includes(`<!-- fingerprint: ${fingerprint} -->`), "the fingerprint marker");
check(issue.body.includes(version) && issue.body.includes("live test"), "the version and system");
check(!/\b\d{1,3}(\.\d{1,3}){3}\b/.test(issue.body), "no IP address in it");
check(issue.user.type === "Bot", `filed by the app, not a person (${issue.user.login})`);

console.log("== 2. the same error again adds to its count");
const second = await send();
check(second.status === 200 && second.body.repeat === true, `200, a repeat (${JSON.stringify(second.body)})`);
check(second.body.issue === number, `the same issue #${second.body.issue}`);
const again = await github(`/issues/${number}`);
check(/\|\s*2\s*\|/.test(again.body), "its count is 2");
const comments = await github(`/issues/${number}/comments`);
check(comments.length === 0, "no comment (nobody is notified of repeats)");

console.log("== 3. closed by the test");
const closed = await github(`/issues/${number}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ state: "closed", state_reason: "completed" }),
});
check(closed.state === "closed", `issue #${number} closed`);

console.log(failures === 0 ? "live error-report test passed" : `live error-report test FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
