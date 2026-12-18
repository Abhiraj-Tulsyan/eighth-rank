import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Config } from "@lichess-org/chessground/config";
import { cancel as cancelDrawing, type DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { distanceSq, samePiece } from "@lichess-org/chessground/util";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { Color, SquareName } from "@/features/game/game";
import classes from "./Board.module.css";

export interface BoardProps {
  fen: string;
  orientation: Color;
  turnColor: Color;
  /** Legal destinations; only these moves can be made on the board. */
  dests: Map<SquareName, SquareName[]>;
  lastMove: [SquareName, SquareName] | undefined;
  check: Color | false;
  /** Coordinates along the edges (true), on every square ("squares"), or none. */
  coordinates: boolean | "squares";
  /** Whether the side to move can move pieces. */
  interactive: boolean;
  /** Disable all board input, including square selection and drawing. */
  viewOnly?: boolean;
  /** A player may move pieces without drawing on the shared board. */
  allowDrawing?: boolean;
  /** Bump to force a redraw from props (e.g. after an illegal drop). */
  syncToken: number;
  /** Clear a pending selection when navigating, even to an identical position. */
  clearSelectionOn?: object | number;
  onMove(from: SquareName, to: SquareName): void;
  /** Arrows drawn by the app (a hint's move). */
  arrows?: readonly BoardArrow[];
  /** Arrows and circles supplied by the teacher. */
  annotations?: readonly DrawShape[];
  /** When supplied, the marks are editable by the person drawing them. */
  onAnnotations?(shapes: DrawShape[]): void;
  /** Squares highlighted in green (a hint's piece). */
  marked?: readonly SquareName[];
  /** Small round badges in a square's top-right corner (how good a move was). */
  badges?: readonly BoardBadge[];
  /** Drawings filling a square (a drill's marked square, a heat map). */
  squareSvgs?: readonly SquareSvg[];
  /** Called when a square is pressed (empty or not), before any move. */
  onSquare?(square: SquareName): void;
  /** Dots on the squares the picked piece can move to (default: shown). */
  showDests?: boolean;
  /** Shown left of the board at its full height (the eval bar). */
  aside?: ReactNode;
  /** Shown on top of the board, centred (the game-over card). */
  overlay?: ReactNode;
  /** Shown right under the board, exactly as wide as it (the Play page's buttons). */
  footer?: ReactNode;
  /** Bars right above and right under the board, exactly as wide as it (the players' clocks). */
  above?: ReactNode;
  below?: ReactNode;
}

export interface BoardBadge {
  square: SquareName;
  /** One or two characters, e.g. "??". */
  text: string;
  color: string;
  /** Kept on the badge for tests and tools (e.g. "blunder"). */
  name: string;
}

/** The badge as SVG in chessground's 100×100 square box: a circle at the top-right corner. */
export function badgeSvg(badge: BoardBadge): string {
  const size = badge.text.length > 1 ? 46 : 56;
  return (
    `<g transform="translate(68 -6) scale(0.38)" data-quality="${badge.name}" data-square="${badge.square}">` +
    `<circle cx="50" cy="50" r="47" fill="${badge.color}" stroke="#fff" stroke-width="7"/>` +
    `<text x="50" y="50" dy="0.36em" text-anchor="middle" font-family="system-ui, sans-serif" ` +
    `font-weight="700" font-size="${size}" fill="#fff">${badge.text}</text></g>`
  );
}

/** An SVG drawing in chessground's 100×100 box of one square. */
export interface SquareSvg {
  square: SquareName;
  /** SVG elements, drawn in a 0 0 100 100 view box. */
  svg: string;
  /** Under the pieces (default) or over them. */
  above?: boolean;
}

export const LAST_MOVE_BRUSH = { key: "lm", color: "#f5c400", opacity: 0.9, lineWidth: 10 };

export interface BoardArrow {
  from: SquareName;
  to: SquareName;
  /**
   * chessground brush: "green" for hints, "paleBlue" for the engine's choice,
   * "lastMove" (yellow) for the move just played, "red" for what causes a
   * mistake (an attacker, a pin) and for the opponent's threats (safety view).
   */
  brush: "green" | "paleBlue" | "lastMove" | "red";
}

function stateConfig(p: BoardProps): Config {
  return {
    fen: p.fen,
    orientation: p.orientation,
    turnColor: p.turnColor,
    // Listed explicitly so chessground clears them when they become empty.
    lastMove: p.lastMove as Key[] | undefined,
    check: p.check,
    movable: {
      free: false,
      color: p.interactive ? p.turnColor : undefined,
      dests: p.dests as Map<Key, Key[]>,
      showDests: p.showDests ?? true,
    },
  };
}

/** The chessground board. Chess rules live in the game logic; this only draws and reports moves. */
export function Board(props: BoardProps) {
  const element = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const onMove = useRef(props.onMove);
  onMove.current = props.onMove;
  const onSquare = useRef(props.onSquare);
  onSquare.current = props.onSquare;
  const latest = useRef(props);
  latest.current = props;

  // Chessground sets up coordinates and input handlers at creation.
  const { coordinates, viewOnly = false, allowDrawing = true } = props;
  useLayoutEffect(() => {
    const el = element.current;
    if (!el) return;
    api.current = Chessground(el, {
      ...stateConfig(latest.current),
      viewOnly,
      coordinates: coordinates !== false,
      coordinatesOnSquares: coordinates === "squares",
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      premovable: { enabled: false },
      draggable: { enabled: true, showGhost: true },
      drawable: { enabled: allowDrawing, onChange: (shapes) => latest.current.onAnnotations?.(shapes) },
      events: { select: (key) => onSquare.current?.(key as SquareName) },
      movable: {
        ...stateConfig(latest.current).movable,
        rookCastle: true,
        events: {
          // chessground reports moves through setTimeout(…, 1), so for about a
          // millisecond after a move it already shows the other side to move
          // but has no legal moves for it (unreachable by a human). flushSync
          // makes sure we add no React render delay on top of that gap.
          after: (from, to) => flushSync(() => onMove.current(from as SquareName, to as SquareName)),
        },
      },
    });
    // Added to chessground's own brushes. Yellow stands out on both square colours
    // and on the yellow-green last-move squares, where a blue arrow turned murky green.
    api.current.state.drawable.brushes.lastMove = LAST_MOVE_BRUSH;
    // chessground measures where the board is once, and again only on a scroll or a resize. A
    // board the page moves without either (Parallel view: a line appearing in the row above)
    // would take a press on the wrong square: measured afresh at each press, before chessground
    // reads it (a listener on this parent, in the capture phase, runs first).
    const measure = () => api.current?.state.dom.bounds.clear();
    // Chessground falls back to the last touchmove on touchend. Android can
    // coalesce moves, leaving that point a square behind the actual drop.
    // Correct an active drag before Chessground's document handler runs.
    const release = (event: TouchEvent) => {
      const state = api.current?.state;
      const drag = state?.draggable.current;
      if (!state || !drag || drag.originTarget !== event.target) return;
      if (event.touches.length || event.changedTouches.length !== 1) return;
      const finger = event.changedTouches[0];
      if (!finger) return;
      const pos: [number, number] = [finger.clientX, finger.clientY];
      if (!drag.started) {
        // A fast first swipe can finish before Chessground's next animation
        // frame. Apply its drag threshold here too, leaving taps unchanged.
        const piece = state.pieces.get(drag.orig);
        if (drag.newPiece || !piece || !samePiece(piece, drag.piece)) return;
        if (distanceSq(pos, drag.origPos) < state.draggable.distance ** 2) return;
        drag.started = true;
      }
      drag.pos = pos;
    };
    el.addEventListener("touchend", release, { capture: true, passive: true });
    el.addEventListener("mousedown", measure, { capture: true });
    el.addEventListener("touchstart", measure, { capture: true, passive: true });
    // chessground watches its own size (ResizeObserver) and moves the pieces
    // when the board is resized. Do not rebuild the board here: a full redraw
    // after start-up left WebKitGTK showing an empty board until the next click.

    return () => {
      el.removeEventListener("touchend", release, { capture: true });
      el.removeEventListener("mousedown", measure, { capture: true });
      el.removeEventListener("touchstart", measure, { capture: true });
      api.current?.destroy();
      api.current = null;
    };
  }, [coordinates, viewOnly, allowDrawing]);

  const { arrows, annotations, badges, squareSvgs } = props;
  const editing = !!props.onAnnotations;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reapply shapes when the board is recreated
  useLayoutEffect(() => {
    const shapes: DrawShape[] = [
      ...(squareSvgs ?? []).map((s) => ({
        orig: s.square as Key,
        customSvg: { html: s.svg },
        below: !s.above,
      })),
      ...(arrows ?? []).map((a) => ({ orig: a.from, dest: a.to, brush: a.brush })),
      ...(editing ? [] : (annotations ?? [])),
      ...(badges ?? []).map((b) => ({ orig: b.square as Key, customSvg: { html: badgeSvg(b) } })),
    ];
    api.current?.setAutoShapes(shapes);
  }, [arrows, annotations, badges, squareSvgs, coordinates, viewOnly, allowDrawing, editing]);

  const marked = props.marked;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reapply marks when the board is recreated
  useLayoutEffect(() => {
    api.current?.set({ highlight: { custom: new Map((marked ?? []).map((sq) => [sq as Key, "marked"])) } });
  }, [marked, coordinates, viewOnly, allowDrawing]);

  const { fen, orientation, turnColor, dests, lastMove, check, interactive, syncToken } = props;
  // A layout effect, so `flushSync` in the move callback updates chessground synchronously.
  // biome-ignore lint/correctness/useExhaustiveDependencies: syncToken forces a redraw on purpose
  useLayoutEffect(() => {
    api.current?.set(stateConfig(latest.current));
  }, [fen, orientation, turnColor, dests, lastMove, check, interactive, syncToken]);

  const selectionKey = props.clearSelectionOn;
  useLayoutEffect(() => {
    if (selectionKey === undefined || !api.current) return;
    api.current.cancelMove();
    // An unfinished teacher arrow belongs to the position where the drag began.
    if (editing) cancelDrawing(api.current.state);
  }, [selectionKey, editing]);

  // Applying a position clears local marks. Restore the teacher's editable
  // copy afterwards, including on a board flip or a cancelled promotion.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effects above recreate or reset the board
  useLayoutEffect(() => {
    if (editing) api.current?.setShapes([...(annotations ?? [])]);
  }, [annotations, editing, coordinates, viewOnly, allowDrawing, orientation, fen, syncToken]);

  return (
    <div
      className={classes.frame}
      data-aside={props.aside ? "" : undefined}
      data-footer={props.footer ? "" : undefined}
      data-above={props.above ? "" : undefined}
      data-below={props.below ? "" : undefined}
    >
      <div className={classes.group}>
        {props.aside && <div className={classes.aside}>{props.aside}</div>}
        <div className={classes.column}>
          {props.above && (
            <div className={classes.above} data-testid="board-above">
              {props.above}
            </div>
          )}
          <div className={classes.boardWrap}>
            {/* Named for assistive technology; the macOS real-app tests (e2e-mac/) find the board by it. */}
            {/* biome-ignore lint/a11y/useSemanticElements: a <fieldset> is for form fields, not a drawn board */}
            <div
              ref={element}
              className={classes.board}
              role="group"
              aria-label="Chess board"
              data-testid="board"
              data-orientation={orientation}
            />
            {props.overlay && <div className={classes.overlay}>{props.overlay}</div>}
          </div>
          {props.below && (
            <div className={classes.below} data-testid="board-below">
              {props.below}
            </div>
          )}
          {props.footer && (
            <div className={classes.footer} data-testid="board-footer">
              {props.footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
