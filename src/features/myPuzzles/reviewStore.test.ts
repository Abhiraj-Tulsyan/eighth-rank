import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { newGame, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { mockCommands } from "@/lib/bindings";
import { line, ScriptedAnalyser } from "@/test/scriptedAnalyser";
import type { Analyser } from "./analyser";
import { setAnalyserFactory } from "./analyser";
import { localDay } from "./days";
import { useMyPuzzlesStore } from "./myPuzzlesStore";
import { useReviewStore } from "./reviewStore";

/** 1.e4 e5 2.Qh5 Nc6 3.Qxf7+?? Kxf7: the queen for a pawn. */
const FEN_BEFORE = "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3";
function scholarGame() {
  let game = newGame();
  for (const uci of ["e2e4", "e7e5", "d1h5", "b8c6", "h5f7", "e8f7"])
    game = playUci(game, uci, "fide") ?? game;
  return game;
}

/** An engine that sees 3.Qxf7+ for what it is (and every other position as level). */
function engine(): ScriptedAnalyser {
  const game = scholarGame();
  const e = new ScriptedAnalyser();
  const fens = [game.startFen, ...game.moves.map((m) => m.fenAfter)];
  const quiet: Record<number, string> = { 0: "d2d4", 1: "d7d5", 2: "g1f3", 3: "g8f6", 5: "e8f7" };
  fens.forEach((fen, i) => {
    if (i === 4) return;
    e.set(fen, [line(quiet[i] ?? "a2a3", i === 5 ? 850 : 0)]);
  });
  e.set(FEN_BEFORE, [line("f1c4", 0), line("b1c3", -10), line("h5d1", -20)]);
  return e;
}

const source = {
  gameId: "01938a6b-0000-7000-8000-0000000000aa",
  startedAt: 1765000000000,
  opponent: "Stockfish 19 · Level 3",
};

describe("the review store", () => {
  it("analyses, ticks every moment with a puzzle, and saves the ticked ones for today", async () => {
    setAnalyserFactory(engine);
    const calls = mockCommands({
      myPuzzlesSave: () => ({ added: 1, again: 0 }),
      myPuzzlesDueCount: () => 1,
    });
    useReviewStore.getState().open(scholarGame(), "white", source);
    expect(useReviewStore.getState().phase).toBe("analysing");
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("ready"));
    const { moments, chosen } = useReviewStore.getState();
    expect(moments.map((m) => m.move.san)).toEqual(["Qxf7+"]);
    expect(chosen).toEqual([4]);
    useReviewStore.getState().toggle(4);
    expect(useReviewStore.getState().chosen).toEqual([]);
    await useReviewStore.getState().save(); // nothing ticked: nothing to save
    expect(calls.calls.filter((c) => c.command === "myPuzzlesSave")).toEqual([]);
    useReviewStore.getState().toggle(4);
    await useReviewStore.getState().save();
    expect(useReviewStore.getState().phase).toBe("saved");
    expect(useReviewStore.getState().saved).toEqual({ added: 1, again: 0 });
    const save = calls.calls.find((c) => c.command === "myPuzzlesSave");
    expect(save?.args).toMatchObject({
      today: localDay(),
      puzzles: [
        {
          fen: FEN_BEFORE,
          played: "h5f7",
          kind: "safe",
          engine: "Scripted Engine",
          gameId: source.gameId,
          gameStartedAt: source.startedAt,
          opponent: source.opponent,
        },
      ],
    });
    await waitFor(() => expect(useMyPuzzlesStore.getState().dueCount).toBe(1));
  });

  it("a game saved for the first time after its review opened is named in its puzzles", async () => {
    // Taken back after its end, then over again at the next move: that move's save has not answered yet.
    setAnalyserFactory(engine);
    const calls = mockCommands({
      myPuzzlesSave: () => ({ added: 1, again: 0 }),
      myPuzzlesDueCount: () => 1,
    });
    const game = scholarGame();
    useGameStore.setState({ game, savedId: null });
    useReviewStore.getState().open(game, "white", { ...source, gameId: null });
    useGameStore.getState().setSavedId(source.gameId);
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("ready"));
    await useReviewStore.getState().save();
    const save = calls.calls.find((c) => c.command === "myPuzzlesSave");
    expect(save?.args).toMatchObject({ puzzles: [{ gameId: source.gameId }] });
  });

  it("a failed save says why and can be tried again", async () => {
    setAnalyserFactory(engine);
    let fail = true;
    mockCommands({
      myPuzzlesSave: () => {
        if (fail) throw { kind: "database", message: "database error: disk full" };
        return { added: 1, again: 0 };
      },
      myPuzzlesDueCount: () => 1,
    });
    useReviewStore.getState().open(scholarGame(), "white", source);
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("ready"));
    await useReviewStore.getState().save();
    expect(useReviewStore.getState()).toMatchObject({
      phase: "ready",
      error: "The puzzles could not be saved: database error: disk full",
    });
    fail = false;
    await useReviewStore.getState().save();
    expect(useReviewStore.getState()).toMatchObject({ phase: "saved", error: null });
  });

  it("closing stops the engine, and a closed or newer review ignores what an older one finds", async () => {
    const engines: ScriptedAnalyser[] = [];
    setAnalyserFactory(() => {
      const e = engine();
      engines.push(e);
      return e;
    });
    const game = scholarGame();
    useReviewStore.getState().open(game, "white", source);
    useReviewStore.getState().open(game, "white", source); // already open: not started twice
    expect(engines).toHaveLength(1);
    useReviewStore.getState().close();
    expect(useReviewStore.getState()).toMatchObject({ phase: "closed", game: null, moments: [] });
    await waitFor(() => expect(engines[0]?.closed).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(useReviewStore.getState().phase).toBe("closed"); // its results never arrive
    // A new review of the same game starts afresh.
    useReviewStore.getState().open(game, "white", source);
    expect(engines).toHaveLength(2);
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("ready"));
    await waitFor(() => expect(engines[1]?.closed).toBe(true)); // done: its engine is closed
  });

  it("says why when the review cannot finish, and can be opened again", async () => {
    const broken: Analyser = {
      name: null,
      lines: () => Promise.reject(new Error("the engine stopped (exit code 1)")),
      close: async () => {},
    };
    setAnalyserFactory(() => broken);
    useReviewStore.getState().open(scholarGame(), "black", source);
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("error"));
    expect(useReviewStore.getState().error).toBe(
      "The review could not finish: the engine stopped (exit code 1)",
    );
    setAnalyserFactory(engine);
    useReviewStore.getState().open(scholarGame(), "white", source);
    await waitFor(() => expect(useReviewStore.getState().phase).toBe("ready"));
  });
});
