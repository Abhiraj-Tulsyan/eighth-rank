/**
 * The window opens wholly on a small screen (src-tauri/src/window_fit.rs). Before, it opened
 * at 1280×820 centred on any screen: on a 1024×768 one, 128 px off the left edge and 26 px off
 * the top.
 *
 * Linux: each test gives the app a virtual screen of its own (Xvfb) of the size it needs, with
 * no window manager, so the window is exactly where and as big as the app asks: no frame, no
 * panels, and nothing moves it back on screen for the app. The expected places and sizes come
 * from the rule in window_fit.rs: the preferred 1280×820 if it fits with 16 px to spare on
 * each side, else what is left inside that margin but not less than 900×600, else the whole
 * screen with the minimum lowered to it; centred.
 *
 * With SCREENSHOTS=1 each test also saves the whole screen to screenshots/window-<w>x<h>.png
 * (needs ffmpeg).
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { type App, closeApp, launchApp } from "./driver";

let app: App | undefined;
let xvfb: ChildProcess | undefined;

afterEach(async () => {
  await closeApp(app);
  app = undefined;
  await stopScreen();
});

/** Starts Xvfb on a free display with one screen of `width`×`height` pixels; resolves to ":<n>". */
async function startScreen(width: number, height: number): Promise<string> {
  const server = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"],
    {
      stdio: ["ignore", "ignore", "pipe", "pipe"],
    },
  );
  xvfb = server;
  let errors = "";
  server.stderr?.on("data", (chunk) => {
    errors += chunk;
  });
  const number = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Xvfb did not start: ${errors}`)), 10_000);
    let out = "";
    (server.stdio[3] as Readable).on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) {
        clearTimeout(timer);
        resolve(out.trim());
      }
    });
    server.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    server.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Xvfb exited (${code}): ${errors}`));
    });
  });
  return `:${number}`;
}

/** Stops the Xvfb this test started, by its process id, and waits until it has gone. */
async function stopScreen(): Promise<void> {
  const server = xvfb;
  xvfb = undefined;
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise<void>((done) => server.once("exit", () => done()));
  server.kill("SIGTERM");
  await Promise.race([gone, new Promise((r) => setTimeout(r, 5_000))]);
  if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
}

type Rect = { x: number; y: number; width: number; height: number };

const cases: {
  name: string;
  pixels: [number, number];
  scale: number;
  logical: { width: number; height: number };
  expected: Rect;
}[] = [
  {
    // 1024 − 2×16 wide and 768 − 2×16 tall, 16 from each edge.
    name: "a 1024×768 screen: the room inside a 16-px margin, centred",
    pixels: [1024, 768],
    scale: 1,
    logical: { width: 1024, height: 768 },
    expected: { x: 16, y: 16, width: 992, height: 736 },
  },
  {
    // The same screen in logical pixels, twice as many physical ones: the same window, in
    // logical pixels (what GTK and WebDriver count in). Mixing the two up would put it off.
    name: "a 1024×768 screen at scale 2 (2048×1536 pixels, GDK_SCALE=2): the same, counted right",
    pixels: [2048, 1536],
    scale: 2,
    logical: { width: 1024, height: 768 },
    expected: { x: 16, y: 16, width: 992, height: 736 },
  },
  {
    // Narrower than the minimum width (900): the window fills the screen, its minimum width
    // lowered to 800; the height is exactly the minimum (600), so no margin is left.
    name: "an 800×600 screen, narrower than the minimum: the whole screen",
    pixels: [800, 600],
    scale: 1,
    logical: { width: 800, height: 600 },
    expected: { x: 0, y: 0, width: 800, height: 600 },
  },
];

describe.runIf(process.platform === "linux")("the window on a small screen", () => {
  it.each(cases)("$name", async ({ pixels: [width, height], scale, logical, expected }) => {
    const display = await startScreen(width, height);
    app = await launchApp(undefined, true, {
      DISPLAY: display,
      GDK_BACKEND: "x11",
      WAYLAND_DISPLAY: "",
      GDK_SCALE: String(scale),
    });
    // The app is on this screen, and sees it at this size.
    const seen = await app.execute(() => ({ width: screen.width, height: screen.height }));
    expect(seen).toEqual(logical);

    const rect = await app.getWindowRect();
    const shown = `the window ${rect.width}×${rect.height} at (${rect.x}, ${rect.y})`;
    // Wholly on the screen.
    expect(rect.x, shown).toBeGreaterThanOrEqual(0);
    expect(rect.y, shown).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width, shown).toBeLessThanOrEqual(logical.width);
    expect(rect.y + rect.height, shown).toBeLessThanOrEqual(logical.height);
    // Exactly where the rule puts it.
    expect(rect).toEqual(expected);

    if (process.env.SCREENSHOTS) {
      mkdirSync("screenshots", { recursive: true });
      const file = `screenshots/window-${width}x${height}.png`;
      const grab = spawnSync("ffmpeg", [
        ...["-loglevel", "error", "-y", "-f", "x11grab", "-video_size", `${width}x${height}`],
        ...["-i", display, "-frames:v", "1", file],
      ]);
      expect(grab.status, String(grab.stderr)).toBe(0);
    }
  });
});
