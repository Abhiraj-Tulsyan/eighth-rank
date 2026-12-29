/**
 * Drives the real desktop app (the built binary, its real webview and the
 * real Stockfish) through tauri-driver, the WebDriver server Tauri provides.
 * Linux: WebKitGTK through WebKitWebDriver. Windows: WebView2 through
 * msedgedriver, from a process that is not elevated (see `elevatedHint`).
 * (macOS has no WebDriver for its webview.)
 *
 * Every run uses a fresh, temporary data folder, so the owner's games and
 * settings are never touched.
 */
import { type ChildProcess, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TestRunner } from "vitest";
import { remote } from "webdriverio";
import { portOpen, startGroup, stopGroup, waitFor } from "../scripts/online/processes.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXE = process.platform === "win32" ? "eighth-rank.exe" : "eighth-rank";
export const APP_BINARY = process.env.APP_BINARY ?? join(ROOT, "src-tauri", "target", "debug", EXE);
/**
 * The ports of the main driver: tauri-driver's own, and the native driver it
 * starts and relays to (WebKitWebDriver, msedgedriver). E2E_APP_DRIVER_PORT
 * moves both (the native one is the next port), for a checkout that must stay
 * off another run's ports.
 */
const mainPort = Number(process.env.E2E_APP_DRIVER_PORT ?? 4444);
export const MAIN_PORTS = { port: mainPort, nativePort: mainPort + 1 } as const;

export type App = WebdriverIO.Browser;

/**
 * Every app run gets its own new, empty folder for its data (database, logs,
 * WebKitGTK files), under E2E_APP_TMP (CI sets it, to upload on failure) or
 * the system temp folder. E2E_APP_TMP is separate from TEMP on purpose: on
 * Windows, Microsoft's WebDriver keeps its own profile in TEMP.
 * A fresh folder per test means no test sees another's games or settings.
 */
const tempRoot = process.env.E2E_APP_TMP ?? tmpdir();
mkdirSync(tempRoot, { recursive: true });

export function freshDataHome(): string {
  return mkdtempSync(join(tempRoot, "eighth-rank-e2e-"));
}

/**
 * With E2E_APP_TIMINGS set (CI sets it), how long each part of starting and
 * stopping the app took is printed, to see where a slow machine spends it.
 */
async function timed<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.env.E2E_APP_TIMINGS) return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    console.warn(`[real-app timing] ${label}: ${Math.round(performance.now() - start)} ms`);
  }
}

