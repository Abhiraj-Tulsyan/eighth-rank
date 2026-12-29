/**
 * The voice call of each online game, as the window holds it
 * (docs/voice-channel-plan.md): what Rust's call machine last said (`call`
 * events), each side's speaking level (`callLevel`, about 10 a second), and
 * the person's presses on the call bar. Rust decides everything (consent,
 * timeouts, errors); the window only shows it and passes the presses on.
 * Each game has its own call: nothing of one shows on another's board.
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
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

/**
 * Another game whose call holds the app's one voice, as Rust's rule counts it
 * (`call.rs`, `voice_hold`): our Talk being asked or ringing ("calling"), or a
 * call with our voice on ("on"), paused by the friend or not. Shown before a
 * press; Rust's answer to the press decides.
 */
export function voiceElsewhere(
  calls: Record<string, Call>,
  game: GameId,
): { game: GameId; hold: "calling" | "on" } | null {
  for (const [id, call] of Object.entries(calls)) {
    const view = call.view;
    if (id === game || !view) continue;
    if (view.phase === "checking" || view.phase === "calling") return { game: id, hold: "calling" };
    const live = view.phase === "connecting" || view.phase === "inCall" || view.phase === "reconnecting";
    if (live && !view.paused) return { game: id, hold: "on" };
  }
  return null;
}

/** A call is open in some game, one still ringing or with a voice off too: an update waits for it. */
export const callOpen = (s: Pick<CallStore, "calls">): boolean =>
  Object.values(s.calls).some(({ view }) => !!view && view.phase !== "idle");

export const useCallStore = create<CallStore>()((set, get) => {
  const patch = (game: string, change: Partial<Call>) =>
    set({ calls: { ...get().calls, [game]: { ...callOf(get(), game), ...change } } });
  return {
    calls: {},
    take(game, view) {
      // A call that starts ringing here rings once (as the app's sounds are set).
      if (view.phase === "ringing" && callOf(get(), game).view?.phase !== "ringing") {
        const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
        if (soundEnabled) void playSound("ring", soundVolume);
      }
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
