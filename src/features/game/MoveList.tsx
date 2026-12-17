import { ScrollArea, Text } from "@mantine/core";
import { useEffect, useRef } from "react";
import { type MoveQuality, QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { type Game, type MoveCell, type MoveRow, moveRows } from "./game";
import classes from "./MoveList.module.css";

interface CellProps {
  cell: MoveCell | null;
  current: boolean;
  quality: MoveQuality | null | undefined;
  onSelect?: (ply: number) => void;
}

function Cell({ cell, current, quality, onSelect }: CellProps) {
  if (!cell) return <span className={classes.empty}>…</span>;
  const label = quality ? QUALITY_LABEL[quality] : null;
  return (
    <button
      type="button"
      className={classes.move}
      data-current={current || undefined}
      aria-label={cell.san}
      aria-description={label?.name}
      data-ply={cell.ply}
      onClick={() => onSelect?.(cell.ply)}
    >
      {cell.san}
      {quality && label && (
        <span
          aria-hidden="true"
          className={classes.quality}
          data-quality={quality}
          title={label.name}
          data-testid="move-quality"
        >
          {label.symbol}
        </span>
      )}
    </button>
  );
}

/** The judged move of a row (only one side's moves are judged). */
function rowQuality(row: MoveRow, qualities: readonly (MoveQuality | null)[]): MoveQuality | null {
  return (row.white && qualities[row.white.ply]) || (row.black && qualities[row.black.ply]) || null;
}

/** The meaning of the row's mark in words, in the empty space at the end of the row. */
function RowQuality({ quality }: { quality: MoveQuality | null }) {
  if (!quality) return <span />;
  return (
    <span className={classes.qualityWord} data-quality={quality} data-testid="move-quality-word">
      {QUALITY_LABEL[quality].word}
    </span>
  );
}

export interface MoveListProps {
  game: Game;
  /** Index (0-based) of the move whose position the board shows; default the last one. */
  shownPly?: number;
  /** Called with a move's 0-based index when it is clicked. */
  onSelect?: (ply: number) => void;
  /** How good each move was, by index (move feedback). */
  qualities?: readonly (MoveQuality | null)[];
  /**
   * Say what each row's mark means, in words, at the end of the row (default).
   * Only for lists where one side's moves are judged: with both sides' moves
   * judged a row has two marks, so each mark keeps only its symbol.
   */
  words?: boolean;
  /** The coach's reason for one move (by index), shown under that move's row. */
  coach?: { ply: number; text: string; key: string };
}

/** The game's moves in standard notation: "1. e4 e5 2. Nf3". Click a move to see its position. */
export function MoveList({ game, shownPly, onSelect, qualities, words = true, coach }: MoveListProps) {
  const rows = moveRows(game);
  const lastPly = shownPly ?? game.moves.length - 1;
  const viewport = useRef<HTMLDivElement>(null);

  // A replay opens on its first position. Scroll only inside this list,
  // since scrollIntoView would also move the board on a phone.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (lastPly < 0 || lastPly === game.moves.length - 1) {
      el.scrollTo({ top: lastPly < 0 ? 0 : el.scrollHeight });
      return;
    }
    const move = el.querySelector("[data-current]")?.getBoundingClientRect();
    if (!move) return;
    const bounds = el.getBoundingClientRect();
    if (move.top < bounds.top) el.scrollTop += move.top - bounds.top;
    else if (move.bottom > bounds.bottom) el.scrollTop += move.bottom - bounds.bottom;
  }, [lastPly, game.moves.length]);

  // Empty, it takes the same room as the list: the buttons under it stay put
  // when the first move appears (they used to jump down mid-click).
  if (rows.length === 0) {
    return (
      <Text c="dimmed" size="sm" p="sm" className={classes.scroll} data-testid="no-moves">
        No moves yet. Make a move on the board.
      </Text>
    );
  }

  return (
    <ScrollArea viewportRef={viewport} type="auto" className={classes.scroll}>
      <ol className={classes.list} aria-label="Moves">
        {rows.map((row) => (
          <li
            key={row.number}
            className={classes.row}
            data-with-quality={qualities && words ? "" : undefined}
          >
            <span className={classes.number}>{row.number}.</span>
            <Cell
              cell={row.white}
              current={row.white?.ply === lastPly}
              quality={row.white ? qualities?.[row.white.ply] : null}
              onSelect={onSelect}
            />
            <Cell
              cell={row.black}
              current={row.black?.ply === lastPly}
              quality={row.black ? qualities?.[row.black.ply] : null}
              onSelect={onSelect}
            />
            {qualities && words && <RowQuality quality={rowQuality(row, qualities)} />}
            {coach && (coach.ply === row.white?.ply || coach.ply === row.black?.ply) && (
              <p className={classes.coach} data-testid="coach" data-key={coach.key}>
                {coach.text}
              </p>
            )}
          </li>
        ))}
      </ol>
    </ScrollArea>
  );
}
