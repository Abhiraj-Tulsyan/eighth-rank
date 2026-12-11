/**
 * An engine for the review's tests that answers from a table: for each
 * position (by its first four FEN fields), the lines it "finds". The table's
 * scores are chosen by each test; which move is a turning point then follows
 * from the review's rules alone.
 */

import { currentFen, newGame, playUci } from "@/features/game/game";
import type { Analyser, EngineLine, LinesRequest } from "@/features/myPuzzles/analyser";

/** The position a request is about. */
export function fenOf(request: Pick<LinesRequest, "startFen" | "moves">): string {
  let game = newGame(request.startFen);
  for (const uci of request.moves) {
    const next = playUci(game, uci, "fide");
    if (!next) throw new Error(`illegal move ${uci} in an analyser request`);
    game = next;
  }
  return currentFen(game);
}

const key = (fen: string) => fen.split(" ").slice(0, 4).join(" ");

/** A line: `move`, scored `cp` centipawns or `{ mate }` moves, from the side to move's view. */
export function line(
  move: string,
  score: number | { mate: number },
  rest: string[] = [],
  depth = 20,
): EngineLine {
  return {
    move,
    score: typeof score === "number" ? { kind: "cp", value: score } : { kind: "mate", value: score.mate },
    pv: [move, ...rest],
    depth,
  };
}

export class ScriptedAnalyser implements Analyser {
  readonly name = "Scripted Engine";
  readonly requests: LinesRequest[] = [];
  closed = false;
  #table = new Map<string, EngineLine[]>();

  /**
   * Lines for the position `fen` (best first), at any depth or only at `depth`
   * (a deeper look can see more). Positions not in the table have no lines.
   */
  set(fen: string, lines: EngineLine[], depth?: number): this {
    this.#table.set(depth === undefined ? key(fen) : `${key(fen)}@${depth}`, lines);
    return this;
  }

  async lines(request: LinesRequest): Promise<EngineLine[]> {
    if (this.closed) throw new Error("closed");
    this.requests.push(request);
    const position = key(fenOf(request));
    const lines = this.#table.get(`${position}@${request.depth}`) ?? this.#table.get(position);
    return (lines ?? []).slice(0, request.multiPv).map((l) => ({ ...l, depth: request.depth }));
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
