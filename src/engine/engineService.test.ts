import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "./__fixtures__/stockfish-19-handshake.txt?raw";
import {
  EngineConnection,
  EngineError,
  type EngineLogEntry,
  normalizeOption,
  parseOptionLine,
  START_TIMEOUT_MS,
  TransportProcess,
  toEngineError,
} from "./engineService";
import { spawn } from "./stubs/node-child-process";
import { ScriptedTransport, scriptFromHandshake } from "./testing/scriptedTransport";
import type { EngineTransport } from "./transport";

const stockfish = () => scriptFromHandshake(handshake);

describe("EngineConnection.connect with real Stockfish 19 output", () => {
  it("completes the handshake and reports name, author and every option", async () => {
    const transport = new ScriptedTransport(stockfish());
    const conn = await EngineConnection.connect(transport);

    expect(conn.info.name).toBe("Stockfish 19");
    expect(conn.info.author).toBe("the Stockfish developers (see AUTHORS file)");
    expect(conn.info.options).toHaveLength(19);
    expect(transport.sent).toEqual(["uci", "isready"]);
  });

  it("parses option types, ranges and names containing spaces", async () => {
    const conn = await EngineConnection.connect(new ScriptedTransport(stockfish()));
    const byName = Object.fromEntries(conn.info.options.map((o) => [o.name, o]));

    expect(byName.Threads).toMatchObject({ type: "spin", default: 1, min: 1, max: 1024 });
    expect(byName.MultiPV).toMatchObject({ type: "spin", default: 1, min: 1, max: 256 });
    expect(byName["Skill Level"]).toMatchObject({ type: "spin", default: 20, min: 0, max: 20 });
    expect(byName.UCI_Elo).toMatchObject({ type: "spin", default: 1320, min: 1320, max: 3190 });
    expect(byName.UCI_LimitStrength).toMatchObject({ type: "check", default: false });
    expect(byName.UCI_ShowWDL).toMatchObject({ type: "check", default: false });
    expect(byName["Clear Hash"]).toMatchObject({ type: "button" });
  });

  it("converts UCI '<empty>' defaults to empty strings", async () => {
    const conn = await EngineConnection.connect(new ScriptedTransport(stockfish()));
    const byName = Object.fromEntries(conn.info.options.map((o) => [o.name, o]));
    expect(byName.SyzygyPath).toEqual({ name: "SyzygyPath", type: "string", default: "" });
    expect(byName.EvalFile).toEqual({ name: "EvalFile", type: "string", default: "nn-1a298aa575a0.nnue" });
  });

  it("ignores Stockfish's start-up banner but keeps it in the log", async () => {
    const log: EngineLogEntry[] = [];
    await EngineConnection.connect(new ScriptedTransport(stockfish()), { onLog: (e) => log.push(e) });

    // The banner can arrive before or after our "uci" (both happen at start-up),
    // but always before the engine's reply.
    const banner = log.findIndex(
      (e) =>
        e.direction === "fromEngine" &&
        e.line === "Stockfish 19 by the Stockfish developers (see AUTHORS file)",
    );
    const idName = log.findIndex((e) => e.line === "id name Stockfish 19");
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(banner).toBeLessThan(idName);
    expect(log).toContainEqual({ direction: "toEngine", line: "uci" });
    expect(log).toContainEqual({ direction: "toEngine", line: "isready" });
    expect(log.at(-1)).toEqual({ direction: "fromEngine", line: "readyok" });
  });

  it("logs stderr separately", async () => {
    const log: EngineLogEntry[] = [];
    const transport = new ScriptedTransport(stockfish());
    await EngineConnection.connect(transport, { onLog: (e) => log.push(e) });
    transport.stderr("warning: low memory");
    expect(log.at(-1)).toEqual({ direction: "stderr", line: "warning: low memory" });
  });
});

