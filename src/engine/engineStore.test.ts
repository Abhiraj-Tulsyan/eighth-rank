import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockCommands } from "@/lib/bindings";
import handshake from "./__fixtures__/stockfish-19-handshake.txt?raw";
import {
  engineDisplayName,
  engineStatusLabel,
  MAX_LOG_LINES,
  resetTransportFactory,
  setTransportFactory,
  useEngineStore,
} from "./engineStore";
import {
  ScriptedTransport,
  type ScriptedTransportOptions,
  scriptFromHandshake,
} from "./testing/scriptedTransport";

let transports: ScriptedTransport[] = [];

function useScripted(options: ScriptedTransportOptions = {}) {
  setTransportFactory(() => {
    const t = new ScriptedTransport(scriptFromHandshake(handshake), options);
    transports.push(t);
    return t;
  });
}

beforeEach(async () => {
  transports = [];
  useScripted();
  await useEngineStore.getState().stop();
  useEngineStore.getState().clearLog();
});

afterEach(() => {
  resetTransportFactory();
  clearMocks();
});

describe("engine store", () => {
  it("goes from idle to starting to ready", async () => {
    expect(useEngineStore.getState().status).toEqual({ kind: "idle" });
    const started = useEngineStore.getState().start(1, "Stockfish 19");
    expect(useEngineStore.getState().status).toEqual({ kind: "starting", engineName: "Stockfish 19" });
    await started;

    const { status, connection, log } = useEngineStore.getState();
    expect(status.kind).toBe("ready");
    expect(engineStatusLabel(status)).toBe("Stockfish 19 ready");
    expect(connection?.info.options.length).toBe(19);
    expect(log.length).toBeGreaterThan(20);
  });

  it("shows startup failures", async () => {
    useScripted({ failStart: "engine program not found: /x" });
    await useEngineStore.getState().start(1, "Stockfish 19");
    const { status } = useEngineStore.getState();
    expect(status).toEqual({
      kind: "error",
      engineName: "Stockfish 19",
      message: "could not start the engine: engine program not found: /x",
    });
    expect(engineStatusLabel(status)).toBe(
      "Stockfish 19: could not start the engine: engine program not found: /x",
    );
  });

  it("reports an engine that stops unexpectedly", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    transports[0]?.exit(9);
    await vi.waitFor(() => expect(useEngineStore.getState().status.kind).toBe("error"));
    expect(engineStatusLabel(useEngineStore.getState().status)).toBe(
      "Stockfish 19: Stockfish 19 stopped unexpectedly (exit code 9)",
    );
    expect(useEngineStore.getState().connection).toBeNull();
  });

  it("reports an engine killed by the system (no exit code)", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    transports[0]?.exit(null);
    await vi.waitFor(() =>
      expect(engineStatusLabel(useEngineStore.getState().status)).toBe(
        "Stockfish 19: Stockfish 19 stopped unexpectedly (exit code none)",
      ),
    );
  });

  it("a stop during a restart wins", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    const restart = useEngineStore.getState().start(1, "Stockfish 19");
    await useEngineStore.getState().stop();
    await restart;
    expect(useEngineStore.getState().status).toEqual({ kind: "idle" });
    expect(transports).toHaveLength(1); // the restart never started a second engine
  });

  it("does not report a planned stop as a crash", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    await useEngineStore.getState().stop();
    await new Promise((r) => setTimeout(r, 10));
    expect(useEngineStore.getState().status).toEqual({ kind: "idle" });
    expect(engineStatusLabel(useEngineStore.getState().status)).toBe("No engine running");
    expect(transports[0]?.stopped).toBe(true);
  });

  it("replaces a running engine when another is started", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    await useEngineStore.getState().start(2, "Other");
    expect(transports[0]?.stopped).toBe(true);
    expect(useEngineStore.getState().status.kind).toBe("ready");
  });

  it("discards a connection that finished after it was superseded", async () => {
    useScripted({ delayMs: 20 });
    const slow = useEngineStore.getState().start(1, "Slow");
    await useEngineStore.getState().stop();
    await slow;
    expect(useEngineStore.getState().status).toEqual({ kind: "idle" });
    expect(transports[0]?.stopped).toBe(true);
  });

  it("ignores a failure from a superseded attempt", async () => {
    useScripted({ failStart: "late failure", delayMs: 5 });
    const failing = useEngineStore.getState().start(1, "Old");
    await useEngineStore.getState().stop();
    await failing;
    expect(useEngineStore.getState().status).toEqual({ kind: "idle" });
  });

  it("caps the log and can clear it", async () => {
    await useEngineStore.getState().start(1, "Stockfish 19");
    const conn = useEngineStore.getState().connection;
    for (let i = 0; i < MAX_LOG_LINES + 50; i++) await conn?.send(`echo ${i}`);
    const { log } = useEngineStore.getState();
    expect(log).toHaveLength(MAX_LOG_LINES);
    expect(log.at(-1)).toEqual({ direction: "toEngine", line: `echo ${MAX_LOG_LINES + 49}` });
    useEngineStore.getState().clearLog();
    expect(useEngineStore.getState().log).toEqual([]);
  });

  it("passes a custom timeout through", async () => {
    setTransportFactory(() => new ScriptedTransport({ onStart: [], replies: {} }));
    await useEngineStore.getState().start(1, "Silent", 20);
    expect(useEngineStore.getState().status).toMatchObject({ kind: "error" });
  });

  it("uses the Rust backend by default", async () => {
    resetTransportFactory();
    const calls = mockCommands({
      engineStart: () => {
        throw { kind: "notFound", message: "not found: engine 42" };
      },
    });
    await useEngineStore.getState().start(42, "Missing");
    expect(calls.calls[0]).toMatchObject({ command: "engineStart", args: { engineId: 42 } });
    expect(useEngineStore.getState().status).toMatchObject({
      kind: "error",
      message: "could not start the engine: not found: engine 42",
    });
  });
});

describe("engineDisplayName", () => {
  it("uses the running engine's name, else the registered name, else 'Computer'", () => {
    const info = { name: "Stockfish 19", author: "", options: [] };
    expect(engineDisplayName({ kind: "ready", info }, "Registered")).toBe("Stockfish 19");
    expect(engineDisplayName({ kind: "starting", engineName: "x" }, "Stockfish 19")).toBe("Stockfish 19");
    expect(engineDisplayName({ kind: "idle" }, undefined)).toBe("Computer");
  });
});
