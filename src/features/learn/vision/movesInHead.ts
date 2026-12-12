/**
 * Moves in your head (Board vision): from the starting position, a few moves
 * of a real opening are shown in words with the board covered; then one
 * question about the position they lead to, still without the board. Pure:
 * every answer is worked out with chessops on the real position.
 *
 * Three kinds of question, three choices each:
 * - **piece**: which piece is on a square now (or is it empty);
 * - **attacked**: is a piece attacked by the other side: yes, no, or "it is
 *   not there any more" when it has moved or been taken. A piece attacks a
 *   square it could capture on by the way it moves (FIDE Laws 3.1.1, by
 *   Articles 3.2–3.8), even when it is pinned;
 * - **moves**: where can a piece go: one legal move among three squares,
 *   as if it were its side's turn (for the side not to move: after a pass).
 */
import { between } from "chessops/attacks";
import { type Chess, castlingSide } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { makeSanAndPlay, parseSan } from "chessops/san";
import type { NormalMove } from "chessops/types";
import { kingCastlesTo, makeSquare, opposite, parseSquare } from "chessops/util";
import type { BoardArrow, SquareSvg } from "@/features/board/Board";
import { withTurn } from "@/features/coach/threats";
import { type Color, INITIAL_FEN, positionFromFen, type SquareName } from "@/features/game/game";
import { onTestReset } from "@/lib/resettable";
import type { Opening } from "../openings";
import type { Choice } from "./drills";
import { reach, type VisionPiece } from "./geometry";
import { mark } from "./marks";
import {
  codeOf,
  moveLabel,
  ownedName,
  type PieceCode,
  type Placement,
  pieceOf,
  placementFen,
  placementFromFen,
} from "./positionMemory";
import type { Rng } from "./random";
import { ALL_SQUARES, chebyshev } from "./squares";

export interface LineMove {
  /** 1 for White's first move. */
  ply: number;
  /** As written in a game: "Nf3", "Bxc6", "O-O", "Bb5+". */
  san: string;
  color: Color;
  /** The king's squares when castling (e1 → g1), as a person would move it. */
  from: SquareName;
  to: SquareName;
  /** "knight to f3", "pawn takes d5", "castles short", "bishop to b5, check". */
  words: string;
}

/** Moves from the starting position, with the position before the first and after each. */
export interface Line {
  moves: LineMove[];
  /** Full FENs: the starting position, then after each move. */
  fens: string[];
}

const ROLE_WORD = {
  pawn: "pawn",
  knight: "knight",
  bishop: "bishop",
  rook: "rook",
  queen: "queen",
  king: "king",
};

/** A move in words, for the position before it; `pos` is left after the move. */
function playInWords(
  pos: Chess,
  move: NormalMove,
): { san: string; words: string; from: SquareName; to: SquareName } {
  const piece = pos.board.get(move.from);
  const side = castlingSide(pos, move);
  const color = pos.turn;
  const to = side ? kingCastlesTo(color, side) : move.to;
  let words: string;
  if (side) {
    words = side === "h" ? "castles short" : "castles long";
  } else {
    const captures =
      pos.board.get(move.to) !== undefined || (piece?.role === "pawn" && (move.from & 7) !== (move.to & 7));
    words = `${ROLE_WORD[piece?.role ?? "pawn"]} ${captures ? "takes" : "to"} ${makeSquare(move.to)}`;
    if (move.promotion) words += `, becomes a ${move.promotion}`;
  }
  const san = makeSanAndPlay(pos, move);
  if (pos.isCheckmate()) words += ", checkmate";
  else if (pos.isCheck()) words += ", check";
  return { san, words, from: makeSquare(move.from), to: makeSquare(to) };
}

/** The moves (in SAN) played from the starting position; throws on a move that is not legal. */
export function lineFromSans(sans: readonly string[]): Line {
  const pos = positionFromFen(INITIAL_FEN);
  const moves: LineMove[] = [];
  const fens = [makeFen(pos.toSetup())];
  sans.forEach((text, i) => {
    const move = parseSan(pos, text);
    if (!move || !("from" in move)) throw new Error(`${text} is not a legal move after ${fens.at(-1)}`);
    const color = pos.turn;
    const { san, words, from, to } = playInWords(pos, move);
    moves.push({ ply: i + 1, san, color, from, to, words });
    fens.push(makeFen(pos.toSetup()));
  });
  return { moves, fens };
}

