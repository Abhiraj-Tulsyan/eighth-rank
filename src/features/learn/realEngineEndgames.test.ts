/**
 * Endgames against the REAL Stockfish 19 (skipped when it is not downloaded;
 * CI always has it). Stockfish plays both sides here, so each position should
 * end as theory says it does: K+Q against K is a forced mate, the Lucena
 * position and the key-squares position are wins (the pawn promotes), and the
 * direct-opposition position is a draw for the side with the bare king.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { NodeTransport, stockfishAvailable } from "@/test/nodeStockfish";
import {
  computerReply,
  computerToMove,
  type EndgameSession,
  learnerToMove,
  playLearnerMove,
  startSession,
  verdict,
} from "./endgameSession";
import { endgameById } from "./endgames";
import { LearnEngine } from "./learnEngine";

const ROLES = { q: "queen", r: "rook", b: "bishop", n: "knight" } as const;

describe.skipIf(!stockfishAvailable)("endgames against the real Stockfish 19", () => {
  const source = { engine: () => ({ id: 1 }), createTransport: () => new NodeTransport() };
  let computer: LearnEngine;
  let learner: LearnEngine;
  beforeAll(() => {
    computer = new LearnEngine(source);
    learner = new LearnEngine(source);
  });
  afterAll(async () => {
    await computer.close();
    await learner.close();
  });

  /** Plays the position out, the learner's side by Stockfish too, until the goal is decided. */
  async function playOut(id: string, maxPlies = 120): Promise<EndgameSession> {
    const position = endgameById(id);
    if (!position) throw new Error(id);
    let s = startSession(position);
    for (let ply = 0; ply < maxPlies && verdict(s).status === "playing"; ply++) {
      if (computerToMove(s)) {
        s = await computerReply(s, computer);
        continue;
      }
      expect(learnerToMove(s)).toBe(true);
      const uci = await learner.bestMove({
        startFen: s.game.startFen,
        moves: s.game.moves.map((m) => m.uci),
        // A fixed depth, so a busy machine does not make the learner's side weaker.
        limits: { depth: 14 },
      });
      if (!uci) throw new Error("no move for the learner");
      const promotion = uci[4] as keyof typeof ROLES | undefined;
      const next = playLearnerMove(
        s,
        uci.slice(0, 2) as SquareName,
        uci.slice(2, 4) as SquareName,
        promotion && ROLES[promotion],
      );
      if (!next) throw new Error(`the learner's move ${uci} was refused`);
      s = next;
    }
    return s;
  }

  /** The moves, for the failure message. */
  const sans = (s: EndgameSession) => s.game.moves.map((m) => m.san).join(" ");

  it("K+Q against K: checkmate", async () => {
    const s = await playOut("queen-mate");
    expect(verdict(s), sans(s)).toMatchObject({ status: "success", reason: "checkmate" });
  }, 120_000);

  it("key squares: the pawn promotes", async () => {
    const s = await playOut("key-squares");
    expect(verdict(s), sans(s)).toMatchObject({ status: "success" });
  }, 120_000);

  it("Lucena position: the pawn promotes", async () => {
    const s = await playOut("lucena");
    expect(verdict(s), sans(s)).toMatchObject({ status: "success" });
  }, 120_000);

  it("direct opposition: the draw is held", async () => {
    const s = await playOut("opposition-draw");
    const result = verdict(s);
    expect(result.status, sans(s)).toBe("success");
    expect(["held", "draw"]).toContain(result.status === "success" ? result.reason : null);
  }, 120_000);
});
