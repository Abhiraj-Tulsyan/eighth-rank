#!/usr/bin/env node
/**
 * Release check: the built program carries no test-only switch. The cargo
 * features `online-test` (online play against a local relay, two windows)
 * and `update-test` add environment variables and commands that a release
 * must not have; their names in the program mean such a build slipped in.
 *
 *   node scripts/check-no-test-hooks.mjs <target folder>
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const FORBIDDEN = [
  "EIGHTH_RANK_ONLINE_RELAY",
  "EIGHTH_RANK_ONLINE_SKIP_GATE",
  "EIGHTH_RANK_WINDOW_LABEL",
  "EIGHTH_RANK_WINDOW_GEOMETRY",
  "online_test_log",
  "online_test_corrupt_board",
];

/** Release programs (`eighth-rank`, `eighth-rank.exe`) under `dir`. */
function programs(dir) {
  let found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "deps" || entry.name === "build" || entry.name === "incremental") continue;
      found = found.concat(programs(path));
    } else if (
      (entry.name === "eighth-rank" || entry.name === "eighth-rank.exe") &&
      path.split(/[\\/]/).includes("release")
    ) {
      found.push(path);
    }
  }
  return found;
}

const root = process.argv[2] ?? join(import.meta.dirname, "..", "src-tauri", "target");
const files = programs(root).filter((f) => statSync(f).size > 0);
if (files.length === 0) {
  console.error(`✖ no release program found under ${root}`);
  process.exit(1);
}
let bad = false;
for (const file of files) {
  const bytes = readFileSync(file);
  for (const name of FORBIDDEN) {
    if (bytes.includes(Buffer.from(name))) {
      console.error(`✖ ${file} contains "${name}": a test-only build feature is on`);
      bad = true;
    }
  }
}
if (bad) process.exit(1);
console.log(`✔ no test-only switches in ${files.length} release program(s)`);
