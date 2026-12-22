/**
 * The phone's Analysis searches only while the app is shown: a phone in a
 * pocket runs no Stockfish. Hidden, the analysis engine is closed (a search
 * running then is dropped); shown again, a new engine searches the position
 * shown.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { addAnalysisViewer, useAnalysisStore } from "@/features/analysis/analysis";
import { INITIAL_FEN } from "@/features/game/game";
import { mockCommands } from "@/lib/bindings";
import { usePhoneAnalysis } from "./PhoneAnalysis";

const stockfish = {
  id: 1,
  name: "Stockfish 19",
  path: "bundled:stockfish",
  isBundled: true,
  optionsJson: "{}",
};
/** The owner's realme Note 70: 8 cores, 3.7 GiB. */
const phone = { platform: "android", threads: 8, memoryBytes: 3.7 * 1024 ** 3 } as const;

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
    const t = new FakeEngineTransport({ name: "Stockfish 19", thinkMs: started.length === 0 ? 60_000 : 5 });
    started.push(t);
    return t;
  });
  return started;
}
const searches = (t: FakeEngineTransport | undefined) => (t?.sent ?? []).filter((l) => l.startsWith("go "));
const analysis = () => useAnalysisStore.getState();

describe("the phone's Analysis while the app is hidden", () => {
  it("a position being searched when hidden is searched again, by a new engine, when shown", async () => {
    mockCommands({ enginesList: () => [stockfish], systemResources: () => phone });
    const started = engines();
    useAnalysisStore.setState({ board: { startFen: INITIAL_FEN, moves: [], fen: INITIAL_FEN } });
    const leave = addAnalysisViewer();
    const shown = renderHook(() => usePhoneAnalysis(true));
    await waitFor(() => expect(searches(started[0])).toHaveLength(1));
    expect(analysis().finished).toBe(false);

    setHidden(true);
    await waitFor(() => expect(started[0]?.stopped).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toHaveLength(1); // nothing searches while hidden

    setHidden(false);
    await waitFor(() => expect(analysis().finished).toBe(true));
    expect(started).toHaveLength(2);
    expect(searches(started[1])).toHaveLength(1);
    expect(analysis().fen).toBe(INITIAL_FEN);
    expect(analysis().lines.length).toBeGreaterThan(0);
    expect(analysis().reached).toBe(true);

    // Leaving Analysis closes it.
    shown.unmount();
    await waitFor(() => expect(started[1]?.stopped).toBe(true));
    // Gone for good: shown again later, nothing starts.
    setHidden(true);
    setHidden(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toHaveLength(2);
    leave();
  });
});
