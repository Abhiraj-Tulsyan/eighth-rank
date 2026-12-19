import type { Plugin } from "vite";

/** Written at the top of every file only the browser test build may carry (src/test/e2e/noMotion.css). */
export const TEST_ONLY_MARKER = "8th-rank-e2e-only";

/**
 * Fails a build whose output carries test-only code. The browser test build
 * loads its stylesheet from inside `if (import.meta.env.VITE_E2E === "1")`, so
 * every other build drops it; this makes sure it stays that way (a setting
 * such as `build.cssCodeSplit: false` would otherwise put it into the app
 * people use). Source maps are skipped: they quote main.tsx, import included.
 */
export function noTestOnlyCode(): Plugin {
  return {
    name: "eighth-rank-no-test-only-code",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const [file, output] of Object.entries(bundle)) {
        if (file.endsWith(".map")) continue;
        const text = output.type === "chunk" ? output.code : String(output.source);
        if (text.includes(TEST_ONLY_MARKER)) {
          this.error(
            `${file} carries test-only code ("${TEST_ONLY_MARKER}"): only the browser test build may`,
          );
        }
      }
    },
  };
}
