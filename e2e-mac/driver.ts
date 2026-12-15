/**
 * Drives the real macOS app (the bundled 8th Rank.app, its WKWebView and the
 * bundled Stockfish) through Appium's Mac2 driver, which uses Apple's XCTest:
 * the clicks and keys are real macOS events, and the app is read through
 * macOS's accessibility tree (screen.ts). Run with `pnpm e2e:mac` (macOS
 * only; scripts/e2e-mac.mjs starts Appium).
 *
 * Every test launches its own app on a new, empty data folder
 * (EIGHTH_RANK_DATA_DIR, given to the app through XCTest's launch
 * environment) and closes it afterwards, checking that neither the app nor
 * its Stockfish is left running.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
import { type Ax, centre, descendants, lines, named, parseSource, within } from "./screen";

const ROOT = resolve(import.meta.dirname, "..");
const CONF = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")) as {
  productName: string;
  mainBinaryName: string;
  identifier: string;
  version: string;
  app: { windows: { title: string }[] };
};
export const VERSION = CONF.version;
export const WINDOW_TITLE = CONF.app.windows[0]?.title ?? CONF.productName;
/** The .app `pnpm tauri build --debug --bundles app` makes (MAC_APP: another one). */
export const APP_PATH =
  process.env.MAC_APP ??
  join(ROOT, "src-tauri", "target", "debug", "bundle", "macos", `${CONF.productName}.app`);
export const APP_BINARY = join(APP_PATH, "Contents", "MacOS", CONF.mainBinaryName);
/** The bundled Stockfish: Tauri puts sidecars next to the app's own program. */
export const ENGINE_BINARY = join(APP_PATH, "Contents", "MacOS", "stockfish");
const APPIUM_PORT = Number(process.env.APPIUM_PORT ?? 4723);

/** XCTest's modifier flag for the Command key (XCUIKeyModifierCommand). */
export const COMMAND = 1 << 4;

/**
 * Data folders, diagnostics and the Appium log go under E2E_MAC_TMP (CI sets
 * it, to upload on failure), else the system temp folder.
 */
const tempRoot = process.env.E2E_MAC_TMP ?? join(tmpdir(), "eighth-rank-e2e-mac");
mkdirSync(tempRoot, { recursive: true });

export interface MacApp {
  session: WebdriverIO.Browser;
  /** The app's data folder (database, logs), new and empty at launch. */
  dataDir: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's accessibility tree now. */
export async function screen(app: MacApp): Promise<Ax> {
  return parseSource(await app.session.getPageSource());
}

/**
 * Reads the screen until `find` returns something, and returns it. WebKit
 * builds its accessibility tree lazily, and the app changes as it works, so
 * every check waits for what it expects, with a time limit and a message.
 */
export async function waitFor<T>(
  app: MacApp,
  what: string,
  find: (root: Ax) => T | undefined | null | false,
  timeout = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const root = await screen(app);
    const found = find(root);
    if (found) return found;
    if (Date.now() > deadline) {
      const shown = onScreenText(root);
      throw new Error(`timed out after ${timeout} ms waiting for ${what}. On screen: ${shown}`);
    }
    await sleep(500);
  }
}

/** What the app's window shows, in short, for a failure message (not the menu bar's items). */
function onScreenText(root: Ax): string {
  const win = descendants(root).find((n) => n.type === "XCUIElementTypeWindow");
  return lines(win ?? root)
    .slice(0, 80)
    .join(" | ");
}

/** A real mouse click at a point on the screen (XCTest's click; screen points). */
export async function clickAt(app: MacApp, point: { x: number; y: number }): Promise<void> {
  await app.session.executeScript("macos: click", [point]);
}

/**
 * Waits until `find` gives an element that stands still (the same frame on
 * two readings in a row: dialogs fade and slide in), then clicks its centre.
 */
export async function click(
  app: MacApp,
  what: string,
  find: (root: Ax) => Ax | undefined,
  timeout = 20_000,
): Promise<void> {
  let last = "";
  const target = await waitFor(
    app,
    what,
    (root) => {
      const n = find(root);
      const frame = n && n.width > 0 && n.height > 0 ? `${n.x},${n.y},${n.width},${n.height}` : "";
      const still = frame !== "" && frame === last;
      last = frame;
      return still ? n : undefined;
    },
    timeout,
  );
  await clickAt(app, centre(target));
}

/** Clicks the first element named `name` inside an element named `area` (a navigation, a list, choices). */
export async function clickIn(app: MacApp, area: string, name: string, timeout = 20_000): Promise<void> {
  await click(app, `"${name}" in "${area}"`, (root) => within(root, area, name), timeout);
}

