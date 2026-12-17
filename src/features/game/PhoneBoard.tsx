import { IconArrowsUpDown, IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { type Game, moveRows } from "./game";
import classes from "./PhoneBoard.module.css";

/** One tappable line for games and puzzle replays, including black-to-move FENs. */
export function PhoneMoveStrip({
  game,
  ply,
  onSelect,
}: {
  game: Game;
  ply: number;
  onSelect: (ply: number) => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ply) strip.current?.scrollTo?.({ left: 0 });
    else selected.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [ply]);
  return (
    <div ref={strip} className={classes.strip} data-testid="move-strip">
      {moveRows(game).flatMap(({ number, white, black }) =>
        [white, black].map(
          (move) =>
            move && (
              <button
                type="button"
                key={move.ply}
                ref={ply === move.ply + 1 ? selected : undefined}
                aria-current={ply === move.ply + 1 ? "step" : undefined}
                onClick={() => onSelect(move.ply + 1)}
              >
                <span>
                  {(move === white || !white) && (
                    <small>
                      {number}
                      {white ? "." : "…"}
                    </small>
                  )}
                  {move.san}
                </span>
              </button>
            ),
        ),
      )}
    </div>
  );
}

/** Keep clocks and controls outside the square so the board stays still as the game changes. */
export function PhoneBoard({
  game,
  ply,
  onSelect,
  onFlip,
  header,
  status,
  above,
  below,
  children,
  actions,
  footer,
  lineCount,
  blind = false,
  movesAbove = false,
}: {
  game: Game;
  ply: number;
  onSelect: (n: number) => void;
  onFlip: () => void;
  header: ReactNode;
  status: ReactNode;
  above?: ReactNode;
  below?: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  footer?: ReactNode;
  lineCount?: number;
  blind?: boolean;
  movesAbove?: boolean;
}) {
  const total = game.moves.length;
  const history = (
    <div className={classes.moves}>
      <button type="button" aria-label="Back" disabled={!ply} onClick={() => onSelect(ply - 1)}>
        <IconChevronLeft />
      </button>
      <PhoneMoveStrip game={game} ply={ply} onSelect={onSelect} />
      <button type="button" aria-label="Forward" disabled={ply >= total} onClick={() => onSelect(ply + 1)}>
        <IconChevronRight />
      </button>
    </div>
  );
  return (
    <div
      className={classes.game}
      style={lineCount ? ({ "--lines": lineCount } as CSSProperties) : undefined}
      data-board-page="play"
      data-online={movesAbove || undefined}
      data-blind={blind || undefined}
      data-computer={footer ? "" : undefined}
    >
      <div className={classes.top} data-board-top="">
        {header}
        {movesAbove && history}
        {!movesAbove && (
          <div className={classes.status} aria-live="polite">
            {status}
          </div>
        )}
        {above && <div className={classes.player}>{above}</div>}
      </div>
      <div className={classes.board} data-board-area="">
        {children}
      </div>
      <div className={classes.bottom} data-board-panel="">
        {below && <div className={classes.player}>{below}</div>}
        {movesAbove ? (
          <div className={classes.onlineStatus} aria-live="polite">
            {status}
          </div>
        ) : (
          history
        )}
        <div className={classes.actions}>
          <button type="button" aria-label="Flip board" onClick={onFlip}>
            <IconArrowsUpDown />
          </button>
          {actions}
        </div>
        {footer}
      </div>
    </div>
  );
}
