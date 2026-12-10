/**
 * Games as PGN, the standard chess game format, which is also how games are
 * stored in the database. Only the main line is written and read for now;
 * side lines arrive with the move tree.
 */
import { makeFen } from "chessops/fen";
import { ChildNode, defaultGame, makePgn, type PgnNodeData, parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeUci } from "chessops/util";
import { type Game, INITIAL_FEN, newGame, outcomeOf, playUci, resultOf, standardUci } from "./game";

export interface PgnPlayers {
  white: string;
  black: string;
}

/** PGN date "YYYY.MM.DD" in local time. */
export function pgnDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}.${pad(at.getMonth() + 1)}.${pad(at.getDate())}`;
}

export function gameToPgn(game: Game, players: PgnPlayers, at: Date = new Date()): string {
  const pgn = defaultGame<PgnNodeData>();
  const outcome = outcomeOf(game);
  pgn.headers.set("Event", "8th Rank game");
  pgn.headers.set("Site", "8th Rank");
  pgn.headers.set("Date", pgnDate(at));
  pgn.headers.set("Round", "-");
  pgn.headers.set("White", players.white);
  pgn.headers.set("Black", players.black);
  pgn.headers.set("Result", resultOf(outcome));
  if (game.startFen !== INITIAL_FEN) {
    pgn.headers.set("SetUp", "1");
    pgn.headers.set("FEN", game.startFen);
  }
  // PGN §9.8.1: "normal" for a game ended by the rules or a resignation.
  if (outcome) pgn.headers.set("Termination", "normal");

  let node = pgn.moves;
  for (const move of game.moves) {
    const child = new ChildNode<PgnNodeData>({ san: move.san });
    node.children.push(child);
    node = child;
  }
  return wrapMovetext(makePgn(pgn));
}

/** PGN export format (§8.2.1): the moves on lines shorter than 80 characters. */
function wrapMovetext(pgn: string): string {
  const split = pgn.indexOf("\n\n");
  const headers = pgn.slice(0, split);
  const lines: string[] = [];
  let line = "";
  for (const word of pgn
    .slice(split + 2)
    .trim()
    .split(/\s+/)) {
    if (line && line.length + 1 + word.length >= 80) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  lines.push(line);
  return `${headers}\n\n${lines.join("\n")}\n`;
}

export class PgnImportError extends Error {
  override name = "PgnImportError";
}

/**
 * Reads the main line of the first game in `pgn`. A resignation recorded in
 * the result (1-0 / 0-1 without checkmate on the board) is restored too.
 * Every recorded move is read, even past a fifth repetition or 75 moves (see
 * the "record" draw rules).
 */
export function gameFromPgn(pgn: string): Game {
  const [parsed] = parsePgn(pgn);
  if (!parsed) throw new PgnImportError("no game found in the PGN");
  const start = startingPosition(parsed.headers);
  if (start.isErr) throw new PgnImportError(`invalid starting position: ${start.error.message}`);
  const pos = start.value;
  let game = newGame(makeFen(pos.toSetup()));

  for (const node of parsed.moves.mainline()) {
    const move = parseSan(pos, node.san);
    if (!move) throw new PgnImportError(`illegal move "${node.san}" after ${game.moves.length} plies`);
    const uci = "from" in move ? standardUci(pos, move) : makeUci(move);
    const next = playUci(game, uci, "record");
    if (!next) throw new PgnImportError(`could not play "${node.san}"`);
    pos.play(move);
    game = next;
  }

  const result = parsed.headers.get("Result");
  if (!outcomeOf(game, "fide") && (result === "1-0" || result === "0-1")) {
    game = { ...game, resigned: result === "1-0" ? "black" : "white" };
  }
  return game;
}
