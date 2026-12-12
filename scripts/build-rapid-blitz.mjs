#!/usr/bin/env node
// Builds the World Rapid and World Blitz Championship games shown on the
// Learn page (Learn → Championships → World Rapid / World Blitz).
//
//   node scripts/build-rapid-blitz.mjs <cache folder> [--fide <folder>]
//
// The games come from the official lichess broadcasts of each edition, whose
// games lichess releases under the Creative Commons Attribution-ShareAlike 4.0
// licence (https://database.lichess.org/#broadcasts). Each broadcast's PGN
// export (https://lichess.org/api/broadcast/<id>.pgn) and its round list
// (https://lichess.org/api/broadcast/<id>) are downloaded into <cache folder>
// the first time, with the official pairings and results of every Swiss round
// from chess-results.com (the tournaments' pairings and results site), one
// request at a time, and read from there afterwards. The cache is never
// committed.
//
// The build refuses an edition that would need cleaning, so an unclean year
// cannot slip in: it lists every problem and writes nothing on the same game
// twice (one pairing twice in a Swiss round, or the same players and moves
// twice in a section), any illegal move, a game that does not start from the
// initial position, a game that ends in checkmate with another result, an
// unknown result or round name, a player with two names (or a name with two
// FIDE ids) in one section, a Swiss game that is not in the official
// pairings, and more than 1% of an edition's games left out. What is not a
// problem is listed in rapid-blitz-changes.tsv:
// - a board with no moves at all (a forfeit, or a board whose moves were not
//   relayed) is not a game to replay: it is left out;
// - moves recorded after a dead position (most often the kings put back in the
//   centre after the game) are cut: FIDE's Laws (5.2.2) end the game at the
//   dead position, and the app reads a record that way. Such a game must be a
//   draw; one with another result is a problem;
// - a Swiss game whose result is not the official one: when the board decides
//   the result by the Laws (checkmate, stalemate, a dead position) and that is
//   the official result, it gets the official result; otherwise it is left
//   out, as its record cannot be trusted (one broadcast had two boards' games
//   the other way round).
// Every Swiss game shipped has the official result and is on its official
// board. Knockout and play-off games are not on chess-results.com: their
// results are checked against FIDE's reports by rapidBlitz.test.ts.
//
// Only the moves and these headers are kept: Event, Site, Date, Round, White,
// Black, Result, and WhiteElo / BlackElo when known, written the same way for
// every game of a section: Event "FIDE World Rapid Championship 2025" (or
// "FIDE Women's World Blitz Championship 2024"…), Site the city, Date the day
// the round started (from the broadcast's round list, in the venue's time
// zone: a few games carry the date of another day), Round "<round>.<board>"
// (a knockout or play-off game takes the next round number after the Swiss,
// and its boards are numbered in the order lichess lists them). Comments (the
// broadcast's clock times and engine evaluations among them), NAGs, side lines
// and every other header are dropped.
//
// With --fide <folder>, the games are also compared with FIDE's own PGN files
// (in <folder>, as unzipped from the event sites: wrbc2024_rapid_open/,
// wrbc2024_rapid_women/, wrbc2024_blitz_open/, wrbc2024_blitz_women/,
// wrbc2025_rapid/rapid/{open,women}/ and wrbc2025_blitz/blitz/{open,women}/),
// and the differences are printed. FIDE's files carry no licence: they are a
// check, never a source.
//
// Writes, in src/features/learn/data/:
// - rapid-blitz/<year>-<rapid|blitz>-<open|women>.pgn: one file per section;
// - rapid-blitz.json: the editions, their sections and rounds (read by
//   src/features/learn/rapidBlitz.ts);
// - rapid-blitz-changes.tsv: every game left out, cut or given the official
//   result, and why.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { parsePgn, startingPosition } from "chessops/pgn";
import { makeSanAndPlay, parseSan } from "chessops/san";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = join(root, "src", "features", "learn", "data");
const sectionDir = join(dataDir, "rapid-blitz");

