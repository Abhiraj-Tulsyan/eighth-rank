/**
 * The chess clock of a game between two people on this computer. Pure
 * functions: every one takes the time (`now`, in milliseconds) as an
 * argument, so tests can say exactly when each move was made.
 *
 * The rules (FIDE Laws, Article 6, as most sites play them):
 * - both clocks start with the same time; the clocks start after White's
 *   first move (from then on the clock of the side to move runs);
 * - every move adds the increment to the clock of the player who made it
 *   (Fischer increment, the first moves included);
 * - a player whose time runs out (the flag falls) loses, unless the opponent
 *   cannot checkmate by any series of legal moves: then it is a draw (6.9).
 *   That rule is in `outcomeOf` (game.ts).
 */
import { opposite } from "chessops/util";
import type { Color } from "./game";

/** Minutes on each clock at the start, and seconds added after each move. */
export interface TimeControl {
  minutes: number;
  increment: number;
}

/** Limits of a custom time control. */
export const MIN_MINUTES = 1;
export const MAX_MINUTES = 180;
export const MAX_INCREMENT = 60;

/** The common time controls offered when a game starts. */
export const TIME_PRESETS: readonly TimeControl[] = [
  { minutes: 3, increment: 2 },
  { minutes: 5, increment: 0 },
  { minutes: 5, increment: 3 },
  { minutes: 10, increment: 0 },
  { minutes: 10, increment: 5 },
  { minutes: 15, increment: 10 },
  { minutes: 30, increment: 0 },
];

/** "5+3" (minutes + seconds per move), or "No clock". */
export function timeControlName(control: TimeControl | null): string {
  return control ? `${control.minutes}+${control.increment}` : "No clock";
}

/**
 * The kind of game a time control makes, by its expected length (the base
 * time plus 40 increments, as lichess counts it): under 3 minutes bullet,
 * under 8 blitz, under 25 rapid, else classical.
 */
export function timeControlKind(control: TimeControl): "Bullet" | "Blitz" | "Rapid" | "Classical" {
  const seconds = control.minutes * 60 + control.increment * 40;
  if (seconds < 180) return "Bullet";
  if (seconds < 480) return "Blitz";
  if (seconds < 1500) return "Rapid";
  return "Classical";
}

/** The PGN TimeControl tag (§9.6.1): "300+3" (seconds + seconds per move), "-" for none. */
export function pgnTimeControl(control: TimeControl | null): string {
  return control ? `${control.minutes * 60}+${control.increment}` : "-";
}

export const sameTimeControl = (a: TimeControl | null, b: TimeControl | null): boolean =>
  a === b || (a !== null && b !== null && a.minutes === b.minutes && a.increment === b.increment);

/** A stored time control (a setting, a saved game), or undefined when it is not one. */
export function parseTimeControl(value: unknown): TimeControl | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { minutes, increment } = value as Record<string, unknown>;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < MIN_MINUTES) return undefined;
  if (minutes > MAX_MINUTES) return undefined;
  if (typeof increment !== "number" || !Number.isInteger(increment) || increment < 0) return undefined;
  if (increment > MAX_INCREMENT) return undefined;
  return { minutes, increment };
}

export interface Clock {
  control: TimeControl;
  /** Time left on each clock (ms) when it last stopped; the running one counts down from `since`. */
  left: Record<Color, number>;
  /** The clock that runs and since when; null before White's first move and after the game. */
  running: { color: Color; since: number } | null;
  /** Time left on the mover's clock after each move (ms), for the PGN; null where unknown. */
  history: (number | null)[];
}

export function newClock(control: TimeControl): Clock {
  const start = control.minutes * 60_000;
  return { control, left: { white: start, black: start }, running: null, history: [] };
}

/** Time left on `color`'s clock at `now` (never below zero). */
export function timeLeft(clock: Clock, color: Color, now: number): number {
  const running = clock.running;
  const spent = running?.color === color ? Math.max(0, now - running.since) : 0;
  return Math.max(0, clock.left[color] - spent);
}

/** The side whose time has run out at `now`, if any (only a running clock can run out). */
export function flagFallen(clock: Clock, now: number): Color | null {
  const running = clock.running;
  return running && timeLeft(clock, running.color, now) <= 0 ? running.color : null;
}

/**
 * `mover` has made a move at `now`: their clock stops, gains the increment,
 * and the opponent's clock starts. (The caller checks the flag first: a move
 * made after the time ran out does not count.)
 */
export function pressClock(clock: Clock, mover: Color, now: number): Clock {
  const left = timeLeft(clock, mover, now) + clock.control.increment * 1000;
  return {
    ...clock,
    left: { ...clock.left, [mover]: left },
    running: { color: opposite(mover), since: now },
    history: [...clock.history, left],
  };
}

/** Both clocks stopped at `now` (the game is over), the time spent counted. */
export function stopClock(clock: Clock, now: number): Clock {
  const running = clock.running;
  if (!running) return clock;
  return {
    ...clock,
    left: { ...clock.left, [running.color]: timeLeft(clock, running.color, now) },
    running: null,
  };
}

/**
 * A saved game's clock: the time after each move as recorded (the start time
 * where a side has not moved or nothing was recorded). Once a move has been
 * made, the side to move's clock runs from `now`.
 */
export function resumeClock(
  control: TimeControl,
  history: readonly (number | null)[],
  startTurn: Color,
  toMove: Color | null,
  now: number,
): Clock {
  const clock = newClock(control);
  const left = { ...clock.left };
  history.forEach((ms, ply) => {
    const mover = ply % 2 === 0 ? startTurn : opposite(startTurn);
    if (ms !== null) left[mover] = ms;
  });
  return {
    ...clock,
    left,
    running: toMove && history.length > 0 ? { color: toMove, since: now } : null,
    history: [...history],
  };
}

/**
 * The clock as shown: "m:ss" ("h:mm:ss" from an hour), and "0:ss.t" with
 * tenths under ten seconds. Rounded down, as clocks count: 4:59.6 shows 4:59.
 */
export function formatClock(ms: number): string {
  const left = Math.max(0, ms);
  if (left < 10_000) return `0:0${Math.floor(left / 1000)}.${Math.floor((left % 1000) / 100)}`;
  const seconds = Math.floor(left / 1000);
  const ss = String(seconds % 60).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${ss}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${ss}`;
}

/** Milliseconds until a running clock showing `ms` shows something else (at least 1). */
export function msToNextChange(ms: number): number {
  if (ms <= 0) return 1;
  return (ms % (ms < 10_000 ? 100 : 1000)) + 1;
}
