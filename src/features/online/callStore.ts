/**
 * The voice call of the online game, as the window holds it
 * (docs/voice-channel-plan.md): what Rust's call machine last said (`call`
 * events), each side's speaking level (`callLevel`, about 10 a second), and
 * the person's presses on the call bar. Rust decides everything (consent,
 * timeouts, errors); the window only shows it and passes the presses on.
 */
import { create } from "zustand";
import { onTestReset } from "@/lib/resettable";
import { type CallAction, type CallView, errorOf, online } from "./backend";

export interface Level {
  /** 0–100, for the meter. */
  level: number;
  speaking: boolean;
}

const QUIET: Level = { level: 0, speaking: false };

interface CallStore {
  view: CallView | null;
  me: Level;
  friend: Level;
  /** A press is on its way to Rust. */
  busy: boolean;
  /** A press Rust refused, in its words. */
  error: string | null;
  /** Rust's latest view of the call. */
  take(view: CallView): void;
  /** A level of one side. */
  level(me: boolean, level: number, speaking: boolean): void;
  /** A press on the call bar of game `game` (its id when the bar was drawn). */
  press(action: CallAction, game: string | null): Promise<void>;
  /** A new room: nothing of the last one's call is shown. */
  reset(): void;
}

const initial = { view: null, me: QUIET, friend: QUIET, busy: false, error: null };

export const useCallStore = create<CallStore>()((set, get) => ({
  ...initial,
  take(view) {
    const live = view.phase === "inCall" || view.phase === "connecting";
    // Out of a call the meters rest.
    set(live ? { view } : { view, me: QUIET, friend: QUIET });
  },
  level(me, level, speaking) {
    const phase = get().view?.phase;
    if (phase !== "inCall" && phase !== "connecting") return;
    set(me ? { me: { level, speaking } } : { friend: { level, speaking } });
  },
  async press(action, game) {
    set({ busy: true, error: null });
    try {
      if (game === null) throw new Error("No online game is running.");
      await online().call(game, action);
      set({ busy: false });
    } catch (err) {
      set({ busy: false, error: errorOf(err).message });
    }
  },
  reset() {
    set(initial);
  },
}));

onTestReset(() => useCallStore.getState().reset());