describe("EngineConnection.connect failures", () => {
  it("reports an engine that exits during the handshake, and stops it", async () => {
    const transport = new ScriptedTransport(stockfish(), { exitOn: { command: "uci", code: 1 } });
    await expect(EngineConnection.connect(transport)).rejects.toThrow(
      new EngineError("the engine exited during startup (exit code 1)"),
    );
    expect(transport.stopped).toBe(true);
  });

  it("reports an engine killed during the handshake", async () => {
    const transport = new ScriptedTransport(stockfish(), { exitOn: { command: "isready", code: null } });
    await expect(EngineConnection.connect(transport)).rejects.toThrow("exit code none");
  });

  it("times out if the engine never answers uci", async () => {
    const silent = new ScriptedTransport({ onStart: [], replies: {} });
    await expect(EngineConnection.connect(silent, { timeoutMs: 30 })).rejects.toThrow(
      /did not (complete the UCI handshake|report its name)/,
    );
    expect(silent.stopped).toBe(true);
  });

  it("times out if the engine never answers isready", async () => {
    const script = stockfish();
    script.replies.isready = [];
    await expect(EngineConnection.connect(new ScriptedTransport(script), { timeoutMs: 50 })).rejects.toThrow(
      "did not complete the UCI handshake (no answer within 0.05 s)",
    );
  });

  it("explains when the engine cannot be started", async () => {
    const transport = new ScriptedTransport(stockfish(), { failStart: "engine program not found: /x" });
    await expect(EngineConnection.connect(transport)).rejects.toThrow(
      "could not start the engine: engine program not found: /x",
    );
  });

  it("handles start errors that are plain strings or objects", async () => {
    const throwing = (value: unknown): EngineTransport => ({
      start: () => Promise.reject(value),
      send: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    });
    await expect(EngineConnection.connect(throwing("boom"))).rejects.toThrow(
      "could not start the engine: boom",
    );
    await expect(
      EngineConnection.connect(throwing({ kind: "engine", message: "not registered" })),
    ).rejects.toThrow("could not start the engine: not registered");
  });

  describe("without a limit of its own", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("waits for an engine that a busy computer starts slowly, up to 2 minutes", async () => {
      // CI run 51121741348: four apps started at once, and one engine needed more than 10 s.
      const slow = new ScriptedTransport(stockfish(), { delayMs: 55_000 });
      const connecting = EngineConnection.connect(slow);
      connecting.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(110_000); // 55 s for each of its two answers
      expect((await connecting).info.name).toBe("Stockfish 19");
      expect(slow.stopped).toBe(false);
    });

    it("gives up on an engine that has not started after 2 minutes, and stops it", async () => {
      const silent = new ScriptedTransport({ onStart: [], replies: {} });
      const failed = vi.fn();
      EngineConnection.connect(silent).catch(failed);
      await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS - 1);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(EngineError));
      expect(silent.stopped).toBe(true);
      expect(START_TIMEOUT_MS).toBe(120_000);
    });

    it("still gives a running engine only 10 seconds to answer", async () => {
      const script = stockfish();
      const connecting = EngineConnection.connect(new ScriptedTransport(script));
      await vi.advanceTimersByTimeAsync(5); // both answers of the start
      const conn = await connecting;
      script.replies.isready = []; // it runs, but answers nothing more
      const failed = vi.fn();
      conn.configure({ MultiPV: 3 }).catch(failed);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(failed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(failed).toHaveBeenCalledExactlyOnceWith(
        new EngineError("the engine stopped responding (no answer within 10 s)"),
      );
    });
  });
});

describe("a connected engine", () => {
  it("sends raw commands", async () => {
    const transport = new ScriptedTransport(stockfish());
    const conn = await EngineConnection.connect(transport);
    await conn.send("setoption name MultiPV value 3");
    expect(transport.sent.at(-1)).toBe("setoption name MultiPV value 3");
  });

  it("reports a crash after connecting", async () => {
    const transport = new ScriptedTransport(stockfish());
    const onExit = vi.fn();
    await EngineConnection.connect(transport, { onExit });
    transport.exit(139);
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith(139));
  });

  it("closes once and refuses commands afterwards", async () => {
    const transport = new ScriptedTransport(stockfish());
    const conn = await EngineConnection.connect(transport);
    await conn.close();
    await conn.close();
    expect(conn.closed).toBe(true);
    expect(transport.stopped).toBe(true);
    await expect(conn.send("isready")).rejects.toThrow("closed");
  });
});

