import { defineConfig } from "vitest/config";

/**
 * Real-app tests on macOS (e2e-mac/): one app at a time, generous timeouts
 * (the first session builds Mac2's XCTest runner; the accessibility tree is
 * read whole at every step). Run with `pnpm e2e:mac`.
 */
export default defineConfig({
  test: {
    include: ["e2e-mac/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 5 * 60_000,
    hookTimeout: 20 * 60_000,
  },
});
