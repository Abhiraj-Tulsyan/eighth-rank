/**
 * The check that no test leaves a real Stockfish running (src/test/setup.ts
 * runs it after every test and every file): every engine a test starts is
 * noted until it is stopped or exits, and one left running is stopped and
 * named.
 */
import type { ChildProcess } from "node:child_process";
import { afterAll, describe, expect, it, onTestFailed, onTestFinished, vi } from "vitest";
import { EngineConnection } from "@/engine/engineService";
import { NodeTransport, runningEngines, stockfishAvailable, stopEnginesLeftRunning } from "./nodeStockfish";

/** Starts a real Stockfish, stopped when the test ends: its process, its transport and its exit code. */
async function start(): Promise<{
  child: ChildProcess;
  transport: NodeTransport;
  exit: Promise<number | null>;
}> {
  const before = runningEngines();
  const transport = new NodeTransport();
  onTestFinished(() => transport.stop());
  let exited: (code: number | null) => void = () => {};
  const exit = new Promise<number | null>((resolve) => {
    exited = resolve;
  });
  await transport.start({ onLine: () => {}, onStderr: () => {}, onExit: (code) => exited(code) });
  const started = [...runningEngines()].filter((c) => !before.has(c));
  expect(started).toHaveLength(1);
  const [child] = started;
  if (!child) throw new Error("no engine started");
  return { child, transport, exit };
}

describe.skipIf(!stockfishAvailable)("real engines left running", () => {
  it("those started since are stopped and named; one running before is left alone", async () => {
    const earlier = await start();
    const before = runningEngines();
    const left = [await start(), await start()];
    expect(() => stopEnginesLeftRunning(before, "This test")).toThrow(
      `This test left Stockfish running (process ${left[0]?.child.pid}, ${left[1]?.child.pid}): ` +
        "close every engine it starts (connection.close() in a finally, or in onTestFinished)",
    );
    // Killed: no exit code.
    expect(await Promise.all(left.map((l) => l.exit))).toEqual([null, null]);
    expect(runningEngines()).toEqual(new Set([earlier.child]));
    expect(earlier.child.exitCode).toBeNull();
    // Nothing left now.
    expect(() => stopEnginesLeftRunning(before, "This test")).not.toThrow();
  });

  it("an engine closed, or one that quit by itself, is not left running", async () => {
    const before = runningEngines();
    const closed = await EngineConnection.connect(new NodeTransport());
    expect(runningEngines().size).toBe(before.size + 1);
    await closed.close();
    expect(runningEngines()).toEqual(before);
    const quit = await start();
    await quit.transport.send("quit");
    expect(await quit.exit).toBe(0);
    expect(runningEngines()).toEqual(before);
    expect(() => stopEnginesLeftRunning(before, "This test")).not.toThrow();
  });

  it("a line sent to an engine that just died does not fail the test run (an uncaught EPIPE)", async () => {
    const { child, transport, exit } = await start();
    child.kill("SIGKILL");
    // Dead, but Node cannot have noticed yet: nothing else runs meanwhile.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    await transport.send("isready");
    expect(await exit).toBeNull();
  });

  it("one started by a copy of this module loaded again (vi.resetModules) is in the same list", async () => {
    const before = runningEngines();
    vi.resetModules();
    const fresh = await import("./nodeStockfish");
    const transport = new fresh.NodeTransport();
    onTestFinished(() => transport.stop());
    await transport.start({ onLine: () => {}, onStderr: () => {}, onExit: () => {} });
    expect(fresh.runningEngines().size).toBe(before.size + 1);
    // The list setup.ts checks after every test.
    expect(runningEngines()).toEqual(fresh.runningEngines());
  });

  describe("setup.ts's check after every test", () => {
    // What the test below saw: that it ran, the engine it left running, and the error it failed with.
    let ran = false;
    let left: ChildProcess | undefined;
    let failure = "";
    afterAll(async () => {
      if (!ran) return;
      expect(failure).toBe(
        `This test left Stockfish running (process ${left?.pid}): ` +
          "close every engine it starts (connection.close() in a finally, or in onTestFinished)",
      );
      expect(runningEngines().has(left as ChildProcess)).toBe(false);
      // Killed, not left to exit by itself.
      await vi.waitFor(() => expect(left?.signalCode).not.toBeNull());
    });

    // Fails only through setup.ts (it.fails turns that into a pass); afterAll checks why.
    it.fails("stops an engine a test left running, and fails that test, naming the engine", async () => {
      ran = true;
      onTestFailed(({ task }) => {
        failure = (task.result?.errors ?? []).map((e) => e.message).join("\n");
      });
      const before = runningEngines();
      await new NodeTransport().start({ onLine: () => {}, onStderr: () => {}, onExit: () => {} });
      left = [...runningEngines()].find((child) => !before.has(child));
    });
  });
});
