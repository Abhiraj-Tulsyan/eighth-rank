/**
 * When the game-over sound plays: a game being played that ends other than
 * by checkmate, after the last move's sound; never for a game opened already
 * finished, never with sound off, never after leaving the page.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Game, newGame, outcomeOf, playUci, resign } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "./player";
import { GAME_OVER_GAP_MS, SOUND_GAIN, SOUND_LENGTH_MS } from "./sounds";
import { continues, useGameEndSound } from "./useGameEndSound";

const play = (game: Game, ...uci: string[]): Game => uci.reduce((g, u) => playUci(g, u) ?? g, game);

/**
 * Sam Loyd's stalemate in ten moves (1.e3 a5 2.Qh5 Ra6 3.Qxa5 h5 4.h4 Rah6
 * 5.Qxc7 f6 6.Qxd7+ Kf7 7.Qxb7 Qd3 8.Qxb8 Qh7 9.Qxc8 Kg6 10.Qe6), the
 * shortest known stalemate from the starting position; up to 9...Kg6 here.
 */
const BEFORE_STALEMATE = play(
  newGame(),
  ..."e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 h2h4 a6h6 a5c7 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6".split(" "),
);
const STALEMATE = play(BEFORE_STALEMATE, "c8e6");
const FOOLS_MATE = play(newGame(), "f2f3", "e7e5", "g2g4", "d8h4");

let played: { kind: string; volume: number; at: number }[];

beforeEach(() => {
  vi.useFakeTimers();
  played = [];
  setAudioBackend({
    play: async (sound, volume) => {
      played.push({ kind: sound.kind, volume, at: Date.now() });
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function render(game: Game, serial = 1) {
  return renderHook(({ g, s }) => useGameEndSound(g, outcomeOf(g), s), {
    initialProps: { g: game, s: serial },
  });
}

describe("the game-over sound", () => {
  it("the references are what they say: 10.Qe6 is stalemate, 2...Qh4 is mate", () => {
    expect(outcomeOf(BEFORE_STALEMATE)).toBeNull();
    expect(STALEMATE.moves.at(-1)?.san).toBe("Qe6");
    expect(outcomeOf(STALEMATE)).toEqual({ kind: "stalemate" });
    expect(outcomeOf(FOOLS_MATE)).toEqual({ kind: "checkmate", winner: "black" });
  });

  it("a resignation: at once, at the chosen volume times the sound's own gain", async () => {
    const game = play(newGame(), "e2e4", "e7e5");
    const hook = render(game);
    hook.rerender({ g: resign(game, "white"), s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(played).toEqual([{ kind: "gameOver", volume: 0.7 * SOUND_GAIN.gameOver, at: expect.any(Number) }]);
  });

  it("a stalemate: once the move's sound has finished, never over it", async () => {
    const hook = render(BEFORE_STALEMATE);
    const start = Date.now();
    hook.rerender({ g: STALEMATE, s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(SOUND_LENGTH_MS.move + GAME_OVER_GAP_MS - 1));
    expect(played).toEqual([]); // the move's own sound is still playing
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(played.map((p) => [p.kind, p.at - start])).toEqual([
      ["gameOver", SOUND_LENGTH_MS.move + GAME_OVER_GAP_MS],
    ]);
  });

  it("checkmate: none (the checkmate sound already ends the game)", async () => {
    const hook = render(play(newGame(), "f2f3", "e7e5", "g2g4"));
    hook.rerender({ g: FOOLS_MATE, s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(played).toEqual([]);
  });

  it("only once: nothing more while the finished game stays on screen", async () => {
    const hook = render(BEFORE_STALEMATE);
    hook.rerender({ g: STALEMATE, s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    hook.rerender({ g: { ...STALEMATE }, s: 1 }); // e.g. saved again
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(played).toHaveLength(1);
  });

  it("opening a game that has already ended makes no sound, even one move long", async () => {
    const hook = render(newGame(), 1);
    hook.rerender({ g: resign(play(newGame(), "e2e4"), "black"), s: 2 }); // another game, opened
    hook.rerender({ g: STALEMATE, s: 3 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(played).toEqual([]);
  });

  it("a game shown already finished stays silent (the page opened on it)", async () => {
    render(STALEMATE);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(played).toEqual([]);
  });

  it("none with sound switched off, or at volume 0", async () => {
    act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, soundEnabled: false } })));
    const hook = render(BEFORE_STALEMATE);
    hook.rerender({ g: STALEMATE, s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    act(() =>
      useSettingsStore.setState((s) => ({ settings: { ...s.settings, soundEnabled: true, soundVolume: 0 } })),
    );
    const again = render(play(newGame(), "e2e4"));
    again.rerender({ g: resign(play(newGame(), "e2e4"), "white"), s: 1 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(played).toEqual([]);
  });

  it("leaving the page before it starts cancels it", async () => {
    const hook = render(BEFORE_STALEMATE);
    hook.rerender({ g: STALEMATE, s: 1 });
    hook.unmount();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(played).toEqual([]);
  });
});

describe("a game played on", () => {
  const e4 = play(newGame(), "e2e4");
  it.each<[string, Game, Game, boolean]>([
    ["one move more", e4, play(e4, "e7e5"), true],
    ["a move and an instant reply", e4, play(e4, "e7e5", "g1f3"), true],
    ["a resignation", e4, resign(e4, "black"), true],
    ["three moves more (a game loaded)", e4, play(e4, "e7e5", "g1f3", "b8c6"), false],
    ["a move taken back", play(e4, "e7e5"), e4, false],
    ["other moves", e4, play(newGame(), "d2d4", "d7d5"), false],
    ["another start", e4, play(newGame("4k3/8/8/8/8/8/8/4K2R w K - 0 1"), "h1h2"), false],
  ])("%s: %s", (_, before, now, expected) => {
    expect(continues(before, now)).toBe(expected);
  });
});
