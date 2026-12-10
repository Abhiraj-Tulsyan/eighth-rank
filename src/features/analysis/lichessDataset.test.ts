/**
 * Our move feedback against lichess's own, on 518 real analysed games
 * (__fixtures__/README.md). For every move lichess judged (its engine preferred
 * another move), we take lichess's evaluations before and after the move,
 * judge it with our rules, and compare with lichess's mark.
 *
 * Lichess judges by lost winning chances alone, so:
 * - wherever lichess marks a move, we mark it at least as seriously;
 * - in open positions (within 3 pawns) our mark is exactly lichess's;
 * - we mark more only for material given away while far ahead (the pawn
 *   rule), which lichess lets pass; within 2 pawns the marks are identical.
 *
 * Moves without a better line were the engine's own choice: lichess marks
 * nothing there and our app calls them "best", so they are not compared.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { Score } from "@/engine/uciInfo";
import { judgeMove, type MoveQuality, type PositionEval } from "./moveQuality";

type Color = "white" | "black";
type Mark = "inaccuracy" | "mistake" | "blunder" | null;

interface LichessInfo {
  eval?: number;
  mate?: number;
  best?: string;
  variation?: string;
  judgment?: { name: "Inaccuracy" | "Mistake" | "Blunder" };
}

const SEVERITY: Mark[] = [null, "inaccuracy", "mistake", "blunder"];
const severity = (m: Mark) => SEVERITY.indexOf(m);

/** Our quality as one of lichess's marks (best, excellent and good are no mark). */
function asMark(q: MoveQuality | null): Mark {
  return q === "inaccuracy" || q === "mistake" || q === "blunder" ? q : null;
}

/** Lichess's evaluation (White's side) as a score for `pov`. */
function scoreFor(info: LichessInfo | undefined, pov: Color): Score | null {
  const sign = pov === "white" ? 1 : -1;
  if (info?.mate !== undefined) return { kind: "mate", value: sign * info.mate };
  if (info?.eval !== undefined) return { kind: "cp", value: sign * info.eval };
  return null;
}

const position = (score: Score, turn: Color): PositionEval => ({ score, turn, depth: 20, best: "" });

interface Compared {
  lichess: Mark;
  ours: Mark;
  /** Centipawns for the mover before the move (null with a mate score). */
  beforeCp: number | null;
  /** Pawns the mover gave away, capped at ±15 as the pawn rule counts them (null with a mate score). */
  pawnsLost: number | null;
}

const capped = (cp: number) => Math.max(-1500, Math.min(1500, cp));

function compareAll(): { games: number; moves: number; compared: Compared[] } {
  const file = join(process.cwd(), "src/features/analysis/__fixtures__/lichess-2013-01-analysed.ndjson.gz");
  const games = gunzipSync(readFileSync(file))
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as { analysis?: LichessInfo[] });
  let moves = 0;
  const compared: Compared[] = [];
  for (const game of games) {
    const analysis = game.analysis ?? [];
    // analysis[i] is the position after move i; the first move has no evaluation before it.
    for (let i = 1; i < analysis.length; i++) {
      moves++;
      const info = analysis[i];
      if (!info?.variation) continue; // the engine's own move: lichess judges nothing
      const mover: Color = i % 2 === 0 ? "white" : "black";
      const opponent: Color = mover === "white" ? "black" : "white";
      const before = scoreFor(analysis[i - 1], mover);
      const after = scoreFor(info, opponent);
      if (!before || !after) continue;
      const ours = judgeMove(position(before, mover), position(after, opponent), "-");
      const lichess = (info.judgment?.name.toLowerCase() ?? null) as Mark;
      const cps = before.kind === "cp" && after.kind === "cp";
      compared.push({
        lichess,
        ours: asMark(ours),
        beforeCp: before.kind === "cp" ? before.value : null,
        // `after` is the opponent's view: the mover's score is its negative.
        pawnsLost: cps ? (capped(before.value) - capped(-after.value)) / 100 : null,
      });
    }
  }
  return { games: games.length, moves, compared };
}

describe("move feedback against lichess's own marks (518 real games)", () => {
  const { games, moves, compared } = compareAll();
  const marked = compared.filter((m) => m.lichess !== null);

  it("reads the whole data set", () => {
    expect(games).toBe(518);
    expect(moves).toBeGreaterThan(30_000);
    expect(compared.length).toBeGreaterThan(8_000);
    expect(marked.length).toBeGreaterThan(6_000);
  });

  it("marks every move lichess marks, at least as seriously", () => {
    const softer = marked.filter((m) => severity(m.ours) < severity(m.lichess));
    expect(softer).toEqual([]);
  });

  it("gives exactly lichess's mark in open positions (within 2 pawns, where the pawn rule adds nothing)", () => {
    // Within 2 pawns, 0.8 pawns lost always costs over 5 points of winning chances and
    // 1.5 pawns over 10, so the pawn rule never marks more than winning chances do.
    const open = compared.filter((m) => m.beforeCp !== null && Math.abs(m.beforeCp) < 200);
    expect(open.length).toBeGreaterThan(3_000);
    expect(open.filter((m) => m.ours !== m.lichess)).toEqual([]);
  });

  it("differs from lichess only by the pawn rule: material given away", () => {
    const different = compared.filter((m) => m.ours !== m.lichess);
    expect(different.length).toBeGreaterThan(0); // it does catch moves lichess lets pass
    const PAWN_LINE: Record<NonNullable<Mark>, number> = { inaccuracy: 0.8, mistake: 1.5, blunder: 3 };
    const unexplained = different.filter((m) => {
      if (m.ours === null || m.pawnsLost === null) return true;
      return severity(m.ours) < severity(m.lichess) || m.pawnsLost < PAWN_LINE[m.ours];
    });
    expect(unexplained).toEqual([]);
  });
});
