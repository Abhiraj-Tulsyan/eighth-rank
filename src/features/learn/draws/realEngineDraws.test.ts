/**
 * Every Theoretical draws lesson judged by the REAL Stockfish 19, exactly as
 * the app judges a move (LearnEngine.evaluate at DRAWS_DEPTH, from a fresh
 * start, with the Learn engine's sizes: one thread and 64 MB on every device,
 * engine/resources.ts; verdict.ts's margin). Skipped when Stockfish is not
 * downloaded; CI always has it. Stockfish's fixed-depth search on one thread
 * with the same memory is deterministic, so these are the numbers the app
 * shows on every device.
 *
 * The expected results are the theory each lesson teaches (lessons.ts names
 * the books): a position shown as a draw reads as one, a question's answer
 * is Stockfish's too, a hold step accepts exactly the moves Stockfish judges
 * to hold (the instructive move among them, the instructive mistakes not),
 * and every line quoted ends as the text says. Moves tried on a question's
 * board get the marks the rules of the ending call for.
 */
import { describe, expect, it } from "vitest";
import { engineSizes } from "@/engine/resources";
import type { MoveQuality } from "@/features/analysis/moveQuality";
import type { Color, Role, SquareName } from "@/features/game/game";
import { positionFromFen } from "@/features/game/game";
import { NodeTransport, stockfishAvailable, thisComputer } from "@/test/nodeStockfish";
import { LearnEngine } from "../learnEngine";
import { DRAW_LESSONS } from "./lessons";
import { marksOf, nextToEvaluate, startTry, tryMove, withEvaluation } from "./tryMoves";
import { DRAWS_DEPTH, type Evaluation, evalText, holds } from "./verdict";

const other = (c: Color): Color => (c === "white" ? "black" : "white");

type Evaluate = (fen: string, moves?: string[]) => Promise<Evaluation>;

/** The Learn engine's threads and memory in the app on this computer (the same on every device). */
const LEARN_SIZES = engineSizes(thisComputer(), "learn");

/** Evaluates as the app does; a new engine per test, closed afterwards. */
async function withEngine(run: (evaluate: Evaluate) => Promise<void>) {
  const engine = new LearnEngine({
    engine: () => ({ id: 1 }),
    createTransport: () => new NodeTransport(),
    sizes: async () => LEARN_SIZES,
  });
  try {
    await run(async (fen, moves = []) => {
      const result = await engine.evaluate({ startFen: fen, moves, depth: DRAWS_DEPTH });
      const first = positionFromFen(fen).turn;
      return { ...result, turn: moves.length % 2 === 0 ? first : other(first) };
    });
  } finally {
    await engine.close();
  }
}

describe.skipIf(!stockfishAvailable)("the lessons, judged by the real Stockfish 19", () => {
  /** A draw for both sides: neither is more than the margin ahead, and no mate. */
  const drawn = (e: Evaluation) => holds(e, "white") === true && holds(e, "black") === true;

  it.each(DRAW_LESSONS.map((l) => [l.id, l] as const))(
    "%s",
    async (_id, lesson) => {
      await withEngine(async (evaluate) => {
        for (const step of lesson.steps) {
          const where = `${lesson.id}/${step.id}`;
          const pos = positionFromFen(step.fen);
          if (pos.isEnd()) continue; // decided by the rules (lessons.test.ts)
          const here = await evaluate(step.fen);
          switch (step.kind) {
            case "read":
            case "practice":
              expect(drawn(here), `${where}: ${evalText(here)}`).toBe(true);
              break;
            case "question":
              // "Can <side> win?": beyond the margin (or a mate) for that side, else a draw.
              if (step.wins) expect(holds(here, step.side), `${where}: ${evalText(here)}`).toBe(false);
              else expect(drawn(here), `${where}: ${evalText(here)}`).toBe(true);
              break;
            case "hold": {
              expect(drawn(here), `${where}: ${evalText(here)}`).toBe(true);
              const attacker = other(pos.turn);
              const judged: string[] = [];
              for (const uci of legalUci(pos)) {
                const after = await evaluate(step.fen, [uci]);
                if (holds(after, attacker)) judged.push(uci);
              }
              expect(judged, where).toEqual(step.holds);
              // Something loses, or there would be nothing to find.
              expect(judged.length, where).toBeLessThan(legalUci(pos).length);
              break;
            }
          }
          for (const line of step.lines ?? []) {
            const end = positionFromFen(step.fen);
            for (const uci of line.moves) end.play({ from: sq(uci.slice(0, 2)), to: sq(uci.slice(2, 4)) });
            if (end.isEnd()) continue; // mate or stalemate: checked by the rules
            const e = await evaluate(step.fen, line.moves);
            const text = `${where} ${line.moves.join(" ")}: ${evalText(e)}`;
            if (line.result === "win") expect(holds(e, line.side), text).toBe(false);
            else expect(drawn(e), text).toBe(true);
          }
        }
      });
    },
    120_000,
  );
});

/** Every legal move of `pos` in UCI, in UCI order (a promotion to each piece). */
function legalUci(pos: ReturnType<typeof positionFromFen>): string[] {
  const out: string[] = [];
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const uci = `${name(from)}${name(to)}`;
      const promotes = pos.board.getRole(from) === "pawn" && (to < 8 || to >= 56);
      if (promotes) for (const p of ["q", "r", "b", "n"]) out.push(`${uci}${p}`);
      else out.push(uci);
    }
  }
  return out.sort();
}

