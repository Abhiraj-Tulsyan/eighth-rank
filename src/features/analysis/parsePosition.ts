/**
 * The analysis board's Load box: a FEN, or a game in PGN.
 *
 * PGN is read in "import format", which the standard asks programs to accept
 * leniently (S. J. Edwards, "Portable Game Notation Specification", 1994,
 * https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm), but a word
 * that is not a move is always an error. The PGN reader underneath (chessops)
 * picks a square out of any word, so "2. Sf3" (German) would load as the pawn
 * move f3: a different game, without a word. So the main line's words are
 * checked here first, and only they are given to the reader.
 */
import { InvalidPositionError, newGame } from "@/features/game/game";
import { gameFromPgn, PgnImportError } from "@/features/game/pgn";
import { type MoveTree, treeFromGame } from "./tree";

/** SAN as the standard writes it (§8.2.3), with castling also written with zeros. */
const SAN =
  /^(?:[NBRQK][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=?[NBRQ])?|O-O(?:-O)?|0-0(?:-0)?)[+#]?$/;
const RESULT = /^(?:1-0|0-1|1\/2-1\/2|\*)$/;
const HEADER = /^\s*\[\s*(\w+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
/** Variants that are standard chess (the Variant tag is not part of the 1994 standard). */
const STANDARD = new Set(["standard", "normal", "chess", "from position"]);

/** Reads a FEN or a PGN. Throws a readable message for anything else. */
export function parsePosition(text: string): MoveTree {
  const input = text.replace(/^﻿/, "").trim();
  if (!input) throw new Error("Paste a FEN or a PGN first.");
  if (!input.includes("[") && !/^\s*1\s*\./.test(input) && input.split("/").length === 8) {
    try {
      return treeFromGame(newGame(input));
    } catch (err) {
      if (err instanceof InvalidPositionError)
        throw new Error(`That FEN is not a valid position: ${err.message}`);
      throw err;
    }
  }

  const { headers, words } = readPgn(input);
  const variant = headers.find(([name]) => name === "Variant")?.[1];
  if (variant && !STANDARD.has(variant.toLowerCase())) throw new Error(`${variant} games are not supported.`);
  const wrong = words.find((w) => !SAN.test(w));
  if (wrong !== undefined) {
    if (headers.length === 0 && wrong === words[0]) throw new Error("That is neither a FEN nor a PGN.");
    throw new Error(`That PGN could not be read: "${wrong}" is not a move.`);
  }

  const pgn = `${headers.map(([name, value]) => `[${name} "${value}"]`).join("\n")}\n\n${words.join(" ")} *`;
  try {
    const game = gameFromPgn(pgn);
    // Every word is a move by now; one the reader still skipped would be a bug, never a shorter game.
    if (game.moves.length !== words.length)
      throw new PgnImportError(`could not play "${words[game.moves.length]}"`);
    return treeFromGame(game);
  } catch (err) {
    if (err instanceof PgnImportError) throw new Error(`That PGN could not be read: ${err.message}`);
    throw err;
  }
}

/**
 * The first game's tags and main-line words: without comments ({…} and ;…),
 * side lines, move numbers (with or without periods, §8.2.2.1), $-marks, "!?"
 * marks, "e.p." (§8.2.3.3), or lines starting with % (§6). It ends at the
 * result, or where the next game's tags begin (§8: a file is a sequence of games).
 */
function readPgn(input: string): { headers: [string, string][]; words: string[] } {
  const headers: [string, string][] = [];
  const body: string[] = [];
  for (const line of input.split(/\r?\n/)) {
    if (line.startsWith("%")) continue;
    const tag = HEADER.exec(line);
    if (body.length === 0) {
      if (tag) headers.push([tag[1] as string, tag[2] as string]);
      else if (line.trim()) body.push(line);
    } else if (tag) {
      break; // the next game
    } else {
      body.push(line);
    }
  }

  let text = body
    .join("\n")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/;[^\n]*/g, " ");
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/\([^()]*\)/g, " ");
  }
  const words: string[] = [];
  for (const raw of text.replace(/(\d)\s*(\.+)/g, "$1$2 ").split(/\s+/)) {
    const word = raw.replace(/[!?]+$/, "");
    if (!word || /^\d+\.*$/.test(word) || /^\$\d+$/.test(word) || word === "e.p.") continue;
    if (RESULT.test(word)) break;
    words.push(word);
  }
  return { headers, words };
}
