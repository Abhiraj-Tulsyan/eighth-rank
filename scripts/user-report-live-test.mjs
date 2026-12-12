#!/usr/bin/env node
/**
 * The live "Report an issue" test (docs/error-reports.md, "Report an issue"):
 * a test report goes to the real relay's /issue and becomes a real issue in
 * the repository (labels `user report` and `test`); GitHub's own rendering of
 * it is checked (the tricky text shows as text: no picture, link, mention,
 * reference or HTML), and the issue is then closed. Run by hand, never in CI:
 * it files a real issue and uses one of this computer's reports for the day.
 *
 *   GH_TOKEN=<a token that may close issues> pnpm user-report:live
 *   GH_TOKEN=<…> pnpm user-report:live --feature
 *
 * --feature sends it as "Request a feature" does (`kind: "feature"`): the
 *   issue also has the label `enhancement`, its words come under "What would
 *   it help you do?", and it says it came from the Request a feature button.
 * --relay <url> sends to another relay's /issue (the relay built into the app by default).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { relay: { type: "string" }, feature: { type: "boolean" } } });
const feature = values.feature === true;
const source = readFileSync(join(ROOT, "src-tauri", "src", "error_reports.rs"), "utf8");
const builtIn = source.match(/pub const RELAY_URL: &str = "([^"]+)";/)?.[1]?.replace(/\/report$/, "/issue");
const relay = values.relay ?? builtIn;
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

const marker = randomBytes(4).toString("hex");
const report = {
  schema: 1,
  ...(feature ? { kind: "feature" } : {}),
  app: { version, os: "linux", arch: "x86_64" },
  title: `The live ${feature ? "feature-request" : "user-report"} test ${marker} @octocat #1`,
  description: [
    "This is a test from scripts/user-report-live-test.mjs; it closes itself.",
    "![a picture](https://github.githubassets.com/images/icons/emoji/unicode/1f600.png)",
    '<img src="https://github.githubassets.com/images/icons/emoji/unicode/1f600.png"> <b>bold</b> <script>x</script>',
    "[a link](https://example.com) https://example.com www.example.com <https://example.com>",
    "@octocat #1 GH-1 &#64;octocat - [ ] task | a | b |",
    "    indented",
  ].join("\n"),
  test: true,
};

async function github(path, init = {}, accept = "application/vnd.github+json") {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "eighth-rank-live-test",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

console.log(`relay: ${relay}${feature ? " (Request a feature)" : ""}`);
console.log(`== 1. a ${feature ? "feature request" : "report"} becomes an issue`);
const res = await fetch(relay, {
  method: "POST",
  headers: { "Content-Type": "application/json", "User-Agent": `8th-Rank/${version}` },
  body: JSON.stringify(report),
});
const answer = await res.json();
check(res.status === 201, `201 Created (${res.status} ${JSON.stringify(answer)})`);
if (res.status !== 201) process.exit(1);
const number = answer.issue;
check(answer.url === `https://github.com/${repo}/issues/${number}`, `the issue's page (${answer.url})`);

const issue = await github(`/issues/${number}`, {}, "application/vnd.github.full+json");
const labels = issue.labels.map((l) => l.name).sort();
const expected = feature ? ["enhancement", "test", "user report"] : ["test", "user report"];
check(JSON.stringify(labels) === JSON.stringify(expected), `labels ${labels.join(", ")}`);
const button = feature ? "Request a feature" : "Report an issue";
check(issue.body.includes(`Sent from 8th Rank's **${button}** button`), `sent from the ${button} button`);
check(
  feature === issue.body.startsWith("### What would it help you do?"),
  feature ? "the words under What would it help you do?" : "no heading before the words",
);
check(issue.user.type === "Bot", `filed by the app, not a person (${issue.user.login})`);
check(issue.title.includes(marker) && !issue.title.includes("@octocat"), `title "${issue.title}"`);
check(issue.body.includes(`\`${version}\``) && issue.body.includes("`linux`"), "the version and system");
check(!/\b\d{1,3}(\.\d{1,3}){3}\b/.test(issue.body), "no IP address in it");

console.log("== 2. GitHub shows the words as text only");
const html = issue.body_html ?? "";
check(!/<img\b/i.test(html), "no picture");
check(!/<(b|script|details|input)\b/i.test(html), "no HTML of the report's (bold, script, task box)");
check(
  !/<(pre|code)\b/i.test(html.replace(/<table[\s\S]*?<\/table>/i, "")),
  "no code (only in the relay's table)",
);
// GitHub may give the relay's own heading (a feature request's question) an anchor in the page.
const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/gi)]
  .map((m) => m[1])
  .filter((href) => !(feature && href === "#what-would-it-help-you-do"));
check(
  links.every((href) => href.startsWith(`https://github.com/${repo}/blob/main/docs/error-reports.md`)),
  `the only link is the relay's own (${links.join(", ") || "none"})`,
);
check(!/user-mention|issue-link/.test(html), "no mention or issue reference");
check(html.includes("a link") && html.includes("example.com"), "the words are still there, as text");

console.log("== 3. closed by the test");
const closed = await github(`/issues/${number}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ state: "closed", state_reason: "completed" }),
});
check(closed.state === "closed", `issue #${number} closed`);

console.log(failures === 0 ? "live user-report test passed" : `live user-report test FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