/** Keys typed into the app: characters, XCUIKeyboardKey names, or a key with modifier flags. */
export async function keys(app: MacApp, ...typed: (string | { key: string; modifierFlags: number })[]) {
  await app.session.executeScript("macos: keys", [{ keys: typed }]);
}

/** The main board (the largest element named "Chess board"; Board.tsx names it). */
export function board(root: Ax): Ax | undefined {
  const boards = descendants(root).filter((n) => n.label === "Chess board" || n.title === "Chess board");
  return boards.sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

/** The centre of `square` on the board, as seen from `side`. */
export function squareCentre(b: Ax, square: string, side: "white" | "black"): { x: number; y: number } {
  const file = square.charCodeAt(0) - "a".charCodeAt(0);
  const rank = Number(square[1]) - 1;
  const col = side === "white" ? file : 7 - file;
  const row = side === "white" ? 7 - rank : rank;
  return {
    x: Math.round(b.x + ((col + 0.5) * b.width) / 8),
    y: Math.round(b.y + ((row + 0.5) * b.height) / 8),
  };
}

/** Clicks squares on the board one after another (a piece, then where it goes). */
export async function clickSquares(
  app: MacApp,
  side: "white" | "black",
  ...squares: string[]
): Promise<void> {
  let last = "";
  const b = await waitFor(app, "the board, standing still", (root) => {
    const n = board(root);
    const frame = n && n.width > 0 ? `${n.x},${n.y},${n.width},${n.height}` : "";
    const still = frame !== "" && frame === last;
    last = frame;
    return still ? n : undefined;
  });
  for (const square of squares) await clickAt(app, squareCentre(b, square, side));
}

/** The moves in the list named "Moves" (a game's move list), in order. */
export function movesIn(root: Ax): string[] {
  const lists = descendants(root).filter((n) => n.label === "Moves" || n.title === "Moves");
  for (const list of lists) {
    const buttons = descendants(list).filter((n) => n.type === "XCUIElementTypeButton");
    if (buttons.length)
      return buttons.map((b) => (b.title || b.label || b.value || lines(b).join("")).trim());
  }
  return [];
}

/** The ids and command lines of running processes whose program is `binary`. */
export function processes(binary: string): { pid: number; args: string }[] {
  const ps = spawnSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" });
  return ps.stdout
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), args: m[2] ?? "" }))
    .filter((p) => p.args === binary || p.args.startsWith(`${binary} `));
}

/** Waits until no process runs `binary`; false if some still do after `timeout`. */
export async function gone(binary: string, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (processes(binary).length > 0) {
    if (Date.now() > deadline) return false;
    await sleep(250);
  }
  return true;
}

let launches = 0;

/**
 * Launches the app on a new, empty data folder and waits until its engine is
 * ready. A new data folder is a first start: your name is asked (Skip), then
 * on Apple silicon the one-time voice download is offered, and answered "Not
 * now" (Intel Macs have no speech engine, so nothing is offered there). Never
 * leaves an app running if that fails.
 */
