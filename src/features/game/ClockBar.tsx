import { type ReactNode, useEffect, useRef, useState } from "react";
import classes from "./ClockBar.module.css";
import { type Clock, formatClock, msToNextChange, timeLeft } from "./clock";
import type { Color } from "./game";

export interface ClockBarProps {
  color: Color;
  clock: Clock;
  /** This side is to move in a game going on (its bar is highlighted, even before the clocks start). */
  toMove: boolean;
  /** Called when this side's running clock reaches zero. */
  onFlag(): void;
  /** Who plays this side ("You", "Friend"); the colour's name by default. */
  name?: string;
  /** Optional status next to this player's clock, including after a flip. */
  status?: ReactNode;
  /** The clock's name for screen readers ("Your clock"); "White's clock" by default. */
  timerLabel?: string;
}

/**
 * One player's bar next to the board: the side and its clock. Only the
 * running clock redraws, each time what it shows changes (every second, every
 * tenth under ten seconds), and calls `onFlag` when it reaches zero: once for
 * each run of the clock, however often the page is drawn again meanwhile. Timers
 * wait while the window is hidden, so the clock is redrawn when it comes back:
 * the time is always worked out from when the clock started, never counted.
 */
export function ClockBar({ color, clock, toMove, onFlag, name, status, timerLabel }: ClockBarProps) {
  const [, redraw] = useState(0);
  const now = Date.now();
  const left = timeLeft(clock, color, now);
  const running = clock.running?.color === color;
  // The run of this clock already reported as out of time (by its values: a new object of the same run is the same run).
  const reported = useRef<string | null>(null);
  const run = running ? `${clock.running?.since}:${clock.left[color]}` : null;

  useEffect(() => {
    if (!running) return;
    if (left <= 0) {
      if (reported.current !== run) {
        reported.current = run;
        onFlag();
      }
      return;
    }
    const timer = setTimeout(() => redraw((n) => n + 1), msToNextChange(left));
    return () => clearTimeout(timer);
  });

  useEffect(() => {
    if (!running) return;
    const show = () => redraw((n) => n + 1);
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [running]);

  const side = color === "white" ? "White" : "Black";
  return (
    <div
      className={classes.bar}
      data-testid={`clock-${color}`}
      data-to-move={toMove || undefined}
      data-running={running || undefined}
      data-low={left < 10_000 || undefined}
      data-out={left <= 0 || undefined}
    >
      <span className={classes.side}>
        <span className={classes.dot} data-color={color} aria-hidden />
        {name ?? side}
      </span>
      {status}
      <span className={classes.time} role="timer" aria-label={timerLabel ?? `${side}'s clock`}>
        {formatClock(left)}
      </span>
    </div>
  );
}
