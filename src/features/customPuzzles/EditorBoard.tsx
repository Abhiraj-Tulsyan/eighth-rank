/**
 * The puzzle editor's board, and a session's free board: pieces dragged on
 * from the palettes above and under it, moved around, and dragged off the
 * board to take them away. A piece can also be picked in a palette and then
 * put on squares by clicking them (clicked again, it comes off). No chess
 * rules here: the editor's rules (editor.ts) say what is wrong with the
 * position. A session's free board (`session`) also animates, shows the last
 * change (`lastMove`) and takes arrows (`shapes`).
 */
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key, Pieces } from "@lichess-org/chessground/types";
import { IconCheck } from "@tabler/icons-react";
import { type MouseEvent, type ReactNode, type TouchEvent, useLayoutEffect, useRef } from "react";
import classes from "@/features/board/Board.module.css";
import type { Color, SquareName } from "@/features/game/game";
import { PieceIcon } from "@/features/learn/vision/PositionMemoryPlay";
import {
  codeOf,
  type PieceCode,
  type Placement,
  pieceName,
  pieceOf,
  placementFen,
} from "@/features/learn/vision/positionMemory";
import own from "./CustomPuzzles.module.css";

const SQUARE = /^[a-h][1-8]$/;
const WHITE: readonly PieceCode[] = ["K", "Q", "R", "B", "N", "P"];
const BLACK: readonly PieceCode[] = ["k", "q", "r", "b", "n", "p"];

/** The pieces chessground shows, as a placement (a piece being dragged in from a palette is not on a square yet). */
export function placementOfPieces(pieces: Pieces): Placement {
  const placement: Partial<Record<SquareName, PieceCode>> = {};
  for (const [key, piece] of pieces) {
    if (SQUARE.test(key)) placement[key as SquareName] = codeOf(piece.color, piece.role);
  }
  return placement;
}

export interface EditorBoardProps {
  placement: Placement;
  orientation: Color;
  coordinates: boolean | "squares";
  /** The palette's piece clicks put on squares (null: pieces are dragged and moved). */
  picked: PieceCode | null;
  /**
   * The pieces after a piece was dragged on, moved, or dragged off the board;
   * `moved`: the move's two squares, the square a piece was dropped on, or
   * null for a piece taken off.
   */
  onChange(placement: Placement, moved: readonly SquareName[] | null): void;
  /** A square clicked while a piece is picked. */
  onPlace(square: SquareName): void;
  /** A palette piece clicked (null: the picked one clicked again). */
  onPick(code: PieceCode | null): void;
  /** Buttons for the board itself (Clear board, Flip board), on the right under the lower palette. */
  tools?: ReactNode;
  /** A session's free board: animated, its last change shown (`lastMove`), no castling by itself. */
  session?: boolean;
  /** A session's free board: the squares of its last change (null: none yet). */
  lastMove?: readonly SquareName[] | null;
  /** A session's free board: its arrows and circles, drawn with the right button, and each change of them. */
  shapes?: readonly DrawShape[];
  onShapes?(shapes: DrawShape[]): void;
}

/** The last change, as chessground takes it. */
const asLastMove = (squares: readonly SquareName[] | null | undefined) =>
  squares ? ([...squares] as Key[]) : undefined;

function Palette({
  codes,
  side,
  picked,
  onPick,
  onDrag,
}: {
  codes: readonly PieceCode[];
  side: Color;
  picked: PieceCode | null;
  onPick(code: PieceCode | null): void;
  onDrag(code: PieceCode, event: MouseEvent | TouchEvent): void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of buttons named for assistive technology
    <div className={own.palette} role="group" aria-label={`${side === "white" ? "White" : "Black"} pieces`}>
      {codes.map((code) => (
        <button
          key={code}
          type="button"
          className={own.paletteButton}
          aria-label={pieceName(code).replace(/^./, (c) => c.toUpperCase())}
          aria-pressed={picked === code}
          data-piece={code}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault(); // no text selection while dragging
            onDrag(code, e);
          }}
          onTouchStart={(e) => onDrag(code, e)}
          onClick={() => onPick(picked === code ? null : code)}
        >
          {picked === code && (
            <span className={own.pickedMark}>
              <IconCheck size={14} stroke={3} />
            </span>
          )}
          <PieceIcon code={code} />
        </button>
      ))}
    </div>
  );
}

