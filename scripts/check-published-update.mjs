#!/usr/bin/env node
/**
 * Checks that installed copies of 8th Rank can update from a PUBLISHED
 * release: fetches latest.json from the address they use (the endpoint in
 * tauri.conf.json, following redirects), checks it names this version and an
 * update file of this release for every platform, then downloads every file
 * and checks its signature against the app's public key and this version.
 * Run after publishing (.github/workflows/published-update-check.yml):
 *
 *   node scripts/check-published-update.mjs --tag v0.3.0 \
 *     [--config src-tauri/tauri.conf.json] [--endpoint <url>] [--pubkey <base64>] \
 *     [--changelog CHANGELOG.md] [--retry-for <seconds, 120 by default>]
 *
 * With --changelog, latest.json's `critical` and `required` must match the
 * version's CHANGELOG section (a `### Critical` heading marks a critical
 * update, a `### Required` heading a required one, which is critical too).
 * `required` must be true or false in any case.
 *
 * Right after publishing, GitHub can take a moment to serve the new file:
 * latest.json is asked again for up to --retry-for seconds. Fails (exit code
 * 1) with the first problem found: installed copies would then not be offered
 * the update, or would refuse it, and say nothing about a missing file.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { checkPublishedUpdate } from "./lib/published-update.mjs";

const { values } = parseArgs({
  options: {
    tag: { type: "string" },
    config: { type: "string", default: "src-tauri/tauri.conf.json" },
    endpoint: { type: "string" },
    pubkey: { type: "string" },
    changelog: { type: "string" },
    "retry-for": { type: "string", default: "120" },
  },
});

function fail(message) {
  console.error(`check-published-update: ${message}`);
  process.exit(1);
}

if (!values.tag?.startsWith("v")) fail("--tag is required, like v0.3.0");
const version = values.tag.slice(1);
const retryFor = Number(values["retry-for"]) * 1000;
if (!Number.isFinite(retryFor) || retryFor < 0) fail("--retry-for is a number of seconds");

let endpoint = values.endpoint;
let pubkey = values.pubkey;
if (!endpoint || !pubkey) {
  const updater = JSON.parse(readFileSync(values.config, "utf8")).plugins?.updater;
  endpoint ??= updater?.endpoints?.[0];
  pubkey ??= updater?.pubkey;
  if (!endpoint) fail(`no updater endpoint in ${values.config}`);
  if (!pubkey) fail(`no updater public key in ${values.config}`);
}

const changelog = values.changelog ? readFileSync(values.changelog, "utf8") : null;

try {
  const result = await checkPublishedUpdate({
    endpoint,
    version,
    pubkey,
    changelog,
    retryFor,
    log: console.log,
  });
  console.log(
    `ok: installed copies can update to ${result.version} (${result.platforms.length} entries, ${result.files.length} files)${result.required ? ", marked required (and critical)" : result.critical ? ", marked critical" : ""}`,
  );
} catch (err) {
  fail(err.message);
}
