/**
 * The voice call of each online game, as the window holds it
 * (docs/voice-channel-plan.md): what Rust's call machine last said (`call`
 * events), each side's speaking level (`callLevel`, about 10 a second), and
 * the person's presses on the call bar. Rust decides everything (consent,
 * timeouts, errors); the window only shows it and passes the presses on.
 * Each game has its own call: nothing of one shows on another's board.
 */
import { create } from "zustand";
import { onTestReset } from "@/lib/resettable";
import { type CallAction, type CallView, errorOf, type GameId, online } from "./backend";

export interface Level {
  /** 0–100, for the meter. */
  level: number;
  speaking: boolean;
}

const QUIET: Level = { level: 0, speaking: false };

/** One game's call. */
export interface Call {
  view: CallView | null;
  me: Level;
  friend: Level;
  /** A press is on its way to Rust. */
  busy: boolean;
  /** A press Rust refused, in its words. */
  error: string | null;
}

const NO_CALL: Call = { view: null, me: QUIET, friend: QUIET, busy: false, error: null };

interface CallStore {
  /** By game id ("" holds a press made with no game). */
  calls: Record<string, Call>;
  /** Rust's latest view of a game's call. */
  take(game: GameId, view: CallView): void;
  /** A level of one side. */
  level(game: GameId, me: boolean, level: number, speaking: boolean): void;
  /** A press on the call bar of game `game` (the one the bar was drawn for). */
  press(action: CallAction, game: GameId | null): Promise<void>;
  /** The game is gone (its room left): nothing of its call is kept. */
  forget(game: GameId): void;
}

/** A game's call (none yet: no call bar). */
export const callOf = (s: Pick<CallStore, "calls">, game: GameId | null): Call =>
  s.calls[game ?? ""] ?? NO_CALL;

export const useCallStore = create<CallStore>()((set, get) => {
  const patch = (game: string, change: Partial<Call>) =>
    set({ calls: { ...get().calls, [game]: { ...callOf(get(), game), ...change } } });
  return {
    calls: {},
    take(game, view) {
      const live = view.phase === "inCall" || view.phase === "connecting";
      // Out of a call the meters rest.
      patch(game, live ? { view } : { view, me: QUIET, friend: QUIET });
    },
    level(game, me, level, speaking) {
      const phase = callOf(get(), game).view?.phase;
      if (phase !== "inCall" && phase !== "connecting") return;
      patch(game, me ? { me: { level, speaking } } : { friend: { level, speaking } });
    },
    async press(action, game) {
      const key = game ?? "";
      patch(key, { busy: true, error: null });
      try {
        if (game === null) throw new Error("No online game is running.");
        await online().call(game, action);
        patch(key, { busy: false });
      } catch (err) {
        patch(key, { busy: false, error: errorOf(err).message });
      }
    },
    forget(game) {
      const { [game]: _gone, ...rest } = get().calls;
      set({ calls: rest });
    },
  };
});

onTestReset(() => useCallStore.setState({ calls: {} }));
