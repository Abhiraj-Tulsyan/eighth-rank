/**
 * The clocks of an online game (docs/online-play.md §6). Pure functions, like
 * `clock.ts`, on which they build: the time control, its rules (the clocks
 * start after White's first move; Fischer increment from the first move) and
 * the display are the same as for two people on this computer.
 *
 * What differs is who keeps time: the relay. It stamps every frame with its own
 * time in milliseconds, and both apps work out the clocks from those stamps and
 * from the think time each mover reports, the same way, so they always agree.
 * For a move stamped `T_move` after the opponent's move stamped `T_prev`:
 *
 *     elapsed = T_move − T_prev
 *     charged = min(elapsed, max(think, elapsed − LAG))
 *     on time ⇔ T_move < T_prev + left + LAG  and  charged ≤ left
 *     left'   = left − charged + increment
 *
 * An honest player is charged their own think time while the network takes
 * less than LAG (0.5 s, owner's decision 1); a modified app that reports less
 * is still charged `elapsed − LAG`, so it gains at most LAG per move.
 */
import type { Clock, TimeControl } from "@/features/game/clock";
import type { Color } from "@/features/game/game";

/** The network allowance per move, not charged to the clock (owner, 2026-12-11). */
export const LAG_MS = 500;

/**
 * The time charged for a move (§6). A missing or impossible think time counts
 * as none. The elapsed time counts as at least zero: a stamp not yet corrected
 * can make a move look older than the one before it (docs/online-testing.md).
 */
export function chargedTime(elapsed: number, think: number, lag: number = LAG_MS): number {
  const reported = Number.isFinite(think) && think > 0 ? think : 0;
  const spent = Math.max(0, elapsed);
  return Math.min(spent, Math.max(reported, spent - lag));
}

export interface OnlineClock {
  control: TimeControl;
  /** Time left on each clock (ms) at the last move; the side to move's runs from `since`. */
  left: Record<Color, number>;
  /** The relay's stamp of the last move; null before White's first move (no clock runs yet). */
  since: number | null;
  /** Time left on the mover's clock after each move (ms), for the PGN's [%clk]. */
  history: number[];
  /** The relay time at which both clocks stopped (the game is over); null while it goes on. */
  stoppedAt: number | null;
}

export function newOnlineClock(control: TimeControl): OnlineClock {
  const start = control.minutes * 60_000;
  return { control, left: { white: start, black: start }, since: null, history: [], stoppedAt: null };
}

/**
 * When the flag of the side to move falls, in relay time: `T_prev + left + LAG`.
 * A frame stamped at or after it settles the game, unless a move by that side
 * was stamped before it. Null while no clock runs.
 */
export function deadline(clock: OnlineClock, toMove: Color, lag: number = LAG_MS): number | null {
  if (clock.since === null || clock.stoppedAt !== null) return null;
  return clock.since + clock.left[toMove] + lag;
}

export type MoveTiming =
  | { onTime: true; clock: OnlineClock; charged: number }
  /** The move came too late (or the mover's own think time ran past the clock): the flag fell. */
  | { onTime: false };

/** `mover`'s clock after a move the relay stamped at `stamp`, the mover reporting `think` ms. */
export function timeMove(
  clock: OnlineClock,
  mover: Color,
  stamp: number,
  think: number,
  lag: number = LAG_MS,
): MoveTiming {
  const increment = clock.control.increment * 1000;
  const press = (charged: number): MoveTiming => {
    const left = clock.left[mover] - charged + increment;
    return {
      onTime: true,
      charged,
      clock: {
        ...clock,
        left: { ...clock.left, [mover]: left },
        since: stamp,
        history: [...clock.history, left],
      },
    };
  };
  // The clocks start after White's first move: nothing is charged for it.
  if (clock.since === null) return press(0);
  const left = clock.left[mover];
  const charged = chargedTime(stamp - clock.since, think, lag);
  if (stamp >= clock.since + left + lag || charged > left) return { onTime: false };
  return press(charged);
}

/** The side to move's flag fell at `at` (its deadline): its clock shows zero, and both stop. */
export function flagClock(clock: OnlineClock, toMove: Color, at: number): OnlineClock {
  return { ...clock, left: { ...clock.left, [toMove]: 0 }, stoppedAt: at };
}

/**
 * Both clocks stop at `stamp` (a resignation, an agreed draw, an abort): the
 * side to move's time since the last move is counted, never below zero.
 */
export function stopOnlineClock(clock: OnlineClock, toMove: Color, stamp: number): OnlineClock {
  if (clock.stoppedAt !== null) return clock;
  if (clock.since === null) return { ...clock, stoppedAt: stamp };
  const left = Math.max(0, clock.left[toMove] - Math.max(0, stamp - clock.since));
  return { ...clock, left: { ...clock.left, [toMove]: left }, stoppedAt: stamp };
}

/**
 * The clocks as shown, as a `clock.ts` clock for the clock bars (in local
 * time, `Date.now()`):
 * - your own running clock counts your local think time, from
 *   `yourTurnSince`, but never shows more than the relay will grant: it shows
 *   the smaller of that and the deadline less the estimated one-way delay
 *   (docs/online-testing.md, H16). On a slow link it reaches zero before your
 *   move could no longer arrive in time;
 * - your friend's counts from the stamp of your last move in estimated relay
 *   time (`offset` = relay time − local time).
 *
 * The display can differ from the relay's verdict by a fraction of a second;
 * the decision comes only from the stamps.
 */
export function displayClock(
  clock: OnlineClock,
  toMove: Color | null,
  you: Color,
  yourTurnSince: number,
  offset: number,
  oneWayMs = 0,
  lag: number = LAG_MS,
): Clock {
  const since = clock.since;
  const runs = toMove !== null && since !== null && clock.stoppedAt === null;
  // Time left = left − (now − start): the later of the two starts gives the more time; take the earlier.
  const yours =
    since === null ? yourTurnSince : Math.min(yourTurnSince, since - offset + lag - Math.max(0, oneWayMs));
  return {
    control: clock.control,
    left: { ...clock.left },
    running: runs ? { color: toMove, since: toMove === you ? yours : since - offset } : null,
    history: [...clock.history],
  };
}