export function EditorBoard(props: EditorBoardProps) {
  const element = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);
  const latest = useRef(props);
  latest.current = props;
  /** What the change chessground is about to report was: a move, a drop (null: a piece taken off). */
  const moved = useRef<SquareName[] | null>(null);
  const session = props.session ?? false;

  // Coordinates (and a session's own settings) are set when chessground is created, so changing them
  // recreates it.
  useLayoutEffect(() => {
    const el = element.current;
    if (!el) return;
    const p = latest.current;
    api.current = Chessground(el, {
      fen: placementFen(p.placement),
      orientation: p.orientation,
      coordinates: props.coordinates !== false,
      coordinatesOnSquares: props.coordinates === "squares",
      animation: { enabled: session },
      highlight: { lastMove: session, check: false },
      // A king moved two squares would bring its rook along on the drawn board, and the rook would
      // then slide back: a session keeps the board as it was put in any case (freeBoard.ts).
      autoCastle: !session,
      movable: { free: true, color: p.picked ? undefined : "both", showDests: false },
      premovable: { enabled: false },
      draggable: { enabled: true, showGhost: true, deleteOnDropOff: true },
      drawable: {
        enabled: Boolean(p.onShapes),
        onChange: (shapes) => latest.current.onShapes?.(shapes),
      },
      events: {
        move: (orig, dest) => {
          moved.current = [orig as SquareName, dest as SquareName];
        },
        dropNewPiece: (_piece, key) => {
          moved.current = [key as SquareName];
        },
        // After a piece was dragged on, moved, or dragged off the board.
        change: () => {
          const board = api.current;
          const what = moved.current;
          moved.current = null;
          if (!board) return;
          const placement = placementOfPieces(board.state.pieces);
          if (placementFen(placement) !== placementFen(latest.current.placement))
            latest.current.onChange(placement, what);
          // A piece dropped on the same piece changes nothing: the last change shown stays.
          else if (session) board.set({ lastMove: asLastMove(latest.current.lastMove) });
        },
        select: (key) => {
          if (latest.current.picked) {
            api.current?.selectSquare(null);
            latest.current.onPlace(key as SquareName);
          }
        },
      },
    });
    return () => {
      api.current?.destroy();
      api.current = null;
    };
  }, [props.coordinates, session]);

  const { placement, orientation, picked, coordinates, lastMove, shapes } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: coordinates recreate the board
  useLayoutEffect(() => {
    const board = api.current;
    if (!board) return;
    const fen = placementFen(placement);
    if (placementFen(placementOfPieces(board.state.pieces)) !== fen) board.set({ fen });
    board.set({
      orientation,
      lastMove: asLastMove(lastMove),
      movable: { color: picked ? undefined : "both" },
    });
  }, [placement, orientation, picked, coordinates, lastMove]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: coordinates recreate the board
  useLayoutEffect(() => {
    if (shapes) api.current?.setShapes([...shapes]);
  }, [shapes, coordinates]);

  /** A palette piece pressed: it follows the pointer until dropped (on a square: it stands there). */
  const drag = (code: PieceCode, event: MouseEvent | TouchEvent) => {
    api.current?.dragNewPiece(pieceOf(code), event.nativeEvent, true);
  };

  const [top, bottom] = orientation === "white" ? [BLACK, WHITE] : [WHITE, BLACK];
  const palette = (codes: readonly PieceCode[]) => (
    <Palette
      codes={codes}
      side={codes === WHITE ? "white" : "black"}
      picked={picked}
      onPick={props.onPick}
      onDrag={drag}
    />
  );
  return (
    <div className={`${classes.frame} ${own.editorFrame}${props.tools ? ` ${own.withTools}` : ""}`}>
      <div className={classes.group}>
        <div className={classes.column}>
          <div className={own.paletteRow}>{palette(top)}</div>
          <div className={classes.boardWrap}>
            {/* biome-ignore lint/a11y/useSemanticElements: a <fieldset> is for form fields, not a drawn board */}
            <div
              ref={element}
              className={classes.board}
              role="group"
              aria-label="Chess board"
              data-testid="board"
              data-orientation={orientation}
              data-fen={placementFen(placement)}
              data-picked={picked ?? undefined}
            />
          </div>
          <div className={own.paletteRow}>{palette(bottom)}</div>
          {props.tools && (
            <div className={own.toolsRow} data-testid="editor-tools">
              {props.tools}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
