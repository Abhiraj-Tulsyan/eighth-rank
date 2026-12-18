/**
 * A stand-in for Cloudflare's Realtime SFU on this computer, for the real-app
 * voice tests (docs/voice-channel-plan.md): the `fake-realtime` program of the
 * `talk` crate (feature `testing`, never shipped) answers the API calls the
 * relay makes and forwards the apps' encrypted audio between them on UDP, as
 * Cloudflare does. The relay reaches it with REALTIME_API_BASE.
 *
 * Its secret is made up for each run and passed in its environment, never on
 * its command line (other users of the computer could read that).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { recordGroup, stopGroup } from "./processes.mjs";
import { ROOT } from "./relay.mjs";

export const FAKE_REALTIME_BINARY = join(
  ROOT,
  "src-tauri",
  "target",
  "debug",
  process.platform === "win32" ? "fake-realtime.exe" : "fake-realtime",
);

/** Builds the program (a debug build of the talk crate with its `testing` feature). */
export function buildFakeRealtime() {
  const result = spawnSync(
    "cargo",
    [
      "build",
      "--manifest-path",
      join(ROOT, "src-tauri", "Cargo.toml"),
      "-p",
      "talk",
      "--features",
      "testing",
      "--bin",
      "fake-realtime",
    ],
    { stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error("the fake-realtime program could not be built");
}

/**
 * Starts it with a new made-up app id and secret. Returns the settings to give
 * the relay (`voice` for startRelay) and `stop()`.
 */
export async function startFakeRealtime({ binary = FAKE_REALTIME_BINARY, limitGb = "1" } = {}) {
  const appId = randomBytes(16).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const child = spawn(binary, ["--app-id", appId], {
    env: { ...process.env, FAKE_REALTIME_SECRET: secret },
    stdio: ["ignore", "pipe", "inherit"],
    detached: process.platform !== "win32",
  });
  recordGroup(child.pid);
  const lines = createInterface({ input: child.stdout });
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake-realtime did not start in 30 s")), 30_000);
    lines.once("line", (line) => {
      clearTimeout(timer);
      resolve(line);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`fake-realtime stopped (exit ${code})`));
    });
  });
  const url = /^listening (http:\/\/127\.0\.0\.1:\d+)$/.exec(String(first))?.[1];
  if (!url) {
    await stopGroup(child);
    throw new Error(`fake-realtime said ${JSON.stringify(first)}`);
  }
  return {
    voice: { appId, secret, limitGb, apiBase: `${url}/v1` },
    pid: child.pid,
    /** Drops every UDP datagram both ways (a network that blocks voice), or stops dropping them. */
    async blackhole(on) {
      const response = await fetch(`${url}/__fake/blackhole?on=${on ? 1 : 0}`, { method: "POST" });
      if (!response.ok) throw new Error(`fake-realtime blackhole: HTTP ${response.status}`);
    },
    /** Frames forwarded, sessions and requests so far. */
    async stats() {
      const response = await fetch(`${url}/__fake/stats`);
      return response.json();
    },
    async stop() {
      lines.close();
      await stopGroup(child);
    },
  };
}
