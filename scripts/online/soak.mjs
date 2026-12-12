#!/usr/bin/env node
/**
 * The soak (docs/online-testing.md §6.5, by hand or nightly): two real apps
 * play random legal games against each other for N minutes while the chaos
 * proxies break their connections at random; then both apps must show the
 * same games, with nothing lost or doubled (e2e-app/online-soak.test.ts).
 *
 *   pnpm online:soak                           10 minutes, the online-test build on both sides
 *   pnpm online:soak --minutes 60 --seed 7
 *   pnpm online:soak --app-a <old binary> --app-b <new binary>   two different builds
 *   pnpm online:soak --no-build                the last online-test build
 *
 * The same seed gives the same faults, moves and thinking times (the network
 * itself still varies). The summary (games, plies, faults, reconnects) is
 * printed at the end.
 */
import { spawnSync } from "node:child_process";
import { buildOnlineApp } from "./build.mjs";
import { portOpen } from "./processes.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const minutes = Number(option("minutes", "10"));
const seed = Number(option("seed", String(Date.now() % 1_000_000)));
const appA = option("app-a", undefined);
const appB = option("app-b", undefined);
if (!(minutes > 0)) {
  console.error("--minutes must be a number above 0");
  process.exit(1);
}
for (const port of [4460, 4461, 4462, 4463])
  if (await portOpen(port)) {
    console.error(`port ${port} is in use: another online real-app test is running. Never run two at once.`);
    process.exit(1);
  }
if (!args.includes("--no-build") && !(appA && appB)) {
  try {
    buildOnlineApp();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
console.log(`soak: ${minutes} min, seed ${seed}${appA ? `, A ${appA}` : ""}${appB ? `, B ${appB}` : ""}`);
const env = {
  ...process.env,
  ONLINE_SOAK: "1",
  ONLINE_SOAK_MINUTES: String(minutes),
  ONLINE_SOAK_SEED: String(seed),
  ...(appA ? { ONLINE_APP_A: appA } : {}),
  ...(appB ? { ONLINE_APP_B: appB } : {}),
};
const result = spawnSync(
  process.execPath,
  ["scripts/e2e-app.mjs", "--no-build", "e2e-app/online-soak.test.ts", "--silent=false"],
  { stdio: "inherit", env },
);
process.exit(result.status ?? 1);
