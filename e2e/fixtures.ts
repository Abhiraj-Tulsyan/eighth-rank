import { test as base, expect } from "@playwright/test";

/**
 * Every test fails if the page logs an error or throws, even when the
 * assertions pass: silent errors are bugs too. The only exception: errors the
 * error-report tests cause on purpose, which carry this marker in their
 * message (src/features/errors/TestErrors.tsx).
 */
export const TEST_ERROR_MARKER = "(EIGHTH_RANK_TEST_ERRORS)";

export const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(`uncaught: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      await use(errors);
      expect(
        errors.filter((e) => !e.includes(TEST_ERROR_MARKER)),
        "the page logged errors",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
