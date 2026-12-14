/**
 * A small board that only shows a position (no moves): the review's preview
 * of each moment, with the opponent's last move highlighted and your move
 * drawn as a red arrow.
 */
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Key } from "@lichess-org/chessground/types";
import { useLayoutEffect, useRef } from "react";
import type { Color } from "@/features/game/game";
import classes from "./MyPuzzles.module.css";

export interface MiniBoardProps {
  fen: string;
  orientation: Color;
  /** The move that led here (highlighted). */
  lastMove?: string | null;
  /** A move drawn as an arrow (your move in the game). */
  arrow?: string | null;
  /** Read by screen readers (the board itself is a picture). */
  label: string;
  /** Its width and height in pixels (default 148). */
  size?: number;
}

export function MiniBoard({ fen, orientation, lastMove, arrow, label, size }: MiniBoardProps) {
  const element = useRef<HTMLDivElement>(null);
  const api = useRef<Api | null>(null);

  useLayoutEffect(() => {
    if (!element.current) return;
    api.current = Chessground(element.current, {
      viewOnly: true,
      coordinates: false,
      animation: { enabled: false },
      drawable: { enabled: false, visible: true },
    });
    return () => {
      api.current?.destroy();
      api.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    api.current?.set({
      fen,
      orientation,
      lastMove: lastMove ? ([lastMove.slice(0, 2), lastMove.slice(2, 4)] as Key[]) : undefined,
    });
    api.current?.setAutoShapes(
      arrow ? [{ orig: arrow.slice(0, 2) as Key, dest: arrow.slice(2, 4) as Key, brush: "red" }] : [],
    );
  }, [fen, orientation, lastMove, arrow]);

  return (
    <div
      className={classes.mini}
      style={size ? { width: size, height: size } : undefined}
      role="img"
      aria-label={label}
      data-testid="mini-board"
      data-fen={fen}
    >
      <div ref={element} className={classes.miniBoard} />
    </div>
  );
}
