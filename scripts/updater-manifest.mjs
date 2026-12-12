#!/usr/bin/env node
/**
 * Writes the update manifest (latest.json) for a folder of update files and
 * their `.sig` files, after checking every signature against the public key
 * the app trusts (plugins.updater.pubkey in tauri.conf.json) and the version
 * each one was signed for.
 *
 *   node scripts/updater-manifest.mjs --dir <folder> --version 0.3.0 \
 *     --base-url https://github.com/<owner>/<repo>/releases/download/v0.3.0 \
 *     [--config src-tauri/tauri.conf.json] [--pubkey <base64>] \
 *     [--changelog CHANGELOG.md] [--require release | <entry>,<entry>] [--out <file>]
 *
 * The notes are the version's CHANGELOG section; `critical` is true when that
 * section has a `### Critical` heading (docs/signing.md, "Critical updates"),
 * `required` when it has a `### Required` heading (docs/signing.md, "Required
 * updates"; a required release is critical too).
 *
 * Fails (exit code 1) if a signature does not match, a file was signed for
 * another version or by another key, or a required entry is missing: a
 * release with such a manifest would leave installed copies unable to update.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  buildManifest,
  CRITICAL_HEADING,
  changelogSection,
  isCritical,
  isRequired,
  missingPlatforms,
  platformsFor,
  RELEASE_PLATFORMS,
  REQUIRED_HEADING,
  verifyUpdate,
} from "./lib/updater-manifest.mjs";

const { values } = parseArgs({
  options: {
    dir: { type: "string" },
    version: { type: "string" },
    "base-url": { type: "string" },
    config: { type: "string", default: "src-tauri/tauri.conf.json" },
    pubkey: { type: "string" },
    changelog: { type: "string" },
    require: { type: "string" },
    out: { type: "string" },
  },
});

function fail(message) {
  console.error(`updater-manifest: ${message}`);
  process.exit(1);
}

const { dir, version } = values;
const baseUrl = values["base-url"];
if (!dir || !version || !baseUrl) fail("--dir, --version and --base-url are required");

const pubkey = values.pubkey ?? JSON.parse(readFileSync(values.config, "utf8")).plugins?.updater?.pubkey;
if (!pubkey) fail(`no updater public key in ${values.config}`);

const names = readdirSync(dir);
const files = [];
for (const name of names) {
  if (name.endsWith(".sig") || platformsFor(name).length === 0) continue;
  if (!names.includes(`${name}.sig`)) {
    console.warn(`  ${name}: no signature, left out`);
    continue;
  }
  const signature = readFileSync(join(dir, `${name}.sig`), "utf8").trim();
  try {
    verifyUpdate(readFileSync(join(dir, name)), signature, pubkey, version);
  } catch (err) {
    fail(`${name}: ${err.message}`);
  }
  console.log(`  ${name}: signature ok (version ${version}) -> ${platformsFor(name).join(", ")}`);
  files.push({ name, signature, url: `${baseUrl.replace(/\/$/, "")}/${encodeURIComponent(name)}` });
}
if (files.length === 0) fail(`no signed update files in ${dir}`);

let notes = null;
if (values.changelog) {
  notes = changelogSection(readFileSync(values.changelog, "utf8"), version);
  if (!notes) console.warn(`  CHANGELOG has no "## [${version}]" section: the update shows no notes`);
}
// A "### Required" heading in the version's section: copies from 0.7.0 cannot be
// used until it is installed (after they have checked its signature).
const required = isRequired(notes);
console.log(
  required
    ? `  required: yes (the CHANGELOG section has "${REQUIRED_HEADING}"): copies from 0.7.0 cannot be used until this update is installed, once they have checked it is genuine; older copies ask at every start (it is critical too)`
    : `  required: no`,
);
// A "### Critical" (or "### Required") heading: shown at every start until installed.
const critical = isCritical(notes);
console.log(
  critical
    ? `  critical: yes (the CHANGELOG section has "${required ? REQUIRED_HEADING : CRITICAL_HEADING}"): installed copies show this update at every start until it is installed`
    : `  critical: no`,
);

const manifest = buildManifest({
  version,
  notes,
  pubDate: new Date().toISOString(),
  files,
  critical,
  required,
});
const requiredPlatforms =
  values.require === "release" ? RELEASE_PLATFORMS : (values.require?.split(",").filter(Boolean) ?? []);
const missing = missingPlatforms(manifest, requiredPlatforms);
if (missing.length > 0) fail(`missing update files for ${missing.join(", ")}`);

const json = `${JSON.stringify(manifest, null, 2)}\n`;
if (values.out) {
  writeFileSync(values.out, json);
  console.log(`wrote ${values.out}: version ${version}, ${Object.keys(manifest.platforms).length} entries`);
} else {
  process.stdout.write(json);
}