const USER_AGENT = "8th Rank data build (https://github.com/Abhiraj-Tulsyan/eighth-rank)";
const API = "https://lichess.org/api/broadcast";

/**
 * The editions, newest first, and each section's lichess broadcasts (lichess
 * splits a big section into upper and lower boards, and puts the blitz
 * knockouts in a broadcast of their own) and its tournament on
 * chess-results.com. `champion` is the winner as FIDE's report names them
 * (the reports are listed in src/features/learn/data/README.md); a shared
 * title names both. 2023 and earlier are left out for now (README).
 */
const EDITIONS = [
  {
    year: 2025,
    site: "Doha",
    timeZone: "Asia/Qatar",
    sections: {
      "rapid-open": { tours: ["eh5vhBX4", "GPRDg7Hm"], results: 1313074, champion: "Magnus Carlsen" },
      "rapid-women": { tours: ["GybFd02o"], results: 1313075, champion: "Aleksandra Goryachkina" },
      "blitz-open": {
        tours: ["LayZFpsL", "3z7czH1E", "YqSZq8XJ"],
        results: 1313076,
        champion: "Magnus Carlsen",
      },
      "blitz-women": { tours: ["NQorGmV3", "DbgX4VQD"], results: 1313077, champion: "Bibisara Assaubayeva" },
    },
  },
  {
    year: 2024,
    site: "New York",
    timeZone: "America/New_York",
    sections: {
      "rapid-open": { tours: ["zsiKgSQq", "zhsXVzKt"], results: 1074690, champion: "Volodar Murzin" },
      "rapid-women": { tours: ["6J76KbFG"], results: 1074691, champion: "Humpy Koneru" },
      "blitz-open": {
        tours: ["ls1b76YS", "k1zrWM91", "AQ28hmmO"],
        results: 1074692,
        champion: "Magnus Carlsen and Ian Nepomniachtchi (shared)",
      },
      "blitz-women": { tours: ["mguNQuBg", "KVFwAvpj"], results: 1074693, champion: "Ju Wenjun" },
    },
  },
];

/** The Event header of a section's games. */
const EVENTS = {
  "rapid-open": (year) => `FIDE World Rapid Championship ${year}`,
  "rapid-women": (year) => `FIDE Women's World Rapid Championship ${year}`,
  "blitz-open": (year) => `FIDE World Blitz Championship ${year}`,
  "blitz-women": (year) => `FIDE Women's World Blitz Championship ${year}`,
};

/**
 * The names the app gives the rounds that are not Swiss rounds ("Round 5"
 * stays as it is), from the names in lichess's round lists. An unknown name
 * stops the build: add it here.
 */
const ROUND_NAMES = new Map([
  ["Tiebreaks", "Play-off"],
  ["Quarter-Final - Game 1", "Quarter-finals, game 1"],
  ["Quarter-Final - Game 2", "Quarter-finals, game 2"],
  ["Quarter-Final - Game 3", "Quarter-finals, game 3"],
  ["Quarter-Final - Game 4", "Quarter-finals, game 4"],
  ["Semi-Final - Game 1", "Semi-finals, game 1"],
  ["Semi-Final - Game 2", "Semi-finals, game 2"],
  ["Semi-Final - Game 3", "Semi-finals, game 3"],
  ["Semi-Final - Game 4", "Semi-finals, game 4"],
  ["Semi-Final - Tie-breaks", "Semi-finals, tiebreaks"],
  ["Final - Game 1", "Final, game 1"],
  ["Final - Game 2", "Final, game 2"],
  ["Final - Game 3", "Final, game 3"],
  ["Final - Game 4", "Final, game 4"],
  ["Final - Tie-breaks", "Final, tiebreaks"],
  ["Semifinals | Game 1", "Semi-finals, game 1"],
  ["Semifinals | Game 2", "Semi-finals, game 2"],
  ["Semifinals | Game 3", "Semi-finals, game 3"],
  ["Semifinals | Game 4", "Semi-finals, game 4"],
  ["Finals | Game 1", "Final, game 1"],
  ["Finals | Game 2", "Final, game 2"],
  ["Finals | Game 3", "Final, game 3"],
  ["Finals | Game 4", "Final, game 4"],
]);

