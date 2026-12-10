import type { Channel } from "@tauri-apps/api/core";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type EngineEvent_Serialize, mockCommands } from "@/lib/bindings";
import { TauriTransport } from "./tauriTransport";

afterEach(() => clearMocks());

function backend() {
  let channel: Channel<EngineEvent_Serialize> | undefined;
  const calls = mockCommands({
    engineStart: ({ onEvent }) => {
      channel = onEvent;
      return 7;
    },
    engineSend: () => null,
    engineStop: () => null,
  });
  const emit = (event: EngineEvent_Serialize) => {
    if (!channel) throw new Error("engine not started");
    channel.onmessage(event);
  };
  return { calls, emit };
}

const handlers = () => ({ onLine: vi.fn(), onStderr: vi.fn(), onExit: vi.fn() });

describe("TauriTransport", () => {
  it("starts the engine by id and routes every event type", async () => {
    const { calls, emit } = backend();
    const h = handlers();
    const t = new TauriTransport(3);
    await t.start(h);

    expect(calls.calls[0]).toMatchObject({ command: "engineStart", args: { engineId: 3 } });
    emit({ type: "line", line: "id name Stockfish 19" });
    emit({ type: "stderr", line: "warning" });
    emit({ type: "exited", code: 0 });

    expect(h.onLine).toHaveBeenCalledWith("id name Stockfish 19");
    expect(h.onStderr).toHaveBeenCalledWith("warning");
    expect(h.onExit).toHaveBeenCalledWith(0);
  });

  it("sends lines to its own session and stops it once", async () => {
    const { calls } = backend();
    const t = new TauriTransport(1);
    await t.start(handlers());
    await t.send("uci");
    await t.stop();
    await t.stop();

    expect(calls.calls.map((c) => c.command)).toEqual(["engineStart", "engineSend", "engineStop"]);
    expect(calls.calls[1]?.args).toEqual({ sessionId: 7, line: "uci" });
    expect(calls.calls[2]?.args).toEqual({ sessionId: 7 });
    await expect(t.send("isready")).rejects.toThrow("not running");
  });

  it("treats a killed engine as exit code null and refuses later sends", async () => {
    const { emit } = backend();
    const h = handlers();
    const t = new TauriTransport(1);
    await t.start(h);
    emit({ type: "exited", code: null });
    expect(h.onExit).toHaveBeenCalledWith(null);
    await expect(t.send("uci")).rejects.toThrow("not running");
  });

  it("can only be started once", async () => {
    backend();
    const t = new TauriTransport(1);
    await t.start(handlers());
    await expect(t.start(handlers())).rejects.toThrow("already started");
  });

  it("refuses to send before starting", async () => {
    await expect(new TauriTransport(1).send("uci")).rejects.toThrow("not running");
  });
});