describe("node:child_process stub", () => {
  it("refuses to spawn processes in the window", () => {
    expect(() => spawn()).toThrow("not available in the app window");
  });
});

describe("normalizeOption", () => {
  it("converts text values from the UCI library into numbers and booleans", () => {
    expect(normalizeOption({ name: "Hash", type: "spin", default: "16", min: "1", max: "1024" })).toEqual({
      name: "Hash",
      type: "spin",
      default: 16,
      min: 1,
      max: 1024,
    });
    expect(normalizeOption({ name: "Ponder", type: "check", default: "false" })).toEqual({
      name: "Ponder",
      type: "check",
      default: false,
    });
    expect(normalizeOption({ name: "Ponder", type: "check", default: "true" })).toMatchObject({
      default: true,
    });
    expect(normalizeOption({ name: "Ponder", type: "check", default: true })).toMatchObject({
      default: true,
    });
  });

  it("keeps already-typed values and open-ended spin ranges", () => {
    expect(normalizeOption({ name: "Contempt", type: "spin", default: -10 })).toEqual({
      name: "Contempt",
      type: "spin",
      default: -10,
      min: null,
      max: null,
    });
    expect(normalizeOption({ name: "X", type: "spin", default: "1", min: "", max: null })).toMatchObject({
      min: null,
      max: null,
    });
  });

  it("reads combo choices given as a list, a single value or nothing", () => {
    expect(
      normalizeOption({ name: "Style", type: "combo", default: "Normal", var: ["Solid", "Normal", "Risky"] }),
    ).toEqual({ name: "Style", type: "combo", default: "Normal", choices: ["Solid", "Normal", "Risky"] });
    expect(normalizeOption({ name: "Style", type: "combo", default: "Only", var: "Only" })).toMatchObject({
      choices: ["Only"],
    });
    expect(normalizeOption({ name: "Style", type: "combo" })).toMatchObject({ default: "", choices: [] });
  });

  it("handles string and button options", () => {
    expect(normalizeOption({ name: "Path", type: "string" })).toEqual({
      name: "Path",
      type: "string",
      default: "",
    });
    expect(normalizeOption({ name: "Path", type: "string", default: "<empty>" })).toMatchObject({
      default: "",
    });
    expect(normalizeOption({ name: " Clear Hash ", type: "button" })).toEqual({
      name: "Clear Hash",
      type: "button",
    });
  });

  it("skips options that make no sense", () => {
    expect(normalizeOption(null)).toBeNull();
    expect(normalizeOption("Hash")).toBeNull();
    expect(normalizeOption({ type: "spin", default: "1" })).toBeNull();
    expect(normalizeOption({ name: "  ", type: "button" })).toBeNull();
    expect(normalizeOption({ name: "X", type: "slider", default: "1" })).toBeNull();
    expect(normalizeOption({ name: "X", type: "spin", default: "lots" })).toBeNull();
    expect(normalizeOption({ name: "X", type: "spin" })).toBeNull();
  });
});

describe("unusual engines", () => {
  it("skips options it cannot understand and keeps the rest", async () => {
    const transport = new ScriptedTransport({
      onStart: [],
      replies: {
        uci: [
          "id name Quirky 1.0",
          "id author Someone",
          "option name Hash type spin default 16 min 1 max 64",
          "option name Style type slider default 3",
          "uciok",
        ],
        isready: ["readyok"],
      },
    });
    const conn = await EngineConnection.connect(transport);
    expect(conn.info.options.map((o) => o.name)).toEqual(["Hash"]);
  });

  it("keeps only the first of two options with the same name", async () => {
    const transport = new ScriptedTransport({
      onStart: [],
      replies: {
        uci: [
          "id name Twice",
          "option name Hash type spin default 16 min 1 max 64",
          "option name Hash type spin default 32 min 1 max 128",
          "uciok",
        ],
        isready: ["readyok"],
      },
    });
    const conn = await EngineConnection.connect(transport);
    expect(conn.info.options).toEqual([{ name: "Hash", type: "spin", default: 16, min: 1, max: 64 }]);
  });

  it("accepts an engine that does not name its author", async () => {
    const transport = new ScriptedTransport({
      onStart: [],
      replies: { uci: ["id name Minimal", "uciok"], isready: ["readyok"] },
    });
    const conn = await EngineConnection.connect(transport);
    expect(conn.info).toEqual({ name: "Minimal", author: "", options: [] });
  });

  it("still reports the startup failure if stopping the engine also fails", async () => {
    const transport = new ScriptedTransport({ onStart: [], replies: {} });
    transport.stop = () => Promise.reject(new Error("already gone"));
    await expect(EngineConnection.connect(transport, { timeoutMs: 20 })).rejects.toBeInstanceOf(EngineError);
  });

  it("a failed write during the handshake ends in a clear timeout, not a hang", async () => {
    const transport = new ScriptedTransport(stockfish(), { failSend: "pipe closed" });
    await expect(EngineConnection.connect(transport, { timeoutMs: 30 })).rejects.toThrow(EngineError);
  });
});