/** At most this share of an edition's games may be left out; more stops the build. */
const MAX_LEFT_OUT = 0.01;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Downloads `url` into `file` unless it is there already: one request at a time, a pause after each. */
async function cached(url, file) {
  if (existsSync(file)) return readFileSync(file, "utf8");
  console.log(`downloading ${url}`);
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (response.status === 429 && attempt < 4) {
      console.log("  the site asks to slow down: waiting a minute");
      await sleep(61_000);
      continue;
    }
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const text = await response.text();
    writeFileSync(file, text);
    await sleep(1_500);
    return text;
  }
}

/** The official pairings and results of a Swiss round, as saved in the cache. */
const resultsFile = (cache, tournament, round) =>
  join(cache, `chess-results-${tournament}-round-${round}.html`);

async function download(cache) {
  mkdirSync(cache, { recursive: true });
  for (const edition of EDITIONS) {
    for (const section of Object.values(edition.sections)) {
      let swissRounds = 0;
      for (const tour of section.tours) {
        const info = JSON.parse(await cached(`${API}/${tour}`, join(cache, `${tour}.json`)));
        swissRounds = Math.max(swissRounds, info.rounds.filter((r) => /^Round \d+$/.test(r.name)).length);
        await cached(`${API}/${tour}.pgn`, join(cache, `${tour}.pgn`));
      }
      for (let round = 1; round <= swissRounds; round++) {
        await cached(
          `https://chess-results.com/tnr${section.results}.aspx?lan=1&art=2&rd=${round}&zeilen=99999`,
          resultsFile(cache, section.results, round),
        );
      }
    }
  }
}

const KEEP = ["Event", "Site", "Date", "Round", "White", "Black", "Result"];
const RESULTS = new Set(["1-0", "0-1", "1/2-1/2", "*"]);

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

/** "89. Nxf7" or "88... Kxh1": the last move of `sans`, numbered. */
function moveLabel(sans) {
  const n = sans.length;
  return `${Math.ceil(n / 2)}.${n % 2 === 1 ? "" : ".."} ${sans[n - 1]}`;
}

/** "2025.12.26": the day `time` (ms) falls on in `timeZone`. */
function dayIn(time, timeZone) {
  const found = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(new Date(time))
    .map((p) => [p.type, p.value]);
  const parts = Object.fromEntries(found);
  return `${parts.year}.${parts.month}.${parts.day}`;
}

/** "Round 5" stays; the others as ROUND_NAMES says; an unknown name stops the build. */
function roundName(name, where) {
  if (/^Round \d+$/.test(name)) return name;
  const named = ROUND_NAMES.get(name);
  if (!named) throw new Error(`${where}: unknown round name "${name}" (add it to ROUND_NAMES)`);
  return named;
}

/** A name as a key: no accents, case, punctuation or word order ("Gukesh, D" = "Gukesh D"). */
function nameKey(name) {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\*\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .sort()
    .join(" ");
}

/** The same player in two spellings: "Ashwath Kaushik" and "Ashwath, Kaushik"; "Carlsen, Magnus *)". */
function sameName(a, b) {
  return nameKey(a) === nameKey(b);
}

/**
 * Replays a game's main line: its moves in SAN, or an error naming the first
 * illegal move. FIDE Laws 5.2.2: a dead position ends the game at once (the
 * app reads a record that way too); the moves the record has after it are
 * returned apart.
 */
