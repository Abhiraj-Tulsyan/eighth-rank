#!/usr/bin/env node
// Smoke test for a BUILT app: starts the real binary and checks the whole chain
// works end to end, then checks that a second start changes nothing, that a
// second copy on the same data does not open beside the first, and that a crash
// or a quit leaves no engine running. Linux, Windows and macOS (what
// differs per system is in scripts/lib/smoke.mjs). Needs a display: on Linux
// e.g. `xvfb-run -a`. Run it with no other copy of this build open: it looks
// for Stockfish by its path.
//
//   node scripts/smoke-test.mjs [path/to/eighth-rank]   (default: release build)

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appBinary,
  appEnvironment,
  bundledEngine,
  isListed,
  processListCommand,
  quitCommand,
} from "./lib/smoke.mjs";

const platform = process.platform;
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = appBinary(process.argv[2], root, platform);
const engine = bundledEngine(app, platform);
const TIMEOUT_MS = 90_000;
/** The schema a new database reaches: one version per migration file. */
const SCHEMA = readdirSync(join(root, "src-tauri", "migrations")).filter((f) =>
  /^\d{4}_.*\.sql$/.test(f),
).length;

if (!existsSync(app)) fail(`app binary not found: ${app} (build it first)`);
if (!existsSync(engine)) fail(`bundled engine not found next to the app: ${engine}`);

const scratch = mkdtempSync(join(tmpdir(), "eighth-rank-smoke-"));
const { env: appEnv, database } = appEnvironment(scratch, platform);
let failed = false;
/** Every copy of the app started here. */
const copies = [];

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function engineRunning() {
  const { command, args } = processListCommand(platform);
  const list = spawnSync(command, args, { encoding: "utf8" });
  if (list.status !== 0) throw new Error(`${command} failed (${list.status}): ${list.stderr}`);
  return isListed(list.stdout, engine, platform);
}

/**
 * Starts the app and resolves once every pattern has appeared in its output,
 * with when each part came (`took`), to see where a slow start spends its time.
 */
function run(patterns) {
  return new Promise((resolvePromise, reject) => {
    const started = Date.now();
    const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    const child = spawn(app, [], { env: { ...process.env, ...appEnv }, stdio: ["ignore", "pipe", "pipe"] });
    copies.push(child);
    let output = "";
    const took = [];
    const pending = new Set(patterns);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out waiting for: ${[...pending].join(" | ")}\n--- app output ---\n${output}`));
    }, TIMEOUT_MS);
    const onData = (chunk) => {
      if (!output) took.push(`first output ${seconds()}`);
      output += chunk;
      for (const p of [...pending]) {
        if (!output.includes(p)) continue;
        pending.delete(p);
        took.push(`"${p.split(":")[0]}" ${seconds()}`);
      }
      if (pending.size === 0) {
        clearTimeout(timer);
        resolvePromise({ child, output, took: took.join(", ") });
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

/** Whether `check` comes true within `ms` (asked every 250 ms). */
async function within(ms, check) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

const running = (child) => child.exitCode === null && child.signalCode === null;
const exited = (child) => (running(child) ? new Promise((r) => child.once("exit", r)) : Promise.resolve());

/** Kills the app at once, as a crash would, and waits until it has gone. */
async function crash(child) {
  const gone = exited(child);
  child.kill("SIGKILL");
  await gone;
  await new Promise((r) => setTimeout(r, 2000));
}

/** Asks the app to quit normally (scripts/lib/smoke.mjs, quitCommand) and waits until it has gone. */
async function quit(child) {
  const gone = exited(child);
  const how = quitCommand(child.pid, platform);
  // The child has not exited (Node still holds its handle), so its process id is still ours.
  let asked = `${how.signal ?? how.command}`;
  if (how.signal) child.kill(how.signal);
  else {
    const r = spawnSync(how.command, how.args, { encoding: "utf8" });
    asked += ` (exit ${r.status}): ${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim()}`;
  }
  const closed = await Promise.race([
    gone.then(() => true),
    new Promise((r) => setTimeout(r, 30_000, false)),
  ]);
  if (!closed) {
    child.kill("SIGKILL");
    await gone;
    throw new Error(`the app did not quit within 30 s when asked to with ${asked}; it was then killed`);
  }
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
  if (!existsSync(database)) throw new Error(`eighth-rank.db was not created (${database})`);
  console.log("✔ first start: database created and migrated, Stockfish 19 handshake completed in the UI");
  console.log(`  (${first.took})`);
  // The checks below must be able to see the engine, or "no engine left" would prove nothing.
  if (!(await within(5_000, engineRunning)))
    throw new Error(`the running engine was not found among the processes: ${engine}`);
  console.log("✔ the running engine is found by its path");

  // 2. A crash (killed at once) must not leave the engine running.
  await crash(first.child);
  if (!(await within(10_000, () => !engineRunning())))
    throw new Error("the engine kept running after the app was killed");
  console.log("✔ force-killed app: the engine exited by itself");

  // 3. Second start: nothing to migrate, no backup, engine ready again.
  const second = await run([
    `database ready: schema ${SCHEMA} (migrated from None, backup None)`,
    "engine ready: Stockfish 19",
  ]);
  console.log("✔ second start: database reopened unchanged");
  console.log(`  (${second.took})`);

  // 4. A second copy on the same data says so and touches nothing (src-tauri/src/one_copy.rs).
  const extra = await run(["8th Rank is already open on this data folder"]);
  if (/database ready|starting engine/.test(extra.output))
    throw new Error(`a second copy used the data of the open one\n${extra.output}`);
  await quit(extra.child);
  console.log("✔ second copy on the same data: it only says that 8th Rank is already open");

  // 5. Closed and opened again at once: the new copy waits for the closing one, then opens.
  const [, third] = await Promise.all([
    quit(second.child),
    run([`database ready: schema ${SCHEMA} (migrated from None, backup None)`, "engine ready: Stockfish 19"]),
  ]);
  console.log("✔ closed and opened again at once: it opened");
  await quit(third.child);
  if (!(await within(10_000, () => !engineRunning())))
    throw new Error("the engine kept running after the app quit");
  console.log("✔ normal quit: the engine stopped");
} catch (err) {
  failed = true;
  console.error(`✖ ${err.message}`);
} finally {
  // A step that failed leaves its copies of the app open. Each takes its Stockfish with it (step 2).
  await Promise.all(copies.filter(running).map(crash));
  // Windows can hold a file a moment after its program ended: retry, and never fail the test on it.
  try {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (err) {
    console.warn(`(could not remove ${scratch}: ${err.message})`);
  }
}
process.exit(failed ? 1 : 0);
