/** These tests simulate an unresponsive webview without starting any processes. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { remote } from "webdriverio";
import { type App, AppDriver, MAIN_PORTS } from "./driver";

vi.mock("webdriverio", () => ({ remote: vi.fn() }));

function fixture() {
  const driver = new AppDriver(MAIN_PORTS);
  Object.assign(driver, { driver: {} });
  const stop = vi.spyOn(driver, "stopDriver").mockResolvedValue(undefined);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const app = { deleteSession: vi.fn(() => pending) } as unknown as App;
  return { driver, stop, app, finish };
}

describe("desktop test isolation", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stops a hung driver well before the 90-second cleanup hook expires", async () => {
    vi.useFakeTimers();
    const { driver, app, stop, finish } = fixture();
    const closing = driver.closeApp(app);
    await vi.advanceTimersByTimeAsync(10_001);
    const stoppedInTime = stop.mock.calls.length;
    finish();
    await closing;
    expect(stoppedInTime).toBe(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a previous test finishing shutdown cannot stop the replacement driver", async () => {
    const { driver, app, stop, finish } = fixture();
    const closing = driver.closeApp(app);
    // The next test started another process before the old request returned.
    Object.assign(driver, { driver: {} });
    finish();
    await closing;
    expect(stop).not.toHaveBeenCalled();
  });

  it("both overlapping closes wait for the old driver to release its ports", async () => {
    const { driver, app, finish, stop } = fixture();
    let release!: () => void;
    const stopping = new Promise<void>((done) => {
      release = done;
    });
    stop.mockImplementation(() => {
      Object.assign(driver, { driver: null, stopping });
      return stopping;
    });
    const first = driver.closeApp(app);
    let done = false;
    const second = driver.closeApp(app).then(() => {
      done = true;
    });
    // Both closes began before the first deleteSession response.
    finish();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const premature = done;
    release();
    await Promise.all([first, second]);
    expect(premature).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does not send cleanup from a failed startup to a driver that has already stopped", async () => {
    const { driver, app, stop, finish } = fixture();
    Object.assign(driver, { driver: null });
    finish();
    await driver.closeApp(app);
    expect(app.deleteSession).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("releases the ports when WebDriver cannot open the app", async () => {
    const { driver, stop } = fixture();
    vi.spyOn(driver, "startDriver").mockResolvedValue(undefined);
    vi.mocked(remote).mockRejectedValueOnce(Error("open failed"));
    await expect(driver.launchApp("test-profile")).rejects.toThrow("open failed");
    expect(remote).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionRetryCount: 0,
        connectionRetryTimeout: 30_000,
      }),
    );
    expect(stop).toHaveBeenCalledOnce();
  });

  it("never relaunches an old profile when teardown interrupts a restart", async () => {
    const { driver, app, stop, finish } = fixture();
    Object.assign(driver, { currentHome: "test-profile" });
    let stopped!: () => void;
    let stopping!: () => void;
    const pending = new Promise<void>((done) => {
      stopped = done;
    });
    const started = new Promise<void>((done) => {
      stopping = done;
    });
    stop.mockImplementation(async () => {
      Object.assign(driver, { driver: null });
      stopping();
      await pending;
    });
    const launch = vi.spyOn(driver, "launchApp").mockResolvedValue(app);
    finish();
    const restart = driver.restartApp(app);
    await started;
    const cleanup = driver.closeApp(app);
    stopped();
    await cleanup;
    await expect(restart).rejects.toThrow(/restart/);
    expect(launch).not.toHaveBeenCalled();
  });

  it("cleans up a failed engine start and preserves the original error", async () => {
    const { driver, app, stop, finish } = fixture();
    vi.spyOn(driver, "startDriver").mockResolvedValue(undefined);
    const screenshot = vi.spyOn(driver, "saveScreenshot").mockResolvedValue(undefined);
    Object.assign(app, { waitUntil: vi.fn().mockRejectedValue(Error("engine failed")) });
    vi.mocked(remote).mockResolvedValueOnce(app);
    finish();
    await expect(driver.launchApp("test-profile")).rejects.toThrow("engine failed");
    expect(screenshot).toHaveBeenCalledWith(app, "start");
    expect(app.deleteSession).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("releases the driver immediately on normal close and clears the timeout", async () => {
    vi.useFakeTimers();
    const { driver, app, stop, finish } = fixture();
    finish();
    await driver.closeApp(app);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