function replay(game) {
  const start = startingPosition(game.headers);
  if (start.isErr) return { error: start.error.message };
  const pos = start.value;
  if (game.headers.has("FEN") || pos.fullmoves !== 1 || pos.turn !== "white") {
    return { error: "does not start from the initial position" };
  }
  const sans = [];
  const line = [...game.moves.mainline()];
  for (const [i, node] of line.entries()) {
    if (pos.isInsufficientMaterial()) return { sans, pos, afterEnd: line.slice(i).map((n) => n.san) };
    const move = parseSan(pos, node.san);
    if (!move) return { error: `illegal move ${sans.length + 1} "${node.san}"`, sans };
    sans.push(makeSanAndPlay(pos, move));
  }
  return { sans, pos, afterEnd: [] };
}

/** The result the Laws give the final position, if they decide it: checkmate (5.1.1), stalemate (5.2.1), dead position (5.2.2). */
function decidedOnTheBoard(pos) {
  if (pos.isCheckmate()) return pos.turn === "white" ? "0-1" : "1-0";
  if (pos.isStalemate() || pos.isInsufficientMaterial()) return "1/2-1/2";
  return null;
}

/** The official pairings of a Swiss round (chess-results.com): board, White, Black and result of each. */
function officialRound(file) {
  const text = readFileSync(file, "utf8");
  const cell = (c) =>
    c
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;| /g, " ")
      .replace(/&frac12;/g, "½")
      .replace(/&amp;/g, "&")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .trim();
  const RESULT = { "1-0": "1-0", "0-1": "0-1", "½-½": "1/2-1/2" };
  // A pairing row: board, number, flag, title, White, rating, points, result,
  // points, title, Black, rating, flag, number (and a PGN link on some pages).
  return [...text.matchAll(/<tr class="CRn?g[12]b?"[^>]*>(.*?)<\/tr>/gs)]
    .map((tr) => [...tr[1].matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((c) => cell(c[1])))
    .filter((c) => (c.length === 14 || c.length === 15) && /^\d+$/.test(c[0]))
    .map((c) => ({
      board: Number(c[0]),
      white: c[4],
      black: c[10],
      text: c[7],
      // A forfeit ("+ - -") or an unplayed pairing has no game result.
      result: RESULT[c[7].replace(/\s+/g, "")] ?? null,
    }));
}

/**
 * One section: its games round by round, board by board, each checked against
 * the rules and the official results. Problems are collected, not thrown, so
 * the build can list them all.
 */
