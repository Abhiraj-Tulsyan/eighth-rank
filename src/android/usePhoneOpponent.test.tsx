/**
 * The phone's computer opponent searches only while the app is shown: a
 * phone in a pocket runs no Stockfish. Hidden, its engine is closed (a search
 * running then is dropped, not played later); shown again, a new engine is
 * started and the computer, if it is its turn, moves once.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { useGameStore } from "@/features/game/gameStore";
import { mockCommands } from "@/lib/bindings";
import { usePhoneOpponent } from "./usePhoneOpponent";

const stockfish = {
  id: 1,
  name: "Stockfish 19",
  path: "bundled:stockfish",
  isBundled: true,
  optionsJson: "{}",
};

/** The phone's app hidden (or shown), as Android tells the page. */
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}
afterEach(() => {
  // Back to jsdom's own (always shown).
  delete (document as { hidden?: boolean }).hidden;
});

/** Every Stockfish the phone starts: the first thinks for a minute (it is still searching when hidden). */
function engines(): FakeEngineTransport[] {
  const started: FakeEngineTransport[] = [];
  setTransportFactory(() => {
    const t = new FakeEngineTransport({ thinkMs: started.length === 0 ? 60_000 : 5 });
    started.push(t);
    return t;
  });
  return started;
}
const searches = (t: FakeEngineTransport | undefined) => (t?.sent ?? []).filter((l) => l.startsWith("go "));
const game = () => useGameStore.getState();

describe("the phone's computer opponent while the app is hidden", () => {
  it("a move being found when hidden is dropped with its engine, and found again when shown", async () => {
    mockCommands({ enginesList: () => [stockfish] });
    const started = engines();
    const shown = renderHook(() => usePhoneOpponent(true));
    game().startGame({ color: "black", level: 5 }); // the computer (White) moves first
    await waitFor(() => expect(searches(started[0])).toHaveLength(1));

    setHidden(true);
    await waitFor(() => expect(started[0]?.stopped).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toHaveLength(1); // nothing searches while hidden
    expect(game().game.moves).toHaveLength(0);

    setHidden(false);
    // Level 5 waits at least 700 ms before it moves: close to waitFor's 1 s on a busy computer.
    await waitFor(() => expect(game().game.moves).toHaveLength(1), { timeout: 5_000 });
    expect(started).toHaveLength(2);
    expect(searches(started[1])).toHaveLength(1);
    expect(game().thinking).toBe(false);
    expect(game().engineError).toBeNull();

    // Leaving Play closes it.
    shown.unmount();
    await waitFor(() => expect(started[1]?.stopped).toBe(true));
    // Gone for good: shown again later, nothing starts.
    setHidden(true);
    setHidden(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toHaveLength(2);
  });
});

describe("a Stockfish that could not start", () => {
  it("is started again for the next game or a take-back: the computer moves, or the reason stays", async () => {
    mockCommands({ enginesList: () => [stockfish] });
    let broken = true;
    let starts = 0;
    setTransportFactory(() => {
      starts++;
      if (broken) throw new Error("no such program");
      return new FakeEngineTransport({ thinkMs: 5 });
    });
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "black", level: 1 }));
    const reason = "Reopen Play to restart Stockfish.";
    await waitFor(() => expect(game().engineError).toBe(reason));
    // Still broken: tried once more, and said again.
    const before = starts;
    act(() => game().startGame({ color: "black", level: 2 }));
    await waitFor(() => expect(starts).toBeGreaterThan(before));
    await waitFor(() => expect(game().engineError).toBe(reason));
    act(() => game().startGame({ color: "white", level: 1 }));
    await waitFor(() => expect(game().engineError).toBe(reason));
    act(() => void game().tryMove("e2", "e4"));
    expect(game().engineError).toBe(reason);
    // Working again.
    broken = false;
    act(() => game().takeBack());
    act(() => void game().tryMove("d2", "d4"));
    await waitFor(() => expect(game().game.moves).toHaveLength(2), { timeout: 5_000 });
    expect(game().engineError).toBeNull();
    const working = starts;
    act(() => game().startGame({ color: "black", level: 1 }));
    await waitFor(() => expect(game().game.moves).toHaveLength(1), { timeout: 5_000 });
    expect(starts).toBe(working); // the same Stockfish plays on
  });
});

