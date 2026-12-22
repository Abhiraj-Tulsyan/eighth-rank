/**
 * The check that no test leaves a real Stockfish running (src/test/setup.ts
 * runs it after every test and every file): every engine a test starts is
 * noted until it is stopped or exits, and one left running is stopped and
 * named.
 */
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, onTestFinished } from "vitest";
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
});