function buildSection(cache, edition, id, config) {
  const label = `${edition.year} ${id}`;
  /** Round name → { name, startsAt, games }, in lichess's order. */
  const rounds = new Map();
  let exported = 0;
  for (const tour of config.tours) {
    const info = JSON.parse(readFileSync(join(cache, `${tour}.json`), "utf8"));
    const byId = new Map(info.rounds.map((r) => [r.id, r]));
    for (const r of info.rounds) {
      const name = roundName(r.name, `${label} ${tour}`);
      if (!rounds.has(name)) rounds.set(name, { name, startsAt: r.startsAt, games: [] });
    }
    for (const game of parsePgn(readFileSync(join(cache, `${tour}.pgn`), "utf8"))) {
      exported++;
      const url = game.headers.get("BroadcastURL") ?? "";
      const round = byId.get(url.split("/").at(-1));
      if (!round) throw new Error(`${label} ${tour}: a game of an unknown round (${url})`);
      rounds.get(roundName(round.name, label)).games.push(game);
    }
  }

  const kept = [];
  /** [year, section, round, board, white, black, result, what was done]. */
  const changes = [];
  const problems = [];
  const names = new Map(); // FIDE id → name
  const ids = new Map(); // name → FIDE id
  const seen = new Map(); // players and moves → where
  const roundList = [];
  let movedBoards = 0;
  let missing = [];
  for (const round of rounds.values()) {
    if (round.games.length === 0) continue;
    const swiss = /^Round (\d+)$/.exec(round.name);
    const last = roundList.at(-1)?.number ?? 0;
    // A Swiss round keeps its number; a knockout or play-off round takes the next one.
    const number = swiss ? Number(swiss[1]) : last + 1;
    if (number <= last) throw new Error(`${label}: ${round.name} comes after round ${last}`);
    const official = swiss ? officialRound(resultsFile(cache, config.results, number)) : null;
    if (official && official.length === 0) problems.push(`${label} ${round.name}: no official pairings`);
    const pairs = new Set();
    const keptHere = [];
    for (const [order, game] of round.games.entries()) {
      const h = (name) => (game.headers.get(name) ?? "").trim();
      const row = (board, result) => [edition.year, id, round.name, board, h("White"), h("Black"), result];
      const headerBoard = Number(/^\d+\.(\d+)$/.exec(h("Round"))?.[1]);
      let board = order + 1;
      let officialResult = null;
      if (official) {
        // The official board: the broadcast's own numbers are not always right
        // (2024's broadcasts join relay feeds that each number from 1).
        const at = official.find((o) => sameName(o.white, h("White")) && sameName(o.black, h("Black")));
        if (!at) {
          problems.push(
            `${label} ${round.name} (${h("White")} – ${h("Black")}): not in the official pairings`,
          );
          continue;
        }
        board = at.board;
        if (board !== headerBoard) movedBoards++;
        officialResult = at;
      }
      const where = `${label} ${round.name} board ${board} (${h("White")} – ${h("Black")})`;
      const pair = `${nameKey(h("White"))} | ${nameKey(h("Black"))}`;
      // In a Swiss round two players meet once; a play-off round can pair them again.
      if (swiss && pairs.has(pair)) {
        problems.push(`${where}: the same pairing twice in the round`);
        continue;
      }
      pairs.add(pair);
      for (const side of ["White", "Black"]) {
        const name = h(side);
        if (!name) problems.push(`${where}: no ${side} name`);
        const fideId = h(`${side}FideId`);
        if (!fideId) continue;
        if (names.has(fideId) && names.get(fideId) !== name) {
          problems.push(`${where}: FIDE id ${fideId} is "${names.get(fideId)}" and "${name}"`);
        }
        if (ids.has(name) && ids.get(name) !== fideId) {
          problems.push(`${where}: "${name}" has FIDE ids ${ids.get(name)} and ${fideId}`);
        }
        names.set(fideId, name);
        ids.set(name, fideId);
      }
      let result = h("Result");
      if (!RESULTS.has(result)) {
        problems.push(`${where}: unknown result "${result}"`);
        continue;
      }
      const played = replay(game);
      if (played.error) {
        problems.push(`${where}: ${played.error}`);
        continue;
      }
      if (played.sans.length === 0) {
        const why = h("Termination") ? ` (${h("Termination").toLowerCase()})` : "";
        changes.push([...row(board, result), `left out: no moves${why}`]);
        continue;
      }
      if (officialResult && officialResult.result !== result) {
        const decided = decidedOnTheBoard(played.pos);
        if (decided && decided === officialResult.result) {
          changes.push([
            ...row(board, result),
            `result ${decided}: the official result, which the final position decides by the Laws`,
          ]);
          result = decided;
        } else {
          changes.push([
            ...row(board, result),
            `left out: the official result is ${officialResult.text} (chess-results.com tournament ${config.results}, round ${number})`,
          ]);
          continue;
        }
      }
      const decided = decidedOnTheBoard(played.pos);
      if (played.pos.isCheckmate() && result !== decided) {
        problems.push(`${where}: ends in checkmate but the result says ${result}`);
      }
      if (played.afterEnd.length > 0) {
        // A dead position is a draw (5.2.2): a game that goes on after one with another result is not clean.
        if (result !== "1/2-1/2") {
          problems.push(`${where}: moves after a dead position, and the result is ${result}`);
          continue;
        }
        changes.push([
          ...row(board, result),
          `cut after ${moveLabel(played.sans)}: ${played.afterEnd.join(" ")} (moves after a dead position, FIDE Laws 5.2.2)`,
        ]);
      }
      const same = `${pair} | ${played.sans.join(" ")}`;
      if (seen.has(same)) problems.push(`${where}: the same game as ${seen.get(same)}`);
      seen.set(same, where);
      const values = {
        Event: EVENTS[id](edition.year),
        Site: edition.site,
        Date: dayIn(round.startsAt, edition.timeZone),
        Round: `${number}.${board}`,
        White: h("White"),
        Black: h("Black"),
        Result: result,
      };
      const tags = KEEP.map((name) => `[${name} ${quote(values[name])}]`);
      for (const name of ["WhiteElo", "BlackElo"]) {
        if (/^[1-9]\d{3}$/.test(h(name))) tags.push(`[${name} ${quote(h(name))}]`);
      }
      keptHere.push({
        text: `${tags.join("\n")}\n\n${movetext(played.sans, result)}\n`,
        white: h("White"),
        black: h("Black"),
        result,
        board,
        sans: played.sans,
        round: round.name,
      });
    }
    keptHere.sort((a, b) => a.board - b.board);
    for (const [i, g] of keptHere.entries()) {
      if (i > 0 && keptHere[i - 1].board === g.board)
        problems.push(`${label} ${round.name}: two games on board ${g.board}`);
    }
    if (official) {
      // Every shipped Swiss game has the official result (checked again, whatever happened above).
      for (const g of keptHere) {
        const at = official.find((o) => o.board === g.board);
        if (at?.result !== g.result)
          problems.push(`${label} ${round.name} board ${g.board}: not the official result`);
      }
      // Official games with a result that the broadcast does not have (its moves were never relayed).
      missing = missing.concat(
        official
          .filter(
            (o) =>
              o.result &&
              !round.games.some(
                (g) =>
                  sameName(o.white, g.headers.get("White") ?? "") &&
                  sameName(o.black, g.headers.get("Black") ?? ""),
              ),
          )
          .map((o) => `${round.name} board ${o.board}: ${o.white} – ${o.black} ${o.text}`),
      );
    }
    if (keptHere.length > 0) {
      roundList.push({ name: round.name, number, games: keptHere.length });
      kept.push(...keptHere);
    }
  }
  const players = new Set(kept.flatMap((g) => [g.white, g.black])).size;
  return { label, exported, kept, changes, problems, rounds: roundList, players, movedBoards, missing };
}

