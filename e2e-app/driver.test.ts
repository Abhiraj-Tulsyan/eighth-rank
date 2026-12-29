/** Exercise driver cleanup without starting any app or driver processes. */
import { once } from "node:events";
import { createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { remote } from "webdriverio";
import * as processes from "../scripts/online/processes.mjs";
import { type App, AppDriver, drawOnBoard, MAIN_PORTS } from "./driver";

vi.mock("webdriverio", () => ({ remote: vi.fn() }));

function fixture() {
  const driver = new AppDriver(MAIN_PORTS);
  Object.assign(driver, { driver: {} });
  const stop = vi.spyOn(driver, "stopDriver").mockResolvedValue(undefined);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const app = { deleteSession: vi.fn(() => pending), on: vi.fn(), execute: vi.fn() } as unknown as App;
  return { driver, stop, app, finish };
}

/** A slow board has not seen the destination until it has had a frame to draw it. */
function drawingFixture() {
  const events: string[] = [];
  const board = { getSize: () => ({ width: 400 }), getAttribute: () => "white" };
  const action = (type: string, options?: { id: string }) => {
    let command: string | undefined;
    return {
      move() {
        return this;
      },
      pause() {
        return this;
      },
      down(key?: string) {
        command = key === "\uE008" ? "Shift down" : "down";
        return this;
      },
      up() {
        command = "up";
        return this;
      },
      perform(skipRelease = false) {
        if (command) events.push(`${options?.id ?? type} ${command}`);
        if (!skipRelease) events.push("release");
      },
    };
  };
  const app = {
    $: () => board,
    waitUntil: vi.fn(), // No overlay in this fixture.
    action,
    actions: (actions: { perform(skipRelease: boolean): void }[]) => {
      for (const input of actions) input.perform(true);
      events.push("release");
    },
    execute: (fn: () => Promise<void>) => fn(),
    releaseActions: () => events.push("release"),
  } as unknown as App;
  return { app, events };
}

describe("desktop test isolation", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the same pointer down until the slow board can process a circle", async () => {
    const { app, events } = drawingFixture();
    vi.stubGlobal("requestAnimationFrame", (paint: FrameRequestCallback) => {
      setImmediate(() => {
        events.push("frame");
        paint(0);
      });
    });
    await drawOnBoard(app, "c6");
    expect(events).toEqual(["key Shift down", "drawing down", "frame", "frame", "drawing up", "release"]);
  });

  it("releases Shift and the pointer even if drawing an arrow is interrupted", async () => {
    const { app, events } = drawingFixture();
    vi.stubGlobal("requestAnimationFrame", () => {
      throw Error("webview closed");
    });
    await expect(drawOnBoard(app, "c6", "d4")).rejects.toThrow("webview closed");
    expect(events).toEqual(["key Shift down", "drawing down", "release"]);
  });

  it.each(["port", "nativePort"] as const)(
    "requires a successful bind on %s even when connections are refused",
    async (key) => {
      const [port, nativePort] = await processes.freePorts(2);
      if (!port || !nativePort) throw Error("Missing test ports");
      const driver = new AppDriver({ port, nativePort });
      // A closing socket can refuse connections before the address is
      // reusable. Simulate the refusal and keep a real bind on this port.
      // Windows can reuse the local port of an outgoing connection.
      vi.spyOn(processes, "portOpen").mockResolvedValue(false);
      const held = createServer((socket) => socket.destroy());
      try {
        held.listen(driver[key], "127.0.0.1");
        await once(held, "listening");
        expect(await driver.portsAvailable()).toBe(false);
      } finally {
        await new Promise<void>((resolve) => held.close(() => resolve()));
      }
      expect(await driver.portsAvailable()).toBe(true);
    },
  );

  it("waits for both driver exit and a successful bind before finishing teardown", async () => {
    vi.useFakeTimers();
    const driver = new AppDriver(MAIN_PORTS);
    // Keep the simulated PID outside the OS range even if a mock is missing.
    const old = { pid: 2 ** 32, exitCode: null as number | null, signalCode: null };
    Object.assign(driver, { driver: old });
    const stop = vi.spyOn(processes, "stopGroup").mockResolvedValue(undefined);
    const free = vi.spyOn(driver, "portsAvailable").mockResolvedValueOnce(false).mockResolvedValue(true);
    let done = false;
    const closing = driver.stopDriver().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stop).toHaveBeenCalledOnce();
    expect(free).not.toHaveBeenCalled();
    expect(done).toBe(false);
    old.exitCode = 0;
    await vi.advanceTimersByTimeAsync(100);
    expect(free).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await closing;
    expect(free).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a stuck port during teardown instead of handing it to another test", async () => {
    vi.useFakeTimers();
    const driver = new AppDriver(MAIN_PORTS);
    Object.assign(driver, { driver: { pid: 2 ** 32, exitCode: 0, signalCode: null } });
    vi.spyOn(processes, "stopGroup").mockResolvedValue(undefined);
    vi.spyOn(driver, "portsAvailable").mockResolvedValue(false);
    const failed = expect(driver.stopDriver()).rejects.toThrow(/release ports/);
    await vi.advanceTimersByTimeAsync(9_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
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
        connectionRetryTimeout: process.platform === "win32" ? 105_000 : 30_000,
      }),
    );
    expect(stop).toHaveBeenCalledOnce();
  });

  it("allows a slow Windows session handshake once, then restores the normal command deadline", async () => {
    const { driver, app, finish } = fixture();
    vi.spyOn(driver, "startDriver").mockResolvedValue(undefined);
    vi.spyOn(driver, "saveFailure").mockResolvedValue(undefined);
    const options = { connectionRetryTimeout: 105_000 };
    const waitUntil = vi.fn(async () => {
      throw Error("stop before board checks");
    });
    Object.assign(app, { options, waitUntil });
    vi.mocked(remote).mockResolvedValueOnce(app);
    finish();
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    if (!original) throw Error("Missing platform");
    try {
      Object.defineProperty(process, "platform", { ...original, value: "win32" });
      await expect(driver.launchApp("test-profile")).rejects.toThrow("stop before board checks");
    } finally {
      Object.defineProperty(process, "platform", original);
    }
    expect(remote).toHaveBeenLastCalledWith(
      expect.objectContaining({ connectionRetryTimeout: 105_000, connectionRetryCount: 0 }),
    );
    expect(options.connectionRetryTimeout).toBe(30_000);
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(app.deleteSession).toHaveBeenCalledOnce();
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
    const saved = vi.spyOn(driver, "saveFailure").mockResolvedValue(undefined);
    Object.assign(app, { options: {}, waitUntil: vi.fn().mockRejectedValue(Error("engine failed")) });
    vi.mocked(remote).mockResolvedValueOnce(app);
    finish();
    await expect(driver.launchApp("test-profile")).rejects.toThrow("engine failed");
    expect(saved).toHaveBeenCalledWith(app, "start");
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
