/**
 * Chess.com games as 8th Rank keeps them (docs/database.md, schema 7): a
 * finished game for analysis, its moves read by chessops like any PGN, its
 * result and ending from the result code Chess.com gives each side, and what
 * Chess.com says about it (ratings, time control, accuracy…) in the row's
 * setup, for the Games list.
 */
import {
  type Color,
  currentPosition,
  describeOutcome,
  type Game,
  type GameOutcome,
  INITIAL_FEN,
} from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import type {
  ChesscomGame_Serialize as ChesscomGame,
  ChesscomLeftOut,
  ImportedGame_Deserialize as ImportedGame,
  Marker,
} from "@/lib/bindings";
import type { OpeningNamer } from "./openingNames";

/** What Chess.com says about a game, kept in its row's setup JSON. */
export interface ChesscomDetails {
  source: "chesscom";
  url: string;
  /** The side the connected account played; null if neither name is the account's. */
  playerColor: Color | null;
  /** "bullet", "blitz", "rapid" or "daily". */
  timeClass: string;
  /** "180+2"; a daily game "1/259200". */
  timeControl: string;
  rated: boolean;
  whiteRating: number | null;
  blackRating: number | null;
  /** Chess.com's accuracy for each side (only for games it reviewed). */
  accuracies: { white: number | null; black: number | null } | null;
  /** The opening's name, from the list Learn → Openings shows (openingNames.ts). */
  opening: string | null;
}

/** Result codes that mean a draw (both sides get the same one). */
const DRAWS: Record<string, GameOutcome["kind"] | "timeoutDraw"> = {
  agreed: "drawAgreed",
  repetition: "threefoldRepetition",
  stalemate: "stalemate",
  insufficient: "insufficientMaterial",
  "50move": "fiftyMoveRule",
  timevsinsufficient: "timeoutDraw",
};

const name = (c: Color) => (c === "white" ? "White" : "Black");

/**
 * The result ("1-0"…) and how the game ended, in the words 8th Rank uses for its own games;
 * null when the codes make no result 8th Rank knows.
 */
export function chesscomResult(
  white: string,
  black: string,
  game: Game,
): { result: string; termination: string } | null {
  const winner: Color | null = white === "win" ? "white" : black === "win" ? "black" : null;
  if (winner) {
    const loser = winner === "white" ? black : white;
    // Both sides winning, or a winner against a draw, is no result 8th Rank can trust.
    if (loser === "win" || Object.hasOwn(DRAWS, loser)) return null;
    const result = winner === "white" ? "1-0" : "0-1";
    const kind =
      loser === "checkmated"
        ? "checkmate"
        : loser === "resigned"
          ? "resignation"
          : loser === "timeout"
            ? "timeout"
            : null;
    if (kind) return { result, termination: describeOutcome({ kind, winner }) };
    const other = name(winner === "white" ? "black" : "white");
    if (loser === "abandoned")
      return { result, termination: `${other} abandoned the game — ${name(winner)} wins` };
    return { result, termination: `${name(winner)} wins` };
  }
  const draw = Object.hasOwn(DRAWS, white) ? DRAWS[white] : undefined;
  if (!draw || black !== white) return null;
  const outcome: GameOutcome =
    draw === "timeoutDraw"
      ? // The side to move at the end is the one whose time ran out.
        { kind: "timeoutDraw", flagged: currentPosition(game).turn }
      : ({ kind: draw } as GameOutcome);
  return { result: "1/2-1/2", termination: describeOutcome(outcome) };
}

/** When a game started (ms, UTC): Chess.com's start time, else its PGN's UTCDate and UTCTime, else its end. */
export function startOf(game: ChesscomGame): number {
  const fromPgn = () => {
    const date = /\[UTCDate "(\d{4})\.(\d{2})\.(\d{2})"\]/.exec(game.pgn);
    const time = /\[UTCTime "(\d{2}):(\d{2}):(\d{2})"\]/.exec(game.pgn);
    if (!date || !time) return null;
    const [y, mo, d, h, mi, s] = [...date.slice(1), ...time.slice(1)].map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const at = Date.UTC(y, mo - 1, d, h, mi, s);
    return Number.isFinite(at) ? at : null;
  };
  const start = game.startTime ?? fromPgn();
  return start !== null && start > 0 && start <= game.endTime ? start : game.endTime;
}