/** FIDE's files of a section, when the comparison has them. */
const FIDE_FOLDERS = {
  "2024 rapid-open": ["wrbc2024_rapid_open"],
  "2024 rapid-women": ["wrbc2024_rapid_women"],
  "2024 blitz-open": ["wrbc2024_blitz_open"],
  "2024 blitz-women": ["wrbc2024_blitz_women"],
  "2025 rapid-open": ["wrbc2025_rapid", "rapid", "open"],
  "2025 rapid-women": ["wrbc2025_rapid", "rapid", "women"],
  "2025 blitz-open": ["wrbc2025_blitz", "blitz", "open"],
  "2025 blitz-women": ["wrbc2025_blitz", "blitz", "women"],
};

function pgnFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? pgnFiles(join(dir, e.name)) : e.name.endsWith(".pgn") ? [join(dir, e.name)] : [],
    )
    .sort();
}

/**
 * Compares a section with FIDE's file: games matched by their players (in
 * order of play for players who met more than once), then results and moves.
 */
function compareWithFide(section, folder) {
  const keyed = (games) => {
    const count = new Map();
    const out = new Map();
    for (const g of games) {
      const pair = `${nameKey(g.white)} | ${nameKey(g.black)}`;
      const n = (count.get(pair) ?? 0) + 1;
      count.set(pair, n);
      out.set(`${pair} | ${n}`, g);
    }
    return out;
  };
  const fide = [];
  let fideIllegal = 0;
  let fideEmpty = 0;
  for (const file of pgnFiles(folder)) {
    for (const game of parsePgn(readFileSync(file, "utf8"))) {
      const played = replay(game);
      const sans = played.sans ?? [];
      if (played.error) fideIllegal++;
      if (sans.length === 0 && !played.error) {
        fideEmpty++;
        continue;
      }
      fide.push({
        white: (game.headers.get("White") ?? "").trim(),
        black: (game.headers.get("Black") ?? "").trim(),
        result: game.headers.get("Result") ?? "",
        round: Number.parseInt(game.headers.get("Round") ?? "", 10),
        sans,
        illegal: played.error,
      });
    }
  }
  fide.sort((a, b) => a.round - b.round);
  const ours = keyed(section.kept);
  const theirs = keyed(fide);
  const report = {
    fide: fide.length,
    fideEmpty,
    fideIllegal,
    matched: 0,
    identical: 0,
    fideShorter: 0,
    fideLonger: 0,
  };
  report.resultDiffers = [];
  report.moveDiffers = [];
  report.onlyLichess = [];
  report.onlyFide = [];
  for (const [key, g] of ours) {
    const f = theirs.get(key);
    if (!f) {
      report.onlyLichess.push(`${g.round} board ${g.board}: ${g.white} – ${g.black} ${g.result}`);
      continue;
    }
    report.matched++;
    if (f.result !== g.result) {
      report.resultDiffers.push(
        `${g.round} board ${g.board}: ${g.white} – ${g.black}: shipped ${g.result}, FIDE's file ${f.result}`,
      );
    }
    const n = Math.min(f.sans.length, g.sans.length);
    let i = 0;
    while (i < n && f.sans[i] === g.sans[i]) i++;
    if (i < n) {
      report.moveDiffers.push(
        `${g.round} board ${g.board}: ${g.white} – ${g.black}: ply ${i + 1} lichess ${g.sans[i]}, FIDE ${f.sans[i]}`,
      );
    } else if (f.sans.length === g.sans.length && !f.illegal) report.identical++;
    else if (f.sans.length < g.sans.length || f.illegal) report.fideShorter++;
    else report.fideLonger++;
  }
  for (const [key, f] of theirs) {
    if (!ours.has(key)) {
      report.onlyFide.push(`round ${f.round}: ${f.white} – ${f.black} ${f.result} (${f.sans.length} plies)`);
    }
  }
  return report;
}

