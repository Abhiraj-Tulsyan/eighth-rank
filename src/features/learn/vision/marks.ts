/**
 * What the board shows in a Board vision drill: the marks on squares (as SVG
 * in chessground's 100×100 box of a square), arrows, and the position. Pure,
 * so each drill's board can be tested without drawing it.
 *
 * Marks never rely on colour alone: a right square carries a tick, a wrong
 * one a cross, a missed one a dashed outline, a picked one a dot. Each has a
 * dark outer and a white inner ring so it stands out on light and dark squares.
 */
import { Board as ChessBoard } from "chessops/board";
import { makeBoardFen } from "chessops/fen";
import { parseSquare } from "chessops/util";
import type { BoardArrow, SquareSvg } from "@/features/board/Board";
import type { Color, SquareName } from "@/features/game/game";
import { decodeHunt, huntResult } from "./checksCaptures";
import { answerOf, type Question, reachResult } from "./drills";
import { diagonalById, sharedDiagonal, type VisionPiece } from "./geometry";
import { accuracyStep, HEAT_STEPS, type HeatKind, type Summary, speedStep } from "./progress";
import type { VisionSession } from "./visionSession";

export type MarkKind = "target" | "right" | "wrong" | "missed" | "picked" | "line";

const RING = (stroke: string) =>
  `<rect x="4" y="4" width="92" height="92" rx="8" fill="none" stroke="${stroke}" stroke-width="6"/>` +
  `<rect x="10" y="10" width="80" height="80" rx="5" fill="none" stroke="#ffffff" stroke-width="3"/>`;

