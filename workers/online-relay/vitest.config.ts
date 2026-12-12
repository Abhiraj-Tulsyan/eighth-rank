import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The relay's own tests (`pnpm relay:test`): the unit tests on the Node model of
 * the runtime (src/*.test.ts, test/*.test.ts; these also run in `pnpm test`)
 * and the same scenarios in workerd through Miniflare (test/workerd/). Coverage
 * is measured on the Node side; the code that runs in workerd is the same.
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      reportsDirectory: "coverage",
      thresholds: { lines: 95, functions: 95, statements: 95, branches: 90 },
    },
  },
});
