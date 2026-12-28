/**
 * The phone's computer opponent searches only while the app is shown: a
 * phone in a pocket runs no Stockfish. Hidden, its engine is closed (a search
 * running then is dropped, not played later); shown again, a new engine is
 * started and the computer, if it is its turn, moves once.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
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

/** An engine whose process cannot start. */
class FailingTransport extends FakeEngineTransport {
  override async start(): Promise<void> {
    throw new Error("spawn failed");
  }
}

describe("the phone's computer opponent while the app is hidden", () => {
  it("a new game starts Stockfish again after it could not start", async () => {
    mockCommands({ enginesList: () => [stockfish] });
    const started: FakeEngineTransport[] = [];
    setTransportFactory(() => {
      const t = started.length === 0 ? new FailingTransport() : new FakeEngineTransport({ thinkMs: 5 });
      started.push(t);
      return t;
    });
    const shown = renderHook(() => usePhoneOpponent(true));
    await waitFor(() => expect(game().engineError).toBe("Reopen Play to restart Stockfish."));
    expect(started).toHaveLength(1);

    game().startGame({ color: "black", level: 5 }); // the computer (White) moves first
    expect(game().engineError).toBeNull();
    await waitFor(() => expect(game().game.moves).toHaveLength(1), { timeout: 5_000 });
    expect(started).toHaveLength(2);
    expect(game().engineError).toBeNull();

    shown.unmount();
  });
});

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
