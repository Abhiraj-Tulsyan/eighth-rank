/**
 * The puzzle editor's board: pieces dragged on from the palettes above and
 * under it, moved around, and dragged off the board to take them away. A
 * piece can also be picked in a palette and then put on squares by clicking
 * them (clicked again, it comes off). No chess rules here: the editor's
 * rules (editor.ts) say what is wrong with the position.
 */
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Pieces } from "@lichess-org/chessground/types";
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
  /** The pieces after a piece was dragged on, moved, or dragged off the board. */
  onChange(placement: Placement): void;
  /** A square clicked while a piece is picked. */
  onPlace(square: SquareName): void;
  /** A palette piece clicked (null: the picked one clicked again). */
  onPick(code: PieceCode | null): void;
  /** Buttons for the board itself (Clear board, Flip board), on the right under the lower palette. */
  tools?: ReactNode;
}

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

  // Coordinates are drawn when chessground is created, so changing them recreates it.
  useLayoutEffect(() => {
    const el = element.current;
    if (!el) return;
    const p = latest.current;
    api.current = Chessground(el, {
      fen: placementFen(p.placement),
      orientation: p.orientation,
      coordinates: props.coordinates !== false,
      coordinatesOnSquares: props.coordinates === "squares",
      animation: { enabled: false },
      highlight: { lastMove: false, check: false },
      movable: { free: true, color: p.picked ? undefined : "both", showDests: false },
      premovable: { enabled: false },
      draggable: { enabled: true, showGhost: true, deleteOnDropOff: true },
      drawable: { enabled: false },
      events: {
        // After a piece was dragged on, moved, or dragged off the board.
        change: () => {
          const pieces = api.current?.state.pieces;
          if (!pieces) return;
          const placement = placementOfPieces(pieces);
          if (placementFen(placement) !== placementFen(latest.current.placement))
            latest.current.onChange(placement);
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
  }, [props.coordinates]);

  const { placement, orientation, picked, coordinates } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: coordinates recreate the board
  useLayoutEffect(() => {
    const board = api.current;
    if (!board) return;
    const fen = placementFen(placement);
    if (placementFen(placementOfPieces(board.state.pieces)) !== fen) board.set({ fen });
    board.set({ orientation, lastMove: undefined, movable: { color: picked ? undefined : "both" } });
  }, [placement, orientation, picked, coordinates]);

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
