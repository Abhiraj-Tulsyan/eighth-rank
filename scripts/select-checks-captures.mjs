#!/usr/bin/env node
// Picks the positions of the Board vision drill "Checks and captures" from the
// puzzles 8th Rank already ships (src-tauri/resources/puzzles.tsv.gz, from the
// lichess puzzle database, CC0) and writes them to
// src/features/learn/data/checks-captures.tsv. Run it again to get the same
// list: positions are picked by a fixed hash of the puzzle's id, never at random.
//
//   node scripts/select-checks-captures.mjs
//
// A position is the puzzle's start: the opponent's first move played, so the
// side to move is the solver. What is kept:
// - the side to move is not in check (the drill is about your own checks);
// - 2 to 6 moves that give check and 2 to 8 captures, a move counted once per
//   from-to pair (a promotion that gives check with any piece is one check);
//   so there is always something to find, and never too much;
// - PER_SIDE positions with White to move and as many with Black to move, in
//   each 20% opening, 50% middlegame and 30% endgame puzzles; never the same
//   placement twice.
// src/features/learn/vision/checksCaptures.test.ts checks every kept position
// again with the app's own rules.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { Chess } from "chessops/chess";
import { makeBoardFen, makeFen, parseFen } from "chessops/fen";
import { parseUci, squareFile, squareRank } from "chessops/util";

const PER_SIDE = 250;
const PHASE_SHARE = { opening: 0.2, middlegame: 0.5, endgame: 0.3 };
const CHECKS = [2, 6];
const CAPTURES = [2, 8];

const rank = (id) => createHash("sha256").update(id).digest().readUInt32BE(0);
const phaseOf = (themes) => ["opening", "middlegame", "endgame"].find((p) => themes.includes(p));

/** How many from-to pairs give check, and how many capture, for the side to move. */
function count(pos) {
  let checks = 0;
  let captures = 0;
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    for (const to of dests) {
      const promoting = piece.role === "pawn" && squareRank(to) === (piece.color === "white" ? 7 : 0);
      const roles = promoting ? ["queen", "rook", "bishop", "knight"] : [undefined];
      const check = roles.some((promotion) => {
        const after = pos.clone();
        after.play(promotion ? { from, to, promotion } : { from, to });
        return after.isCheck();
      });
      const target = pos.board.get(to);
      const enPassant = piece.role === "pawn" && to === pos.epSquare && squareFile(from) !== squareFile(to);
      if (check) checks++;
      if ((target && target.color !== piece.color) || enPassant) captures++;
    }
  }
  return { checks, captures };
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "src-tauri", "resources", "puzzles.tsv.gz");
const lines = gunzipSync(readFileSync(source)).toString("utf8").split("\n").slice(1).filter(Boolean);

const strata = new Map();
let read = 0;
for (const line of lines) {
  read++;
  const [id, fen, moves, , themes] = line.split("\t");
  const phase = phaseOf(themes.split(" "));
  if (!phase) continue;
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const first = parseUci(moves.split(" ")[0]);
  if (!first || !pos.isLegal(first)) throw new Error(`puzzle ${id}: its first move is not legal`);
  pos.play(first);
  if (pos.isCheck()) continue;
  const { checks, captures } = count(pos);
  if (checks < CHECKS[0] || checks > CHECKS[1] || captures < CAPTURES[0] || captures > CAPTURES[1]) continue;
  const key = `${pos.turn}|${phase}`;
  if (!strata.has(key)) strata.set(key, []);
  strata.get(key).push({ id, fen: makeFen(pos.toSetup()), last: moves.split(" ")[0], rank: rank(id) });
}

const kept = [];
const placements = new Set();
for (const side of ["white", "black"]) {
  for (const [phase, share] of Object.entries(PHASE_SHARE)) {
    const rows = (strata.get(`${side}|${phase}`) ?? []).sort(
      (a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1),
    );
    let have = 0;
    for (const row of rows) {
      if (have >= Math.round(PER_SIDE * share)) break;
      const placement = makeBoardFen(Chess.fromSetup(parseFen(row.fen).unwrap()).unwrap().board);
      if (placements.has(placement)) continue;
      placements.add(placement);
      kept.push(row);
      have++;
    }
  }
}

kept.sort((a, b) => (a.id < b.id ? -1 : 1));
const tsv = `id\tfen\tlast\n${kept.map((r) => [r.id, r.fen, r.last].join("\t")).join("\n")}\n`;
const out = join(root, "src", "features", "learn", "data", "checks-captures.tsv");
writeFileSync(out, tsv);
console.log(
  `read ${read} puzzles; kept ${kept.length} positions; wrote ${out} (${(tsv.length / 1e3).toFixed(1)} kB)`,
);