// A frozen webview can ignore both screenshot and deleteSession. Leave the
// teardown hook enough time to stop the driver and release its ports.
async function cleanupRequest<T>(request: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error("timed out after 10 s")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs in the page: keeps what it writes to its console from now on, its errors and what each
 * press hits, for `failureNotes` (WebKitWebDriver has no command that gives them).
 */
export function keepConsole(): void {
  const kept: string[] = [];
  Object.assign(window, { e2eConsole: kept });
  const keep = (kind: string, ...said: unknown[]) =>
    kept.push(`${new Date().toISOString()} ${kind}: ${said.map(String).join(" ")}`);
  for (const kind of ["log", "info", "warn", "error"] as const) {
    // biome-ignore lint/suspicious/noConsole: what it says is kept here, and still goes to the console
    const write = console[kind].bind(console);
    console[kind] = (...said: unknown[]) => {
      keep(kind, ...said);
      write(...said);
    };
  }
  addEventListener("error", (event) => keep("uncaught", event.message));
  addEventListener("unhandledrejection", (event) => keep("unhandled rejection", event.reason));
  addEventListener(
    "pointerdown",
    (event) => keep("pressed", (event.target as Element).outerHTML.slice(0, 200)),
    true,
  );
}

/**
 * Runs in the page: what a failed test needs besides its picture. The element it looked for last (its
 * HTML, whether it can be used, where it is and what a click there would hit), `keepConsole`'s, the page.
 */
export function failureNotes(selector: string): string {
  const tag = (el: Element | null) => el?.outerHTML.slice(0, 500) ?? "nothing";
  const state = () => {
    const el = selector.startsWith("/")
      ? (document.evaluate(selector, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE)
          .singleNodeValue as Element | null)
      : document.querySelector(selector);
    if (!el) return "It is not in the page.";
    const { x, y, width, height } = el.getBoundingClientRect();
    return [
      tag(el),
      `${el.matches(":disabled") ? "disabled" : "not disabled"}, ${width} × ${height} at ${x}, ${y}`,
      `At its centre: ${tag(document.elementFromPoint(x + width / 2, y + height / 2))}`,
    ].join("\n");
  };
  let looked: string;
  try {
    looked = state();
  } catch (err) {
    looked = String(err);
  }
  const kept = (window as { e2eConsole?: string[] }).e2eConsole ?? ["(not kept: the page was loaded again)"];
  return [
    `Looked for last: ${selector}\n${looked}`,
    `Console, errors and presses:\n${kept.join("\n")}`,
    `The page:\n${document.body.outerHTML}`,
  ].join("\n\n");
}

// A closing driver can refuse connections while the OS still holds its
// address. Probe the operation the next driver needs (Windows error 10048).
function canBind(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = createServer((socket) => socket.destroy());
    probe.once("error", () => done(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
  });
}

// Several online windows launch together on one display. Activate each
// setup button in its own page. Single-app tests still exercise real clicks.
async function activateStartupButton(app: App, button: WebdriverIO.Element): Promise<void> {
  if (process.env.E2E_APP_ONLINE === "1") {
    await app.execute((element) => (element as HTMLButtonElement).click(), button);
  } else {
    await button.click();
  }
}

/**
 * Answers the name question of a first start (src/features/settings/NameAsk.tsx):
 * `name` typed and saved, or Skip. Each button is pressed once it can be (the
 * dialog fades in), and the dialog must close.
 *
 * The waits fit the slowest start measured: the sessions tests start four apps
 * at once, and on CI's four cores with software drawing the question took 4.5 s
 * (median) to 14.4 s (a slower machine, run 50388140358) to appear (#64).
 */
const FIRST_SCREEN_MS = 30_000;
const NEXT_STEP_MS = 15_000;

async function answerName(app: App, name: string | undefined): Promise<void> {
  const ask = await app.$('[data-testid="name-ask"]');
  await ask.waitForExist({
    timeout: FIRST_SCREEN_MS,
    timeoutMsg: "your name was not asked at the first start",
  });
  if (name !== undefined) {
    const input = await app.$('[data-testid="name-ask-input"]');
    await input.waitForClickable({
      timeout: FIRST_SCREEN_MS,
      timeoutMsg: "the name field never became usable",
    });
    await input.setValue(name);
    await app.waitUntil(async () => (await input.getValue()) === name, {
      timeout: NEXT_STEP_MS,
      timeoutMsg: "the first-start name field did not contain the requested name",
    });
  }
  const button = await app.$(`[data-testid="name-ask-${name !== undefined ? "save" : "skip"}"]`);
  await button.waitForClickable({
    timeout: FIRST_SCREEN_MS,
    timeoutMsg: "the name question's button never became usable",
  });
  await waitUntilStill(app, button, "the name question");
  await activateStartupButton(app, button);
  await app.waitUntil(() => app.execute(() => !document.querySelector('[data-testid="name-ask"]')), {
    timeout: NEXT_STEP_MS,
    timeoutMsg: `the name question did not close after ${name === undefined ? "Skip" : "Save"}`,
  });
}

/**
 * One tauri-driver and the app it launches. The tests use one on the main
 * ports; online play runs two side by side, each on ports of its own
 * (e2e-app/online.ts), which E3 in docs/online-testing.md proved works.
 */
export class AppDriver {
  readonly port: number;
  readonly nativePort: number;
  /** The app this driver launches. */
  readonly binary: string;
  private driver: ChildProcess | null = null;
  private stopping?: Promise<void>;
  private closed = 0;
  /** The data home of the app tauri-driver launches now. */
  private currentHome: string | null = null;
  private currentEnv: Record<string, string> = {};
  /** The selector the running app was asked for last. */
  private lookedFor = "";

  constructor(ports: { port: number; nativePort: number }, binary: string = APP_BINARY) {
    this.port = ports.port;
    this.nativePort = ports.nativePort;
    this.binary = binary;
  }

  async portsAvailable() {
    return (await Promise.all([this.port, this.nativePort].map(canBind))).every(Boolean);
  }
  private allOpen = async () =>
    (await Promise.all([this.port, this.nativePort].map(portOpen))).every(Boolean);

  /** The process id of tauri-driver, whose process group holds the app and its engines (Unix). */
  get driverPid(): number | undefined {
    return this.driver?.pid;
  }

  /** The running app's data folder (the app's own switch: DATA_DIR_ENV in src-tauri/src/lib.rs). */
  appDataDir(): string {
    if (!this.currentHome) throw new Error("no app has been launched");
    return join(this.currentHome, "data");
  }

  /** The data home of the app launched last (its data folder is `data` inside). */
  dataHome(): string {
    if (!this.currentHome) throw new Error("no app has been launched");
    return this.currentHome;
  }

  /**
   * Starts tauri-driver for apps that use `dataHome`. The folder is passed in
   * the environment the driver gives the app, so a new folder means a new driver.
   */
  async startDriver(dataHome: string, extraEnv: Record<string, string> = {}): Promise<void> {
    if (
      this.driver &&
      this.currentHome === dataHome &&
      JSON.stringify(extraEnv) === JSON.stringify(this.currentEnv)
    )
      return;
    await timed("start tauri-driver", () => this.startNewDriver(dataHome, extraEnv));
  }

  private async startNewDriver(dataHome: string, extraEnv: Record<string, string>): Promise<void> {
    const closed = this.closed;
    await this.stopDriver();
    if (!(await this.portsAvailable()))
      throw new Error(`cannot bind driver ports ${this.port} and ${this.nativePort}`);
    if (this.closed !== closed) throw new Error("Test ended during driver startup");
    this.currentHome = dataHome;
    this.currentEnv = extraEnv;
    const dataDir = join(dataHome, "data");
    const tauriDriver = process.env.TAURI_DRIVER ?? "tauri-driver";
    this.driver = startGroup(
      tauriDriver,
      ["--port", String(this.port), "--native-port", String(this.nativePort)],
      {
        stdio: ["ignore", "inherit", "inherit"],
        env: {
          ...process.env,
          // Works on every OS (Windows ignores APPDATA when finding the data folder).
          EIGHTH_RANK_DATA_DIR: dataDir,
          // Never ask GitHub for updates from a test (src-tauri/src/updates.rs, NO_CHECK_ENV).
          EIGHTH_RANK_NO_UPDATE_CHECK: "1",
          // WebKitGTK's own files on Linux.
          XDG_DATA_HOME: dataHome,
          XDG_CACHE_HOME: join(dataHome, "cache"),
          // A test's own settings for the app (e.g. the error reports' test mode).
          ...extraEnv,
        },
      },
    );
    const owner = this.driver;
    // Ready when both listen: a session asked for before the native driver is up
    // is relayed to nothing ("Connection refused", then UND_ERR_SOCKET).
    for (let i = 0; i < 100; i++) {
      const ready = await this.allOpen();
      if (this.driver !== owner) throw new Error("Test ended during driver startup");
      if (ready) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (this.driver === owner) await this.stopDriver();
    throw new Error("tauri-driver did not start (is WebKitWebDriver / msedgedriver installed?)");
  }

  /** Stops tauri-driver and everything it started: the webdriver, the app and its engines. */
  async stopDriver(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.driver) return;
    this.stopping = timed("stop tauri-driver", () => this.stopCurrentDriver());
    try {
      await this.stopping;
    } finally {
      this.stopping = undefined;
    }
  }

  private async stopCurrentDriver(): Promise<void> {
    const old = this.driver;
    this.driver = null;
    if (old?.pid === undefined) return;
    // On Windows allow immediate forced shutdown, as before. On Unix
    // give the group time to exit cleanly before escalating.
    await stopGroup(old, process.platform === "win32" ? { graceMs: 0 } : {});
    await waitFor(
      async () => (old.exitCode !== null || old.signalCode !== null) && (await this.portsAvailable()),
      `driver ${old.pid} to exit and release ports ${this.port} and ${this.nativePort}`,
      8_000,
    );
  }

  /**
   * Launches the app, by default on a new, empty data folder, and waits until
   * its engine is ready. Never leaves an app running if that fails. A new data
   * folder is a first start: your name is asked (saved as `name` when given,
   * else Skip), then the one-time voice download is offered, and answered "Not
   * now" (most tests need no voice pack); `restartApp` reopens the same
   * folder, where neither is asked again.
   */
  async launchApp(
    dataHome: string = freshDataHome(),
    firstStart = true,
    extraEnv: Record<string, string> = {},
    name?: string,
  ): Promise<App> {
    await this.startDriver(dataHome, extraEnv);
    const owner = this.driver;
    const app = await timed("open the app (WebDriver session)", () =>
      remote({
        hostname: "127.0.0.1",
        port: this.port,
        // The first WebView2 start on a cold Windows runner took over 80 s
        // across failed launches in run 50125527127. Allow one slow POST
        // /session, without relaunching or widening normal command timeouts.
        connectionRetryTimeout: process.platform === "win32" ? 105_000 : 30_000,
        connectionRetryCount: 0,
        logLevel: "warn",
        capabilities: { "tauri:options": { application: this.binary } } as WebdriverIO.Capabilities,
      }).catch(async (err: unknown) => {
        if (this.driver === owner) await this.stopDriver();
        const hint = elevatedHint();
        if (hint && err instanceof Error) err.message += hint;
        throw err;
      }),
    );
    try {
      app.options.connectionRetryTimeout = 30_000;
      // An element is asked for by `using` and `value`; helpers such as `text` pass a script its selector.
      app.on("command", ({ body }) => {
        const { using, value, args } = (body ?? {}) as { using?: string; value?: string; args?: unknown[] };
        const asked = using ? value : args?.[0];
        if (typeof asked === "string") this.lookedFor = asked;
      });
      await app.execute(keepConsole);
      await timed("engine ready", () =>
        app.waitUntil(async () => (await text(app, '[data-testid="engine-status"]')).endsWith("ready"), {
          timeout: 30_000,
          timeoutMsg: "the engine did not become ready",
        }),
      );
      if (firstStart) {
        await timed("the name question", () => answerName(app, name));
        const notNow = await app.$('//*[@data-testid="voice-offer"]//button[normalize-space(.)="Not now"]');
        await notNow.waitForClickable({ timeout: 10_000, timeoutMsg: "the voice download was not offered" });
        // It slides in when it opens, late on a busy computer: a click sent while it moves can miss
        // (seen on CI: the offer stayed open, its answer never saved).
        await waitUntilStill(app, notNow, "the voice offer");
        await activateStartupButton(app, notNow);
        await app.waitUntil(() => app.execute(() => !document.querySelector('[data-testid="voice-offer"]')), {
          timeout: 5_000,
          timeoutMsg: "the voice offer did not close",
        });
      }
    } catch (err) {
      if (this.driver === owner) await this.dispose(app, "start");
      throw err;
    }
    return app;
  }

  /**
   * A screenshot of the app, saved in its data folder as `failed-<what>.png`, and its
   * `failureNotes` beside it as `.txt` (CI uploads the tests' data folders when a run fails).
   * Never throws, and gives up on each after 10 s (a hung window): what is missing must not
   * hide, or hold up, the failure it was saved for.
   */
  async saveFailure(app: App, what: string): Promise<void> {
    if (!this.currentHome) return;
    const file = join(this.currentHome, `failed-${what.replace(/[^\w-]+/g, "-").slice(0, 80)}`);
    for (const [ending, read] of [
      [".png", async () => Buffer.from(await app.takeScreenshot(), "base64")],
      [".txt", () => app.execute(failureNotes, this.lookedFor)],
    ] as const) {
      try {
        writeFileSync(file + ending, await cleanupRequest<string | Buffer>(read()));
        console.warn(`[real-app] saved from the failure: ${file}${ending}`);
      } catch (err) {
        console.warn(`[real-app] not saved from the failure: ${file}${ending}: ${String(err)}`);
      }
    }
  }

  /**
   * Closes the app and everything tauri-driver started (webdriver, app, engines).
   * After a failed test, the app as the test left it is saved first (`saveFailure`).
   */
  async closeApp(app: App | undefined): Promise<void> {
    this.closed++;
    const test = TestRunner.getCurrentTest();
    await this.dispose(app, test?.result?.state === "fail" ? test.name : undefined);
  }

  private async dispose(app: App | undefined, failed?: string): Promise<void> {
    // A timed-out Vitest hook can resume after another test has begun.
    // It owns only the child process it started closing.
    const owner = this.driver;
    if (!owner) return this.stopping;
    try {
      if (app && failed) await this.saveFailure(app, failed);
      if (app && this.driver === owner)
        await timed("close the app (end the session)", () => cleanupRequest(app.deleteSession()));
    } catch (err) {
      console.warn(`[real-app] ending the session failed, stopping its driver: ${String(err)}`);
    } finally {
      if (this.driver === owner) await this.stopDriver();
      // Another close may have detached the child while we awaited the webview.
      else if (!this.driver) await this.stopping;
    }
  }

  /** Closes the app and opens it again on the same data folder, with the same settings: a restart. */
  async restartApp(app: App): Promise<App> {
    const home = this.currentHome;
    if (!home || !this.driver) throw new Error("no app to restart");
    const env = this.currentEnv;
    const closed = this.closed;
    await this.dispose(app);
    if (this.closed !== closed || this.driver || this.currentHome !== home)
      throw new Error("The test ended or its driver was replaced during restart");
    return this.launchApp(home, false, env);
  }
}

/**
 * Why a session could not start, when it is this: on Windows, a process
 * running as administrator (High integrity) starts the app elevated too, and
 * WebView2 150+ then ignores the WEBVIEW2_* variables msedgedriver starts it
 * with (learn.microsoft.com/microsoft-edge/webview2/concepts/security), so
 * the app never opens its debugging port and the session times out. GitHub's
 * Windows runners run as administrator: CI runs the tests through
 * `gsudo --integrity Medium` (.github/workflows/real-app-windows.yml).
 */
function elevatedHint(): string {
  if (process.platform !== "win32") return "";
  const groups = spawnSync("whoami", ["/groups"], { encoding: "utf8" }).stdout ?? "";
  if (!groups.includes("S-1-16-12288")) return ""; // the High Mandatory Level
  return (
    "\n(This runs as administrator, so WebView2 ignores the settings msedgedriver starts the app" +
    " with. Run the tests from a terminal that is not elevated, as CI does with gsudo --integrity Medium.)"
  );
}

/** The driver every test uses, on the main ports (4444/4445). */
const main = new AppDriver(MAIN_PORTS);

/** The running app's data folder (the app's own switch: DATA_DIR_ENV in src-tauri/src/lib.rs). */
export const appDataDir = (): string => main.appDataDir();

/** Starts tauri-driver for apps that use `dataHome` (see AppDriver.startDriver). */
export const startDriver = (dataHome: string, extraEnv: Record<string, string> = {}): Promise<void> =>
  main.startDriver(dataHome, extraEnv);

/** Stops tauri-driver and everything it started: the webdriver, the app and its engines. */
export const stopDriver = (): Promise<void> => main.stopDriver();

/** Text of the first element matching `selector`, read in the page (WebKitGTK's getText can return ""). */
export async function text(app: App, selector: string): Promise<string> {
  return app.execute((sel: string) => document.querySelector(sel)?.textContent ?? "", selector);
}

/** Launches the app (see AppDriver.launchApp). */
export const launchApp = (
  dataHome: string = freshDataHome(),
  firstStart = true,
  extraEnv: Record<string, string> = {},
  name?: string,
): Promise<App> => main.launchApp(dataHome, firstStart, extraEnv, name);

/** Closes the app and everything tauri-driver started (webdriver, app, engines). */
export const closeApp = (app: App | undefined): Promise<void> => main.closeApp(app);

/** Closes the app and opens it again on the same data folder: a restart. */
export const restartApp = (app: App): Promise<App> => main.restartApp(app);

/** Centre of a square relative to the board's centre (what WebdriverIO's click offsets use). */
async function squareOffset(app: App, square: string): Promise<{ x: number; y: number }> {
  const board = await app.$('[data-testid="board"]');
  const size = await board.getSize();
  const flipped = (await board.getAttribute("data-orientation")) === "black";
  const file = square.charCodeAt(0) - "a".charCodeAt(0);
  const rank = Number(square[1]) - 1;
  const col = flipped ? 7 - file : file;
  const row = flipped ? rank : 7 - rank;
  const cell = size.width / 8;
  return {
    x: Math.round((col + 0.5) * cell - size.width / 2),
    y: Math.round((row + 0.5) * cell - size.height / 2),
  };
}

/** Clicks these squares on the board, one after the other. */
export async function clickSquares(app: App, ...squares: string[]): Promise<void> {
  const board = await app.$('[data-testid="board"]');
  for (const square of squares) await board.click(await squareOffset(app, square));
}

/** WebKitGTK's driver leaves the right button pressed after pointerUp.
 * Use chessground's equivalent Shift-drag. Playwright covers the right button. */
export async function drawOnBoard(app: App, from: string, to = from) {
  await boardTakesClicks(app, [from, to]);
  const origin = await app.$('[data-testid="board"]');
  const start = await squareOffset(app, from);
  const end = await squareOffset(app, to);
  const pointer = { id: "drawing" };
  try {
    await app.action("key").down("\uE008").perform(true);
    await app
      .action("pointer", pointer)
      .move({ origin, ...start })
      .down()
      .move({ origin, ...end, duration: 120 })
      .perform(true);
    // Chessground records the destination on a frame, even for a circle.
    // Let one complete frame pass after the last pointer event.
    await app.execute(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    await app.action("pointer", pointer).up().perform(true);
  } finally {
    await app.releaseActions();
  }
}

/** The moves in the move list, in order. */
export async function moves(app: App): Promise<string[]> {
  return app.execute(() =>
    [...document.querySelectorAll('[aria-label="Moves"] [data-ply]')].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent ?? "",
    ),
  );
}

/** The moves on the analysis board, main line and side lines, in the order shown. */
export async function treeMoves(app: App): Promise<string[]> {
  return app.execute(() =>
    [...document.querySelectorAll('[aria-label="Moves"] [data-node]')].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent ?? "",
    ),
  );
}

