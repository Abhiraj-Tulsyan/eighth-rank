#!/usr/bin/env node
// Builds the World Championship games shown on the Learn page.
//
//   node scripts/build-wcc-games.mjs <folder>
//
// <folder> holds the event files downloaded from pgnmentor.com ("Events" →
// "World Championships"): WorldChamp1886.pgn … WorldChamp2024.pgn,
// PCAChamp1993.pgn, PCAChamp1995.pgn, FideChamp1993.pgn, FideChamp1996.pgn and
// FideChamp2005.pgn (the FIDE knockout events of 1998–2004 are not title
// matches and are left out). pgnmentor.com has no file for the 2026 match yet:
// its games come from the PGN export of the official lichess broadcast,
// https://lichess.org/api/broadcast/qfkdt8mn.pgn, saved in the same folder as
// WorldChamp2026-lichess.pgn.
//
// Only the moves and these headers are kept: Event, Site, Date, Round, White,
// Black, Result, and WhiteElo / BlackElo when known. Comments (the broadcast's
// clock times and engine evaluations among them), NAGs, side lines and every
// other header are dropped. Every game is replayed move by move with chessops
// and written back in standard notation (SAN), so a move that is not legal
// stops the build.
//
// Writes src/features/learn/data/world-championships.pgn (all games, match by
// match) and world-championships.json (the matches: year, title, number of
// games, in the same order).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePgn, startingPosition } from "chessops/pgn";
import { makeSanAndPlay, parseSan } from "chessops/san";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src", "features", "learn", "data");

/**
 * The title matches (and the three title tournaments), oldest first. The
 * title names the winner first; for a drawn match, or the 1984 match that was
 * ended without a result, the champion who kept the title comes first. Names
 * are spelt as in the games (Bogoljubow, Janowsky, Kortschnoj).
 */
const MATCHES = [
  ["WorldChamp1886.pgn", 1886, "Steinitz – Zukertort"],
  ["WorldChamp1889.pgn", 1889, "Steinitz – Chigorin"],
  ["WorldChamp1890.pgn", 1890, "Steinitz – Gunsberg"],
  ["WorldChamp1892.pgn", 1892, "Steinitz – Chigorin"],
  ["WorldChamp1894.pgn", 1894, "Lasker – Steinitz"],
  ["WorldChamp1896.pgn", 1896, "Lasker – Steinitz"],
  ["WorldChamp1907.pgn", 1907, "Lasker – Marshall"],
  ["WorldChamp1908.pgn", 1908, "Lasker – Tarrasch"],
  ["WorldChamp1909.pgn", 1909, "Lasker – Janowsky"],
  ["WorldChamp1910a.pgn", 1910, "Lasker – Schlechter"],
  ["WorldChamp1910b.pgn", 1910, "Lasker – Janowsky"],
  ["WorldChamp1921.pgn", 1921, "Capablanca – Lasker"],
  ["WorldChamp1927.pgn", 1927, "Alekhine – Capablanca"],
  ["WorldChamp1929.pgn", 1929, "Alekhine – Bogoljubow"],
  ["WorldChamp1934.pgn", 1934, "Alekhine – Bogoljubow"],
  ["WorldChamp1935.pgn", 1935, "Euwe – Alekhine"],
  ["WorldChamp1937.pgn", 1937, "Alekhine – Euwe"],
  ["WorldChamp1948.pgn", 1948, "Tournament, The Hague and Moscow"],
  ["WorldChamp1951.pgn", 1951, "Botvinnik – Bronstein"],
  ["WorldChamp1954.pgn", 1954, "Botvinnik – Smyslov"],
  ["WorldChamp1957.pgn", 1957, "Smyslov – Botvinnik"],
  ["WorldChamp1958.pgn", 1958, "Botvinnik – Smyslov"],
  ["WorldChamp1960.pgn", 1960, "Tal – Botvinnik"],
  ["WorldChamp1961.pgn", 1961, "Botvinnik – Tal"],
  ["WorldChamp1963.pgn", 1963, "Petrosian – Botvinnik"],
  ["WorldChamp1966.pgn", 1966, "Petrosian – Spassky"],
  ["WorldChamp1969.pgn", 1969, "Spassky – Petrosian"],
  ["WorldChamp1972.pgn", 1972, "Fischer – Spassky"],
  ["WorldChamp1978.pgn", 1978, "Karpov – Kortschnoj"],
  ["WorldChamp1981.pgn", 1981, "Karpov – Kortschnoj"],
  ["WorldChamp1984.pgn", 1984, "Karpov – Kasparov"],
  ["WorldChamp1985.pgn", 1985, "Kasparov – Karpov"],
  ["WorldChamp1986.pgn", 1986, "Kasparov – Karpov"],
  ["WorldChamp1987.pgn", 1987, "Kasparov – Karpov"],
  ["WorldChamp1990.pgn", 1990, "Kasparov – Karpov"],
  ["PCAChamp1993.pgn", 1993, "Kasparov – Short (PCA)"],
  ["FideChamp1993.pgn", 1993, "Karpov – Timman (FIDE)"],
  ["PCAChamp1995.pgn", 1995, "Kasparov – Anand (PCA)"],
  ["FideChamp1996.pgn", 1996, "Karpov – Kamsky (FIDE)"],
  ["WorldChamp2000.pgn", 2000, "Kramnik – Kasparov"],
  ["WorldChamp2004.pgn", 2004, "Kramnik – Leko"],
  ["FideChamp2005.pgn", 2005, "Tournament, San Luis (FIDE)"],
  ["WorldChamp2006.pgn", 2006, "Kramnik – Topalov"],
  ["WorldChamp2007.pgn", 2007, "Tournament, Mexico City"],
  ["WorldChamp2008.pgn", 2008, "Anand – Kramnik"],
  ["WorldChamp2010.pgn", 2010, "Anand – Topalov"],
  ["WorldChamp2012.pgn", 2012, "Anand – Gelfand"],
  ["WorldChamp2013.pgn", 2013, "Carlsen – Anand"],
  ["WorldChamp2014.pgn", 2014, "Carlsen – Anand"],
  ["WorldChamp2016.pgn", 2016, "Carlsen – Karjakin"],
  ["WorldChamp2018.pgn", 2018, "Carlsen – Caruana"],
  ["WorldChamp2021.pgn", 2021, "Carlsen – Nepomniachtchi"],
  ["WorldChamp2023.pgn", 2023, "Ding Liren – Nepomniachtchi"],
  ["WorldChamp2024.pgn", 2024, "Gukesh – Ding Liren"],
  ["WorldChamp2026-lichess.pgn", 2026, "Sindarov – Gukesh"],
];

