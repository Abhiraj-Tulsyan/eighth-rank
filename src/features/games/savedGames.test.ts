import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentFen, type Game, newGame, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import type { GameInput, GameRecord_Serialize } from "@/lib/bindings";
import { fromRecord, playerNames, startAutosave, toGameInput, useAutosaveStore } from "./savedGames";

const store = () => useGameStore.getState();
const play = (ucis: string[], g: Game = newGame()) => ucis.reduce((x, u) => playUci(x, u) as Game, g);

function record(input: GameInput, id = "01938a6b-0000-7000-8000-000000000009"): GameRecord_Serialize {
  return {
    id,
    status: input.status,
    mode: input.mode,
    white: input.white,
    black: input.black,
    engineSetupJson: input.engineSetupJson ?? null,
    startFen: input.startFen ?? null,
    pgn: input.pgn,
    result: input.result,
    termination: input.termination ?? null,
    plyCount: input.plyCount,
    createdAt: 1_765_000_000_000,
    updatedAt: 1_765_000_100_000,
  };
}

/** A game against the computer, where the test plays both sides. */
function computerGame(): void {
  store().startGame({ color: "white", level: 3 });
}
const computerReplies = (uci: string) => store().applyComputerMove(uci, store().generation);

beforeEach(() => {
  store().newBoard();
  useAutosaveStore.setState({ error: null });
});

describe("players' names", () => {
  it("name the person, the computer and its level", () => {
    expect(playerNames("vs_engine", "white", 4, "Stockfish 19")).toEqual({
      white: "You",
      black: "Stockfish 19 · Level 4",
    });
    expect(playerNames("vs_engine", "black", 2, "Stockfish 19")).toEqual({
      white: "Stockfish 19 · Level 2",
      black: "You",
    });
    expect(playerNames("two_player", "white", 3, "x")).toEqual({ white: "White", black: "Black" });
  });
});

describe("toGameInput / fromRecord", () => {
  it("round-trips a game against the computer", () => {
    store().startGame({ color: "black", level: 6 });
    useGameStore.setState({ game: play(["e2e4", "c7c5", "g1f3"]), savedId: null });
    const input = toGameInput(store(), "Stockfish 19");
    expect(input).toMatchObject({
      id: null,
      status: "in_progress",
      mode: "vs_engine",
      white: "Stockfish 19 · Level 6",
      black: "You",
      startFen: null,
      result: "*",
      termination: null,
      plyCount: 3,
    });
    expect(JSON.parse(input.engineSetupJson ?? "")).toEqual({
      engine: "Stockfish 19",
      level: 6,
      playerColor: "black",
    });

    const loaded = fromRecord(record(input));
    expect(loaded).toMatchObject({
      mode: "vs_engine",
      playerColor: "black",
      level: 6,
      startedAt: 1_765_000_000_000,
    });
    expect(currentFen(loaded.game)).toBe(currentFen(store().game));
  });

  it("records the end of the game and a custom start position", () => {
    useGameStore.setState({ game: play(["a7a8q"], newGame("8/P7/8/8/8/8/8/k6K w - - 0 1")) });
    store().resign();
    const input = toGameInput(store(), "x");
    expect(input).toMatchObject({
      status: "finished",
      result: "1-0", // Black resigned, so White wins
      termination: "Black resigned — White wins",
      startFen: "8/P7/8/8/8/8/8/k6K w - - 0 1",
      engineSetupJson: null,
    });
    const loaded = fromRecord(record(input));
    expect(loaded.mode).toBe("two_player");
    expect(loaded.game.resigned).toBe("black");
  });

  it("falls back to safe defaults for damaged setup data", () => {
    const input = toGameInput(store(), "x");
    const broken = { ...record({ ...input, mode: "vs_engine" }), engineSetupJson: "{not json" };
    expect(fromRecord(broken)).toMatchObject({ level: 3, playerColor: "white" });
    const silly = { ...broken, engineSetupJson: '{"level": 42, "playerColor": "purple"}' };
    expect(fromRecord(silly)).toMatchObject({ level: 3, playerColor: "white" });
    expect(fromRecord({ ...broken, mode: "analysis" }).mode).toBe("two_player");
  });

  it("throws for moves it cannot read", () => {
    expect(() => fromRecord({ ...record(toGameInput(store(), "x")), pgn: "1. e4 e5 2. Ke3 *" })).toThrow();
  });
});

describe("autosave", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  it("does not save an empty new game, then saves after the first move and keeps the id", async () => {
    const save = vi.fn(async () => "id-1");
    stop = startAutosave({ save, engineName: () => "Stockfish 19" });
    store().startGame({ color: "white", level: 2 });
    expect(save).not.toHaveBeenCalled();
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(store().savedId).toBe("id-1"));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ id: null, plyCount: 1, black: "Stockfish 19 · Level 2" }),
    );
    store().applyComputerMove("e7e5", store().generation);
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ id: "id-1", plyCount: 2 }));
  });

  it("saves one at a time and never loses a change made during a save", async () => {
    const calls: number[] = [];
    let release: () => void = () => undefined;
    const save = vi.fn(
      (input: GameInput) =>
        new Promise<string>((resolve) => {
          calls.push(input.plyCount);
          release = () => resolve("id-7");
        }),
    );
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    computerReplies("e7e5");
    store().tryMove("g1", "f3");
    expect(calls).toEqual([1]); // only one save in flight
    release();
    await vi.waitFor(() => expect(calls).toEqual([1, 3])); // the latest state, once
    release();
  });

  it("never saves moves on the free board", async () => {
    const save = vi.fn(async (_input: GameInput) => "id");
    stop = startAutosave({ save, engineName: () => "x" });
    store().tryMove("e2", "e4");
    store().tryMove("e7", "e5");
    computerGame();
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]?.[0]).toMatchObject({ mode: "vs_engine", plyCount: 1 });
  });

  it("does not re-save a game that was just opened", async () => {
    const save = vi.fn(async () => "id");
    stop = startAutosave({ save, engineName: () => "x" });
    store().loadGame({
      id: "saved",
      game: play(["e2e4"]),
      mode: "two_player",
      playerColor: "white",
      level: 3,
      startedAt: 1,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(save).not.toHaveBeenCalled();
    store().tryMove("e7", "e5");
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: "saved", plyCount: 2 })),
    );
  });

  it("does not give a new game the id of the previous one", async () => {
    let release: () => void = () => undefined;
    const save = vi.fn(() => new Promise<string>((resolve) => (release = () => resolve("old-game"))));
    stop = startAutosave({ save, engineName: () => "x" });
    store().tryMove("e2", "e4");
    store().newBoard();
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(store().savedId).toBeNull();
  });

  it("shows a save failure and clears it after the next success", async () => {
    let fail = true;
    const save = vi.fn(async () => {
      if (fail) throw { kind: "database", message: "disk full" };
      return "id";
    });
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    await vi.waitFor(() =>
      expect(useAutosaveStore.getState().error).toBe("The game could not be saved: disk full"),
    );
    fail = false;
    computerReplies("e7e5");
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toBeNull());
  });
});