describe("TransportProcess", () => {
  it("kill() stops the transport and ignores a failure to stop", async () => {
    const stop = vi.fn(() => Promise.reject(new Error("already gone")));
    const process = new TransportProcess({ start: vi.fn(), send: vi.fn(), stop }, vi.fn(), vi.fn());
    process.kill();
    expect(stop).toHaveBeenCalledOnce();
    await new Promise((r) => setTimeout(r, 0)); // the rejection must be handled
  });

  it("writes each line of a multi-line command separately and skips blanks", async () => {
    const send = vi.fn(() => Promise.resolve());
    const process = new TransportProcess({ start: vi.fn(), send, stop: vi.fn() }, vi.fn(), vi.fn());
    await process.write("position startpos\n\ngo depth 1\n");
    expect(send.mock.calls).toEqual([["position startpos"], ["go depth 1"]]);
  });
});

describe("toEngineError", () => {
  it("keeps engine errors and wraps everything else", () => {
    const original = new EngineError("x");
    expect(toEngineError(original)).toBe(original);
    expect(toEngineError(new TypeError("bad"))).toEqual(new EngineError("bad"));
    expect(toEngineError("text").message).toBe("text");
    expect(toEngineError({ message: "from rust" }).message).toBe("from rust");
  });
});

describe("parseOptionLine", () => {
  it.each([
    [
      "option name Threads type spin default 1 min 1 max 1024",
      { name: "Threads", type: "spin", default: 1, min: 1, max: 1024 },
    ],
    ["option name Skill Level type spin default 20 min 0 max 20", { name: "Skill Level", default: 20 }],
    [
      "option name UCI_ShowWDL type check default false",
      { name: "UCI_ShowWDL", type: "check", default: false },
    ],
    ["option name Clear Hash type button", { name: "Clear Hash", type: "button" }],
    [
      "option name SyzygyPath type string default <empty>",
      { name: "SyzygyPath", type: "string", default: "" },
    ],
    [
      "option name Book File type string default my book.bin",
      { name: "Book File", type: "string", default: "my book.bin" },
    ],
    ["option name Empty type string default", { name: "Empty", type: "string", default: "" }],
    [
      "option name Style type combo default Normal var Solid var Normal var Risky Play",
      { type: "combo", default: "Normal", choices: ["Solid", "Normal", "Risky Play"] },
    ],
    ["option  name   Hash   type spin default 16", { name: "Hash", default: 16, min: null, max: null }],
  ])("parses %j", (line, expected) => {
    expect(parseOptionLine(line)).toMatchObject(expected);
  });

  it.each([
    "id name Stockfish 19",
    "option",
    "option name Hash",
    "option name Hash type",
    "option type spin name Hash",
    "option name Style type slider default 3",
  ])("rejects %j", (line) => {
    expect(parseOptionLine(line)).toBeNull();
  });

  it("parses every option Stockfish 19 announces", () => {
    const lines = handshake.split("\n").filter((l) => l.startsWith("option "));
    expect(lines).toHaveLength(19);
    expect(lines.map(parseOptionLine).every((o) => o !== null)).toBe(true);
  });
});
