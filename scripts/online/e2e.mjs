#!/usr/bin/env node
/**
 * The real-app tests of online play (e2e-app/online.test.ts, several boards in
 * e2e-app/onlineBoards.test.ts, and the voice
 * calls of e2e-app/onlineVoice.test.ts: run them inside the private PipeWire,
 * `pnpm virtual-audio pnpm e2e:online`, for the sound checks): builds the
 * online-test app (scripts/online/build.mjs), then runs those tests headless
 * through scripts/e2e-app.mjs, on the online tests' own driver ports
 * (4460–4465), never the main tests' 4444/4445.
 *
 *   pnpm e2e:online              build, then test
 *   pnpm e2e:online --no-build   test the last online-test build
 *   pnpm e2e:online --no-build -t "offline"   any other options go to Vitest
 */
import { spawnSync } from "node:child_process";
import { buildOnlineApp } from "./build.mjs";
import { portOpen } from "./processes.mjs";

const args = process.argv.slice(2);
const busy = [];
for (const port of [4460, 4461, 4462, 4463, 4464, 4465]) if (await portOpen(port)) busy.push(port);
if (busy.length > 0) {
  console.error(
    `port ${busy.join(", ")} is in use: another online real-app test is running. Never run two at once.`,
  );
  process.exit(1);
}
if (!args.includes("--no-build")) {
  try {
    buildOnlineApp();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
const rest = args.filter((a) => a !== "--no-build");
const result = spawnSync(
  process.execPath,
  [
    "scripts/e2e-app.mjs",
    "--no-build",
    "e2e-app/online.test.ts",
    "e2e-app/onlineBoards.test.ts",
    "e2e-app/onlineSessions.test.ts",
    "e2e-app/onlineVoice.test.ts",
    "e2e-app/onlineVersions.test.ts",
    ...rest,
  ],
  {
    stdio: "inherit",
    env: { ...process.env, E2E_APP_ONLINE: "1" },
  },
);
process.exit(result.status ?? 1);
