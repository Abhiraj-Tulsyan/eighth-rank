/**
 * One copy of 8th Rank at a time on a data folder (src-tauri/src/one_copy.rs): a second one says
 * that 8th Rank is already open and touches nothing, while a copy that starts after a crash, or
 * while the old one is still closing, opens. The smoke test checks the same on macOS.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { remote } from "webdriverio";
import { APP_BINARY, type App, AppDriver, appDataDir, closeApp, launchApp, text } from "./driver";
import { appPid } from "./proc";

/** The second copy's driver, on ports of its own (as online play's app A). */
const second = new AppDriver({ port: 4460, nativePort: 4461 });
let app: App;
let other: App | undefined;

beforeEach(async () => {
  app = await launchApp();
});

afterEach(async () => {
  await second.closeApp(other);
  await closeApp(app);
  other = undefined;
});

/** How often the copies on this data folder wrote `what` in their log. */
const logged = (dataDir: string, what: string): number =>
  readdirSync(join(dataDir, "logs"))
    .map((file) => readFileSync(join(dataDir, "logs", file), "utf8").split(what).length - 1)
    .reduce((a, b) => a + b, 0);

const engineReady = async (a: App) => (await text(a, '[data-testid="engine-status"]')).endsWith("ready");

describe("one copy of 8th Rank at a time", () => {
  it("a second copy on the same data says that 8th Rank is already open, and its button closes it", async () => {
    const data = appDataDir();
    await second.startDriver(join(data, ".."));
    other = await remote({
      hostname: "127.0.0.1",
      port: second.port,
      connectionRetryTimeout: process.platform === "win32" ? 105_000 : 30_000,
      connectionRetryCount: 0,
      logLevel: "warn",
      capabilities: { "tauri:options": { application: APP_BINARY } } as WebdriverIO.Capabilities,
    });
    await expect.poll(() => text(other as App, "h1"), { timeout: 15_000 }).toBe("8th Rank is already open.");
    if (process.env.SCREENSHOTS) {
      mkdirSync("screenshots", { recursive: true });
      writeFileSync("screenshots/already-open.png", Buffer.from(await other.takeScreenshot(), "base64"));
    }
    // It opened no database and started no engine; the open copy goes on.
    expect(logged(data, "database ready")).toBe(1);
    expect(logged(data, "starting engine")).toBe(1);
    expect(await engineReady(app)).toBe(true);

    // The window can be gone before the click is answered.
    await (await other.$("button")).click().catch(() => undefined);
    const answers = () =>
      (other as App).getTitle().then(
        () => true,
        () => false,
      );
    await expect.poll(answers, { timeout: 10_000 }).toBe(false);
    expect(await engineReady(app)).toBe(true);
  });

  it("two copies on two data folders are both open", async () => {
    other = await second.launchApp();
    expect(await engineReady(app)).toBe(true);
    expect(await engineReady(other)).toBe(true);
  });

  it.runIf(process.platform === "linux")(
    "a copy started while the old one ends waits, then opens",
    async () => {
      const data = appDataDir();
      const old = appPid();
      const opening = second.launchApp(join(data, ".."), false); // resolves once its engine is ready
      await expect.poll(() => logged(data, "waiting for it to close"), { timeout: 20_000 }).toBe(1);
      process.kill(old, "SIGKILL"); // a crash: nothing but the system lets go of the lock
      other = await opening;
      expect(logged(data, "is already open")).toBe(0);
    },
  );

  it.runIf(process.platform === "linux")(
    "restarting itself, as after an update, it opens again",
    async () => {
      const old = appPid();
      // What the update's Restart button calls (src/features/updates/updater.ts).
      const restart = app.execute(() => {
        const { invoke } = (window as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string): void } })
          .__TAURI_INTERNALS__;
        invoke("plugin:process|restart");
      });
      await restart.catch(() => {}); // the app may be gone before the driver's answer (#181)
      await expect.poll(() => logged(appDataDir(), "database ready"), { timeout: 20_000 }).toBe(2);
      expect(appPid()).not.toBe(old);
      expect(logged(appDataDir(), "is already open")).toBe(0);
    },
  );
});