/** Reads a row's setup back (null for a game played here, or one written oddly). */
export function chesscomDetails(json: string | null | undefined): ChesscomDetails | null {
  try {
    const parsed: unknown = JSON.parse(json ?? "null");
    return parsed && typeof parsed === "object" && (parsed as { source?: unknown }).source === "chesscom"
      ? (parsed as ChesscomDetails)
      : null;
  } catch {
    return null;
  }
}

/**
 * The game as 8th Rank saves it, for the account `username`; null for a game 8th Rank cannot
 * keep: a variant (Chess960 and the like), moves it cannot read, or a result it does not know.
 */
export function toImportedGame(
  game: ChesscomGame,
  username: string,
  nameOpening: OpeningNamer = () => null,
): ImportedGame | null {
  if (game.rules !== "chess") return null;
  let played: Game;
  try {
    played = gameFromPgn(game.pgn);
  } catch {
    return null;
  }
  const end = chesscomResult(game.white.result, game.black.result, played);
  if (!end) return null;
  const me = username.toLowerCase();
  const playerColor: Color | null =
    game.white.username.toLowerCase() === me
      ? "white"
      : game.black.username.toLowerCase() === me
        ? "black"
        : null;
  const details: ChesscomDetails = {
    source: "chesscom",
    url: game.url,
    playerColor,
    timeClass: game.timeClass,
    timeControl: game.timeControl,
    rated: game.rated,
    whiteRating: game.white.rating,
    blackRating: game.black.rating,
    accuracies: game.accuracies ?? null,
    opening: nameOpening(played),
  };
  return {
    input: {
      id: null,
      status: "finished",
      mode: "analysis",
      white: game.white.username,
      black: game.black.username,
      engineSetupJson: JSON.stringify(details),
      startFen: played.startFen === INITIAL_FEN ? null : played.startFen,
      pgn: game.pgn,
      result: end.result,
      termination: end.termination,
      plyCount: played.moves.length,
    },
    sourceId: game.sourceId,
    startTime: startOf(game),
    endTime: game.endTime,
  };
}

/**
 * Chess.com's games as 8th Rank saves them, with how many were left out (here, or by Rust:
 * `leftOut`), and where the next sync starts: after the newest game seen, kept or left out (a
 * game left out is never asked for again).
 */
export function convertGames(
  games: ChesscomGame[],
  username: string,
  nameOpening?: OpeningNamer,
  leftOut: readonly ChesscomLeftOut[] = [],
): { games: ImportedGame[]; skipped: number; marker: Marker | null } {
  const kept: ImportedGame[] = [];
  let newest: Marker | null = null;
  const seen = (endTime: number, gameId: string) => {
    // In the order games have everywhere: by when they ended, then by id (two can end in one second).
    if (!newest || endTime > newest.endTime || (endTime === newest.endTime && gameId > newest.gameId))
      newest = { endTime, gameId };
  };
  for (const game of games) {
    const imported = toImportedGame(game, username, nameOpening);
    if (imported) kept.push(imported);
    seen(game.endTime, game.sourceId);
  }
  for (const game of leftOut) seen(game.endTime, game.sourceId);
  return { games: kept, skipped: games.length - kept.length + leftOut.length, marker: newest };
}

/** How a game went for the player who played `color` ("1-0" for White is "won"); null if unknown. */
export function outcomeFor(result: string, color: Color | null): "won" | "lost" | "drawn" | null {
  if (!color) return null;
  if (result === "1/2-1/2") return "drawn";
  if (result === "1-0") return color === "white" ? "won" : "lost";
  if (result === "0-1") return color === "black" ? "won" : "lost";
  return null;
}