/** An opening's moves in SAN ("1. e4 e5 2. Nf3" → e4, e5, Nf3). */
export function openingSans(opening: Pick<Opening, "pgn">): string[] {
  return opening.pgn.split(/\s+/).filter((token) => token !== "" && !/^\d+\.+$/.test(token));
}

// Each list's openings as moves, split once: a question is picked from the whole list (about
// 3,900 openings) every time, and splitting them all again each time is most of its cost. The
// list is loaded once and never changed.
let openingMoves = new WeakMap<readonly Opening[], string[][]>();
onTestReset(() => {
  openingMoves = new WeakMap();
});

function movesOf(openings: readonly Opening[]): string[][] {
  let moves = openingMoves.get(openings);
  if (!moves) {
    moves = openings.map(openingSans);
    openingMoves.set(openings, moves);
  }
  return moves;
}

/** The first `plies` moves of an opening with at least that many, picked at random. */
export function pickLine(rng: Rng, openings: readonly Opening[], plies: number): Line {
  const long = movesOf(openings).filter((sans) => sans.length >= plies);
  return lineFromSans(rng.pick(long).slice(0, plies));
}

/** "1. e4 e5 2. Nf3": the moves in notation. */
export function lineText(line: Line): string {
  return line.moves.map((m) => (m.color === "white" ? `${Math.ceil(m.ply / 2)}. ${m.san}` : m.san)).join(" ");
}

export function finalPosition(line: Line): Chess {
  return positionFromFen(line.fens.at(-1) as string);
}

function placements(line: Line): Placement[] {
  return line.fens.map(placementFromFen);
}

/** Squares whose piece changed during the line (a piece came, left or was taken), a1 first. */
export function touchedSquares(line: Line): SquareName[] {
  const boards = placements(line);
  return ALL_SQUARES.filter((sq) => boards.some((b, i) => i > 0 && b[sq] !== boards[i - 1]?.[sq]));
}

/** The last move that changed what stands on `square` (1-based ply), or 0 if none did. */
export function lastChange(line: Line, square: SquareName): number {
  const boards = placements(line);
  for (let ply = boards.length - 1; ply > 0; ply--) {
    if (boards[ply]?.[square] !== boards[ply - 1]?.[square]) return ply;
  }
  return 0;
}

export function codeAt(pos: Chess, square: SquareName): PieceCode | null {
  const piece = pos.board.get(parseSquare(square));
  return piece ? codeOf(piece.color, piece.role) : null;
}

/** The squares of `by`'s pieces attacking `square` (FIDE 3.1.1: by how they move; pinned ones too), sorted. */
export function attackersOf(pos: Chess, square: SquareName, by: Color): SquareName[] {
  return [...pos.kingAttackers(parseSquare(square), by, pos.board.occupied)].map(makeSquare).sort();
}

/** Where the piece on `square` can legally go, as if it were its side's turn; null if that side cannot move now. */
export function legalSquares(pos: Chess, square: SquareName): SquareName[] | null {
  const piece = pos.board.get(parseSquare(square));
  if (!piece) return null;
  const mover = withTurn(pos, piece.color);
  if (!mover) return null;
  return [...mover.dests(parseSquare(square))].map(makeSquare).sort();
}

export type MovesKind = "piece" | "attacked" | "moves";
export const MOVES_KINDS: readonly MovesKind[] = ["piece", "attacked", "moves"];

export type MovesQuestion = {
  line: Line;
  /** The square asked about. */
  target: SquareName;
  /** Saved with the answer: the number of moves, the kind, the piece named ("5 attacked n"). */
  code: string;
  choices: Choice[];
} & (
  | { kind: "piece" }
  /** Is `piece` on the target attacked by `by`? */
  | { kind: "attacked"; piece: PieceCode; by: Color }
  /** Where can `piece` on the target go? */
  | { kind: "moves"; piece: PieceCode }
);

export const EMPTY = "empty";

/** A choice's value for what stands on a square: "white-knight", or "empty". */
export function pieceValue(code: PieceCode | null): string {
  if (!code) return EMPTY;
  const { color, role } = pieceOf(code);
  return `${color}-${role}`;
}

function pieceLabel(code: PieceCode | null): string {
  if (!code) return "Empty";
  const { color, role } = pieceOf(code);
  return `${color === "white" ? "White" : "Black"} ${role}`;
}

export const YES = "yes";
export const NO = "no";
export const GONE = "gone";

