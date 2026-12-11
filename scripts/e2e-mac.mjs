#!/usr/bin/env node
/**
 * Real-app tests on macOS: builds the app bundle (debug), starts Appium, and
 * runs e2e-mac/ against the app through Appium's Mac2 driver (XCTest).
 *
 *   pnpm e2e:mac            build, then test
 *   pnpm e2e:mac --no-build test the existing build
 *
 * Needs Xcode, and Appium with its Mac2 driver, at the versions CI pins
 * (APPIUM_VERSION, MAC2_DRIVER_VERSION in .github/workflows/real-app-macos.yml):
 *   npm install --global appium@<APPIUM_VERSION>
 *   appium driver install mac2@<MAC2_DRIVER_VERSION>
 * The Appium log goes to E2E_MAC_TMP (or the system temp folder) as appium.log.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.platform !== "darwin") {
  console.error("pnpm e2e:mac runs on macOS only (Linux: pnpm e2e:app).");
  process.exit(1);
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (!process.argv.includes("--no-build")) run("pnpm", ["tauri", "build", "--debug", "--bundles", "app"]);

if (spawnSync("which", ["appium"]).status !== 0) {
  console.error(
    "Appium is missing. Install the versions CI pins (.github/workflows/real-app-macos.yml):\n" +
      "  npm install --global appium@<APPIUM_VERSION>\n" +
      "  appium driver install mac2@<MAC2_DRIVER_VERSION>",
  );
  process.exit(1);
}

const port = Number(process.env.APPIUM_PORT ?? 4723);
const out = process.env.E2E_MAC_TMP ?? join(tmpdir(), "eighth-rank-e2e-mac");
mkdirSync(out, { recursive: true });
const log = join(out, "appium.log");

const portOpen = () =>
  new Promise((done) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

if (await portOpen()) {
  console.error(`Port ${port} is in use: is another Appium running? (APPIUM_PORT picks another port.)`);
  process.exit(1);
}

run("appium", ["--version"]);
run("appium", ["driver", "list", "--installed"]);

const appium = spawn(
  "appium",
  ["--address", "127.0.0.1", "--port", String(port), "--log", log, "--log-timestamp", "--log-no-colors"],
  { stdio: "ignore" },
);
const exited = new Promise((done) => appium.once("exit", done));

let status = 1;
try {
  // Ready when it answers /status (it starts in a few seconds).
  let ready = false;
  for (let i = 0; i < 120 && !ready && appium.exitCode === null && appium.signalCode === null; i++) {
    ready = await fetch(`http://127.0.0.1:${port}/status`).then(
      (r) => r.ok,
      () => false,
    );
    if (!ready) await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error(`Appium did not start (see ${log})`);
  const vitest = spawnSync("pnpm", ["exec", "vitest", "run", "-c", "vitest.mac.config.ts"], {
    stdio: "inherit",
    env: { ...process.env, APPIUM_PORT: String(port), E2E_MAC_TMP: out },
  });
  status = vitest.status ?? 1;
} catch (err) {
  console.error(String(err));
} finally {
  // Stops Appium (it ends its sessions and the XCTest runner it started).
  if (appium.exitCode === null && appium.signalCode === null) {
    appium.kill("SIGTERM");
    const stopped = await Promise.race([
      exited.then(() => true),
      new Promise((r) => setTimeout(r, 15_000, false)),
    ]);
    if (!stopped) appium.kill("SIGKILL");
  }
}
console.log(`Appium log: ${log}`);
process.exit(status);