/**
 * Player names written as in the other matches' games. The lichess broadcast
 * of 2026 gives Gukesh's FIDE name, "Gukesh D"; the pgnmentor.com file of 2024
 * writes "Gukesh,D", so both matches name him the same way ("Gukesh").
 */
const NAMES = new Map([["Gukesh D", "Gukesh,D"]]);

/**
 * Games that were never played but appear in the source with a placeholder
 * move: 1972 game 2, which Fischer forfeited by not appearing (recorded as
 * "1.d4 0-1"). Games with no moves at all (2006 game 5, forfeited by Kramnik)
 * are dropped anyway.
 */
const FORFEITS = [{ file: "WorldChamp1972.pgn", round: "2" }];

const KEEP = ["Event", "Site", "Date", "Round", "White", "Black", "Result"];
const ELO = ["WhiteElo", "BlackElo"];
const RESULTS = new Set(["1-0", "0-1", "1/2-1/2"]);

const quote = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * Movetext with move numbers, in lines shorter than 80 characters (PGN export
 * format, §8.2.1); a move number stays on the line of its move.
 */
function movetext(sans, result) {
  const words = sans.map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${san}` : san));
  words.push(result);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (line && line.length + 1 + word.length >= 80) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  lines.push(line);
  return lines.join("\n");
}

function build(folder) {
  const games = [];
  const index = [];
  const dropped = [];
  for (const [file, year, title] of MATCHES) {
    const parsed = parsePgn(readFileSync(join(folder, file), "utf8"));
    const kept = [];
    const events = [];
    parsed.forEach((game, order) => {
      const header = (name) => {
        const value = (game.headers.get(name) ?? "").trim();
        return name === "White" || name === "Black" ? (NAMES.get(value) ?? value) : value;
      };
      const round = header("Round");
      const where = `${file} round ${round} (${header("White")} – ${header("Black")})`;
      const start = startingPosition(game.headers);
      if (start.isErr) throw new Error(`${where}: ${start.error.message}`);
      const pos = start.value;
      if (pos.fullmoves !== 1 || pos.turn !== "white" || game.headers.has("FEN")) {
        throw new Error(`${where}: does not start from the initial position`);
      }
      const sans = [];
      for (const node of game.moves.mainline()) {
        const move = parseSan(pos, node.san);
        if (!move) throw new Error(`${where}: illegal move ${sans.length + 1} "${node.san}"`);
        sans.push(makeSanAndPlay(pos, move));
      }
      const result = header("Result");
      if (!RESULTS.has(result)) throw new Error(`${where}: unknown result "${result}"`);
      if (pos.isCheckmate() && result !== (pos.turn === "white" ? "0-1" : "1-0")) {
        throw new Error(`${where}: ends in checkmate but the result says ${result}`);
      }
      const forfeit = FORFEITS.some((f) => f.file === file && f.round === round);
      if (sans.length === 0 || forfeit) {
        dropped.push(`${where}: ${forfeit ? "forfeit" : "no moves"} (${result})`);
        return;
      }
      for (const name of KEEP) if (!header(name)) throw new Error(`${where}: no ${name} header`);
      const event = header("Event");
      if (!events.includes(event)) events.push(event);
      const tags = KEEP.map((name) => `[${name} ${quote(header(name))}]`);
      for (const name of ELO) {
        const elo = header(name);
        if (/^[1-9]\d{3}$/.test(elo)) tags.push(`[${name} ${quote(elo)}]`);
      }
      kept.push({
        // The source lists a tournament's games out of order: event, then round.
        sort: [events.indexOf(event), Number.parseFloat(round) || 0, order],
        text: `${tags.join("\n")}\n\n${movetext(sans, result)}\n`,
      });
    });
    kept.sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1] || a.sort[2] - b.sort[2]);
    games.push(...kept.map((g) => g.text));
    index.push({ year, title, games: kept.length });
  }
  return { games, index, dropped };
}

const folder = process.argv[2];
if (!folder) {
  console.error("usage: node scripts/build-wcc-games.mjs <folder with the downloaded .pgn files>");
  process.exit(2);
}
const { games, index, dropped } = build(folder);
const pgn = games.join("\n");
writeFileSync(join(outDir, "world-championships.pgn"), pgn);
writeFileSync(
  join(outDir, "world-championships.json"),
  `[\n${index.map((match) => JSON.stringify(match)).join(",\n")}\n]\n`,
);
for (const line of dropped) console.log(`left out: ${line}`);
console.log(
  `${index.length} matches, ${games.length} games, ${(Buffer.byteLength(pgn) / 1024).toFixed(0)} KB → ${outDir}`,
);