function name(square: number): string {
  return `${"abcdefgh"[square % 8]}${Math.floor(square / 8) + 1}`;
}

function sq(name: string): number {
  return name.charCodeAt(0) - 97 + (Number(name[1]) - 1) * 8;
}

describe.skipIf(!stockfishAvailable)(
  "moves tried on a question's board, marked by the real Stockfish 19",
  () => {
    /** Plays `moves` (UCI) from `fen` on the try board and marks them as the page does: each position asked in turn. */
    async function marks(evaluate: Evaluate, fen: string, moves: string[]): Promise<(MoveQuality | null)[]> {
      const roles: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };
      let session = startTry(fen);
      for (const uci of moves) {
        const next = tryMove(
          session,
          uci.slice(0, 2) as SquareName,
          uci.slice(2, 4) as SquareName,
          uci[4] ? roles[uci[4]] : undefined,
        );
        if (!next) throw new Error(`not legal: ${uci}`);
        session = next;
      }
      for (let next = nextToEvaluate(session); next; next = nextToEvaluate(session)) {
        session = withEvaluation(session, next.key, await evaluate(fen, next.moves));
      }
      return marksOf(session);
    }

    const keeps: (MoveQuality | null)[] = ["best", "excellent"];

    it("king and pawn: a move that keeps the opposition keeps the draw; one that lets the king through is a blunder", async () => {
      // White: Ke5, Pe4; Black: Ke7, White to move: Black has the opposition, a draw (FCE, king and pawn).
      const fen = "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1";
      await withEngine(async (evaluate) => {
        // 1.Kd5 Kd7: Black takes the opposition again. Nothing is lost on either side.
        const [kd5, kd7] = await marks(evaluate, fen, ["e5d5", "e7d7"]);
        expect(keeps).toContain(kd5);
        expect(keeps).toContain(kd7);
        // 1.Kd5 Kf6?? 2.Kd6: White's king reaches d6, a key square of the e4-pawn, and wins.
        const [, kf6] = await marks(evaluate, fen, ["e5d5", "e7f6"]);
        expect(kf6).toBe("blunder");
      });
    }, 60_000);

    it("queen against a pawn: a queen left where the pawn takes it is a blunder, and so is not taking it", async () => {
      // White: Kh8, Qh1; Black: Ke2, Pd2. 1.Qe1+?? dxe1=Q: Black has the only queen.
      const fen = "7K/8/8/8/8/8/3pk3/7Q w - - 0 1";
      await withEngine(async (evaluate) => {
        expect(await marks(evaluate, fen, ["h1e1"])).toEqual(["blunder"]);
        // 1…Kf3?? steps away instead of taking: 2.Qxd2, and a king and queen mate a lone king.
        expect(await marks(evaluate, fen, ["h1e1", "e2f3"])).toEqual(["blunder", "blunder"]);
      });
    }, 60_000);
  },
);

describe.skipIf(!stockfishAvailable)("the judge gives the same verdict every time, on every device", () => {
  it("searches at Learn's sizes, the same on every device: one thread and 64 MB", () => {
    expect(LEARN_SIZES).toEqual({ threads: 1, hashMb: 64 });
  });

  // [position, its FEN, the side trying to win, whether the other side holds]
  it.each([
    // The wrong-bishop fortress the owner measured: on 8 threads, 52 s to depth 22 with its score
    // drifting from +0.88 to +1.42; on one thread, 0.29 s. Black holds: the bishop on d3 is
    // light-squared and the pawn queens on h8, a dark square, so the bishop can never drive
    // Black's king out of the corner.
    ["the wrong bishop, White to move", "8/5k2/7P/8/8/3B4/5K2/8 w - - 0 1", "white", true],
    ["the wrong bishop, Black to move (into the corner)", "8/5k2/7P/8/8/3B4/5K2/8 b - - 0 1", "white", true],
    // Kings facing each other, White to move: Black has the opposition, a draw (the lesson
    // "opposition-white"; FCE, king and pawn).
    ["king and pawn, Black has the opposition", "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1", "white", true],
    // The same with Black to move: Black's king must give way and White's goes in front of the pawn.
    ["king and pawn, White has the opposition", "8/4k3/8/4K3/4P3/8/8/8 b - - 0 1", "white", false],
    // A rook against a bishop, the king in the dark corner h8 for a light-squared bishop (FCE).
    ["rook against bishop, the safe corner", "7k/8/6K1/8/2b5/8/8/5R2 w - - 0 1", "white", true],
  ] as const)(
    "%s: the same evaluation from one search to the next and from one engine to another",
    async (_, fen, attacker, held) => {
      const seen: string[] = [];
      const verdicts: (boolean | null)[] = [];
      // Two engines, as on two devices. The page keeps one engine for the lesson: the same
      // position, asked again and again.
      for (const device of ["first", "second"]) {
        await withEngine(async (evaluate) => {
          for (let i = 0; i < 4; i++) {
            const started = performance.now();
            const e = await evaluate(fen);
            // Well within a moment, on any computer CI runs (0.29 s to depth 22 on one thread).
            expect(performance.now() - started, `${device} engine`).toBeLessThan(5_000);
            seen.push(JSON.stringify(e));
            verdicts.push(holds(e, attacker));
          }
        });
      }
      // Exactly the same score, best move and line each time.
      expect(new Set(seen).size, [...new Set(seen)].join(" | ")).toBe(1);
      expect(verdicts).toEqual(Array<boolean>(8).fill(held));
    },
    120_000,
  );
});
