#!/usr/bin/env node
/**
 * Real-app tests: builds the desktop app (debug, no installer), then runs
 * e2e-app/ against it through tauri-driver. On Linux it uses a virtual
 * display when one is available, so no windows open on the owner's screen.
 *
 *   pnpm e2e:app            build, then test
 *   pnpm e2e:app --no-build test the existing build
 *   pnpm e2e:app --no-build e2e-app/online.test.ts   only these files (passed to Vitest)
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GROUPS_FILE_ENV, stopRecordedGroups } from "./online/processes.mjs";

// Every driver, relay and stand-in a test starts is noted here (processes.mjs, startGroup). A run
// stopped part-way (Ctrl-C, a killed terminal) never reaches the tests' own clean-up, and what is
// left would hold the next run's ports: stop it when this run ends, however it ends.
const groupsDir = process.env[GROUPS_FILE_ENV] ? undefined : mkdtempSync(join(tmpdir(), "eighth-rank-e2e-"));
if (groupsDir) process.env[GROUPS_FILE_ENV] = join(groupsDir, "groups");
const cleanUp = () => {
  const stopped = stopRecordedGroups(process.env[GROUPS_FILE_ENV]);
  if (stopped.length > 0) console.error(`stopped ${stopped.length} process group(s) a test left running`);
  if (groupsDir) rmSync(groupsDir, { recursive: true, force: true });
};
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const has = (cmd) => spawnSync(process.platform === "win32" ? "where" : "which", [cmd]).status === 0;

if (!process.argv.includes("--no-build")) run("pnpm", ["tauri", "build", "--debug", "--no-bundle"]);

const vitest = [
  "exec",
  "vitest",
  "run",
  "-c",
  "vitest.app.config.ts",
  ...process.argv.slice(2).filter((a) => a !== "--no-build"),
];
// E2E_APP_TIMINGS (CI sets it): show the driver's timings, which Vitest would
// otherwise hide for passing tests (e2e-app/driver.ts).
if (process.env.E2E_APP_TIMINGS) vitest.push("--silent=false");
if (process.platform === "linux") {
  if (!has("WebKitWebDriver")) {
    console.error("WebKitWebDriver is missing. Install it with: sudo apt install webkit2gtk-driver");
    process.exit(1);
  }
  // Headless: a virtual display, inside a private D-Bus session with no
  // services to start (e2e-app/dbus-session.conf says why: without it every
  // app start waits 25 s on a machine with no desktop).
  if (has("xvfb-run") && !process.env.E2E_APP_ON_SCREEN) {
    const headless = ["xvfb-run", "-a", "pnpm", ...vitest];
    if (has("dbus-run-session")) {
      run("dbus-run-session", ["--config-file", "e2e-app/dbus-session.conf", "--", ...headless]);
    } else run(headless[0], headless.slice(1));
  } else run("pnpm", vitest);
} else {
  run("pnpm", vitest);
}