describe("a Stockfish that ends by itself during a game", () => {
  async function playing(thinkMs: number) {
    mockCommands({ enginesList: () => [stockfish] });
    const started: FakeEngineTransport[] = [];
    setTransportFactory(() => {
      const t = new FakeEngineTransport({ thinkMs: started.length === 0 ? thinkMs : 5 });
      started.push(t);
      return t;
    });
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "white", level: 1 }));
    await waitFor(() => expect(useEngineStore.getState().connection).not.toBeNull());
    return started;
  }

  it("while you think: your move starts a new one, which answers", async () => {
    const started = await playing(5);
    act(() => started[0]?.exit(137));
    await waitFor(() => expect(useEngineStore.getState().connection).toBeNull());
    act(() => void game().tryMove("e2", "e4"));
    await waitFor(() => expect(game().game.moves).toHaveLength(2), { timeout: 5_000 });
    expect(game().engineError).toBeNull();
    expect(started).toHaveLength(2);
  });

  it("while it thinks: it says so, and a take-back starts a new one", async () => {
    const started = await playing(60_000);
    act(() => void game().tryMove("e2", "e4"));
    await waitFor(() => expect(searches(started[0])).toHaveLength(1));
    act(() => started[0]?.exit(137));
    await waitFor(() => expect(game().engineError).toContain("the engine stopped"));
    expect(started).toHaveLength(1); // no restart by itself, which could go on for ever
    act(() => game().takeBack());
    act(() => void game().tryMove("d2", "d4"));
    await waitFor(() => expect(game().game.moves).toHaveLength(2), { timeout: 5_000 });
    expect(game().engineError).toBeNull();
    expect(started).toHaveLength(2);
  });
});

describe("Maia on the phone", () => {
  const answered = (move: string) =>
    mockCommands({
      enginesList: () => [stockfish],
      maiaAnswer: ({ moves }) => ({
        moves: moves.map((m) => (m === move ? 1 : 0)),
        win: 0.5,
        draw: 0,
        loss: 0.5,
      }),
    });

  it("plays without starting a Stockfish", async () => {
    answered("d2d4");
    const started = engines();
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "black", level: 5, maia: 1200 }));
    await waitFor(() => expect(game().game.moves.map((m) => m.uci)).toEqual(["d2d4"]), { timeout: 5_000 });
    expect(started).toHaveLength(0);
    expect(game().engineError).toBeNull();
  });

  it.each(["stopped by itself", "could not start"])(
    "after a Stockfish that %s: it is not started once more",
    async (how) => {
      answered("d2d4");
      const engine = new FakeEngineTransport({ thinkMs: 5 });
      let starts = 0;
      setTransportFactory(() => {
        starts++;
        if (how === "could not start") throw new Error("no such program");
        return engine;
      });
      renderHook(() => usePhoneOpponent(true));
      act(() => game().startGame({ color: "white", level: 1 }));
      if (how === "stopped by itself") {
        await waitFor(() => expect(useEngineStore.getState().connection).not.toBeNull());
        act(() => engine.exit(137));
        await waitFor(() => expect(useEngineStore.getState().connection).toBeNull());
      } else await waitFor(() => expect(game().engineError).toBe("Reopen Play to restart Stockfish."));
      const before = starts;
      act(() => game().startGame({ color: "black", level: 1, maia: 1200 }));
      await waitFor(() => expect(game().game.moves.map((m) => m.uci)).toEqual(["d2d4"]), { timeout: 5_000 });
      expect(starts).toBe(before);
      expect(game().engineError).toBeNull();
    },
  );

  it("hidden, a move being found is dropped; shown again, it is found once", async () => {
    const { calls } = answered("d2d4");
    const started = engines();
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "black", level: 5, maia: 1200 }));
    const asked = () => calls.filter((c) => c.command === "maiaAnswer").length;
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    setHidden(true);
    const before = asked();
    await new Promise((r) => setTimeout(r, 900)); // longer than a move waits
    expect(game().game.moves).toHaveLength(0);
    expect(asked()).toBe(before);
    setHidden(false);
    await waitFor(() => expect(game().game.moves).toHaveLength(1), { timeout: 5_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(game().game.moves).toHaveLength(1);
    expect(started).toHaveLength(0);
  });

  it("after a Stockfish that waits for your move: Maia is asked once, and moves once", async () => {
    const { calls } = answered("d2d4");
    const started = engines();
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "white", level: 1 }));
    await waitFor(() => expect(useEngineStore.getState().connection).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    act(() => game().startGame({ color: "black", level: 1, maia: 600 }));
    await waitFor(() => expect(game().game.moves.map((m) => m.uci)).toEqual(["d2d4"]), { timeout: 5_000 });
    expect(calls.filter((c) => c.command === "maiaAnswer")).toHaveLength(1);
    expect(searches(started[0])).toHaveLength(0);
  });

  it("from Stockfish to Maia and back: each game has its own opponent", async () => {
    answered("d2d4");
    const started = engines();
    renderHook(() => usePhoneOpponent(true));
    act(() => game().startGame({ color: "black", level: 1 }));
    await waitFor(() => expect(searches(started[0])).toHaveLength(1));
    act(() => game().startGame({ color: "black", level: 1, maia: 600 }));
    await waitFor(() => expect(game().game.moves.map((m) => m.uci)).toEqual(["d2d4"]), { timeout: 5_000 });
    expect(started[0]?.stopped).toBe(true);
    act(() => game().startGame({ color: "black", level: 1 }));
    // The fake Stockfish plays the first legal move, a2a3.
    await waitFor(() => expect(game().game.moves.map((m) => m.uci)).toEqual(["a2a3"]), { timeout: 5_000 });
    expect(started).toHaveLength(2);
  });
});
