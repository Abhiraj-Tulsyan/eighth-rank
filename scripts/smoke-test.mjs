#!/usr/bin/env node
// Smoke test for a BUILT app: starts the real binary and checks the whole chain
// works end to end, then checks that a second start changes nothing and that
// a crash leaves no engine running. Linux only (it redirects the data folder
// with XDG_DATA_HOME); needs a display, e.g. `xvfb-run -a`.
//
//   node scripts/smoke-test.mjs [path/to/eighth-rank]   (default: release build)

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = resolve(process.argv[2] ?? join(root, "src-tauri", "target", "release", "eighth-rank"));
const engine = join(dirname(app), "stockfish");
const TIMEOUT_MS = 90_000;
/** The schema a new database reaches: one version per migration file. */
const SCHEMA = readdirSync(join(root, "src-tauri", "migrations")).filter((f) =>
  /^\d{4}_.*\.sql$/.test(f),
).length;

if (process.platform !== "linux") {
  console.log("smoke test: Linux only, skipped");
  process.exit(0);
}
if (!existsSync(app)) fail(`app binary not found: ${app} (build it first)`);
if (!existsSync(engine)) fail(`bundled engine not found next to the app: ${engine}`);

const data = mkdtempSync(join(tmpdir(), "eighth-rank-smoke-"));
let failed = false;

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function engineRunning() {
  const ps = spawnSync("ps", ["-eo", "args"], { encoding: "utf8" });
  return ps.stdout.split("\n").some((line) => line.startsWith(engine));
}

/** Starts the app and resolves once every pattern has appeared in its output. */
function run(patterns) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(app, [], {
      // EIGHTH_RANK_NO_UPDATE_CHECK: never ask GitHub for updates from a test.
      env: {
        ...process.env,
        XDG_DATA_HOME: data,
        WEBKIT_DISABLE_DMABUF_RENDERER: "1",
        EIGHTH_RANK_NO_UPDATE_CHECK: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const pending = new Set(patterns);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out waiting for: ${[...pending].join(" | ")}\n--- app output ---\n${output}`));
    }, TIMEOUT_MS);
    const onData = (chunk) => {
      output += chunk;
      for (const p of [...pending]) if (output.includes(p)) pending.delete(p);
      if (pending.size === 0) {
        clearTimeout(timer);
        resolvePromise({ child, output });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      if (pending.size > 0) {
        clearTimeout(timer);
        reject(new Error(`app exited (code ${code}) before: ${[...pending].join(" | ")}\n${output}`));
      }
    });
  });
}

async function stop(child, signal) {
  child.kill(signal);
  await new Promise((r) => child.once("exit", r));
  await new Promise((r) => setTimeout(r, 2000));
}

try {
  console.log(`smoke test: ${app}`);

  // 1. First start: database created and migrated, engine started, UI handshake done.
  const first = await run([
    `database ready: schema ${SCHEMA} (migrated from Some(0)`,
    "starting engine 1:",
    "engine ready: Stockfish 19",
  ]);
  if (!existsSync(join(data, "org.eighthrank.chess", "eighth-rank.db")))
    throw new Error("eighth-rank.db was not created");
  console.log("✔ first start: database created and migrated, Stockfish 19 handshake completed in the UI");

  // 2. A crash (SIGKILL) must not leave the engine running.
  await stop(first.child, "SIGKILL");
  if (engineRunning()) throw new Error("the engine kept running after the app was killed");
  console.log("✔ force-killed app: the engine exited by itself");

  // 3. Second start: nothing to migrate, no backup, engine ready again.
  const second = await run([
    `database ready: schema ${SCHEMA} (migrated from None, backup None)`,
    "engine ready: Stockfish 19",
  ]);
  console.log("✔ second start: database reopened unchanged");
  await stop(second.child, "SIGTERM");
  if (engineRunning()) throw new Error("the engine kept running after the app quit");
  console.log("✔ normal quit: the engine stopped");
} catch (err) {
  failed = true;
  console.error(`✖ ${err.message}`);
} finally {
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
