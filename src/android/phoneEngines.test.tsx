/**
 * The phone's engines take their threads and memory from the phone (the
 * owner's rules in engine/resources.ts): analysis all threads but two (at
 * least 1, at most 4), and 256 MB from 6 GB, 128 MB from 3 GB, else 64 MB;
 * the computer opponent 2 threads and 64 MB at levels 1–7, and at level 8
 * half analysis's threads (at least 2, so on a phone those of levels 1–7)
 * and half its memory (at least 64 MB); Learn 1 thread and 64 MB on every
 * phone.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createTransport, setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { addAnalysisViewer } from "@/features/analysis/analysis";
import { INITIAL_FEN } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { bundledEngine, LearnEngine } from "@/features/learn/learnEngine";
import { computerLevel } from "@/features/play/levels";
import { mockCommands, type SystemResources } from "@/lib/bindings";
import { usePhoneAnalysis } from "./PhoneAnalysis";
import { usePhoneOpponent } from "./usePhoneOpponent";

const stockfish = {
  id: 1,
  name: "Stockfish 19",
  path: "bundled:stockfish",
  isBundled: true,
  optionsJson: "{}",
};
const GIB = 1024 ** 3;

/** The engines the phone starts, each a fake that answers like Stockfish 19. */
function engines(): FakeEngineTransport[] {
  const started: FakeEngineTransport[] = [];
  setTransportFactory(() => {
    const t = new FakeEngineTransport({ thinkMs: 5 });
    started.push(t);
    return t;
  });
  return started;
}

const sizing = (t: FakeEngineTransport | undefined) =>
  (t?.sent ?? []).filter((l) => /^setoption name (Threads|Hash) /.test(l));

describe("on a phone", () => {
  it.each([
    // [phone, its threads, memory it reports, analysis, levels 1–7, level 8]; Learn: 1 thread and 64 MB on each
    ['an 8-core "8 GB" phone', 8, 7.4 * GIB, [4, 256], [2, 64], [2, 128]],
    ['an 8-core "6 GB" phone', 8, 5.35 * GIB, [4, 256], [2, 64], [2, 128]],
    ["the owner's realme Note 70 (8 cores, 3.7 GiB)", 8, 3.7 * GIB, [4, 128], [2, 64], [2, 64]],
    ['a 6-core "3 GB" phone', 6, 2.7 * GIB, [4, 128], [2, 64], [2, 64]],
    ['a 4-core "2 GB" phone', 4, 1.77 * GIB, [2, 64], [2, 64], [2, 64]],
    ['a 3-core "1 GB" phone', 3, 0.9 * GIB, [1, 64], [1, 64], [1, 64]],
  ] as const)("%s", async (_, threads, memoryBytes, analysis, light, maximum) => {
    const phone: SystemResources = { platform: "android", threads, memoryBytes };
    mockCommands({ enginesList: () => [stockfish], systemResources: () => phone });
    const started = engines();
    const sized = ([t, mb]: readonly [number, number]) => [
      `setoption name Threads value ${t}`,
      `setoption name Hash value ${mb}`,
    ];

    // Analysis (and Sessions, which show its lines).
    const leave = addAnalysisViewer();
    useGameStore.getState().startGame({ color: "white", level: 3 });
    const shown = renderHook(() => usePhoneAnalysis(true));
    await waitFor(() => expect(sizing(started[0])).toHaveLength(2));
    expect(sizing(started[0])).toEqual(sized(analysis));
    shown.unmount();
    leave();

    // The computer opponent, at the level chosen: level 5, then Maximum.
    const played = renderHook(() => usePhoneOpponent(true));
    useGameStore.getState().startGame({ color: "black", level: 5 });
    // Level 5 waits at least 700 ms before it moves: close to waitFor's 1 s on a busy computer.
    await waitFor(() => expect(useGameStore.getState().game.moves).toHaveLength(1), { timeout: 5_000 });
    const opponentEngine = started[1];
    expect(sizing(opponentEngine)).toEqual(sized(light));
    // Level 5's strength is kept.
    expect(opponentEngine?.options.get("UCI_Elo")).toBe(String(computerLevel(5).options.UCI_Elo));
    useGameStore.getState().startGame({ color: "black", level: 8 });
    await waitFor(() => expect(useGameStore.getState().game.moves).toHaveLength(1), { timeout: 5_000 });
    expect(started).toHaveLength(2);
    // Sent only when they differ: on the realme Note 70 and a 6-core "3 GB" phone both levels get
    // 2 threads and 64 MB.
    const same = light[0] === maximum[0] && light[1] === maximum[1];
    expect(sizing(opponentEngine)).toEqual([...sized(light), ...(same ? [] : sized(maximum))]);
    played.unmount();

    // Learn (the Endgames player, the Theoretical draws judge), started as its pages start it.
    const learn = new LearnEngine({ engine: () => bundledEngine([stockfish]), createTransport });
    await learn.evaluate({ startFen: INITIAL_FEN, moves: [], depth: 4 });
    await learn.close();
    expect(started).toHaveLength(3);
    expect(sizing(started[2])).toEqual(sized([1, 64]));
    expect(started.flatMap((t) => t.errors)).toEqual([]);
  });
});
