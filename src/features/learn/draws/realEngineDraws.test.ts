/**
 * Every Theoretical draws lesson judged by the REAL Stockfish 19, exactly as
 * the app judges a move (LearnEngine.evaluate at DRAWS_DEPTH, from a fresh
 * start, one thread; verdict.ts's margin). Skipped when Stockfish is not
 * downloaded; CI always has it. Stockfish's fixed-depth search on one thread
 * is deterministic, so these are the numbers the app shows.
 *
 * The expected results are the theory each lesson teaches (lessons.ts names
 * the books): a position shown as a draw reads as one, a question's answer
 * is Stockfish's too, a hold step accepts exactly the moves Stockfish judges
 * to hold (the instructive move among them, the instructive mistakes not),
 * and every line quoted ends as the text says.
 */
import { describe, expect, it } from "vitest";
import type { Color } from "@/features/game/game";
import { positionFromFen } from "@/features/game/game";
import { NodeTransport, stockfishAvailable } from "@/test/nodeStockfish";
import { LearnEngine } from "../learnEngine";
import { DRAW_LESSONS } from "./lessons";
import { DRAWS_DEPTH, type Evaluation, evalText, holds } from "./verdict";

const other = (c: Color): Color => (c === "white" ? "black" : "white");

describe.skipIf(!stockfishAvailable)("the lessons, judged by the real Stockfish 19", () => {
  /** Evaluates as the app does; a new engine per lesson, closed afterwards. */
  async function withEngine(
    run: (evaluate: (fen: string, moves?: string[]) => Promise<Evaluation>) => Promise<void>,
  ) {
    const engine = new LearnEngine({ engine: () => ({ id: 1 }), createTransport: () => new NodeTransport() });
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
