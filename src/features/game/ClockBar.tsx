import { useEffect, useState } from "react";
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
}

/**
 * One player's bar next to the board: the side and its clock. Only the
 * running clock redraws, each time what it shows changes (every second, every
 * tenth under ten seconds), and calls `onFlag` when it reaches zero. Timers
 * wait while the window is hidden, so the clock is redrawn when it comes back:
 * the time is always worked out from when the clock started, never counted.
 */
export function ClockBar({ color, clock, toMove, onFlag }: ClockBarProps) {
  const [, redraw] = useState(0);
  const now = Date.now();
  const left = timeLeft(clock, color, now);
  const running = clock.running?.color === color;

  useEffect(() => {
    if (!running) return;
    if (left <= 0) {
      onFlag();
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

  const name = color === "white" ? "White" : "Black";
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
        {name}
      </span>
      <span className={classes.time} role="timer" aria-label={`${name}'s clock`}>
        {formatClock(left)}
      </span>
    </div>
  );
}