/**
 * Waits until a click on each of `squares` reaches the board, not something
 * over it: a dialog that has just closed fades out over the board, and a
 * click sent meanwhile goes to its overlay and is lost.
 */
async function boardTakesClicks(app: App, squares: string[]): Promise<void> {
  const reached = () =>
    app.execute((names: string[]) => {
      const board = document.querySelector('[data-testid="board"]');
      if (!board) return false;
      board.scrollIntoView({ block: "nearest", inline: "nearest" }); // as WebDriver does before a click
      const r = board.getBoundingClientRect();
      const flipped = board.getAttribute("data-orientation") === "black";
      return names.every((name) => {
        const file = name.charCodeAt(0) - "a".charCodeAt(0);
        const rank = Number(name[1]) - 1;
        const col = flipped ? 7 - file : file;
        const row = flipped ? rank : 7 - rank;
        const hit = document.elementFromPoint(
          r.x + ((col + 0.5) * r.width) / 8,
          r.y + ((row + 0.5) * r.height) / 8,
        );
        return hit !== null && board.contains(hit);
      });
    }, squares);
  await app.waitUntil(reached, {
    timeout: 5_000,
    timeoutMsg: `something is over the board at ${squares.join(" and ")}: clicks there do not reach it`,
  });
}

/**
 * Waits until `element` has stopped moving (a dialog slides in when it
 * opens): a click sent while it moves lands where it was, and misses.
 */
export async function waitUntilStill(app: App, element: WebdriverIO.Element, what: string): Promise<void> {
  const where = async () => JSON.stringify(await element.getLocation());
  await app.waitUntil(
    async () => {
      const before = await where();
      await new Promise((r) => setTimeout(r, 150));
      return before === (await where());
    },
    { timeout: 10_000, timeoutMsg: `${what} kept moving` },
  );
}

/**
 * Clicks the piece, then its destination, and waits until the move is
 * recorded (in the game's move list, or with `count = treeMoves` on the
 * analysis board).
 */
export async function playMove(app: App, from: string, to: string, count = moves): Promise<void> {
  const before = (await count(app)).length;
  await boardTakesClicks(app, [from, to]);
  await clickSquares(app, from, to);
  await app.waitUntil(async () => (await count(app)).length > before, {
    timeout: 5_000,
    timeoutMsg: `the move ${from}-${to} was not played`,
  });
}

export async function clickButton(app: App, name: string): Promise<void> {
  const button = await app.$(`//button[normalize-space(.)="${name}"]`);
  await button.waitForClickable({ timeout: 10_000 });
  await button.click();
}
