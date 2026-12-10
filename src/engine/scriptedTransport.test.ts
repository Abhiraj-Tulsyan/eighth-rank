import { describe, expect, it, vi } from "vitest";
import handshake from "./__fixtures__/stockfish-19-handshake.txt?raw";
import { ScriptedTransport, scriptFromHandshake } from "./testing/scriptedTransport";

const handlers = () => ({ onLine: vi.fn(), onStderr: vi.fn(), onExit: vi.fn() });

describe("scriptFromHandshake", () => {
  it("splits a recording into start-up lines and the uci reply", () => {
    const script = scriptFromHandshake(handshake);
    expect(script.onStart).toEqual(["Stockfish 19 by the Stockfish developers (see AUTHORS file)"]);
    expect(script.replies.uci?.[0]).toBe("id name Stockfish 19");
    expect(script.replies.uci?.at(-1)).toBe("uciok");
    expect(script.replies.isready).toEqual(["readyok"]);
  });

  it("accepts Windows line endings", () => {
    expect(scriptFromHandshake("id name X\r\nuciok\r\n").replies.uci).toEqual(["id name X", "uciok"]);
  });

  it("rejects text that is not a handshake", () => {
    expect(() => scriptFromHandshake("readyok")).toThrow("not a UCI handshake transcript");
    expect(() => scriptFromHandshake("uciok\nid name X")).toThrow("not a UCI handshake transcript");
  });
});

describe("ScriptedTransport", () => {
  it("answers asynchronously, never inside send()", async () => {
    const h = handlers();
    const t = new ScriptedTransport({ onStart: [], replies: { isready: ["readyok"] } });
    await t.start(h);
    await t.send("isready");
    expect(h.onLine).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(h.onLine).toHaveBeenCalledWith("readyok"));
  });

  it("stays silent for unknown commands and exits on quit", async () => {
    const h = handlers();
    const t = new ScriptedTransport({ onStart: [], replies: {} });
    await t.start(h);
    await t.send("go depth 1");
    await t.send("quit");
    await vi.waitFor(() => expect(h.onExit).toHaveBeenCalledWith(0));
    expect(h.onLine).not.toHaveBeenCalled();
    await expect(t.send("isready")).rejects.toThrow("not running");
  });

  it("exits only once and can fail sends on purpose", async () => {
    const h = handlers();
    const t = new ScriptedTransport({ onStart: [], replies: {} }, { failSend: "broken pipe", delayMs: 1 });
    await t.start(h);
    await expect(t.send("uci")).rejects.toThrow("broken pipe");
    t.exit(2);
    t.exit(3);
    await t.stop();
    await vi.waitFor(() => expect(h.onExit).toHaveBeenCalledTimes(1));
    expect(h.onExit).toHaveBeenCalledWith(2);
  });

  it("ignores output before start", () => {
    const t = new ScriptedTransport({ onStart: [], replies: {} });
    expect(() => t.stderr("x")).not.toThrow();
  });
});
