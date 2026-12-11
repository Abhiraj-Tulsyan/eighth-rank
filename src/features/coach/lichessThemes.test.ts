/**
 * A regression guard against a published reference: the lichess puzzle set
 * bundled with the app (CC0; src-tauri/resources/puzzles.tsv.gz), whose
 * puzzles are tagged with themes by lichess. On a fixed sample (every 50th
 * puzzle, about 5,850), each pattern detector is run on the solver's moves as
 * the coach uses it (the pattern, and the solution's line winning 2 points
 * or more within 4 plies; a mating move is called mate instead), and
 * compared with the tags.
 *
 * Tags are not complete (a puzzle tagged only "mate" can contain a real
 * skewer), so "precision" here is a lower bound. The floors sit a little
 * under what was measured when the detectors were written (2026-12-11):
 *
 * | pattern   | lichess tag(s)                    | flagged | precision | recall |
 * |-----------|-----------------------------------|---------|-----------|--------|
 * | fork      | fork                              | 854     | 0.85      | 0.85   |
 * | pin       | pin                               | 184     | 0.67      | 0.29   |
 * | skewer    | skewer                            | 242     | 0.55      | 0.91   |
 * | discovered| discoveredAttack, discoveredCheck | 358     | 0.71      | 0.62   |
 * | trapped   | trappedPiece                      | 115     | 0.82      | 0.88   |
 * | dbl check | doubleCheck (most of them mate)   | 15      | 1.00      | 0.29   |
 *
 * The pin detector only finds new pins to the king that cost something, so
 * its recall is low by design: the coach would rather say nothing than say
 * something wrong.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type Chess, normalizeMove } from "chessops/chess";
import type { NormalMove } from "chessops/types";
import { parseUci } from "chessops/util";
import { expect, it } from "vitest";
import { positionFromFen } from "@/features/game/game";
import { lineGain } from "./coach";
import { findDiscovered, findDoubleCheck, findFork, findPin, findSkewer, findTrapped } from "./motifs";

const STEP = 50;

const DETECTORS: Record<
  string,
  { find: (pos: Chess, move: NormalMove) => unknown; tags: string[]; precision: number; recall: number }
> = {
  fork: { find: findFork, tags: ["fork"], precision: 0.8, recall: 0.8 },
  pin: { find: findPin, tags: ["pin"], precision: 0.6, recall: 0.25 },
  skewer: { find: findSkewer, tags: ["skewer"], precision: 0.5, recall: 0.85 },
  discovered: {
    find: findDiscovered,
    tags: ["discoveredAttack", "discoveredCheck"],
    precision: 0.66,
    recall: 0.58,
  },
  trapped: { find: findTrapped, tags: ["trappedPiece"], precision: 0.75, recall: 0.8 },
  doubleCheck: { find: findDoubleCheck, tags: ["doubleCheck"], precision: 0.95, recall: 0.25 },
};

it("the pattern detectors agree with lichess's puzzle themes", () => {
  const file = join(process.cwd(), "src-tauri", "resources", "puzzles.tsv.gz");
  const lines = gunzipSync(readFileSync(file)).toString("utf8").split("\n").slice(1).filter(Boolean);
  const stats = Object.fromEntries(Object.keys(DETECTORS).map((k) => [k, { tp: 0, fp: 0, fn: 0 }]));
  let puzzles = 0;
  for (let i = 0; i < lines.length; i += STEP) {
    const [, fen = "", moves = "", , themes = ""] = (lines[i] as string).split("\t");
    const tags = new Set(themes.split(" "));
    const pos = positionFromFen(fen);
    const line = moves.split(" ").map((uci) => {
      const move = normalizeMove(pos, parseUci(uci) as NormalMove) as NormalMove;
      pos.play(move);
      return move;
    });
    // Replay: the first move is the opponent's, then the solver's moves alternate.
    const at = positionFromFen(fen);
    const found = new Set<string>();
    line.forEach((move, j) => {
      if (j % 2 === 1) {
        const after = at.clone();
        after.play(move);
        // As the coach uses them: a mating move is called mate, not a pattern.
        const wins = !after.isCheckmate() && lineGain(at, line.slice(j, j + 4), at.turn) >= 2;
        for (const [name, d] of Object.entries(DETECTORS)) {
          if (wins && d.find(at, move)) found.add(name);
        }
      }
      at.play(move);
    });
    puzzles++;
    for (const [name, d] of Object.entries(DETECTORS)) {
      const s = stats[name] as { tp: number; fp: number; fn: number };
      const tagged = d.tags.some((t) => tags.has(t));
      if (found.has(name) && tagged) s.tp++;
      else if (found.has(name)) s.fp++;
      else if (tagged) s.fn++;
    }
  }
  expect(puzzles).toBeGreaterThan(5000);
  for (const [name, d] of Object.entries(DETECTORS)) {
    const s = stats[name] as { tp: number; fp: number; fn: number };
    const precision = s.tp / (s.tp + s.fp);
    const recall = s.tp / (s.tp + s.fn);
    expect(precision, `${name} precision (${s.tp} of ${s.tp + s.fp})`).toBeGreaterThanOrEqual(d.precision);
    expect(recall, `${name} recall (${s.tp} of ${s.tp + s.fn})`).toBeGreaterThanOrEqual(d.recall);
  }
}, 60_000);