const ATTACKED_CHOICES: Choice[] = [
  { value: YES, label: "Yes" },
  { value: NO, label: "No" },
  { value: GONE, label: "It is not there any more" },
];

const ALL_CODES: readonly PieceCode[] = ["P", "N", "B", "R", "Q", "p", "n", "b", "r", "q"];

function pieceQuestion(rng: Rng, line: Line): MovesQuestion | null {
  const touched = touchedSquares(line);
  if (touched.length === 0) return null;
  const target = rng.pick(touched);
  const boards = placements(line);
  const answer = boards.at(-1)?.[target] ?? null;
  const before = boards[lastChange(line, target) - 1]?.[target] ?? null;
  const movers = line.moves.map((m) => boards[m.ply - 1]?.[m.from] ?? null);
  const twin = answer ? codeOf(opposite(pieceOf(answer).color), pieceOf(answer).role) : null;
  // What a person might mix it up with: empty, what stood there before, at the start, the
  // same piece of the other side, the pieces that moved, then any piece.
  const candidates = [
    ...rng.shuffle([null, before, boards[0]?.[target] ?? null]),
    twin,
    ...rng.shuffle(movers),
    ...rng.shuffle(ALL_CODES),
  ];
  const values = [...new Set(candidates.map(pieceValue))].filter((v) => v !== pieceValue(answer));
  const codeOfValue = new Map([answer, ...candidates].map((c) => [pieceValue(c), c]));
  const picked = [pieceValue(answer), ...values.slice(0, 2)];
  return {
    kind: "piece",
    line,
    target,
    code: `${line.moves.length} piece`,
    choices: rng.shuffle(picked).map((v) => ({ value: v, label: pieceLabel(codeOfValue.get(v) ?? null) })),
  };
}

function attackedQuestion(rng: Rng, line: Line, by: Color): MovesQuestion | null {
  const pos = finalPosition(line);
  const boards = placements(line);
  const defender = opposite(by);
  const isTarget = (code: PieceCode | null | undefined): code is PieceCode =>
    !!code && pieceOf(code).color === defender && pieceOf(code).role !== "king";
  // A pawn that may be taken en passant is left out: its square is not attacked, yet it can be taken.
  const passed =
    pos.epSquare === undefined || defender === pos.turn
      ? null
      : makeSquare(pos.epSquare + (defender === "white" ? 8 : -8));
  const present = ALL_SQUARES.filter((sq) => isTarget(codeAt(pos, sq)) && sq !== passed);
  const touched = new Set(touchedSquares(line));
  const gone = new Map<string, { square: SquareName; piece: PieceCode }>();
  for (const square of touched) {
    for (const board of boards.slice(0, -1)) {
      const code = board[square];
      if (isTarget(code) && codeAt(pos, square) !== code)
        gone.set(`${square}${code}`, { square, piece: code });
    }
  }
  const yes = present.filter((sq) => attackersOf(pos, sq, by).length > 0);
  const no = present.filter((sq) => attackersOf(pos, sq, by).length === 0);
  // Pieces that moved in the line come up more often than ones still at home.
  const weight = (sq: SquareName) => (touched.has(sq) ? 3 : 1);
  let target: SquareName;
  let piece: PieceCode;
  if (gone.size > 0 && rng.next() < 0.25) {
    ({ square: target, piece } = rng.pick([...gone.values()]));
  } else {
    const pool = yes.length > 0 && (no.length === 0 || rng.next() < 0.5) ? yes : no;
    if (pool.length === 0) return null;
    target = rng.weighted(pool, weight);
    piece = codeAt(pos, target) as PieceCode;
  }
  return {
    kind: "attacked",
    line,
    target,
    piece,
    by,
    code: `${line.moves.length} attacked ${piece}`,
    choices: ATTACKED_CHOICES,
  };
}

function movesQuestion(rng: Rng, line: Line): MovesQuestion | null {
  const pos = finalPosition(line);
  const arrived = new Set(line.moves.map((m) => m.to));
  const pieces = ALL_SQUARES.flatMap((square) => {
    const code = codeAt(pos, square);
    if (!code || ["pawn", "king"].includes(pieceOf(code).role)) return [];
    const legal = legalSquares(pos, square);
    return legal && legal.length > 0 ? [{ square, code, legal }] : [];
  });
  if (pieces.length === 0) return null;
  const { square, code, legal } = rng.weighted(pieces, (p) => (arrived.has(p.square) ? 4 : 1));
  const answer = rng.pick(legal);
  // Wrong squares a person might pick: squares of its pattern it cannot go to now (its own
  // piece there, something in the way), then near squares.
  const pattern = reach(pieceOf(code).role as VisionPiece, square).filter((sq) => !legal.includes(sq));
  const near = ALL_SQUARES.filter(
    (sq) => sq !== square && chebyshev(sq, square) <= 2 && !legal.includes(sq) && !pattern.includes(sq),
  );
  const wrong = [...rng.shuffle(pattern), ...rng.shuffle(near)].slice(0, 2);
  return {
    kind: "moves",
    line,
    target: square,
    piece: code,
    code: `${line.moves.length} moves ${code}`,
    choices: rng.shuffle([answer, ...wrong]).map((sq) => ({ value: sq, label: sq })),
  };
}

