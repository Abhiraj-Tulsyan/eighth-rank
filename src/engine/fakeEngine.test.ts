import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { describe, expect, it, vi } from "vitest";
import { FakeEngineTransport, legalUciMoves } from "./testing/fakeEngine";

const pos = (fen: string) => Chess.fromSetup(parseFen(fen).unwrap()).unwrap();

describe("legalUciMoves", () => {
  it("lists the 20 opening moves, sorted", () => {
    const moves = legalUciMoves(Chess.default());
    expect(moves).toHaveLength(20);
    expect(moves[0]).toBe("a2a3");
  });

  it("writes castling as the king's two-square move and promotes to a queen", () => {
    expect(legalUciMoves(pos("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"))).toEqual(
      expect.arrayContaining(["e1g1", "e1c1"]),
    );
    expect(legalUciMoves(pos("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"))).not.toContain("e1h1");
    expect(legalUciMoves(pos("8/P7/8/8/8/8/7P/k6K w - - 0 1"))).toContain("a7a8q");
  });
});

describe("FakeEngineTransport", () => {
  async function started(opts = {}) {
    const engine = new FakeEngineTransport(opts);
    const lines: string[] = [];
    const onExit = vi.fn();
    await engine.start({ onLine: (l) => lines.push(l), onStderr: () => undefined, onExit });
    return { engine, lines, onExit };
  }

  it("records bad input instead of crashing", async () => {
    const { engine } = await started();
    await engine.send("setoption name Nonsense value 1");
    await engine.send("setoption garbage");
    await engine.send("position fen not-a-fen");
    await engine.send("position startpos moves e2e5");
    await engine.send("dance");
    expect(engine.errors).toEqual([
      "bad setoption: setoption name Nonsense value 1",
      "bad setoption: setoption garbage",
      "bad position: fen not-a-fen",
      "illegal move in position: e2e5",
      "unknown command: dance",
    ]);
  });

  it("uses a custom move chooser and handles fen positions with moves", async () => {
    const { engine, lines } = await started({ choose: (m: string[]) => m.at(-1) as string, thinkMs: 1 });
    await engine.send("position fen 4k3/8/8/8/8/8/8/4K2R w K - 0 1 moves h1h2");
    await engine.send("go depth 1");
    await vi.waitFor(() => expect(lines.at(-1)).toMatch(/^bestmove /));
    expect(lines.at(-1)).toBe("bestmove e8f8");
  });

  it("quits, then refuses input", async () => {
    const { engine, onExit } = await started();
    await engine.send("quit");
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith(0));
    await expect(engine.send("isready")).rejects.toThrow("not running");
    engine.exit(1); // second exit is ignored
    await engine.stop();
    expect(engine.stopped).toBe(true);
  });

  it("a 'stop' with no search running is harmless", async () => {
    const { engine, lines } = await started();
    await engine.send("stop");
    await new Promise((r) => setTimeout(r, 5));
    expect(lines.filter((l) => l.startsWith("bestmove"))).toEqual([]);
  });
});

describe("FakeEngineTransport positions", () => {
  it("accepts 'position moves …' without startpos (from the initial position)", async () => {
    const engine = new FakeEngineTransport();
    await engine.start({ onLine: () => undefined, onStderr: () => undefined, onExit: () => undefined });
    await engine.send("position moves e2e4");
    expect(engine.errors).toEqual([]);
  });
});
