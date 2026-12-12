#!/usr/bin/env node
/**
 * Builds the app for testing online play on this computer: a debug build with
 * the test-only cargo feature `online-test`, which lets the app take its relay
 * from EIGHTH_RANK_ONLINE_RELAY and skip the newest-version check with
 * EIGHTH_RANK_ONLINE_SKIP_GATE=1. It goes into a target folder of its own
 * (src-tauri/target/online-test), so the normal debug build, which the other
 * real-app tests and the smoke test use, never has the feature.
 *
 *   pnpm online:build
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./relay.mjs";

export const FEATURE = "online-test";
export const TARGET_DIR = join(ROOT, "src-tauri", "target", "online-test");
const EXE = process.platform === "win32" ? "eighth-rank.exe" : "eighth-rank";
/** The online-test app; ONLINE_APP_BINARY names another (e.g. an older build for the soak). */
export const ONLINE_APP_BINARY = process.env.ONLINE_APP_BINARY ?? join(TARGET_DIR, "debug", EXE);
/** Its Stockfish, which a test checks is not left running. */
export const onlineEngineOf = (binary) =>
  join(binary, "..", process.platform === "win32" ? "stockfish.exe" : "stockfish");

/** Whether src-tauri/Cargo.toml has the `online-test` feature (feat/online-core adds it). */
export function hasOnlineTestFeature() {
  const toml = readFileSync(join(ROOT, "src-tauri", "Cargo.toml"), "utf8");
  const features = /^\[features\]$([\s\S]*?)^\[/m.exec(toml)?.[1] ?? "";
  return new RegExp(`^${FEATURE}\\s*=`, "m").test(features);
}

/** Builds the online-test app; throws with what to do when it cannot. */
export function buildOnlineApp() {
  if (!hasOnlineTestFeature())
    throw new Error(
      `src-tauri/Cargo.toml has no "${FEATURE}" feature yet (it comes with feat/online-core). ` +
        "To open builds you already have, pass --no-build and the app with --app <binary>.",
    );
  const result = spawnSync("pnpm", ["tauri", "build", "--debug", "--no-bundle", "--features", FEATURE], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, CARGO_TARGET_DIR: TARGET_DIR },
  });
  if (result.status !== 0) throw new Error(`the ${FEATURE} build failed (exit ${result.status})`);
  if (!existsSync(ONLINE_APP_BINARY)) throw new Error(`the build made no ${ONLINE_APP_BINARY}`);
  return ONLINE_APP_BINARY;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    console.log(`built ${buildOnlineApp()}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
