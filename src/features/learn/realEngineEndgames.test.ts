/**
 * Endgames against the REAL Stockfish 19 (skipped when it is not downloaded;
 * CI always has it). Stockfish plays both sides here, so each position should
 * end as theory says it does: K+Q against K is a forced mate, the Lucena
 * position and the key-squares position are wins (the pawn promotes), and the
 * direct-opposition position is a draw for the side with the bare king.
 *
 * Every game here is reproducible: both sides search to a fixed depth (the
 * app's computer searches for a fixed time, which on a busy machine plays a
 * different defence from run to run), and each position starts with new
 * engines, so no search memory carries over from another test. Both engines
 * get the Learn engine's sizes, as the app gives them: one thread and 64 MB on
 * every device (engine/resources.ts). Stockfish's single-threaded fixed-depth
 * search is deterministic, so a position plays out the same way on every
 * machine.
 */
import { describe, expect, it } from "vitest";
import { engineSizes } from "@/engine/resources";
import type { SquareName } from "@/features/game/game";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import {
  computerReply,
  computerToMove,
  type EndgameSession,
  learnerToMove,
  type MoveFinder,
  playLearnerMove,
  startSession,
  verdict,
} from "./endgameSession";
import { endgameById } from "./endgames";
import { LearnEngine } from "./learnEngine";

const ROLES = { q: "queen", r: "rook", b: "bishop", n: "knight" } as const;

describe.skipIf(!stockfishAvailable)("endgames against the real Stockfish 19", () => {
  const source = {
    engine: () => ({ id: 1 }),
    createTransport: () => new NodeTransport(),
    sizes: async () => engineSizes(thisComputer(), "learn"),
  };
  /** The search depth for both sides. */
  const DEPTH = 14;

  /** Plays the position out, the learner's side by Stockfish too, until the goal is decided. */
  async function playOut(id: string, maxPlies = 120): Promise<EndgameSession> {
    const position = endgameById(id);
    if (!position) throw new Error(id);
    const computer = new LearnEngine(source);
    const learner = new LearnEngine(source);
    try {
      return await play(position, computer, learner, maxPlies);
    } finally {
      await computer.close();
      await learner.close();
    }
  }

  async function play(
    position: NonNullable<ReturnType<typeof endgameById>>,
    computer: LearnEngine,
    learner: LearnEngine,
    maxPlies: number,
  ): Promise<EndgameSession> {
    // The app's own move handling, with the computer's search at a fixed depth.
    const computerAtDepth: MoveFinder = {
      bestMove: (request) => computer.bestMove({ ...request, limits: { depth: DEPTH } }),
    };
    let s = startSession(position);
    for (let ply = 0; ply < maxPlies && verdict(s).status === "playing"; ply++) {
      if (computerToMove(s)) {
        s = await computerReply(s, computerAtDepth);
        continue;
      }
      expect(learnerToMove(s)).toBe(true);
      const uci = await learner.bestMove({
        startFen: s.game.startFen,
        moves: s.game.moves.map((m) => m.uci),
        limits: { depth: DEPTH },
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
