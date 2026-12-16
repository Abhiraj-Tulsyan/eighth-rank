/** Exercise failure paths with fake seats so a red test never leaves real ports open. */
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { type App, AppDriver } from "./driver";
import { SEAT_PORTS, startOnline } from "./online";

const mocks = vi.hoisted(() => ({ stop: vi.fn(async () => {}), close: vi.fn(async () => {}) }));
vi.mock("../scripts/online/relay.mjs", async (orig) => ({
  ...(await orig<object>()),
  startRelay: async () => ({ port: 1, stop: mocks.stop, removeSecrets: vi.fn() }),
}));
vi.mock("../scripts/online/chaos-proxy.mjs", () => ({
  startChaosProxy: async () => ({ port: 2, close: mocks.close }),
}));
vi.mock("../scripts/online/processes.mjs", async (orig) => ({
  ...(await orig<object>()),
  processesOf: () => [],
}));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("finishes every seat launch before cleaning up a failed three-app start", async () => {
  const closed: unknown[] = [];
  let ready!: () => void;
  const pending = new Promise<void>((done) => {
    ready = done;
  });
  vi.spyOn(AppDriver.prototype, "launchApp").mockImplementation(async function (this: AppDriver) {
    if (this.port === SEAT_PORTS.B.port) throw Error("B failed to launch");
    if (this.port === SEAT_PORTS.C.port) await pending;
    return { port: this.port } as unknown as App;
  });
  vi.spyOn(AppDriver.prototype, "closeApp").mockImplementation(async (app) => {
    closed.push(app);
  });
  const result = expect(startOnline({ third: true })).rejects.toThrow("B failed to launch");
  await new Promise<void>((done) => setImmediate(done));
  const premature = closed.length;
  ready();
  await result;
  expect(premature).toBe(0);
  expect(closed).toEqual([{ port: SEAT_PORTS.A.port }, undefined, { port: SEAT_PORTS.C.port }]);
  expect(mocks.close).toHaveBeenCalledTimes(3);
  expect(mocks.stop).toHaveBeenCalledOnce();
});

it("waits for in-progress online cleanup when two callers stop the same test", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((done) => {
    finish = done;
  });
  vi.spyOn(AppDriver.prototype, "launchApp").mockResolvedValue({} as App);
  const close = vi.spyOn(AppDriver.prototype, "closeApp").mockReturnValue(pending);
  const run = await startOnline();
  const first = run.stop();
  let done = false;
  const second = run.stop().then(() => {
    done = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const premature = done;
  finish();
  await Promise.all([first, second]);
  expect(premature).toBe(false);
  expect(close).toHaveBeenCalledTimes(2);
  expect(mocks.stop).toHaveBeenCalledOnce();
});

it("cleans up even when the timed test body never calls stop", async () => {
  // Test-finished hooks run in reverse registration order, after afterEach.
  const closed: number[] = [];
  onTestFinished(() => {
    expect(closed).toEqual([SEAT_PORTS.A.port, SEAT_PORTS.B.port]);
  });
  const launch = vi.spyOn(AppDriver.prototype, "launchApp").mockResolvedValue({} as App);
  const close = vi.spyOn(AppDriver.prototype, "closeApp").mockImplementation(async function (
    this: AppDriver,
  ) {
    closed.push(this.port);
  });
  onTestFinished(() => {
    launch.mockRestore();
    close.mockRestore();
  });
  await startOnline();
});
