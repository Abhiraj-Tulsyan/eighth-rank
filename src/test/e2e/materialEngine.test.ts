/**
 * The browser tests' review engine must see what the browser tests rely on:
 * a queen left where a pawn takes it, a free pawn, and a mate in one.
 */
import { describe, expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { EngineAnalyser } from "@/features/myPuzzles/analyser";
import { MaterialEngineTransport, searchMaterial } from "./materialEngine";

/** White's queen on d4 is attacked by the pawn on e5 (Black is a pawn up). */
const QUEEN_ATTACKED = "rnbqkbnr/pppp1ppp/8/4p3/3Q4/8/PPP1PPPP/RNB1KBNR w KQkq - 0 3";

describe("the browser tests' review engine", () => {
  it("counts material two plies ahead: the queen must move, and Qxe5+ wins the pawn back", () => {
    const lines = searchMaterial(positionFromFen(QUEEN_ATTACKED));
    expect(lines[0]).toMatchObject({ move: "d4e5", cp: 0, mate: false }); // Qxe5+: level
    const nc3 = lines.find((l) => l.move === "b1c3");
    expect(nc3).toMatchObject({ cp: -1000, reply: "e5d4" }); // the queen is taken: a pawn and a queen down
    const retreat = lines.find((l) => l.move === "d4d1");
    expect(retreat?.cp).toBe(-100);
  });

  it("finds a mate in one first", () => {
    const lines = searchMaterial(positionFromFen("6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"));
    expect(lines[0]).toMatchObject({ move: "d1d8", mate: true });
    expect(lines[1]?.mate).toBe(false);
  });

  it("speaks UCI: MultiPV lines best first, and nothing for a mated side", async () => {
    const engine = new EngineAnalyser({
      engine: () => ({ id: 1 }),
      createTransport: () => new MaterialEngineTransport(),
    });
    const lines = await engine.lines({ startFen: QUEEN_ATTACKED, moves: [], depth: 16, multiPv: 3 });
    expect(engine.name).toBe("Stockfish 19");
    expect(lines.map((l) => [l.move, l.score, l.depth])).toEqual([
      ["d4e5", { kind: "cp", value: 0 }, 16],
      ["d4a4", { kind: "cp", value: -100 }, 16],
      ["d4c3", { kind: "cp", value: -100 }, 16], // Qa7?, Qb4? and Qb6? lose the queen
    ]);
    const after = await engine.lines({ startFen: QUEEN_ATTACKED, moves: ["b1c3"], depth: 14, multiPv: 1 });
    expect(after[0]).toMatchObject({ move: "e5d4", score: { kind: "cp", value: 1000 } });
    const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    expect(await engine.lines({ startFen: mated, moves: [], depth: 5, multiPv: 1 })).toEqual([]);
    await engine.close();
  });
});