/** A question of the first kind in `kinds` that this line allows. */
export function makeMovesQuestion(rng: Rng, line: Line, kinds: readonly MovesKind[]): MovesQuestion {
  for (const kind of kinds) {
    const by: Color = rng.next() < 0.5 ? "white" : "black";
    const q =
      kind === "piece"
        ? pieceQuestion(rng, line)
        : kind === "attacked"
          ? (attackedQuestion(rng, line, by) ?? attackedQuestion(rng, line, opposite(by)))
          : movesQuestion(rng, line);
    if (q) return q;
  }
  throw new Error(`no question for ${lineText(line)}`); // never: a line of 1+ moves allows a piece question
}

/** The question in words. */
export function questionWords(q: MovesQuestion): string {
  switch (q.kind) {
    case "piece":
      return `Which piece is on ${q.target} now?`;
    case "attacked":
      return `Is ${ownedName(q.piece)} on ${q.target} attacked by ${q.by === "white" ? "White" : "Black"}?`;
    case "moves": {
      const { color } = pieceOf(q.piece);
      const side = color === "white" ? "White" : "Black";
      return finalPosition(q.line).turn === color
        ? `Where can ${ownedName(q.piece)} on ${q.target} go?`
        : `Where could ${ownedName(q.piece)} on ${q.target} go if it were ${side}'s move?`;
    }
  }
}

