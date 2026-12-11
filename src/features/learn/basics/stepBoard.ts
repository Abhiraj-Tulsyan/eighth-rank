/**
 * What the board shows for a Basics step: the position, who may move and
 * where, and the marks (stars to collect, squares found, what caused a
 * mistake, a hint). Pure, so it can be tested without drawing the board.
 *
 * Marks never rely on colour alone: a star is a star, a found square carries
 * a tick, a wrong one a cross, a cause a dashed red ring and a red arrow.
 */
import type { BoardArrow, SquareSvg } from "@/features/board/Board";
import type { Color, SquareName } from "@/features/game/game";
import { mark } from "../vision/marks";
import {
  boardDests,
  checkedSide,
  type Hint,
  orientationOf,
  positionOf,
  type Step,
  type StepState,
} from "./steps";

const STAR =
  '<path d="M50 14 L60.6 36.2 L84.6 38.9 L66.8 55.6 L71.6 79.4 L50 67.6 L28.4 79.4 L33.2 55.6 L15.4 38.9 ' +
  'L39.4 36.2 Z" fill="#fcc419" stroke="#6b4400" stroke-width="5" stroke-linejoin="round"/>';

const CAUSE =
  '<rect x="5" y="5" width="90" height="90" rx="8" fill="#e03131" fill-opacity="0.18" stroke="#a51111" ' +
  'stroke-width="6" stroke-dasharray="14 8"/>';

export function starMark(square: SquareName): SquareSvg {
  return { square, svg: `<g data-mark="star" data-square="${square}">${STAR}</g>`, above: true };
}

export function causeMark(square: SquareName): SquareSvg {
  return { square, svg: `<g data-mark="cause" data-square="${square}">${CAUSE}</g>` };
}

export interface StepBoardView {
  fen: string;
  orientation: Color;
  turn: Color;
  /** The learner may move pieces (a play step waiting for a move). */
  interactive: boolean;
  dests: Map<SquareName, SquareName[]>;
  lastMove: [SquareName, SquareName] | undefined;
  check: Color | false;
  marks: SquareSvg[];
  arrows: BoardArrow[];
  /** A hint's square, highlighted. */
  marked: SquareName[];
}

export function stepBoard(step: Step, state: StepState, hint: Hint | null): StepBoardView {
  const pos = positionOf(state);
  const marks: SquareSvg[] = [];
  const arrows: BoardArrow[] = [];
  for (const m of step.marks ?? [])
    marks.push(m.kind === "star" ? starMark(m.square) : mark(m.square, "target"));
  for (const [from, to] of step.arrows ?? []) arrows.push({ from, to, brush: "paleBlue" });
  if (step.kind === "play" && step.goal.type === "collect") {
    for (const t of step.goal.targets) if (!state.found.includes(t)) marks.push(starMark(t));
  }
  if (step.kind === "tap") {
    for (const sq of state.found) marks.push(mark(sq, "right"));
    if (state.wrong) marks.push(mark(state.wrong as SquareName, "wrong"));
  }
  const f = state.feedback;
  if (f) {
    for (const sq of f.cause) marks.push(causeMark(sq));
    for (const [from, to] of f.arrows) arrows.push({ from, to, brush: "red" });
  }
  if (hint?.arrow) arrows.push({ from: hint.arrow[0], to: hint.arrow[1], brush: "green" });
  return {
    fen: state.fen,
    orientation: orientationOf(step),
    turn: pos.turn,
    interactive: step.kind === "play" && state.status === "playing",
    dests: boardDests(step, state),
    lastMove: state.lastMove ?? undefined,
    check: checkedSide(state),
    marks,
    arrows,
    marked: hint?.square ? [hint.square] : [],
  };
}