const CORNER = (fill: string, glyph: string) =>
  `<circle cx="78" cy="22" r="17" fill="${fill}" stroke="#ffffff" stroke-width="4"/>` +
  `<path d="${glyph}" fill="none" stroke="#ffffff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;

const TICK = "M70 22 l6 6 l10 -11";
const CROSS = "M71 15 l14 14 M85 15 l-14 14";

const BODY: Record<MarkKind, string> = {
  target: `<rect x="4" y="4" width="92" height="92" rx="8" fill="#1c7ed6" fill-opacity="0.55"/>${RING("#0b2a5b")}`,
  line: `<rect x="4" y="4" width="92" height="92" rx="8" fill="#1c7ed6" fill-opacity="0.45"/>${RING("#0b2a5b")}`,
  right: `<rect x="4" y="4" width="92" height="92" rx="8" fill="#2b8a3e" fill-opacity="0.55"/>${RING("#0b3d1a")}${CORNER("#2b8a3e", TICK)}`,
  wrong: `<rect x="4" y="4" width="92" height="92" rx="8" fill="#e03131" fill-opacity="0.4"/>${RING("#7a0b0b")}${CORNER("#c92a2a", CROSS)}`,
  missed:
    `<rect x="5" y="5" width="90" height="90" rx="8" fill="#f59f00" fill-opacity="0.3" stroke="#7a4a00" ` +
    `stroke-width="6" stroke-dasharray="14 9"/>`,
  picked: `<circle cx="50" cy="50" r="22" fill="#1c7ed6" stroke="#0b2a5b" stroke-width="5"/><circle cx="50" cy="50" r="13" fill="none" stroke="#ffffff" stroke-width="3"/>`,
};

export function mark(square: SquareName, kind: MarkKind): SquareSvg {
  return { square, svg: `<g data-mark="${kind}" data-square="${square}">${BODY[kind]}</g>` };
}

/** A heat-map square: its step's colour, and the number on it (so the colour is never the only clue). */
export function heatMark(square: SquareName, kind: HeatKind, stat: Summary, usualMs: number): SquareSvg {
  const step =
    kind === "accuracy" ? accuracyStep(stat.accuracy ?? 1) : speedStep(stat.medianMs ?? usualMs, usualMs);
  const label =
    kind === "accuracy"
      ? String(Math.round((stat.accuracy ?? 0) * 100))
      : ((stat.medianMs ?? 0) / 1000).toFixed(1);
  const ink = step >= 2 ? "#ffffff" : "#10213a";
  return {
    square,
    svg:
      `<g data-mark="heat" data-square="${square}" data-step="${step}" data-value="${label}">` +
      `<rect x="2" y="2" width="96" height="96" rx="4" fill="${HEAT_STEPS[step]}" fill-opacity="0.92"/>` +
      `<text x="50" y="50" dy="0.36em" text-anchor="middle" font-family="system-ui, sans-serif" ` +
      `font-weight="700" font-size="30" fill="${ink}">${label}</text></g>`,
  };
}

/** The placement of a board with one piece of `color` on it (what chessground draws). */
export function pieceFen(piece: VisionPiece, square: SquareName, color: Color): string {
  const board = ChessBoard.empty();
  board.set(parseSquare(square), { role: piece, color });
  return makeBoardFen(board);
}

export const EMPTY_FEN = "8/8/8/8/8/8/8/8";

export interface VisionBoardView {
  fen: string;
  /** Where the one piece is, if there is one (it is the learner's colour). */
  piece: { role: VisionPiece; square: SquareName } | null;
  marks: SquareSvg[];
  arrows: BoardArrow[];
  /** The board is covered while the question is answered from memory. */
  covered: boolean;
  /** The move just played before the position (checks and captures: the opponent's). */
  lastMove?: [SquareName, SquareName];
}

/** The marks for the squares answered in a finished session (right or wrong). */
function resultMarks(session: VisionSession): SquareSvg[] {
  const latest = new Map<string, boolean>();
  for (const a of session.answers) latest.set(a.target, (latest.get(a.target) ?? true) && a.correct);
  return [...latest]
    .filter(([t]) => /^[a-h][1-8]$/.test(t))
    .map(([t, correct]) => mark(t as SquareName, correct ? "right" : "wrong"));
}

function lineMarks(id: string, kind: MarkKind, except: readonly SquareName[] = []): SquareSvg[] {
  return (diagonalById(id)?.squares ?? []).filter((sq) => !except.includes(sq)).map((sq) => mark(sq, kind));
}

/** What the board shows for the session's question, before and after it is answered. */
export function boardView(session: VisionSession): VisionBoardView {
  const q: Question = session.question;
  const v = session.verdict;
  const answered = session.status === "answered";
  const view: VisionBoardView = { fen: EMPTY_FEN, piece: null, marks: [], arrows: [], covered: false };
  if (session.status === "done") return { ...view, marks: resultMarks(session) };
  const given = session.answers.at(-1)?.given;

  switch (q.kind) {
    case "find":
      if (answered) {
        view.marks.push(mark(q.square, v?.correct ? "right" : "target"));
        if (!v?.correct && given) view.marks.push(mark(given as SquareName, "wrong"));
      }
      break;
    case "name":
      view.marks.push(mark(q.square, answered && v?.correct ? "right" : "target"));
      if (answered && !v?.correct && given) view.marks.push(mark(given as SquareName, "wrong"));
      break;
    case "color":
      view.covered = !answered;
      if (answered) view.marks.push(mark(q.square, v?.correct ? "right" : "target"));
      break;
    case "move": {
      // A right move stays where it was played; a wrong one goes back, and the arrow shows the move.
      const at = answered && v?.correct ? q.to : q.from;
      view.piece = { role: q.piece, square: at };
      view.fen = pieceFen(q.piece, at, session.side);
      if (answered && v?.correct) view.marks.push(mark(q.to, "right"));
      if (answered && !v?.correct) {
        view.arrows.push({ from: q.from, to: q.to, brush: "green" });
        if (given) view.marks.push(mark(given as SquareName, "wrong"));
      }
      break;
    }
    case "reach": {
      view.piece = { role: q.piece, square: q.from };
      view.fen = pieceFen(q.piece, q.from, session.side);
      if (!answered) {
        view.marks.push(...session.picked.map((sq) => mark(sq, "picked")));
      } else {
        const clicked = (given ?? "").split(" ").filter(Boolean) as SquareName[];
        const r = reachResult(q, clicked);
        view.marks.push(...r.found.map((sq) => mark(sq, "right")));
        view.marks.push(...r.missed.map((sq) => mark(sq, "missed")));
        view.marks.push(...r.extra.map((sq) => mark(sq, "wrong")));
      }
      break;
    }
    case "same-diagonal":
      if (answered) {
        const shared = sharedDiagonal(q.a, q.b);
        if (shared) view.marks.push(...lineMarks(shared.id, "line", [q.a, q.b]));
        view.marks.push(mark(q.a, "target"), mark(q.b, "target"));
      }
      break;
    case "pick-diagonal":
      if (answered) {
        const answer = answerOf(q) as SquareName;
        const shared = sharedDiagonal(q.anchor, answer);
        if (shared) view.marks.push(...lineMarks(shared.id, "line", [q.anchor, answer]));
        view.marks.push(mark(q.anchor, "target"), mark(answer, "right"));
        if (!v?.correct && given) view.marks.push(mark(given as SquareName, "wrong"));
      }
      break;
    case "name-diagonal":
      if (answered && !v?.correct && given) {
        const right = new Set(q.diagonal.squares);
        view.marks.push(...lineMarks(given, "wrong").filter((m) => !right.has(m.square)));
      }
      view.marks.push(...q.diagonal.squares.map((sq) => mark(sq, answered && v?.correct ? "right" : "line")));
      break;
    case "distance":
      // Worked out without looking (with the piece and the square in sight it is only counting):
      // the board is covered until the answer, then shows the piece, the square and a shortest route.
      view.covered = !answered;
      if (!answered) break;
      view.piece = { role: q.piece, square: q.from };
      view.fen = pieceFen(q.piece, q.from, session.side);
      view.marks.push(mark(q.to, "target"));
      if (q.route) {
        for (let i = 1; i < q.route.length; i++) {
          view.arrows.push({
            from: q.route[i - 1] as SquareName,
            to: q.route[i] as SquareName,
            brush: "green",
          });
        }
      }
      break;
    case "checks-captures": {
      view.fen = q.position.fen;
      const hunt = session.hunt;
      if (!answered && hunt) {
        // While looking: the opponent's last move, the moves found in this phase (green), and the
        // last try if it was wrong (red, with a cross on where it went).
        view.lastMove = q.position.last;
        const list = hunt.phase === "checks" ? q.checks : q.captures;
        for (const m of list.filter((x) => hunt.found[hunt.phase].includes(x.key))) {
          view.arrows.push({ from: m.from, to: m.to, brush: "green" });
        }
        const last = hunt.tries.at(-1);
        if (last?.verdict === "wrong" && last.phase === hunt.phase) {
          view.arrows.push({ from: last.from, to: last.to, brush: "red" });
          view.marks.push(mark(last.to, "wrong"));
        }
      } else if (answered) {
        // The result: every check and capture, found (green, a tick where it goes) or missed
        // (yellow, a dashed outline where it goes).
        const r = huntResult(q, decodeHunt(given ?? ""));
        const missed = [...r.missed.checks, ...r.missed.captures];
        const found = [...r.found.checks, ...r.found.captures].filter(
          (m) => !missed.some((x) => x.key === m.key),
        );
        const seen = new Set<string>();
        const marked = new Set<string>();
        const all = [
          ...found.map((m) => [m, "right"] as const),
          ...missed.map((m) => [m, "missed"] as const),
        ];
        for (const [m, kind] of all) {
          if (seen.has(m.key)) continue;
          seen.add(m.key);
          view.arrows.push({ from: m.from, to: m.to, brush: kind === "right" ? "green" : "lastMove" });
          if (!marked.has(`${m.to} ${kind}`)) view.marks.push(mark(m.to, kind));
          marked.add(`${m.to} ${kind}`);
        }
      }
      break;
    }
  }
  return view;
}
