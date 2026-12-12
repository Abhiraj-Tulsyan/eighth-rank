/**
 * The puzzles you make, as they are kept and as they travel (docs/database.md,
 * "Puzzles you make"). Live lessons will load and send puzzles in this form,
 * so it holds the puzzle only: a name, a note, the start position (the side
 * to solve is the side to move) and the solution, `{ v: 1, line: [UCI…] }`:
 * the solver's move, the reply, the solver's… ending with the solver's.
 *
 * Every puzzle is checked by the rules when it is written and when it is read
 * (`puzzleProblem`), here with chessops and in Rust with shakmaty
 * (db/custom_puzzles.rs `check_chess`). The portable form is PGN: the name in
 * the Event tag, `[SetUp "1"]` and `[FEN "…"]` for the position, the note as
 * the comment before the moves, and the solution as the moves.
 */
import { makeFen } from "chessops/fen";
import { ChildNode, defaultGame, makePgn, type PgnNodeData, parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeUci } from "chessops/util";
import { newGame, playUci, standardUci } from "@/features/game/game";
import type {
  CustomPuzzle_Serialize as CustomPuzzle,
  CustomPuzzleInput_Deserialize as CustomPuzzleInput,
} from "@/lib/bindings";
import { type EditorSetup, problems, setupFromFen } from "./editor";
import { MAX_SOLUTION_PLIES, solutionGame, solutionProblem } from "./solution";

/** The puzzle format this version writes, and the newest it reads (the table's `format`). */
export const PUZZLE_FORMAT = 1;
/** The solution format (its `v`) this version writes, and the newest it reads. */
export const SOLUTION_VERSION = 1;

/** A puzzle as it travels: what a lesson loads and what PGN carries. */
export interface PortablePuzzle {
  name: string;
  /** Null for none. */
  note: string | null;
  /** The start position; the side to move solves it. */
  fen: string;
  /** UCI: the solver's move, the reply, … ending with the solver's. */
  line: string[];
}

/**
 * Why `line` from `fen` is not a puzzle this version can play, in plain
 * words; null when it is one: a legal position with a move to find (the
 * editor's rules), every move legal in turn, and a line of 1 to 59 moves
 * that ends with the solver's.
 */
export function puzzleProblem(fen: string, line: readonly string[]): string | null {
  let setup: EditorSetup;
  try {
    setup = setupFromFen(fen);
  } catch {
    return "Its position is not a legal one.";
  }
  const wrong = problems(setup)[0];
  if (wrong) return wrong;
  const unfinished = solutionProblem(fen, line);
  if (unfinished) return unfinished;
  if (line.length > MAX_SOLUTION_PLIES) return `A solution has at most ${MAX_SOLUTION_PLIES} moves.`;
  let game = newGame(fen);
  for (const [i, uci] of line.entries()) {
    const next = playUci(game, uci, "fide");
    if (!next) return `Move ${i + 1} of the solution is not legal there.`;
    game = next;
  }
  return null;
}

/** Why this version cannot use a stored puzzle (made by a newer version, or damaged); null when it can. */
export function storedProblem(p: CustomPuzzle): string | null {
  if (p.problem) return p.problem;
  if (p.format > PUZZLE_FORMAT || p.solution.v > SOLUTION_VERSION) {
    return "It was made with a newer version of 8th Rank.";
  }
  const problem = puzzleProblem(p.fen, p.solution.line);
  return problem ? `It is damaged: ${problem}` : null;
}

/** A stored puzzle as it travels. */
export function toPortable(p: CustomPuzzle): PortablePuzzle {
  return { name: p.name, note: p.note, fen: p.fen, line: [...p.solution.line] };
}

/** What is sent to be stored (this version's formats). */
export function toInput(p: PortablePuzzle): CustomPuzzleInput {
  return {
    name: p.name.trim(),
    note: p.note?.trim() || null,
    fen: p.fen,
    solution: { v: SOLUTION_VERSION, line: [...p.line] },
  };
}

/** A PGN that could not be read as a puzzle, with the reason in plain words. */
export class PuzzlePgnError extends Error {
  override name = "PuzzlePgnError";
}

/**
 * The puzzle as PGN (export format, PGN standard §8): the Seven Tag Roster
 * with the name as the Event, `[SetUp "1"]` and `[FEN]`, the note as the
 * comment before the moves (a "}" cannot be in a PGN comment, so it is left
 * out), and the solution as the moves.
 */
export function puzzleToPgn(p: PortablePuzzle): string {
  const game = solutionGame(p.fen, p.line);
  const pgn = defaultGame<PgnNodeData>(() => new Map());
  for (const [tag, value] of [
    ["Event", p.name],
    ["Site", "8th Rank"],
    ["Date", "????.??.??"],
    ["Round", "-"],
    ["White", "?"],
    ["Black", "?"],
    ["Result", "*"],
    ["SetUp", "1"],
    ["FEN", game.startFen],
  ] as const) {
    pgn.headers.set(tag, value);
  }
  if (p.note) pgn.comments = [p.note];
  let node = pgn.moves;
  for (const move of game.moves) {
    const child = new ChildNode<PgnNodeData>({ san: move.san });
    node.children.push(child);
    node = child;
  }
  return makePgn(pgn);
}

/**
 * A puzzle from PGN (the first game in it): the name from the Event tag
 * (none when it is missing or "?"), the position from the FEN tag (the
 * starting position without one), the note from the comment before the
 * moves, and the main line as the solution. Throws PuzzlePgnError when it is
 * not a puzzle this version can play.
 */
export function puzzleFromPgn(text: string): PortablePuzzle {
  const [game] = parsePgn(text);
  if (!game) throw new PuzzlePgnError("There is no game in that PGN.");
  const variant = game.headers.get("Variant");
  if (variant && !["standard", "chess", "from position"].includes(variant.toLowerCase())) {
    throw new PuzzlePgnError(`${variant} puzzles are not supported.`);
  }
  const start = startingPosition(game.headers);
  if (start.isErr) throw new PuzzlePgnError("Its FEN is not a legal position.");
  const pos = start.value;
  const fen = makeFen(pos.toSetup());
  const line: string[] = [];
  for (const node of game.moves.mainline()) {
    const move = parseSan(pos, node.san);
    if (!move)
      throw new PuzzlePgnError(`Move ${line.length + 1} of the solution (${node.san}) is not legal there.`);
    line.push("from" in move ? standardUci(pos, move) : makeUci(move));
    pos.play(move);
  }
  const problem = puzzleProblem(fen, line);
  if (problem) throw new PuzzlePgnError(problem);
  const event = game.headers.get("Event")?.trim() ?? "";
  const note = (game.comments ?? []).join(" ").trim();
  return { name: event === "?" ? "" : event, note: note || null, fen, line };
}

/** A stored puzzle as PGN: what a lesson or a share sends. */
export function storedToPgn(p: CustomPuzzle): string {
  return puzzleToPgn(toPortable(p));
}

/** A puzzle from PGN, ready to be stored (throws PuzzlePgnError when it is not a playable puzzle). */
export function pgnToInput(text: string): CustomPuzzleInput {
  return toInput(puzzleFromPgn(text));
}
