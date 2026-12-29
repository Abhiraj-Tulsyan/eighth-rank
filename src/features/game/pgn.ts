/**
 * Games as PGN, the standard chess game format, which is also how games are
 * stored in the database. Only the main line is written and read for now;
 * side lines arrive with the move tree.
 */
import { makeFen } from "chessops/fen";
import {
  ChildNode,
  defaultGame,
  makeComment,
  makePgn,
  type PgnNodeData,
  parseComment,
  parsePgn,
  startingPosition,
} from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeUci } from "chessops/util";
import { pgnTimeControl, type TimeControl } from "./clock";
import {
  currentPosition,
  type Game,
  type GameOutcome,
  INITIAL_FEN,
  newGame,
  outcomeOf,
  playUci,
  resultOf,
  standardUci,
} from "./game";

export interface PgnPlayers {
  white: string;
  black: string;
}

/** PGN date "YYYY.MM.DD" in local time. */
export function pgnDate(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}.${pad(at.getMonth() + 1)}.${pad(at.getDate())}`;
}

/** A game played with a chess clock (or none) by two people: its time control and the clock after each move. */
export interface PgnClock {
  control: TimeControl | null;
  /** Time left on the mover's clock after each move, in ms (written as [%clk h:mm:ss.t]). */
  history?: readonly (number | null)[];
}

/**
 * The game as PGN. `unfinished`: a game that stopped before its end (an online
 * game whose friend left, or whose friend's app sent a move that is not
 * legal): Termination "abandoned" (§9.8.1), the result "*". `outcome`: the
 * result to write, when it is not the game's own (null: none yet, an online
 * game whose end still waits to be confirmed).
 */
export function gameToPgn(
  game: Game,
  players: PgnPlayers,
  at: Date = new Date(),
  clock?: PgnClock,
  unfinished = false,
  outcome: GameOutcome | null = outcomeOf(game),
): string {
  const pgn = defaultGame<PgnNodeData>();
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
  if (clock) pgn.headers.set("TimeControl", pgnTimeControl(clock.control));
  // PGN §9.8.1: "time forfeit" when a player's time ran out; "normal" for a game ended by
  // the rules, a resignation or an agreed draw.
  if (outcome) {
    const onTime = outcome.kind === "timeout" || outcome.kind === "timeoutDraw";
    pgn.headers.set("Termination", onTime ? "time forfeit" : "normal");
  } else if (unfinished) {
    pgn.headers.set("Termination", "abandoned");
  }

  let node = pgn.moves;
  for (const [ply, move] of game.moves.entries()) {
    const left = clock?.history?.[ply];
    // Whole tenths of a second, as the clock shows them.
    const comments =
      left !== undefined && left !== null ? [makeComment({ clock: Math.floor(left / 100) / 10 })] : undefined;
    const child = new ChildNode<PgnNodeData>(comments ? { san: move.san, comments } : { san: move.san });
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
 * Reads the main line of the first game in `pgn`. How it ended is restored
 * too when the board does not say: a time forfeit (the Termination tag; the
 * side to move ran out of time), a resignation (1-0 / 0-1 without checkmate
 * on the board) or an agreed draw (½-½ with no draw on the board).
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
  const onTime = parsed.headers.get("Termination")?.trim().toLowerCase() === "time forfeit";
  const decided = result === "1-0" || result === "0-1" || result === "1/2-1/2";
  if (onTime && decided && !outcomeOf(game, "fide")) {
    game = { ...game, flagged: currentPosition(game).turn };
  } else if (!outcomeOf(game, "fide") && (result === "1-0" || result === "0-1")) {
    game = { ...game, resigned: result === "1-0" ? "black" : "white" };
  } else if (result === "1/2-1/2" && !outcomeOf(game, "play")) {
    game = { ...game, drawAgreed: true };
  }
  return game;
}

/** The clock after each move of the main line ([%clk] comments), in ms; null where none is given. */
export function clocksFromPgn(pgn: string): (number | null)[] {
  const [parsed] = parsePgn(pgn);
  if (!parsed) return [];
  return [...parsed.moves.mainline()].map((node) => {
    for (const comment of node.comments ?? []) {
      const { clock } = parseComment(comment);
      if (clock !== undefined) return Math.round(clock * 1000);
    }
    return null;
  });
}
