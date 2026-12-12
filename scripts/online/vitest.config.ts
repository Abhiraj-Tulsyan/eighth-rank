import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The online-play integration tests (`pnpm online:integration`): the real relay
 * in `wrangler dev`, the chaos proxies and scripted fake apps. One file at a
 * time; each test starts and stops its own relay.
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: ["scripts/online/**/*.integration.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