export async function launchApp(): Promise<MacApp> {
  const home = mkdtempSync(join(tempRoot, "eighth-rank-mac-"));
  const dataDir = join(home, "data");
  const session = await remote({
    hostname: "127.0.0.1",
    port: APPIUM_PORT,
    path: "/",
    logLevel: "warn",
    // The first session builds and starts Mac2's XCTest runner (WebDriverAgentMac):
    // minutes on a fresh machine. Never retried: a retry would start a second app.
    connectionRetryTimeout: 15 * 60_000,
    connectionRetryCount: 0,
    capabilities: {
      platformName: "mac",
      "appium:automationName": "mac2",
      // With both, Mac2 launches this .app, checks its id, and quits it when the session ends.
      "appium:bundleId": CONF.identifier,
      "appium:appPath": APP_PATH,
      "appium:skipAppKill": false,
      "appium:noReset": false,
      "appium:environment": {
        EIGHTH_RANK_DATA_DIR: dataDir,
        // Never ask GitHub for updates from a test (src-tauri/src/updates.rs, NO_CHECK_ENV).
        EIGHTH_RANK_NO_UPDATE_CHECK: "1",
      },
      "appium:serverStartupTimeout": 15 * 60_000,
      // xcodebuild's output in the Appium log (uploaded when a run fails).
      "appium:showServerLogs": true,
    } as WebdriverIO.Capabilities,
  });
  const app: MacApp = { session, dataDir };
  try {
    await firstStart(app);
  } catch (err) {
    await saveDiagnostics(app, `launch-${++launches}`).catch(() => undefined);
    await closeApp(app).catch(() => undefined);
    throw err;
  }
  return app;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Whether `r` lies wholly inside `d`. */
export const inside = (r: Rect, d: Rect) =>
  r.x >= d.x && r.y >= d.y && r.x + r.width <= d.x + d.width && r.y + r.height <= d.y + d.height;
export const show = (r: Rect) => `${r.width}×${r.height} at (${r.x}, ${r.y})`;

/**
 * The app's window and the main display, in screen points (Mac2's
 * `macos: listWindows` and `macos: listDisplays`). A window partly off the
 * screen cannot be used: a click off the screen reaches nothing.
 */
export async function windowAndScreen(app: MacApp): Promise<{ window: Rect; screen: Rect }> {
  // Displays by id (an object, not a list: appium-mac2-driver lib/commands/native-record-screen.ts).
  const displays = (await app.session.executeScript("macos: listDisplays", [])) as Record<
    string,
    { isMain: boolean; rect: Rect }
  >;
  const screen = Object.values(displays).find((d) => d.isMain)?.rect;
  if (!screen) throw new Error(`no main display: ${JSON.stringify(displays)}`);
  const deadline = Date.now() + 30_000;
  for (;;) {
    const [win] = (await app.session.executeScript("macos: listWindows", [])) as { rect: Rect }[];
    if (win) return { window: win.rect, screen };
    if (Date.now() > deadline) throw new Error("the app opened no window");
    await sleep(500);
  }
}

/** The status bar says the engine is ready ("Stockfish 19 ready"). */
const engineReady = (root: Ax) => lines(root).some((l) => / ready$/.test(l));

/**
 * Waits for the engine, answers the name question "Skip" (it comes first,
 * src/features/settings/NameAsk.tsx), then the voice offer "Not now" when it
 * comes. The engine can be ready at any point; while a question is open
 * WebKit shows only the dialog to accessibility (it is aria-modal), so the
 * status bar is read once both are answered.
 */
async function firstStart(app: MacApp): Promise<void> {
  let nameAnswered = false;
  let skipAt = "";
  let answered = process.arch !== "arm64";
  let offer = "";
  const deadline = Date.now() + 120_000;
  for (;;) {
    const root = await screen(app);
    const skip = nameAnswered ? null : named(root, "Skip");
    const notNow = named(root, "Not now");
    if (skip) {
      const frame = `${skip.x},${skip.y},${skip.width},${skip.height}`;
      if (frame === skipAt) {
        await clickAt(app, centre(skip));
        await waitFor(app, "the name question to close", (r) => !named(r, "Skip"), 10_000);
        nameAnswered = true;
      }
      skipAt = frame; // clicked once it stands still (the dialog fades in)
    } else if (notNow) {
      const frame = `${notNow.x},${notNow.y},${notNow.width},${notNow.height}`;
      if (frame === offer) {
        await clickAt(app, centre(notNow));
        await waitFor(app, "the voice offer to close", (r) => !named(r, "Not now"), 10_000);
        answered = true;
      }
      offer = frame; // clicked once it stands still (the dialog fades in)
    } else if (nameAnswered && answered && engineReady(root)) {
      return;
    }
    if (Date.now() > deadline) {
      const shown = onScreenText(root);
      throw new Error(
        !nameAnswered
          ? `your name was not asked at the first start. On screen: ${shown}`
          : answered
            ? `the engine did not become ready. On screen: ${shown}`
            : `the voice download was not offered at the first start. On screen: ${shown}`,
      );
    }
    await sleep(500);
  }
}

/**
 * Ends the session, which quits the app (Mac2 terminates it), and checks that
 * neither the app nor its Stockfish is left running. Anything left is stopped
 * by its process id (so the next test starts clean) and reported as a failure.
 */
export async function closeApp(app: MacApp | undefined): Promise<void> {
  if (!app) return;
  await app.session.deleteSession().catch(() => undefined);
  const left: string[] = [];
  for (const [what, binary, timeout] of [
    ["the app", APP_BINARY, 30_000],
    ["Stockfish", ENGINE_BINARY, 15_000],
  ] as const) {
    if (await gone(binary, timeout)) continue;
    for (const { pid } of processes(binary)) {
      left.push(`${what} (pid ${pid})`);
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
  if (left.length) throw new Error(`still running after the app was closed: ${left.join(", ")}`);
}

/** Keeps a screenshot and the accessibility tree (XML) of the app, to read after a failed run. */
export async function saveDiagnostics(app: MacApp, name: string): Promise<void> {
  const dir = join(tempRoot, "diagnostics");
  mkdirSync(dir, { recursive: true });
  const base = join(dir, name.replace(/[^\w.-]+/g, "-").slice(0, 100));
  try {
    writeFileSync(`${base}.png`, Buffer.from(await app.session.takeScreenshot(), "base64"));
  } catch (err) {
    console.warn(`no screenshot for ${name}: ${err}`);
  }
  try {
    writeFileSync(`${base}.xml`, await app.session.getPageSource());
  } catch (err) {
    console.warn(`no page source for ${name}: ${err}`);
  }
}
