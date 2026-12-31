import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

const root = process.cwd();
const schema = readdirSync(join(root, "src-tauri", "migrations")).filter((f) => f.endsWith(".sql")).length;

/**
 * Stands in for the built app. It starts the `stockfish` next to it, which ends when its input does, as
 * the real one, and writes down both processes. Its first two starts are right. The third, beside the
 * second, uses the data of the open copy: the step that must fail, with two copies and their engines open.
 */
const APP = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const engine = spawn(join(__dirname, "stockfish"), ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "ignore"] });
appendFileSync(join(__dirname, "started"), process.pid + " " + engine.pid + "\\n");
const start = readFileSync(join(__dirname, "started"), "utf8").trim().split("\\n").length;
const data = process.env.EIGHTH_RANK_DATA_DIR ?? join(process.env.XDG_DATA_HOME, "org.eighthrank.chess");
mkdirSync(data, { recursive: true });
writeFileSync(join(data, "eighth-rank.db"), "");
console.log([
  "database ready: schema ${schema} (migrated from Some(0)",
  "database ready: schema ${schema} (migrated from None, backup None)",
  "database ready, 8th Rank is already open on this data folder",
][start - 1]);
console.log("starting engine 1:\\nengine ready: Stockfish 19");
setInterval(() => {}, 1000);
`;

const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

// Windows starts no script as a program.
it.skipIf(process.platform === "win32")(
  "a step that fails leaves no copy of the app and no Stockfish running",
  { timeout: 60_000 },
  async () => {
    // The folder as `ps` shows it: on macOS the temp folder is a link.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "eighth-rank-smoke-test-")));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const app = join(dir, "eighth-rank");
    writeFileSync(app, APP, { mode: 0o755 });
    symlinkSync(process.execPath, join(dir, "stockfish"));
    const smoke = spawnSync(process.execPath, [join(root, "scripts", "smoke-test.mjs"), app], {
      encoding: "utf8",
    });
    const pids = readFileSync(join(dir, "started"), "utf8").trim().split(/\s+/).map(Number);
    onTestFinished(() => {
      for (const pid of pids.filter(runs)) process.kill(pid, "SIGKILL");
    });
    expect(smoke.stderr).toContain("a second copy used the data of the open one");
    expect(smoke.status).toBe(1);
    expect(pids).toHaveLength(6);
    await vi.waitFor(() => expect(pids.filter(runs)).toEqual([]), 10_000);
  },
);
