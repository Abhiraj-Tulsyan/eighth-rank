import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import type { CallAction, CallView, OnlineBackend } from "./backend";
import { setOnlineBackend } from "./backend";
import { callOf, useCallStore, voiceElsewhere } from "./callStore";

const view = (phase: CallView["phase"], extra: Partial<CallView> = {}): CallView => ({
  available: "yes",
  phase,
  paused: false,
  friendPaused: false,
  hearing: false,
  notArriving: false,
  notice: null,
  ...extra,
});

let pressed: CallAction[];
let games: string[];
let refuse: string | null;
/** The game whose call bar is pressed (0.8.0: a press names its game). */
const GAME = "00000000000000000000000000000abc";
/** The call of GAME (0.8.0: each game has its own); `null`: a press with no game. */
const call = (game: string | null = GAME) => callOf(useCallStore.getState(), game);

beforeEach(() => {
  pressed = [];
  games = [];
  refuse = null;
  setOnlineBackend({
    call: async (game: string, action: CallAction) => {
      games.push(game);
      pressed.push(action);
      if (refuse) throw { kind: "online", message: refuse };
    },
  } as unknown as OnlineBackend);
});

afterEach(() => setOnlineBackend(undefined));

describe("the call store", () => {
  it("keeps Rust's latest view, and the levels only during a call", () => {
    const s = useCallStore.getState();
    s.level(GAME, false, 50, true);
    expect(call().friend).toEqual({ level: 0, speaking: false });
    s.take(GAME, view("inCall"));
    s.level(GAME, false, 50, true);
    s.level(GAME, true, 10, false);
    expect(call().friend).toEqual({ level: 50, speaking: true });
    expect(call().me).toEqual({ level: 10, speaking: false });
    // Out of the call the meters rest.
    s.take(GAME, view("idle", { notice: "ended" }));
    expect(call().friend).toEqual({ level: 0, speaking: false });
    expect(call().view?.notice).toBe("ended");
    s.forget(GAME);
    expect(call().view).toBeNull();
  });

  it("passes presses on, and shows the words of one Rust refused", async () => {
    await useCallStore.getState().press("talk", GAME);
    expect(pressed).toEqual(["talk"]);
    expect(call().error).toBeNull();
    refuse = "There is no call to answer.";
    await useCallStore.getState().press("accept", GAME);
    expect(call().error).toBe("There is no call to answer.");
    expect(call().busy).toBe(false);
    // The next press clears it.
    refuse = null;
    await useCallStore.getState().press("dismiss", GAME);
    expect(call().error).toBeNull();
  });

  it("keeps each game's call apart: a view, a level or a refusal of one never shows on another", async () => {
    const OTHER = "00000000000000000000000000000def";
    const s = useCallStore.getState();
    s.take(GAME, view("inCall"));
    s.take(OTHER, view("ringing"));
    s.level(GAME, false, 70, true);
    expect(call(OTHER).view?.phase).toBe("ringing");
    expect(call(OTHER).friend).toEqual({ level: 0, speaking: false });
    refuse = "There is no call to answer.";
    await s.press("accept", GAME);
    expect(call(OTHER).error).toBeNull();
    expect(games).toEqual([GAME]);
  });

  it("says there is no game when the bar has none, and asks Rust nothing", async () => {
    await useCallStore.getState().press("talk", null);
    expect(pressed).toEqual([]);
    expect(call(null).error).toBe("No online game is running.");
    expect(call(null).busy).toBe(false);
  });
});

describe("one voice at a time", () => {
  const call = (v: CallView | null) => ({
    view: v,
    me: { level: 0, speaking: false },
    friend: { level: 0, speaking: false },
    busy: false,
    error: null,
  });

  it("finds the other board whose call holds the voice, as Rust counts it", () => {
    expect(voiceElsewhere({}, "a")).toBeNull();
    const cases: [CallView | null, "calling" | "on" | null][] = [
      [null, null],
      [view("idle"), null],
      [view("ringing"), null],
      [view("checking"), "calling"],
      [view("calling"), "calling"],
      [view("connecting"), "on"],
      [view("inCall"), "on"],
      [view("reconnecting"), "on"],
      [view("inCall", { friendPaused: true }), "on"],
      [view("inCall", { paused: true }), null],
    ];
    for (const [other, hold] of cases) {
      expect(
        voiceElsewhere({ a: call(view("idle")), b: call(other) }, "a")?.hold ?? null,
        JSON.stringify(other),
      ).toBe(hold);
      // A board's own call never blocks it.
      expect(voiceElsewhere({ b: call(other) }, "b")).toBeNull();
    }
    expect(voiceElsewhere({ a: call(view("idle")), b: call(view("inCall")) }, "a")?.game).toBe("b");
  });

  it("rings once when a call starts ringing here, as the app's sounds are set", async () => {
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    useCallStore.getState().take("g", view("idle"));
    useCallStore.getState().take("g", view("ringing"));
    useCallStore.getState().take("g", view("ringing", { notice: null }));
    await Promise.resolve();
    expect(played).toEqual(["ring"]);
    // Answered, then a new ring: once more.
    useCallStore.getState().take("g", view("inCall"));
    useCallStore.getState().take("g", view("idle"));
    useCallStore.getState().take("g", view("ringing"));
    await Promise.resolve();
    expect(played).toEqual(["ring", "ring"]);
    // Our own call ringing at the friend makes no sound here.
    useCallStore.getState().take("h", view("calling"));
    // Sounds off: no ring.
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, soundEnabled: false } }));
    useCallStore.getState().take("k", view("ringing"));
    await Promise.resolve();
    expect(played).toEqual(["ring", "ring"]);
  });
});
