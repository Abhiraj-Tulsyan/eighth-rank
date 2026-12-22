import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests drive the real UI in real browsers, using a production
 * build (stable and close to the shipped app). The Rust backend is replaced by
 * mocks (`--mode e2e`, see src/test/e2e/installMocks.ts) and the engine by a
 * fake UCI engine that always plays a legal move.
 *
 * WebKit matters: Tauri renders with WebKit on macOS and Linux.
 */
/** E2E_PORT lets two checkouts run their browser tests at the same time. */
const PORT = Number(process.env.E2E_PORT ?? 1430);
const viewport = { width: 1280, height: 820 };

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: "e2e/android/**",
      // The app's sound is already silent in the e2e build; this mutes anything else.
      use: { ...devices["Desktop Chrome"], viewport, launchOptions: { args: ["--mute-audio"] } },
    },
    { name: "webkit", testIgnore: "e2e/android/**", use: { ...devices["Desktop Safari"], viewport } },
    {
      // The phone app (src/android) in Chromium, as Android's WebView (Chromium) draws it:
      // e2e/android. A test may pick its phone's size; the owner's phone is 360x712 at 2x.
      name: "android",
      testMatch: "e2e/android/**/*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `http://localhost:${PORT}/android/`,
        viewport: { width: 360, height: 712 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        launchOptions: { args: ["--mute-audio"] },
      },
    },
  ],
  webServer: {
    // The desktop app's build, then the phone app's (e2e/android/vite.config.ts) in its android/ folder.
    command: `pnpm exec vite build --mode e2e --outDir dist-e2e --emptyOutDir --logLevel warn && pnpm exec vite build --mode e2e --config e2e/android/vite.config.ts --logLevel warn && pnpm exec vite preview --mode e2e --outDir dist-e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // Never reuse a server that is already running: it may be serving another
    // branch or worktree's build, and the tests would silently test that code.
    // A busy port fails the run (--strictPort) instead.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
