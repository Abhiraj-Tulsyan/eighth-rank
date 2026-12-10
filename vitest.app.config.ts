import { defineConfig } from "vitest/config";

/** Real-app tests (e2e-app/): one app at a time, generous timeouts. Run with `pnpm e2e:app`. */
export default defineConfig({
  test: {
    include: ["e2e-app/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 90_000,
  },
});