const args = process.argv.slice(2);
const cache = args[0];
const fideAt = args.indexOf("--fide");
const fideFolder = fideAt >= 0 ? args[fideAt + 1] : null;
if (!cache || (fideAt >= 0 && !fideFolder)) {
  console.error("usage: node scripts/build-rapid-blitz.mjs <cache folder> [--fide <folder>]");
  process.exit(2);
}
await download(cache);

const index = { editions: [] };
const changeRows = [];
const files = new Map();
const table = [];
const problems = [];
for (const edition of EDITIONS) {
  const sections = [];
  let editionGames = 0;
  let editionLeftOut = 0;
  for (const [id, config] of Object.entries(edition.sections)) {
    const section = buildSection(cache, edition, id, config);
    const [kind, group] = id.split("-");
    const fileId = `${edition.year}-${id}`;
    files.set(fileId, section.kept.map((g) => g.text).join("\n"));
    sections.push({
      id: fileId,
      kind,
      group,
      event: EVENTS[id](edition.year),
      champion: config.champion,
      games: section.kept.length,
      rounds: section.rounds.map((r) => ({ name: r.name, games: r.games })),
    });
    changeRows.push(...section.changes);
    problems.push(...section.problems);
    editionGames += section.exported;
    editionLeftOut += section.changes.filter((c) => c[7].startsWith("left out")).length;
    table.push({ section, fileId });
    const fide = fideFolder && FIDE_FOLDERS[`${edition.year} ${id}`];
    if (fide) section.fide = compareWithFide(section, join(fideFolder, ...fide));
  }
  if (editionLeftOut > MAX_LEFT_OUT * editionGames) {
    problems.push(
      `${edition.year}: ${editionLeftOut} of ${editionGames} games would be left out (more than 1%)`,
    );
  }
  index.editions.push({ year: edition.year, site: edition.site, sections });
}

