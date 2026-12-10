#!/usr/bin/env node
// Picks the puzzles 8th Rank ships from the lichess puzzle database
// (https://database.lichess.org/#puzzles, CC0) and writes them to
// src-tauri/resources/puzzles.tsv.gz. Run it again with the same input to get
// the same set: puzzles are picked by a fixed hash of their id, never at random.
//
//   node scripts/select-puzzles.mjs <lichess_db_puzzle.csv.zst>
//
// Needs the `zstd` command (Node's own zstd reader rejects lichess's files).
//
// What is kept:
// - Well-tested puzzles only: 1000+ plays, rating deviation ≤ 80, popularity ≥ 85
//   (Beginner: 300+ plays and popularity ≥ 80, as easy puzzles are rarer).
// - Five levels of PER_LEVEL puzzles, by lichess rating; in each level 15%
//   opening, 45% middlegame and 40% endgame puzzles.
// - Every rare theme (under 2000 well-tested puzzles): up to RARE_THEME_KEEP each.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const PER_LEVEL = 60_000;
const PHASE_SHARE = { opening: 0.15, middlegame: 0.45, endgame: 0.4 };
const RARE_THEME_LIMIT = 2000;
const RARE_THEME_KEEP = 300;

/** Levels by lichess puzzle rating (shared with src/features/puzzles/levels.ts). */
export const LEVELS = [
  { name: "beginner", min: 0, max: 999 },
  { name: "easy", min: 1000, max: 1399 },
  { name: "medium", min: 1400, max: 1799 },
  { name: "hard", min: 1800, max: 2199 },
  { name: "expert", min: 2200, max: 9999 },
];

const levelOf = (rating) => LEVELS.find((l) => rating >= l.min && rating <= l.max)?.name;
const phaseOf = (themes) => ["opening", "middlegame", "endgame"].find((p) => themes.includes(p));
const rank = (id) => createHash("sha256").update(id).digest().readUInt32BE(0);

function wellTested(rating, deviation, popularity, plays) {
  if (rating < 1000) return deviation <= 80 && popularity >= 80 && plays >= 300;
  return deviation <= 80 && popularity >= 85 && plays >= 1000;
}

async function main() {
  const input = process.argv[2];
  if (!input) throw new Error("usage: node scripts/select-puzzles.mjs <lichess_db_puzzle.csv.zst>");
  const zstd = spawn("zstd", ["-dc", "--long=31", input], { stdio: ["ignore", "pipe", "inherit"] });
  zstd.on("error", () => {
    throw new Error("the zstd command is needed (e.g. apt install zstd)");
  });
  const lines = createInterface({ input: zstd.stdout });

  /** Candidates by "level|phase", and by rare theme. */
  const strata = new Map();
  const byTheme = new Map();
  let header = true;
  let total = 0;
  for await (const line of lines) {
    if (header) {
      header = false;
      continue;
    }
    total++;
    const [id, fen, moves, rating, deviation, popularity, plays, themesText] = line.split(",");
    const r = Number(rating);
    if (!wellTested(r, Number(deviation), Number(popularity), Number(plays))) continue;
    const themes = themesText.split(" ");
    const level = levelOf(r);
    const phase = phaseOf(themes);
    if (!level || !phase) continue;
    const row = { id, fen, moves, rating: r, themes: themesText, rank: rank(id) };
    const key = `${level}|${phase}`;
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(row);
    for (const t of themes) {
      if (!byTheme.has(t)) byTheme.set(t, []);
      byTheme.get(t).push(row);
    }
  }

  const chosen = new Map();
  const lowestFirst = (a, b) => a.rank - b.rank;
  // Rare themes first, so every theme has puzzles.
  for (const [, rows] of byTheme) {
    if (rows.length >= RARE_THEME_LIMIT) continue;
    for (const row of rows.sort(lowestFirst).slice(0, RARE_THEME_KEEP)) chosen.set(row.id, row);
  }
  // Then each level and phase up to its share (rare-theme picks count towards it).
  for (const level of LEVELS) {
    for (const [phase, share] of Object.entries(PHASE_SHARE)) {
      const rows = (strata.get(`${level.name}|${phase}`) ?? []).sort(lowestFirst);
      const target = Math.round(PER_LEVEL * share);
      let have = rows.filter((r) => chosen.has(r.id)).length;
      for (const row of rows) {
        if (have >= target) break;
        if (chosen.has(row.id)) continue;
        chosen.set(row.id, row);
        have++;
      }
    }
  }

  const rows = [...chosen.values()].sort((a, b) => a.rating - b.rating || (a.id < b.id ? -1 : 1));
  const tsv = `id\tfen\tmoves\trating\tthemes\n${rows
    .map((r) => [r.id, r.fen, r.moves, r.rating, r.themes].join("\t"))
    .join("\n")}\n`;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = join(root, "src-tauri", "resources", "puzzles.tsv.gz");
  mkdirSync(dirname(out), { recursive: true });
  const gz = gzipSync(tsv, { level: 9 });
  writeFileSync(out, gz);

  const levels = LEVELS.map((l) => `${l.name} ${rows.filter((r) => levelOf(r.rating) === l.name).length}`);
  console.log(`read ${total} puzzles; kept ${rows.length} (${levels.join(", ")})`);
  console.log(
    `wrote ${out}: ${(tsv.length / 1e6).toFixed(1)} MB as text, ${(gz.length / 1e6).toFixed(1)} MB compressed`,
  );
}

await main();
