import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentFen, type Game, newGame, outcomeOf, playUci } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { type GameInput, type GameRecord_Serialize, mockCommands } from "@/lib/bindings";
import { deleteGame } from "./deleteGame";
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
    expect(playerNames("vs_friend", "white", 3, "x")).toEqual({ white: "White", black: "Black" });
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

  it("round-trips a game against Maia: its name in the list and the PGN, its rating when opened", () => {
    store().startGame({ color: "white", level: 6, maia: 1400 });
    useGameStore.setState({ game: play(["e2e4", "c7c5"]), savedId: null });
    const input = toGameInput(store(), "Stockfish 19");
    expect(input).toMatchObject({ mode: "vs_engine", white: "You", black: "Maia 1400" });
    expect(input.pgn).toContain('[Black "Maia 1400"]');
    expect(JSON.stringify(input)).not.toContain("Stockfish");
    expect(JSON.parse(input.engineSetupJson ?? "")).toEqual({
      engine: "Maia-3 5M",
      maia: 1400,
      playerColor: "white",
    });
    const loaded = fromRecord(record(input));
    expect(loaded).toMatchObject({ mode: "vs_engine", maia: 1400, playerColor: "white" });
    store().loadGame(loaded);
    expect(store().maia).toBe(1400);
    // Saved again, it is the same game against the same opponent.
    expect(toGameInput(store(), "Stockfish 19").engineSetupJson).toBe(input.engineSetupJson);
  });

  it("a Maia game whose rating cannot be read stays a Maia game; older games stay Stockfish's", () => {
    store().startGame({ color: "white", level: 6, maia: 1400 });
    useGameStore.setState({ game: play(["e2e4"]) });
    const input = toGameInput(store(), "Stockfish 19");
    const maia = (setup: string) => fromRecord(record({ ...input, engineSetupJson: setup })).maia;
    expect(maia('{"maia":1450,"playerColor":"white"}')).toBe(1000);
    expect(maia('{"maia":null,"playerColor":"white"}')).toBe(1000);
    expect(maia('{"engine":"Stockfish 19","level":6,"playerColor":"white"}')).toBeNull();
    expect(maia("not json")).toBeNull();
  });

  it("opening a Stockfish game after a Maia game brings Stockfish back", () => {
    store().startGame({ color: "white", level: 6 });
    useGameStore.setState({ game: play(["e2e4"]) });
    const saved = fromRecord(record(toGameInput(store(), "Stockfish 19")));
    store().startGame({ color: "white", level: 6, maia: 1400 });
    store().loadGame(saved);
    expect(store()).toMatchObject({ maia: null, level: 6 });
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

  it("a game between two people: a two_player row whose setup says so, the clock in the PGN", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_765_000_000_000);
    store().startFriendGame({ timeControl: { minutes: 5, increment: 3 }, turnBoard: true });
    store().tryMove("e2", "e4");
    vi.setSystemTime(1_765_000_012_000);
    store().tryMove("e7", "e5");
    const input = toGameInput(store(), "Stockfish 19");
    expect(input).toMatchObject({
      status: "in_progress",
      mode: "two_player", // the database's name for a game between two people
      white: "White",
      black: "Black",
      result: "*",
      plyCount: 2,
    });
    expect(JSON.parse(input.engineSetupJson ?? "")).toEqual({
      opponent: "friend",
      timeControl: { minutes: 5, increment: 3 },
      turnBoard: true,
    });
    expect(input.pgn).toContain('[TimeControl "300+3"]');
    expect(input.pgn).toContain("1. e4 { [%clk 0:05:03] } e5 { [%clk 0:04:51] } *");

    const loaded = fromRecord(record(input));
    expect(loaded).toMatchObject({ mode: "vs_friend", playerColor: "white" });
    expect(loaded.friend).toEqual({
      timeControl: { minutes: 5, increment: 3 },
      turnBoard: true,
      clocks: [303_000, 291_000],
    });
    expect(loaded.game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
  });

  it("a game between two people that ended on time, or with no clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    store().tryMove("e2", "e4");
    vi.setSystemTime(60_000);
    store().checkFlag();
    const lost = toGameInput(store(), "x");
    expect(lost).toMatchObject({
      status: "finished",
      result: "1-0",
      termination: "Black ran out of time — White wins",
    });
    expect(lost.pgn).toContain('[Termination "time forfeit"]');
    expect(outcomeOf(fromRecord(record(lost)).game)).toEqual({ kind: "timeout", winner: "white" });

    store().startFriendGame({ timeControl: null, turnBoard: false });
    store().tryMove("e2", "e4");
    const untimed = toGameInput(store(), "x");
    expect(JSON.parse(untimed.engineSetupJson ?? "")).toEqual({
      opponent: "friend",
      timeControl: null,
      turnBoard: false,
    });
    expect(untimed.pgn).toContain('[TimeControl "-"]');
    expect(fromRecord(record(untimed)).friend).toEqual({
      timeControl: null,
      turnBoard: false,
      clocks: [null],
    });
  });

  it("an unreadable time control loads as no clock; other two_player rows are the free board", () => {
    store().startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
    store().tryMove("e2", "e4");
    const input = toGameInput(store(), "x");
    const damaged = { ...record(input), engineSetupJson: '{"opponent":"friend","timeControl":"5+0"}' };
    expect(fromRecord(damaged).friend).toMatchObject({ timeControl: null, turnBoard: false });
    expect(fromRecord({ ...damaged, engineSetupJson: null })).toMatchObject({ mode: "two_player" });
    expect(fromRecord({ ...damaged, engineSetupJson: "null" })).toMatchObject({ mode: "two_player" });
    expect(fromRecord({ ...damaged, engineSetupJson: null }).friend).toBeUndefined();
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

  it("saves a resignation against the original ID even when a rematch starts before the first save finishes", async () => {
    let release = () => {};
    const first = new Promise<string>((resolve) => {
      release = () => resolve("original");
    });
    const save = vi.fn(async (input: GameInput) => input.id ?? "rematch").mockImplementationOnce(() => first);
    stop = startAutosave({ save, engineName: () => "Stockfish" });
    computerGame();
    store().tryMove("e2", "e4");
    computerReplies("e7e5");
    store().resign();
    store().playAgain();
    store().tryMove("d2", "d4");
    expect(save).toHaveBeenCalledOnce();
    release();
    await vi.waitFor(() => expect(store().savedId).toBe("rematch"));
    expect(save.mock.calls.map(([input]) => input)).toMatchObject([
      { id: null, plyCount: 1, status: "in_progress" },
      { id: "original", plyCount: 2, status: "finished", result: "0-1" },
      { id: null, plyCount: 1, status: "in_progress" },
    ]);
    const saved = save.mock.calls[1]?.[0];
    if (!saved) throw new Error("Missing result");
    expect(fromRecord(record(saved)).game.resigned).toBe("white");
    expect(store().game.moves[0]?.san).toBe("d4");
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

  it("saves a game between two people from its first move, and its end on time", async () => {
    const save = vi.fn(async (_input: GameInput) => "id-2");
    stop = startAutosave({ save, engineName: () => "x" });
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    expect(save).not.toHaveBeenCalled();
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(store().savedId).toBe("id-2"));
    expect(save.mock.calls[0]?.[0]).toMatchObject({ mode: "two_player", plyCount: 1, status: "in_progress" });
    store().resign("black");
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[0]).toMatchObject({ id: "id-2", status: "finished", result: "1-0" });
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
    computerGame();
    store().tryMove("e2", "e4");
    expect(save).toHaveBeenCalledOnce();
    store().newBoard();
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(store().savedId).toBeNull();
  });

  it("a take-back while the game's first save is still running is saved after it", async () => {
    let release = () => {};
    const first = new Promise<string>((resolve) => {
      release = () => resolve("id");
    });
    const save = vi.fn(async (input: GameInput) => input.id ?? "id").mockImplementationOnce(() => first);
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    computerReplies("e7e5");
    store().tryMove("g1", "f3");
    computerReplies("b8c6");
    store().takeBack();
    release();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]?.[0]).toMatchObject({ id: "id", status: "in_progress", plyCount: 2 });
  });

  it("take back in a finished game leaves it in Games; playing on is a new game, which then keeps its own row", async () => {
    const save = vi.fn(async (input: GameInput) => input.id ?? "new");
    computerGame();
    // Scholar's mate, won and saved, opened again from Games.
    const mate = ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"];
    const won = { ...toGameInput({ ...store(), game: play(mate) }, "x"), id: "won" };
    expect(won).toMatchObject({ status: "finished", result: "1-0", plyCount: 7 });
    stop = startAutosave({ save, engineName: () => "x" });
    store().loadGame(fromRecord(record(won, "won")));
    // Going back, once and again, is only looking.
    store().takeBack();
    store().takeBack();
    expect(store().game.moves.map((m) => m.san)).toEqual(["e4", "e5", "Bc4", "Nc6"]);
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    expect(save).not.toHaveBeenCalled();
    store().tryMove("g1", "f3");
    await vi.waitFor(() => expect(store().savedId).toBe("new"));
    computerReplies("g8f6");
    store().takeBack();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
    // The new game has its own day, not the old game's (December 2025).
    const day = expect.not.stringContaining('[Date "2025.12');
    expect(save.mock.calls.map(([input]) => input)).toMatchObject([
      { id: null, status: "in_progress", plyCount: 5, pgn: day },
      { id: "new", status: "in_progress", plyCount: 6 },
      { id: "new", status: "in_progress", plyCount: 4 },
    ]);
  });

  it("a resignation by mistake, taken back before it is saved: the resigned game and the new one are both kept", async () => {
    let release = () => {};
    const first = new Promise<string>((resolve) => {
      release = () => resolve("resigned");
    });
    const save = vi.fn(async (input: GameInput) => input.id ?? "new").mockImplementationOnce(() => first);
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    computerReplies("e7e5");
    store().resign();
    store().takeBack();
    store().tryMove("d2", "d4");
    release();
    await vi.waitFor(() => expect(store().savedId).toBe("new"));
    expect(save.mock.calls.map(([input]) => input)).toMatchObject([
      { id: null, status: "in_progress", plyCount: 1 },
      { id: "resigned", status: "finished", result: "0-1", plyCount: 2 },
      { id: null, status: "in_progress", plyCount: 1, pgn: expect.stringContaining("1. d4") },
    ]);
  });

  it("does not flag a fresh board as unsaved when the previous game's save fails", async () => {
    let fail = () => {};
    const save = () =>
      new Promise<string>((_, reject) => {
        fail = () => reject(new Error("disk full"));
      });
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    store().playAgain();
    fail();
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    expect(useAutosaveStore.getState().error).toBeNull();
  });

  it("recovers a failed resignation after a rematch without overwriting the new game", async () => {
    let fail!: (error: Error) => void;
    const delayed = new Promise<string>((_, reject) => {
      fail = reject;
    });
    const save = vi
      .fn(async (input: GameInput) => input.id ?? "new")
      .mockResolvedValueOnce("original")
      .mockImplementationOnce(() => delayed);
    stop = startAutosave({ save, engineName: () => "Stockfish" });
    computerGame();
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(store().savedId).toBe("original"));
    store().resign();
    store().playAgain();
    store().tryMove("d2", "d4");
    fail(new Error("disk full"));
    await vi.waitFor(() => expect(store().savedId).toBe("new"));
    expect(useAutosaveStore.getState().error).toBeNull();
    expect(useAutosaveStore.getState().unsavedPrevious).toBe(1);
    expect(save).toHaveBeenCalledTimes(3);
    useAutosaveStore.getState().retryPrevious();
    useAutosaveStore.getState().retryPrevious();
    await vi.waitFor(() => expect(useAutosaveStore.getState().unsavedPrevious).toBe(0));
    expect(save).toHaveBeenCalledTimes(4);
    expect(save.mock.calls[3]?.[0]).toMatchObject({
      id: "original",
      status: "finished",
      result: "0-1",
      pgn: expect.stringContaining("1. e4"),
    });
    expect(store().savedId).toBe("new");
    expect(store().game.moves[0]?.uci).toBe("d2d4");
  });

  it("retries each failed game only once per request even when storage is still full", async () => {
    const save = vi
      .fn(async (_input: GameInput) => "recovered")
      .mockRejectedValueOnce(new Error("full"))
      .mockRejectedValueOnce(new Error("full"))
      .mockRejectedValueOnce(new Error("full"));
    stop = startAutosave({ save, engineName: () => "x" });
    for (const file of ["e", "d"] as const) {
      computerGame();
      store().tryMove(`${file}2`, `${file}4`);
      await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    }
    store().newBoard();
    expect(useAutosaveStore.getState().unsavedPrevious).toBe(2);
    useAutosaveStore.getState().retryPrevious();
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    expect(save).toHaveBeenCalledTimes(4);
    expect(useAutosaveStore.getState().unsavedPrevious).toBe(1);
    useAutosaveStore.getState().retryPrevious();
    await vi.waitFor(() => expect(useAutosaveStore.getState().unsavedPrevious).toBe(0));
    expect(save).toHaveBeenCalledTimes(5);
    expect(save.mock.calls[4]?.[0].pgn).toContain("1. e4");
    expect(store().savedId).toBeNull();
  });

  it("keeps an unsaved result when a reopened game also fails and is discarded", async () => {
    const save = vi
      .fn(async (_input: GameInput) => "saved")
      .mockRejectedValueOnce(new Error("full"))
      .mockRejectedValueOnce(new Error("full"));
    computerGame();
    store().tryMove("e2", "e4");
    const loaded = fromRecord(record(toGameInput(store(), "x"), "saved"));
    stop = startAutosave({ save, engineName: () => "x" });
    store().loadGame(loaded);
    store().resign();
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toContain("full"));
    store().newBoard();
    store().loadGame(loaded);
    computerReplies("e7e5");
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toContain("full"));
    useAutosaveStore.getState().discardCurrent();
    store().newBoard();
    expect(useAutosaveStore.getState().unsavedPrevious).toBe(1);
    useAutosaveStore.getState().retryPrevious();
    await vi.waitFor(() => expect(useAutosaveStore.getState().unsavedPrevious).toBe(0));
    expect(save).toHaveBeenCalledTimes(3);
    expect(save.mock.calls[2]?.[0]).toMatchObject({ id: "saved", status: "finished", result: "0-1" });
  });

  it("never retries an old failure over a newer save of the same reopened game", async () => {
    const save = vi.fn(async (_input: GameInput) => "saved").mockRejectedValueOnce(new Error("full"));
    computerGame();
    store().tryMove("e2", "e4");
    const loaded = fromRecord(record(toGameInput(store(), "x"), "saved"));
    stop = startAutosave({ save, engineName: () => "x" });
    store().loadGame(loaded);
    computerReplies("c7c5");
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toContain("full"));
    store().newBoard();
    store().loadGame(loaded);
    computerReplies("e7e5");
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    useAutosaveStore.getState().retryPrevious();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]?.[0]).toMatchObject({
      id: "saved",
      plyCount: 2,
      pgn: expect.stringContaining("e5"),
    });
  });

  it("retries the game on the board too: its copy is saved after an older one of the same game", async () => {
    const save = vi
      .fn(async (_input: GameInput) => "saved")
      .mockRejectedValueOnce(new Error("full"))
      .mockRejectedValueOnce(new Error("full"));
    computerGame();
    store().tryMove("e2", "e4");
    const loaded = fromRecord(record(toGameInput(store(), "x"), "saved"));
    stop = startAutosave({ save, engineName: () => "x" });
    store().loadGame(loaded);
    computerReplies("c7c5");
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toContain("full"));
    store().loadGame(loaded);
    store().resign();
    await vi.waitFor(() => expect(useAutosaveStore.getState().error).toContain("full"));
    useAutosaveStore.getState().retryPrevious();
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    expect(useAutosaveStore.getState()).toMatchObject({ error: null, unsavedPrevious: 0 });
    expect(save).toHaveBeenCalledTimes(4);
    expect(save.mock.calls[3]?.[0]).toMatchObject({ id: "saved", status: "finished", result: "0-1" });
  });

  describe("a game deleted while a save of it is on its way", () => {
    /** The computer's game has its row "g"; a save of the next move runs until the test answers it. */
    async function savingAgain() {
      let answer = { done: () => {}, fail: () => {} };
      const rows = new Map<string, GameInput>();
      const write = (input: GameInput) => {
        const id = input.id ?? (rows.has("g") ? "new" : "g");
        rows.set(id, input);
        return id;
      };
      const save = vi
        .fn(async (input: GameInput) => write(input))
        .mockImplementationOnce(async (input) => write(input))
        .mockImplementationOnce(
          (input) =>
            new Promise<string>((resolve, reject) => {
              answer = { done: () => resolve(write(input)), fail: () => reject(new Error("disk full")) };
            }),
        );
      const remove = vi.fn(({ id }: { id: string }) => rows.delete(id));
      mockCommands({ gamesDelete: remove });
      stop = startAutosave({ save, engineName: () => "x" });
      computerGame();
      store().tryMove("e2", "e4");
      await vi.waitFor(() => expect(store().savedId).toBe("g"));
      computerReplies("e7e5");
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
      return { save, remove, rows, answer };
    }
    const settled = () => vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    const row = { id: "g", onlineGameId: null };
    /** The next deletion runs until the test lets it fail. */
    function failingDeletion({ remove }: Pick<Awaited<ReturnType<typeof savingAgain>>, "remove">) {
      let fail = () => {};
      remove.mockImplementationOnce(
        () =>
          new Promise<boolean>(
            (_, reject) => (fail = () => reject(new Error("database is locked"))),
          ) as never,
      );
      return () => fail();
    }
    /** Whatever is still tried: another Retry, and time for it. */
    async function nothingComesBack(rows: Map<string, GameInput>) {
      useAutosaveStore.getState().retryPrevious();
      await settled();
      expect(rows.has("g")).toBe(false);
      expect(useAutosaveStore.getState()).toMatchObject({ error: null, unsavedPrevious: 0 });
    }

    it.each(["done", "fail"] as const)(
      "is deleted once that save has ended (%s), and stays deleted",
      async (end) => {
        const { save, remove, rows, answer } = await savingAgain();
        const deleted = deleteGame(row);
        store().tryMove("g1", "f3"); // It would be saved next.
        await new Promise((later) => setTimeout(later));
        expect(remove).not.toHaveBeenCalled();
        answer[end]();
        await deleted;
        expect(remove).toHaveBeenCalledOnce();
        expect(save).toHaveBeenCalledTimes(2);
        expect(store().savedId).toBeNull(); // It has left the board too.
        await nothingComesBack(rows);
      },
    );

    it("does not come back with a move made while the deletion itself runs", async () => {
      const { save, remove, rows, answer } = await savingAgain();
      let finish = () => {};
      remove.mockImplementationOnce(
        ((_: { id: string }) =>
          new Promise<boolean>((resolve) => {
            finish = () => resolve(rows.delete("g"));
          })) as never,
      );
      answer.done();
      await settled();
      const deleted = deleteGame(row);
      await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
      store().tryMove("g1", "f3");
      await new Promise((later) => setTimeout(later));
      expect(save).toHaveBeenCalledTimes(2);
      finish();
      await deleted;
      await nothingComesBack(rows);
      expect(save).toHaveBeenCalledTimes(2);
    });

    it("a deletion that fails says so, and the game goes on being saved", async () => {
      const { remove, rows, answer } = await savingAgain();
      remove.mockImplementationOnce(() => {
        throw new Error("database is locked");
      });
      const deleted = deleteGame(row);
      store().tryMove("g1", "f3");
      answer.done();
      await expect(deleted).rejects.toThrow("database is locked");
      await settled();
      expect(rows.get("g")?.plyCount).toBe(3);
      expect(store().savedId).toBe("g");
      // Tried again, it is gone for good.
      await deleteGame(row);
      await nothingComesBack(rows);
    });

    it("a deletion that fails while a rematch is being saved keeps the result that waited", async () => {
      const { save, remove, rows, answer } = await savingAgain();
      const fail = failingDeletion({ remove });
      store().resign();
      store().playAgain();
      store().tryMove("d2", "d4");
      let rematchSaved = () => {};
      save.mockImplementationOnce(
        () => new Promise<string>((resolve) => (rematchSaved = () => resolve("rematch"))),
      );
      const deleted = expect(deleteGame(row)).rejects.toThrow("database is locked");
      answer.done();
      // The rematch's save has passed the result over: its game is being deleted.
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
      await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
      fail();
      await deleted;
      expect(rows.get("g")?.status).toBe("in_progress");
      // Whoever waits for the saves (an update) waits for the passed-over one too.
      const whenDone: unknown[] = [];
      const off = useAutosaveStore.subscribe((s) => !s.saving && whenDone.push(rows.get("g")?.status));
      rematchSaved();
      await vi.waitFor(() => expect(rows.get("g")?.status).toBe("finished"));
      await vi.waitFor(() => expect(whenDone).toEqual(["finished"]));
      off();
    });

    it("saving that is stopped meanwhile ends for good: nothing waits for it for ever", async () => {
      const { save, remove, answer } = await savingAgain();
      const fail = failingDeletion({ remove });
      store().resign();
      store().playAgain();
      let rematchSaved = () => {};
      save.mockImplementationOnce(
        () => new Promise<string>((resolve) => (rematchSaved = () => resolve("rematch"))),
      );
      store().tryMove("d2", "d4");
      const deleted = expect(deleteGame(row)).rejects.toThrow("database is locked");
      answer.done();
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
      await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
      fail(); // The result, passed over by the rematch's save, is saved after it.
      await deleted;
      stop?.();
      stop = null;
      rematchSaved();
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4));
      await new Promise((later) => setTimeout(later));
      expect(useAutosaveStore.getState().saving).toBe(false);
    });

    it("a deletion that fails: Retry save pressed meanwhile keeps the newest state", async () => {
      const { save, remove, rows, answer } = await savingAgain();
      const fail = failingDeletion({ remove });
      answer.fail(); // 1...e5 could not be saved: Retry save is offered.
      await settled();
      const deleted = expect(deleteGame(row)).rejects.toThrow("database is locked");
      await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
      store().resign(); // Its result waits.
      useAutosaveStore.getState().retryPrevious();
      fail();
      await deleted;
      await settled();
      expect(save).toHaveBeenCalledTimes(3);
      expect(useAutosaveStore.getState()).toMatchObject({ error: null, unsavedPrevious: 0 });
      expect(rows.get("g")).toMatchObject({ status: "finished", plyCount: 2 });
    });

    it("a deletion that fails: the game opened again keeps its newer moves", async () => {
      const { save, remove, rows, answer } = await savingAgain();
      const fail = failingDeletion({ remove });
      answer.done();
      await settled();
      const kept = record(rows.get("g") as GameInput, "g");
      const deleted = expect(deleteGame(row)).rejects.toThrow("database is locked");
      await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
      store().resign(); // Waits, and the rematch's save passes it over.
      store().playAgain();
      let rematchSaved = () => {};
      save.mockImplementationOnce(
        () => new Promise<string>((resolve) => (rematchSaved = () => resolve("rematch"))),
      );
      store().tryMove("d2", "d4");
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
      fail();
      await deleted;
      store().loadGame(fromRecord(kept));
      store().tryMove("g1", "f3");
      rematchSaved();
      await settled();
      expect(useAutosaveStore.getState()).toMatchObject({ error: null, unsavedPrevious: 0 });
      expect(rows.get("g")).toMatchObject({ status: "in_progress", plyCount: 3 });
    });

    it("asked for twice at once, it is deleted once, and what the first answers counts for both", async () => {
      const { save, remove, rows, answer } = await savingAgain();
      const both = [deleteGame(row), deleteGame(row)];
      store().tryMove("g1", "f3");
      answer.done();
      await Promise.all(both);
      expect(remove).toHaveBeenCalledOnce();
      expect(save).toHaveBeenCalledTimes(2);
      await nothingComesBack(rows);
      // Later (brought back by a backup), it can be deleted again.
      await deleteGame(row);
      expect(remove).toHaveBeenCalledTimes(2);
    });

    it("another game's save is left alone, and the same game brought back by a backup is saved", async () => {
      const { rows, answer } = await savingAgain();
      const kept = record(toGameInput(store(), "x"), "g");
      await deleteGame({ id: "other", onlineGameId: null });
      answer.done();
      await settled();
      expect(rows.get("g")?.plyCount).toBe(2);
      await deleteGame(row);
      store().loadGame(fromRecord(kept));
      store().tryMove("g1", "f3");
      await settled();
      expect(rows.get("g")).toMatchObject({ id: "g", plyCount: 3 });
    });
  });

  it("a game deleted before the answer to its first save has come stays deleted", async () => {
    const rows = new Set<string>();
    let answer = () => {};
    mockCommands({ gamesDelete: (({ id }: { id: string }) => rows.delete(id)) as never });
    const save = vi.fn((input: GameInput) => {
      rows.add(input.id ?? "g"); // Written, so Games lists it already.
      return input.id ? Promise.resolve(input.id) : new Promise<string>((done) => (answer = () => done("g")));
    });
    stop = startAutosave({ save, engineName: () => "x" });
    computerGame();
    store().tryMove("e2", "e4");
    computerReplies("e7e5"); // It would be saved next, under the id that comes.
    const deleted = deleteGame({ id: "g", onlineGameId: null });
    await new Promise((later) => setTimeout(later));
    answer();
    await deleted;
    await vi.waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    expect([...rows]).toEqual([]);
    expect(save).toHaveBeenCalledOnce();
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