if (problems.length > 0) {
  for (const line of problems) console.error(line);
  console.error(`\n${problems.length} problems: nothing was written.`);
  process.exit(1);
}

rmSync(sectionDir, { recursive: true, force: true });
mkdirSync(sectionDir, { recursive: true });
for (const [id, text] of files) writeFileSync(join(sectionDir, `${id}.pgn`), text);
const json = (value) => JSON.stringify(value);
writeFileSync(
  join(dataDir, "rapid-blitz.json"),
  `{\n  "editions": [\n${index.editions
    .map(
      (e) =>
        `    {\n      "year": ${e.year},\n      "site": ${json(e.site)},\n      "sections": [\n${e.sections
          .map(
            (s) =>
              `        {\n          "id": ${json(s.id)},\n          "kind": ${json(s.kind)},\n          "group": ${json(s.group)},\n          "event": ${json(s.event)},\n          "champion": ${json(s.champion)},\n          "games": ${s.games},\n          "rounds": [\n${s.rounds.map((r) => `            ${json(r)}`).join(",\n")}\n          ]\n        }`,
          )
          .join(",\n")}\n      ]\n    }`,
    )
    .join(",\n")}\n  ]\n}\n`,
);
writeFileSync(
  join(dataDir, "rapid-blitz-changes.tsv"),
  `${["year", "section", "round", "board", "white", "black", "result", "change"].join("\t")}\n${changeRows
    .map((row) => row.join("\t"))
    .join("\n")}\n`,
);

let totalText = 0;
let totalGzip = 0;
let totalBrotli = 0;
console.log(
  "| Section | Games in the broadcast | Kept | Left out: no moves | Left out: not the official result | Given the official result | Cut after a dead position | On another board than the broadcast said | Official games not in the broadcast | Players |",
);
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const { section, fileId } of table) {
  const bytes = Buffer.from(files.get(fileId));
  totalText += bytes.length;
  totalGzip += gzipSync(bytes, { level: 9 }).length;
  totalBrotli += brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length;
  const count = (start) => section.changes.filter((c) => c[7].startsWith(start)).length;
  console.log(
    `| ${fileId} | ${section.exported} | ${section.kept.length} | ${count("left out: no moves")} | ${count("left out: the official")} | ${count("result ")} | ${count("cut ")} | ${section.movedBoards} | ${section.missing.length} | ${section.players} |`,
  );
}
console.log(
  `\n${table.reduce((n, t) => n + t.section.kept.length, 0)} games; ${(totalText / 1e6).toFixed(2)} MB of text, ${(totalGzip / 1e6).toFixed(2)} MB gzip -9, ${(totalBrotli / 1e6).toFixed(2)} MB brotli 9`,
);
for (const { section, fileId } of table) {
  for (const line of section.missing) console.log(`not in the broadcast: ${fileId} ${line}`);
}
for (const { section, fileId } of table) {
  const f = section.fide;
  if (!f) continue;
  console.log(
    `\nFIDE ${fileId}: shipped ${section.kept.length}, FIDE's file ${f.fide} (+${f.fideEmpty} with no moves, ${f.fideIllegal} with an illegal move); matched ${f.matched}: identical ${f.identical}, FIDE's shorter ${f.fideShorter}, FIDE's longer ${f.fideLonger}, a different move ${f.moveDiffers.length}, a different result ${f.resultDiffers.length}; only shipped ${f.onlyLichess.length}, only in FIDE's file ${f.onlyFide.length}`,
  );
  for (const [title, list] of [
    ["different result", f.resultDiffers],
    ["different move", f.moveDiffers],
    ["only shipped", f.onlyLichess],
    ["only in FIDE's file", f.onlyFide],
  ]) {
    for (const line of list) console.log(`  ${title}: ${line}`);
  }
}
