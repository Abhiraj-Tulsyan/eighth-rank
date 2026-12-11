/**
 * The Basics lessons' steps as data, and the step engine: pure functions that
 * take a step and what the learner did, and return the step's new state with
 * its feedback. Lessons are data (lessons.ts); nothing here knows a lesson.
 *
 * Three kinds of step:
 * - play: the learner moves on the board towards a goal. Multi-move goals
 *   (collect the stars, capture everything) are played on practice boards,
 *   where the other side never moves. Other goals take one move, after an
 *   optional scripted line in which the learner plays given moves and the
 *   opponent answers by itself.
 * - tap: the learner taps squares (a file, every square a knight reaches,
 *   the piece giving check).
 * - choice: a question with two or three answers, and the reason shown after.
 *
 * Every wrong or illegal move is put back and explained in one sentence with
 * its rule; after two misses a hint is offered.
 */
import type { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import type { NormalMove, Role, Square } from "chessops/types";
import { makeSquare, opposite, parseSquare, squareFile, squareRank } from "chessops/util";
import type { Color, SquareName } from "@/features/game/game";
import {
  afterMove,
  attackersOf,
  castlingAttempt,
  type Explanation,
  fenOf,
  isGamePosition,
  isPromotion,
  lessonPosition,
  moveFor,
  pieceOn,
  ROLE_NAME,
  sanOf,
  uciOf,
  whyIllegal,
} from "./position";

export type Goal =
  /** Visit every star (practice board; the other side does not move). */
  | { type: "collect"; targets: SquareName[]; safe?: boolean }
  /** Capture every piece of the other side (practice board). */
  | { type: "captureAll"; safe?: boolean }
  /** One capture; with `safe`, of a piece nothing protects. */
  | { type: "capture"; safe?: boolean }
  /** One move after which none of your pieces can be taken. */
  | { type: "safe" }
  /** One of these moves (UCI; castling as the king's two-square move). */
  | { type: "moves"; moves: string[] }
  | { type: "check" }
  | { type: "mate" }
  | { type: "castle"; side: "king" | "queen" }
  | { type: "enPassant" }
  | { type: "promote"; role: Role }
  /** Out of check (any way, or by moving the king, capturing the checker, or blocking). */
  | { type: "escape"; by?: "king" | "capture" | "block" }
  /** Done when the learner tries one of these illegal moves (UCI) and sees why it is not allowed. */
  | { type: "tryIllegal"; moves: string[] };

/** A move in a scripted line: one of `moves` (UCI), then the opponent's `reply`. */
export interface LinePart {
  moves: string[];
  reply?: string;
}

/** A square marked on the board from the start (a target, a square to look at). */
export interface StepMark {
  square: SquareName;
  kind: "star" | "target";
}

interface StepBase {
  /** Stable within its lesson: progress is kept by it. */
  id: string;
  /** What to do, in a sentence or two. */
  text: string;
  /** FEN; a practice board may have no king, or only the learner's. */
  fen: string;
  /** The side at the bottom (default: the side to move). */
  orientation?: Color;
  /** Said once the step is done: what was learned and why. */
  done?: string;
  /** Shown on the board from the start. */
  marks?: StepMark[];
  arrows?: [SquareName, SquareName][];
}

export interface PlayStep extends StepBase {
  kind: "play";
  goal: Goal;
  /** Only these of the learner's pieces may move (default: any). */
  movable?: Role[];
  /** Moves the learner plays first, each answered by the opponent. */
  line?: LinePart[];
  /** The fewest moves for a multi-move goal (worked out by hand; a test checks it). */
  par?: number;
  /** A sentence for particular moves (UCI) that do not reach the goal, legal or not. */
  explain?: Record<string, string>;
  /** Said for a legal move that does not reach the goal, when `explain` has nothing for it. */
  miss?: string;
  /** One way to do it, every move of the learner (UCI): for tests and hints. */
  solution: string[];
}

export interface TapStep extends StepBase {
  kind: "tap";
  targets: SquareName[];
  /** How many of the targets must be found (default: all). */
  need?: number;
  /**
   * Why a wrong square is wrong: {square}, {file}, {rank} and {piece} ("the
   * knight on e6") are filled in. Without it, and with `from`, the rule of the
   * piece on `from` explains it.
   */
  wrong?: string;
  /** The targets are where the piece on this square can move. */
  from?: SquareName;
}

export interface ChoiceStep extends StepBase {
  kind: "choice";
  choices: { value: string; label: string }[];
  answer: string;
  /** The reason, shown after any answer. */
  reason: string;
}

export type Step = PlayStep | TapStep | ChoiceStep;

export interface Feedback {
  kind: "right" | "wrong" | "illegal" | "done";
  text: string;
  /** Squares that cause a miss (a blocker, an attacker). */
  cause: SquareName[];
  arrows: [SquareName, SquareName][];
}

export interface StepState {
  status: "playing" | "waiting" | "done";
  fen: string;
  /** The learner's moves so far (play steps). */
  moves: number;
  /** How far the scripted line has gone. */
  line: number;
  /** Stars reached, or squares tapped right. */
  found: SquareName[];
  /** Misses at this step: after two, a hint is offered. */
  misses: number;
  lastMove: [SquareName, SquareName] | null;
  /** SAN of the last move played on the board (the learner's or a reply), for its sound. */
  lastSan: string | null;
  /** The square tapped wrongly last (tap steps), or the answer given wrongly last (choice steps). */
  wrong: string | null;
  /** The opponent's reply, due after a short pause (UCI). */
  reply: string | null;
  feedback: Feedback | null;
}

export function startStep(step: Step): StepState {
  lessonPosition(step.fen); // a bad position fails here, not halfway through the step
  return {
    status: "playing",
    fen: step.fen,
    moves: 0,
    line: 0,
    found: [],
    misses: 0,
    lastMove: null,
    lastSan: null,
    wrong: null,
    reply: null,
    feedback: null,
  };
}

/** The learner's side: the side to move in the step's position. */
export function learnerOf(step: Step): Color {
  return lessonPosition(step.fen).turn;
}

export function orientationOf(step: Step): Color {
  return step.orientation ?? learnerOf(step);
}

const MULTI = new Set<Goal["type"]>(["collect", "captureAll"]);

/** Collect and capture-everything goals take several moves; the others one (after the line). */
export function isMultiMove(goal: Goal): boolean {
  return MULTI.has(goal.type);
}

const feedback = (
  kind: Feedback["kind"],
  text: string,
  explanation?: Pick<Explanation, "cause" | "arrows">,
): Feedback => ({
  kind,
  text,
  cause: explanation?.cause ?? [],
  arrows: explanation?.arrows ?? [],
});

function miss(state: StepState, f: Feedback): StepState {
  return { ...state, misses: state.misses + 1, feedback: f, wrong: null };
}

/** The opponent's pieces left on the board (kings aside). */
function opponentPieces(pos: Chess): Square[] {
  const them = opposite(pos.turn);
  return [...pos.board[them].diff(pos.board.king)];
}

/** The first of the learner's pieces (of `only`, if given) that an opponent's piece attacks, with the attacker. */
function firstAttacked(pos: Chess, learner: Color, only?: Square): { square: Square; by: Square } | null {
  const them = opposite(learner);
  const squares = only !== undefined ? [only] : [...pos.board[learner].diff(pos.board.king)];
  for (const square of squares) {
    const by = attackersOf(pos, square, them)[0];
    if (by !== undefined) return { square, by };
  }
  return null;
}

/** "Your rook on d5 could be taken: the pawn on e6 protects that square." */
function unsafeText(after: Chess, square: Square, by: Square, captured: boolean): string {
  const piece = after.board.get(square);
  const name = piece ? ROLE_NAME[piece.role] : "piece";
  return captured
    ? `${capitalise(pieceOn(after, by))} protects ${makeSquare(square)}: after that capture your ${name} ` +
        `would be taken back.`
    : `${capitalise(pieceOn(after, by))} attacks ${makeSquare(square)}: your ${name} could be taken there.`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Whether the move reaches a one-move goal, and if not, why. */
function judgeGoal(goal: Goal, pos: Chess, move: NormalMove, after: Chess): Feedback | null {
  const learner = pos.turn;
  const captured = pos.board.get(move.to);
  const isEp =
    pos.board.get(move.from)?.role === "pawn" &&
    pos.epSquare === move.to &&
    squareFile(move.from) !== squareFile(move.to);
  const uci = uciOf(pos, move);
  switch (goal.type) {
    case "moves":
      return goal.moves.includes(uci) ? null : feedback("wrong", "That is not the move this step asks for.");
    case "check":
      return after.isCheck()
        ? null
        : feedback(
            "wrong",
            "After that move no piece of yours attacks the king, so it is not check (3.9.1). Look for a " +
              "move that attacks it.",
          );
    case "mate": {
      if (after.isCheckmate()) return null;
      if (after.isStalemate()) {
        return feedback(
          "wrong",
          `Stalemate: ${sideName(after.turn)} has no legal move but is not in check, and that is a draw, ` +
            `not a win (5.2.1). Leave the king a move, or give check.`,
        );
      }
      if (after.isCheck()) {
        const answer = firstLegalSan(after);
        return feedback(
          "wrong",
          `Check, but not mate: ${sideName(after.turn)} can answer ${answer}. Mate means the king is in ` +
            `check and there is no legal move at all (1.4.1).`,
        );
      }
      return feedback("wrong", "That is not even check: mate starts with an attack on the king (1.4.1).");
    }
    case "castle": {
      const side = castlingAttempt(pos, move);
      const want = goal.side === "king" ? "h" : "a";
      if (side === want) return null;
      if (side) {
        return feedback(
          "wrong",
          `That castles on the other side. Castle towards the ${goal.side === "king" ? "h" : "a"}-file rook.`,
        );
      }
      return feedback(
        "wrong",
        "To castle, move the king two squares towards the rook; the rook then jumps over to the square " +
          "next to it (3.8.2).",
      );
    }
    case "enPassant":
      return isEp
        ? null
        : feedback(
            "wrong",
            `Take the pawn en passant: your pawn moves diagonally to ${
              pos.epSquare === undefined ? "the square behind it" : makeSquare(pos.epSquare)
            }, as if the other pawn had moved one square (3.7.3.1).`,
          );
    case "promote":
      if (move.promotion === goal.role) return null;
      if (move.promotion) {
        return feedback(
          "wrong",
          `That makes a ${ROLE_NAME[move.promotion]}; this step asks for a ${ROLE_NAME[goal.role]}.`,
        );
      }
      return feedback("wrong", "Move a pawn to the last rank and choose the new piece.");
    case "escape": {
      // Every legal move ends the check (3.9.2); only the way can be wrong.
      const piece = pos.board.get(move.from);
      const checkers = attackersOf(pos, pos.board.kingOf(learner) as Square, opposite(learner));
      const way = piece?.role === "king" ? "king" : checkers.includes(move.to) ? "capture" : "block";
      if (!goal.by || goal.by === way) return null;
      const how = {
        king: "move your king to a square nothing attacks",
        capture: "capture the piece that gives check",
        block: "put a piece between your king and the checking piece",
      }[goal.by];
      return feedback("wrong", `That gets out of check too, but this step is about another way: ${how}.`);
    }
    case "capture": {
      if (!captured && !isEp) return feedback("wrong", "Capture one of the other side's pieces.");
      if (goal.safe) {
        const hit = firstAttacked(after, learner, move.to);
        if (hit) return feedback("wrong", unsafeText(after, hit.square, hit.by, true), causeOf(hit));
      }
      return null;
    }
    case "safe": {
      const hit = firstAttacked(after, learner);
      return hit ? feedback("wrong", unsafeText(after, hit.square, hit.by, false), causeOf(hit)) : null;
    }
    case "tryIllegal":
      return feedback(
        "wrong",
        "That move is allowed. Try the move this step asks for, to see what the rules say.",
      );
    case "collect":
    case "captureAll":
      return null;
  }
}

function causeOf(hit: { square: Square; by: Square }): Pick<Explanation, "cause" | "arrows"> {
  return { cause: [makeSquare(hit.by)], arrows: [[makeSquare(hit.by), makeSquare(hit.square)]] };
}

const sideName = (color: Color) => (color === "white" ? "White" : "Black");

function firstLegalSan(pos: Chess): string {
  for (const [from, dests] of pos.allDests()) {
    const to = dests.first();
    if (to !== undefined) return sanOf(pos, { from, to });
  }
  return "nothing";
}

/** Whether the learner may move the piece on `from` in this step. */
export function canMove(step: PlayStep, pos: Chess, from: Square): boolean {
  const piece = pos.board.get(from);
  return !!piece && piece.color === pos.turn && (!step.movable || step.movable.includes(piece.role));
}

/** True when from→to needs the promotion piece chosen before it can be judged. */
export function needsPromotionChoice(
  step: Step,
  state: StepState,
  from: SquareName,
  to: SquareName,
): boolean {
  if (step.kind !== "play" || state.status !== "playing") return false;
  return isPromotion(lessonPosition(state.fen), from, to);
}

/** The learner's move in a play step. */
export function playMove(
  step: Step,
  state: StepState,
  from: SquareName,
  to: SquareName,
  promotion?: Role,
  /** Refuse a move after which a multi-move step could not be finished (off while searching). */
  lookAhead = true,
): StepState {
  if (step.kind !== "play" || state.status !== "playing") return state;
  const pos = lessonPosition(state.fen);
  const f = parseSquare(from);
  if (f === undefined || parseSquare(to) === undefined || !canMove(step, pos, f)) return state;
  const move = moveFor(pos, from, to, promotion);
  const uci = uciOf(pos, move);
  const special = step.explain?.[uci];

  if (!pos.isLegal(move)) {
    if (step.goal.type === "tryIllegal" && step.goal.moves.includes(uci) && !step.line?.[state.line]) {
      const why = whyIllegal(pos, move);
      return {
        ...state,
        status: "done",
        feedback: feedback("done", step.done ?? why.text, why),
      };
    }
    const why = whyIllegal(pos, move);
    return miss(state, feedback("illegal", special ?? why.text, why));
  }

  const after = afterMove(pos, move);
  const played = (next: Partial<StepState>): StepState => ({
    ...state,
    fen: fenOf(after),
    moves: state.moves + 1,
    lastMove: [from, to],
    lastSan: sanOf(pos, move),
    wrong: null,
    feedback: null,
    ...next,
  });

  // The scripted line first: its moves, each answered by the opponent.
  const part = step.line?.[state.line];
  if (part) {
    if (!part.moves.includes(uci)) {
      const want = lessonPosition(state.fen);
      const first = part.moves[0] as string;
      return miss(
        state,
        feedback("wrong", special ?? `Not yet: in this step, play ${sanOf(want, uciMove(want, first))} now.`),
      );
    }
    return played({
      line: state.line + 1,
      reply: part.reply ?? null,
      status: part.reply ? "waiting" : "playing",
    });
  }

  const goal = step.goal;
  if (goal.type === "collect" || goal.type === "captureAll") {
    if (goal.safe) {
      const hit = firstAttacked(after, pos.turn, move.to);
      if (hit) {
        const text = unsafeText(after, hit.square, hit.by, !!pos.board.get(move.to));
        return miss(state, feedback("wrong", special ?? text, causeOf(hit)));
      }
    }
    const found =
      goal.type === "collect" && goal.targets.includes(to) && !state.found.includes(to)
        ? [...state.found, to]
        : state.found;
    const complete =
      goal.type === "collect"
        ? goal.targets.every((t) => found.includes(t))
        : opponentPieces(after).length === 0;
    if (!complete && lookAhead) {
      const next = played({ found });
      if (!shortestWay(step, next)) {
        const pawn = pos.board.get(move.from)?.role === "pawn";
        return miss(
          state,
          feedback(
            "wrong",
            special ??
              (pawn
                ? "From there the step could not be finished: a pawn never moves back (3.7.1). Try another move."
                : "From there the step could not be finished. Try another move."),
          ),
        );
      }
    }
    return played({
      found,
      status: complete ? "done" : "playing",
      feedback: complete ? doneFeedback(step, state.moves + 1) : null,
    });
  }

  const wrong = judgeGoal(goal, pos, move, after);
  if (wrong) {
    const text = special ?? (goal.type === "moves" || goal.type === "tryIllegal" ? step.miss : undefined);
    return miss(state, text ? { ...wrong, text } : wrong);
  }
  return played({ status: "done", feedback: doneFeedback(step, state.moves + 1) });
}

function doneFeedback(step: PlayStep, moves: number): Feedback {
  const par = step.par;
  const extra =
    par !== undefined && moves > par
      ? ` You used ${moves} moves; it can be done in ${par}. Try again for the shortest way, or go on.`
      : "";
  return feedback("done", `${step.done ?? "Done."}${extra}`);
}

function uciMove(pos: Chess, uci: string): NormalMove {
  const roles: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };
  const promotion = uci[4] ? roles[uci[4]] : undefined;
  return moveFor(pos, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName, promotion);
}

/** Plays the opponent's scripted reply that is due. */
export function playReply(state: StepState): StepState {
  if (state.status !== "waiting" || !state.reply) return state;
  const pos = lessonPosition(state.fen);
  const move = uciMove(pos, state.reply);
  if (!pos.isLegal(move)) throw new Error(`illegal scripted reply ${state.reply} in ${state.fen}`);
  const after = afterMove(pos, move);
  const uci = state.reply;
  return {
    ...state,
    fen: fenOf(after),
    status: "playing",
    reply: null,
    lastMove: [uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName],
    lastSan: sanOf(pos, move),
  };
}

/** Fills {square}, {file}, {rank} and {piece} in a tap step's sentence. */
function fill(template: string, pos: Chess, square: SquareName): string {
  const s = parseSquare(square) as Square;
  return template
    .replaceAll("{square}", square)
    .replaceAll("{file}", square[0] as string)
    .replaceAll("{rank}", square[1] as string)
    .replaceAll("{piece}", pieceOn(pos, s));
}

/** A square tapped in a tap step. */
export function tap(step: Step, state: StepState, square: SquareName): StepState {
  if (step.kind !== "tap" || state.status !== "playing") return state;
  if (state.found.includes(square)) return state;
  if (step.targets.includes(square)) {
    const found = [...state.found, square];
    const done = found.length >= (step.need ?? step.targets.length);
    return {
      ...state,
      found,
      wrong: null,
      status: done ? "done" : "playing",
      feedback: done ? feedback("done", step.done ?? "Done.") : null,
    };
  }
  const pos = lessonPosition(step.fen);
  let text: string;
  let why: Pick<Explanation, "cause" | "arrows"> | undefined;
  const from = step.from === undefined ? undefined : (parseSquare(step.from) as Square);
  const to = parseSquare(square) as Square;
  if (from !== undefined && !pos.isLegal({ from, to })) {
    // The piece cannot go there: its rule says why.
    const explanation = whyIllegal(pos, { from, to });
    text = explanation.text;
    why = explanation;
  } else {
    text = step.wrong ? fill(step.wrong, pos, square) : `${square} is not one of them.`;
  }
  return { ...miss(state, feedback("wrong", text, why)), wrong: square };
}

/** An answer to a choice step. */
export function choose(step: Step, state: StepState, value: string): StepState {
  if (step.kind !== "choice" || state.status !== "playing") return state;
  if (value === step.answer) {
    return { ...state, status: "done", wrong: null, feedback: feedback("done", step.reason) };
  }
  if (!step.choices.some((c) => c.value === value)) return state;
  return { ...miss(state, feedback("wrong", step.reason)), wrong: value };
}

/** A hint: an arrow for a move, or a square to look at. */
export interface Hint {
  arrow?: [SquareName, SquareName];
  square?: SquareName;
}

/** Hints are offered after this many misses at a step. */
export const HINT_AFTER_MISSES = 2;

export function hintFor(step: Step, state: StepState): Hint | null {
  if (state.status !== "playing") return null;
  if (step.kind === "tap") {
    const square = step.targets.find((t) => !state.found.includes(t));
    return square ? { square } : null;
  }
  if (step.kind === "choice") return null;
  const part = step.line?.[state.line];
  let uci: string | undefined;
  if (part) uci = part.moves[0];
  else if (isMultiMove(step.goal)) uci = shortestWay(step, state)?.[0];
  else uci = step.solution[step.line?.length ?? 0];
  return uci ? { arrow: [uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName] } : null;
}

/** Practice boards are small: a search this deep finds every lesson's way in a moment. */
const MAX_SEARCH_DEPTH = 10;

/**
 * The fewest moves (UCI) that finish a collect or capture-everything step from
 * where it stands, by breadth-first search over the learner's moves (the other
 * side does not move); null if there is none within the search depth.
 */
export function shortestWay(step: PlayStep, state: StepState): string[] | null {
  if (!isMultiMove(step.goal) || state.status !== "playing") return null;
  interface Node {
    state: StepState;
    path: string[];
  }
  const key = (s: StepState) => `${s.fen.split(" ")[0]}|${[...s.found].sort().join(",")}`;
  const seen = new Set([key(state)]);
  let frontier: Node[] = [{ state, path: [] }];
  for (let depth = 0; depth < MAX_SEARCH_DEPTH && frontier.length > 0; depth++) {
    const next: Node[] = [];
    for (const node of frontier) {
      const pos = lessonPosition(node.state.fen);
      for (const [from, dests] of pos.allDests()) {
        if (!canMove(step, pos, from)) continue;
        for (const to of dests) {
          const s = playMove(step, node.state, makeSquare(from), makeSquare(to), undefined, false);
          if (s.misses > node.state.misses || s === node.state) continue;
          const path = [...node.path, `${makeSquare(from)}${makeSquare(to)}`];
          if (s.status === "done") return path;
          const k = key(s);
          if (seen.has(k)) continue;
          seen.add(k);
          next.push({ state: s, path });
        }
      }
    }
    frontier = next;
  }
  return null;
}

/** The step's position as chessops has it now. */
export function positionOf(state: StepState): Chess {
  return lessonPosition(state.fen);
}

/** Whether the board shows a game position (check and mate exist). */
export function isGameStep(state: StepState): boolean {
  return isGamePosition(lessonPosition(state.fen));
}

/** The square of a king in check, for the board to show. */
export function checkedSide(state: StepState): Color | false {
  const pos = lessonPosition(state.fen);
  return isGamePosition(pos) && pos.isCheck() ? pos.turn : false;
}

/** Squares on the learner's back rank where a king on its starting square could castle to. */
function castlingSquares(pos: Chess, from: Square): Square[] {
  const piece = pos.board.get(from);
  const home = piece?.color === "white" ? 4 : 60;
  if (piece?.role !== "king" || from !== home || !isGamePosition(pos)) return [];
  const rank = squareRank(from) * 8;
  return [rank + 2, rank + 6];
}

/**
 * Where each movable piece may be dropped: every square not taken by one of
 * the learner's own pieces (so a wrong move can be explained, not refused),
 * and the castling squares.
 */
export function boardDests(step: Step, state: StepState): Map<SquareName, SquareName[]> {
  const dests = new Map<SquareName, SquareName[]>();
  if (step.kind !== "play" || state.status !== "playing") return dests;
  const pos = lessonPosition(state.fen);
  const own = pos.board[pos.turn];
  for (const from of own) {
    if (!canMove(step, pos, from)) continue;
    const to: SquareName[] = [];
    for (let s = 0; s < 64; s++)
      if (!own.has(s) || castlingSquares(pos, from).includes(s)) to.push(makeSquare(s));
    // Castling by moving the king onto its rook, where it is allowed.
    for (const d of pos.dests(from)) if (own.has(d)) to.push(makeSquare(d));
    dests.set(makeSquare(from), to);
  }
  return dests;
}

const PROMOTION_LETTERS: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };

/** What a typed answer means: a move (play steps), a square (tap steps), or why it is not understood. */
export type Typed =
  | { kind: "move"; from: SquareName; to: SquareName; promotion?: Role }
  | { kind: "square"; square: SquareName }
  | { kind: "unclear"; text: string };

/**
 * Reads a move or square typed instead of clicked: "c2c7", "c2-c7", "e7e8=N",
 * or a move in SAN ("Rc7", "exd6", "O-O", "e8=N"). Castling is read even
 * when it is not allowed, so the rules can say why.
 */
export function readTyped(step: Step, state: StepState, typed: string): Typed {
  const text = typed.trim();
  if (step.kind === "tap") {
    const m = /^([a-h][1-8])$/i.exec(text);
    return m
      ? { kind: "square", square: (m[1] as string).toLowerCase() as SquareName }
      : { kind: "unclear", text: "Type a square, such as e4." };
  }
  if (step.kind !== "play") return { kind: "unclear", text: "Answer with the buttons, or their keys." };
  const coords = /^([a-h][1-8])\s*[-x ]?\s*([a-h][1-8])\s*=?\s*([qrbn])?$/i.exec(text);
  if (coords) {
    const promotion = coords[3] ? PROMOTION_LETTERS[coords[3].toLowerCase()] : undefined;
    return {
      kind: "move",
      from: (coords[1] as string).toLowerCase() as SquareName,
      to: (coords[2] as string).toLowerCase() as SquareName,
      ...(promotion ? { promotion } : {}),
    };
  }
  const pos = lessonPosition(state.fen);
  const castle = /^(o-o(-o)?|0-0(-0)?)[+#]?$/i.exec(text);
  const king = pos.board.kingOf(pos.turn);
  if (castle && king !== undefined) {
    const queenSide = !!(castle[2] || castle[3]);
    return { kind: "move", from: makeSquare(king), to: makeSquare(king + (queenSide ? -2 : 2)) };
  }
  const move = parseSan(pos, text);
  if (move && "from" in move) {
    const uci = uciOf(pos, move);
    const promotion = uci[4] ? PROMOTION_LETTERS[uci[4]] : undefined;
    return {
      kind: "move",
      from: uci.slice(0, 2) as SquareName,
      to: uci.slice(2, 4) as SquareName,
      ...(promotion ? { promotion } : {}),
    };
  }
  return { kind: "unclear", text: "Not a move here. Type it like Rc7, or by its squares: c2c7." };
}