/** The right answer (a choice's value), worked out with chessops on the position after the moves. */
export function movesAnswer(q: MovesQuestion): string {
  const pos = finalPosition(q.line);
  switch (q.kind) {
    case "piece":
      return pieceValue(codeAt(pos, q.target));
    case "attacked":
      if (codeAt(pos, q.target) !== q.piece) return GONE;
      return attackersOf(pos, q.target, q.by).length > 0 ? YES : NO;
    case "moves": {
      const legal = legalSquares(pos, q.target) ?? [];
      return q.choices.find((c) => legal.includes(c.value as SquareName))?.value ?? "";
    }
  }
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the move at `ply` did to `square`: a piece came (and took), left, or was taken. */
function changeSentence(line: Line, square: SquareName, ply: number): string {
  const boards = placements(line);
  const before = boards[ply - 1]?.[square] ?? null;
  const after = boards[ply]?.[square] ?? null;
  const move = line.moves[ply - 1] as LineMove;
  const label = moveLabel(ply, move.san);
  if (after) {
    const taking = before ? `, taking ${ownedName(before)}` : "";
    return `${ownedName(after)} came to ${square} with ${label}${taking}.`;
  }
  const by = before && pieceOf(before).color === move.color ? "left it" : "was taken en passant";
  return by === "left it"
    ? `${square} is empty: ${ownedName(before as PieceCode)} left it with ${label}.`
    : `${square} is empty: ${ownedName(before as PieceCode)} there was taken en passant with ${label}.`;
}

/** What happened to `piece`, last seen on `square`: it moved away or was taken. */
function goneSentence(line: Line, square: SquareName, piece: PieceCode): string {
  const boards = placements(line);
  for (let ply = boards.length - 1; ply > 0; ply--) {
    if (boards[ply - 1]?.[square] === piece && boards[ply]?.[square] !== piece) {
      const move = line.moves[ply - 1] as LineMove;
      const label = moveLabel(ply, move.san);
      return move.color === pieceOf(piece).color
        ? `${ownedName(piece)} is no longer on ${square}: it left with ${label}.`
        : `${ownedName(piece)} is no longer on ${square}: it was taken with ${label}.`;
    }
  }
  return `${ownedName(piece)} is not on ${square}.`; // never: the question names a piece that was there
}

function attackersSentence(pos: Chess, square: SquareName, by: Color): string {
  const side = by === "white" ? "White" : "Black";
  const attackers = attackersOf(pos, square, by);
  if (attackers.length === 0) return `No ${by} piece attacks ${square}.`;
  const named = attackers.map((sq) => `${pos.board.get(parseSquare(sq))?.role} on ${sq}`);
  return `${square} is attacked by ${side}'s ${list(named)}.`;
}

/** Why the piece on `from` cannot go to `to` (it is not one of its legal squares). */
function cannotGo(pos: Chess, from: SquareName, to: SquareName): string {
  const piece = pos.board.get(parseSquare(from));
  const role = piece?.role ?? "pawn";
  if (!reach(role as VisionPiece, from).includes(to))
    return `a ${role} on ${from} cannot reach ${to} in one move`;
  const there = codeAt(pos, to);
  if (there && pieceOf(there).color === piece?.color) {
    return `${ownedName(there).replace("'s ", "'s own ")} is on ${to}`;
  }
  const inWay = [...between(parseSquare(from), parseSquare(to)).intersect(pos.board.occupied)].map(
    makeSquare,
  );
  // The blocker nearest the piece.
  const nearest = inWay.sort((a, b) => chebyshev(a, from) - chebyshev(b, from))[0];
  if (nearest) return `${ownedName(codeAt(pos, nearest) as PieceCode)} on ${nearest} is in the way`;
  return `moving to ${to} would leave ${piece?.color === "black" ? "Black" : "White"}'s king in check`;
}

export interface MovesVerdict {
  correct: boolean;
  /** The choice's value given. */
  given: string;
  /** The right answer as shown ("White bishop", "Yes", "d4"). */
  answer: string;
  /** One sentence: why, after a wrong answer; empty after a right one. */
  sentence: string;
}

/** Judges a choice. */
export function judgeMoves(q: MovesQuestion, given: string): MovesVerdict {
  const answer = movesAnswer(q);
  const correct = given === answer;
  const label = q.choices.find((c) => c.value === answer)?.label ?? answer;
  if (correct) return { correct, given, answer: label, sentence: "" };
  const pos = finalPosition(q.line);
  let sentence: string;
  switch (q.kind) {
    case "piece":
      sentence = changeSentence(q.line, q.target, lastChange(q.line, q.target));
      break;
    case "attacked":
      sentence =
        answer === GONE ? goneSentence(q.line, q.target, q.piece) : attackersSentence(pos, q.target, q.by);
      break;
    case "moves": {
      const legal = (legalSquares(pos, q.target) ?? []).sort();
      const role = pieceOf(q.piece).role;
      sentence = `${capital(cannotGo(pos, q.target, given as SquareName))}; the ${role} can go to ${list(legal)}.`;
      break;
    }
  }
  return { correct, given, answer: label, sentence };
}

export interface MovesBoardView {
  /** The position after the moves (board part). */
  fen: string;
  lastMove: [SquareName, SquareName] | undefined;
  marks: SquareSvg[];
  arrows: BoardArrow[];
}

/** The board revealed after the answer: the position, the last move, and what the question was about. */
export function movesBoard(q: MovesQuestion, given: string): MovesBoardView {
  const pos = finalPosition(q.line);
  const last = q.line.moves.at(-1);
  const view: MovesBoardView = {
    fen: placementFen(placementFromFen(q.line.fens.at(-1) as string)),
    lastMove: last ? [last.from, last.to] : undefined,
    marks: [],
    arrows: [],
  };
  const answer = movesAnswer(q);
  switch (q.kind) {
    case "piece": {
      view.marks.push(mark(q.target, given === answer ? "right" : "target"));
      const move = q.line.moves[lastChange(q.line, q.target) - 1];
      if (move && move !== last) view.arrows.push({ from: move.from, to: move.to, brush: "green" });
      break;
    }
    case "attacked":
      view.marks.push(mark(q.target, given === answer ? "right" : "target"));
      if (answer !== GONE) {
        for (const from of attackersOf(pos, q.target, q.by))
          view.arrows.push({ from, to: q.target, brush: "red" });
      }
      break;
    case "moves": {
      const legal = legalSquares(pos, q.target) ?? [];
      view.marks.push(mark(q.target, "target"));
      for (const sq of legal) view.marks.push(mark(sq, sq === answer ? "right" : "line"));
      if (given !== answer && !legal.includes(given as SquareName)) {
        view.marks.push(mark(given as SquareName, "wrong"));
      }
      break;
    }
  }
  return view;
}
