// What runs in the background (online-play.md §6, §12): the Games row of an online game, the
// saving, and the flag claims. Rows are checked against §12; times against the §6 deadline.
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneUpdate, updatePhone } from "@/android/PhoneUpdate";
import { gameFromPgn } from "@/features/game/pgn";
import { deleteGame } from "@/features/games/deleteGame";
import { UNSAVED } from "@/features/updates/unsaved";
import { type GameInput, mockCommands } from "@/lib/bindings";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { renderWithMantine } from "@/test/render";
import { setOnlineBackend } from "./backend";
import { boardOfFen } from "./board";
import { ONLINE_PLAYERS, onlineGameInput, startOnlineService, useOnlineSaves } from "./onlineService";
import { type Session, setMonotonicClock, stampedState, useOnlineStore } from "./onlineStore";

/** The store as one game sees it (the main board): only the calls are mapped (src/test/onlineOneBoard.ts). */
const store = oneBoard;
const session = (): Session => {
  const s = store().session;
  if (!s) throw new Error("no session");
  return s;
};
/** Lets the stand-in's events and short timers through (by fake time where a test fakes timers). */
let faked = false;
const settle = (ms = 10): Promise<unknown> =>
  faked ? vi.advanceTimersByTimeAsync(ms) : new Promise((done) => setTimeout(done, ms));
const fakeTimers = () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(1_000_000);
  faked = true;
};

let hooks: OnlineHooks;
let stops: (() => void)[] = [];

beforeEach(() => {
  mockCommands({ settingsSet: () => null });
  setMonotonicClock(() => 0);
  const mock = installOnlineMock(new URLSearchParams());
  hooks = mock.hooks;
  setOnlineBackend(mock.backend);
});

afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  faked = false;
  vi.useRealTimers();
});

async function createdGame(color: "white" | "black" = "white"): Promise<void> {
  await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color });
  await settle();
  hooks.friendJoins();
  await settle();
}

/** Plays moves alternately, yours first when it is your turn, each answered at once. */
async function play(ucis: string[]): Promise<void> {
  for (const uci of ucis) {
    const s = session();
    const turn = stampedState(s).game.moves.length % 2 === 0 ? "white" : "black";
    if (turn === s.you) store().tryMove(uci.slice(0, 2) as never, uci.slice(2, 4) as never);
    else hooks.friendMove(uci);
    await settle();
  }
}

describe("the Games row (§12)", () => {
  it("is not kept before both have moved, nor for an aborted game", async () => {
    await createdGame();
    expect(onlineGameInput(session())).toBeNull();
    await play(["e2e4"]);
    expect(onlineGameInput(session())).toBeNull();
    store().abort();
    await settle();
    expect(onlineGameInput(session())).toBeNull();
  });

  it("names the friend's side by their name once their app sent one; You stays You", async () => {
    await createdGame("black");
    await play(["e2e4", "e7e5"]);
    const input = onlineGameInput(session(), "Asha") as GameInput;
    expect(input).toMatchObject({ white: "Asha", black: ONLINE_PLAYERS.you });
    expect(input.pgn).toContain('[White "Asha"]');
    expect(input.pgn).toContain('[Black "You"]');
  });

  it("is a two_player game, You against Friend, with the online setup, TimeControl and the clocks", async () => {
    await createdGame("black");
    await play(["e2e4", "e7e5"]);
    const input = onlineGameInput(session()) as GameInput;
    expect(input).toMatchObject({
      id: null,
      status: "in_progress",
      mode: "two_player",
      white: ONLINE_PLAYERS.friend,
      black: ONLINE_PLAYERS.you,
      startFen: null,
      result: "*",
      termination: null,
      plyCount: 2,
    });
    expect(JSON.parse(input.engineSetupJson ?? "")).toEqual({
      opponent: "online",
      timeControl: { minutes: 5, increment: 3 },
      color: "black",
      protocol: 2,
    });
    expect(input.pgn).toContain('[TimeControl "300+3"]');
    expect(input.pgn).toContain('[White "Friend"]');
    expect(input.pgn).toMatch(/\[%clk 0:05:03\]/); // White's first move: +3 s, nothing charged
    expect(gameFromPgn(input.pgn).moves.map((m) => m.san)).toEqual(["e4", "e5"]);
  });

  it("is finished with the result once the end is final", async () => {
    await createdGame();
    await play(["e2e4", "e7e5"]);
    store().resign();
    await settle();
    expect(onlineGameInput(session())).toMatchObject({
      status: "finished",
      result: "0-1",
      termination: "White resigned — Black wins",
    });
  });

  it("stays in progress while a flag waits for confirmation", async () => {
    fakeTimers();
    await createdGame();
    await play(["e2e4", "e7e5", "g1f3"]);
    // Black's time runs out, but what is known of their messages stops before the deadline.
    hooks.holdHorizon();
    vi.setSystemTime(Date.now() + 400_000);
    store().claimFlag();
    await settle();
    // Nothing in the log shows it yet; a draw offer stamped after the deadline does.
    expect(stampedState(session()).end).toBeNull();
    store().offerDraw();
    await settle();
    expect(stampedState(session()).end).toMatchObject({ kind: "over" });
    const input = onlineGameInput(session()) as GameInput;
    expect(input.status).toBe("in_progress");
    expect(input.result).toBe("*");
    expect(input.pgn).not.toContain("time forfeit");
  });

  it.each([
    ["a checkmate", "1-0", () => void store().tryMove("h5", "f7")],
    ["a resignation", "0-1", () => store().resign()],
  ])(
    "%s waiting for confirmation is unfinished in the row and in its PGN alike",
    async (_what, result, finish) => {
      await createdGame();
      await play(["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6"]);
      // What is known of the friend's messages stops before the end.
      hooks.holdHorizon();
      finish();
      await settle();
      expect(stampedState(session()).end).toMatchObject({ kind: "over" });
      const waiting = onlineGameInput(session()) as GameInput;
      expect(waiting).toMatchObject({ status: "in_progress", result: "*", termination: null });
      expect(waiting.pgn).toContain('[Result "*"]');
      expect(waiting.pgn).not.toContain("[Termination ");
      expect(waiting.pgn.trimEnd()).toMatch(/ \*$/);
      hooks.releaseHorizon();
      await settle();
      const over = onlineGameInput(session()) as GameInput;
      expect(over).toMatchObject({ status: "finished", result });
      expect(over.pgn).toContain(`[Result "${result}"]`);
      expect(over.pgn).toContain('[Termination "normal"]');
    },
  );

  it("is kept unfinished, marked abandoned, after a move that is not legal or when the room ended", async () => {
    await createdGame();
    await play(["e2e4", "e7e5"]);
    hooks.friendMove("e8e6"); // White's turn: the friend moved out of turn and wrongly
    await settle();
    let input = onlineGameInput(session()) as GameInput;
    expect(input).toMatchObject({ status: "in_progress", result: "*" });
    expect(input.termination).toBe("Your friend's app sent a move that is not legal");
    expect(input.pgn).toContain('[Termination "abandoned"]');

    hooks.end({ kind: "friendLeft" });
    await settle();
    input = onlineGameInput(session()) as GameInput;
    expect(input.termination).toBe("Your friend's app sent a move that is not legal");
  });

  it("says when the room ended mid-game", async () => {
    await createdGame();
    await play(["e2e4", "e7e5"]);
    hooks.end({ kind: "roomExpired" });
    await settle();
    expect(onlineGameInput(session())).toMatchObject({
      status: "in_progress",
      termination: "This game's 12 hours are over. It is saved in Games, unfinished.",
    });
  });

  it("keeps a game stopped by different boards unfinished (abandoned, no result), saying why", async () => {
    await createdGame();
    await play(["e2e4", "e7e5", "g1f3"]);
    hooks.friendWrongBoard();
    hooks.friendMove("b8c6");
    await settle();
    const input = onlineGameInput(session());
    expect(input).toMatchObject({
      status: "in_progress",
      result: "*",
      termination: "Stopped: the two apps' boards did not match",
      plyCount: 4,
    });
    expect(input?.pgn).toContain('[Termination "abandoned"]');
  });

  it("names its own illegal move when this app sent it", async () => {
    await createdGame();
    await play(["e2e4", "e7e5"]);
    await store().handle(
      {
        type: "log",
        game: 1,
        entries: [
          ...stampedState(session()).game.moves.map((m, i) => ({
            mine: i % 2 === 0,
            seq: Math.floor(i / 2) + 1,
            stamp: 10 + i,
            delivered: true,
            message: {
              type: "move" as const,
              ply: i,
              uci: i === 0 ? "e2e4" : "e7e5",
              thinkMs: 0,
              board: boardOfFen(m.fenAfter),
            },
          })),
          {
            mine: true,
            seq: 2,
            stamp: 20,
            delivered: true,
            message: { type: "move", ply: 2, uci: "a1a8", thinkMs: 0, board: "0000000000000000" },
          },
        ],
        settled: true,
        horizon: 21,
        friendBoard: null,
      },
      store().flow,
    );
    expect(onlineGameInput(session())?.termination).toBe("This app sent a move that is not legal");
  });
});

describe("saving", () => {
  it("saves from the second move, keeps the row and names it for a return after a restart", async () => {
    const saved: GameInput[] = [];
    const ids: string[] = [];
    const save = async (input: GameInput, onlineGameId: string) => {
      saved.push(input);
      ids.push(onlineGameId);
      return "row-1";
    };
    stops.push(startOnlineService({ save }));
    await createdGame();
    await play(["e2e4"]);
    expect(saved).toEqual([]);
    await play(["e7e5"]);
    await settle();
    expect(saved).toHaveLength(1);
    expect(ids).toEqual([session().onlineGameId]);
    await play(["g1f3"]);
    await settle();
    expect(saved.at(-1)).toMatchObject({ id: null, plyCount: 3 });
    expect(ids.at(-1)).toBe(ids[0]);
    // Nothing changed in the game: not saved again.
    hooks.latency(300);
    hooks.friendAway();
    await settle();
    expect(saved).toHaveLength(2);
  });

  it("saves each game with its board and the board's name (shown in Games); a rename saves it again under the new name", async () => {
    const saved: [string, string, number][] = [];
    stops.push(
      startOnlineService({
        save: async (input, _onlineGameId, board, name) => {
          saved.push([board, name, input.plyCount]);
          return "row";
        },
      }),
    );
    await createdGame();
    const board = useOnlineStore.getState().main as string;
    const first = useOnlineStore.getState().boards[board]?.name as string;
    expect(first).toMatch(/^[0-9A-Z]{4}$/);
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(saved).toEqual([[board, first, 2]]);
    await useOnlineStore.getState().rename(board, "Tuesday blitz");
    await settle();
    expect(saved).toEqual([
      [board, first, 2],
      [board, "Tuesday blitz", 2],
    ]);
    // The same name again: nothing new to save. Cleared: back to the code's first group, saved.
    await useOnlineStore.getState().rename(board, "Tuesday blitz");
    await settle();
    expect(saved).toHaveLength(2);
    await useOnlineStore.getState().rename(board, "");
    await settle();
    expect(saved.at(-1)).toEqual([board, first, 2]);
  });

  it("a friend's name that comes after the first save saves the game again under it; taken back, Friend again", async () => {
    const saved: GameInput[] = [];
    stops.push(
      startOnlineService({
        save: async (input) => {
          saved.push(input);
          return "row";
        },
      }),
    );
    await createdGame();
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(saved.at(-1)).toMatchObject({ white: "You", black: "Friend" });
    hooks.friendNamed("Asha");
    await settle();
    expect(saved).toHaveLength(2);
    expect(saved.at(-1)).toMatchObject({ white: "You", black: "Asha", plyCount: 2 });
    hooks.friendNamed(null);
    await settle();
    expect(saved.at(-1)).toMatchObject({ black: "Friend" });
  });

  it("saves one at a time; what changed meanwhile is saved right after", async () => {
    const saved: GameInput[] = [];
    let release: () => void = () => undefined;
    const save = (input: GameInput) =>
      new Promise<string>((done) => {
        saved.push(input);
        release = () => done("row-1");
      });
    stops.push(startOnlineService({ save }));
    await createdGame();
    await play(["e2e4", "e7e5", "g1f3"]);
    expect(saved).toHaveLength(1);
    release();
    await settle();
    expect(saved).toHaveLength(2);
    expect(saved[1]?.plyCount).toBe(3);
    release();
  });

  it("a game's end is saved even when a rematch starts while the save before it is still on its way (#26)", async () => {
    const saved: [string, string, number][] = [];
    let release: () => void = () => undefined;
    let hold = true;
    stops.push(
      startOnlineService({
        save: (input, onlineGameId) =>
          new Promise<string>((done) => {
            saved.push([onlineGameId, input.status, input.plyCount]);
            if (hold) release = () => done("row");
            else done("row");
          }),
      }),
    );
    await createdGame();
    const first = session().onlineGameId;
    // The save of the second move is held (a slow disk)…
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(saved).toEqual([[first, "in_progress", 2]]);
    // …while the game ends and a rematch starts on the board.
    hooks.friendResigns();
    await settle();
    hooks.friendOffersRematch();
    await settle();
    await store().answerRematch(true);
    await settle();
    expect(session().game).toBe(2);
    hold = false;
    release();
    await settle();
    // The first game's end is saved after all, under its own id.
    expect(saved).toEqual([
      [first, "in_progress", 2],
      [first, "finished", 2],
    ]);
  });

  it("keeps going when a save fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stops.push(startOnlineService({ save: () => Promise.reject(new Error("disk full")) }));
    await createdGame();
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(warn).toHaveBeenCalledWith("the online game could not be saved:", expect.any(Error));
  });

  it("tries a failed save again with the next change", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const saved: GameInput[] = [];
    let fail = true;
    stops.push(
      startOnlineService({
        save: async (input) => {
          if (fail) throw new Error("disk full");
          saved.push(input);
          return "row-1";
        },
      }),
    );
    await createdGame();
    await play(["e2e4", "e7e5"]);
    await settle();
    fail = false;
    await play(["g1f3"]);
    await settle();
    // The next change (the move sent) saves what failed, then the move itself.
    expect(saved.map((g) => g.plyCount)).toEqual([2, 3]);
  });

  describe("a game's end that could not be saved", () => {
    /** What Games holds, by online game id (only the saves that worked). */
    let rows: Map<string, GameInput>;
    let names: Map<string, string>;
    /** The game no save of which works. */
    let failing: string | null;
    const first = { status: "finished", result: "1-0", plyCount: 2 };

    // 1. e4 e5, then Black resigns while nothing can be written.
    beforeEach(async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      rows = new Map();
      names = new Map();
      failing = null;
      stops.push(
        startOnlineService({
          save: async (input, onlineGameId, _board, name) => {
            if (failing === onlineGameId) throw new Error("disk full");
            rows.set(onlineGameId, input);
            names.set(onlineGameId, name);
            return "row";
          },
        }),
      );
      await createdGame();
      await play(["e2e4", "e7e5"]);
      failing = session().onlineGameId;
      hooks.friendResigns();
      await settle();
      expect([...rows.values()]).toMatchObject([{ status: "in_progress", result: "*", plyCount: 2 }]);
    });

    const rematch = async () => {
      hooks.friendOffersRematch();
      await settle();
      store().answerRematch(true);
      await settle();
      expect(session().game).toBe(2);
    };

    it("is saved when its board is left", async () => {
      failing = null;
      await store().leave();
      await settle();
      expect(useOnlineStore.getState().order).toEqual([]);
      expect([...rows.values()]).toMatchObject([first]);
    });

    it("is saved with the first move of a rematch", async () => {
      await rematch();
      failing = null;
      await play(["e2e4"]);
      expect([...rows.values()]).toMatchObject([first]);
    });

    it("is saved under the board's new name, also when the board is then left", async () => {
      await rematch();
      await useOnlineStore.getState().rename(store().gameId as string, "Tuesday");
      await settle();
      failing = null;
      hooks.friendLeaves();
      await store().leave();
      await settle();
      expect([...names.values()]).toEqual(["Tuesday"]);
    });

    it("does not hold up the rematch's saves, and is saved with its next change", async () => {
      await rematch();
      await play(["d2d4", "d7d5"]);
      expect([...rows.values()]).toMatchObject([{ status: "in_progress" }, { plyCount: 2 }]);
      failing = null;
      await play(["c2c4"]);
      expect([...rows.values()]).toMatchObject([first, { status: "in_progress", plyCount: 3 }]);
    });
  });

  describe("a board left while its last save is on its way", () => {
    let rows: Map<string, GameInput>;
    let answers: { done: () => void; fail: () => void }[];
    /** Deletes a game as Games does. */
    const remove = vi.fn(({ id }: { id: string }) => rows.delete(id));
    const deleteIt = (onlineGameId: string) => deleteGame({ id: onlineGameId, onlineGameId });
    const answer = async (how: "done" | "fail") => {
      answers.shift()?.[how]();
      await settle();
    };

    // 1. e4 e5, Black resigns, and the board is left before the end is written.
    beforeEach(async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      remove.mockClear();
      mockCommands({ settingsSet: () => null, gamesDelete: remove });
      rows = new Map();
      answers = [];
      stops.push(
        startOnlineService({
          save: (input, onlineGameId) =>
            new Promise((resolve, reject) => {
              answers.push({
                done: () => {
                  rows.set(onlineGameId, input);
                  resolve(onlineGameId);
                },
                fail: () => reject(new Error("disk full")),
              });
            }),
        }),
      );
      await createdGame();
      await play(["e2e4", "e7e5"]);
      await answer("done");
      hooks.friendResigns();
      await settle();
    });
    const leave = async () => {
      await store().leave();
      await settle();
      expect(useOnlineStore.getState().order).toEqual([]);
    };
    const end = { status: "finished", result: "1-0" };

    it("is tried once more when that save fails", async () => {
      await leave();
      await answer("fail");
      await answer("done");
      expect([...rows.values()]).toMatchObject([end]);
      expect(useOnlineSaves.getState().unsaved).toBe(0);
    });

    it("stays unsaved, and Retry save writes it, when the disk is still full", async () => {
      await leave();
      // It is tried a few times, not for ever.
      for (let i = 0; i < 5; i++) await answer("fail");
      expect(answers).toEqual([]);
      expect(useOnlineSaves.getState().unsaved).toBe(1);
      useOnlineSaves.getState().retry();
      await answer("done");
      expect([...rows.values()]).toMatchObject([end]);
      expect(useOnlineSaves.getState().unsaved).toBe(0);
      useOnlineSaves.getState().retry();
      expect(answers).toEqual([]);
    });

    it("is no longer counted as unsaved once it is deleted", async () => {
      const id = session().onlineGameId;
      await leave();
      while (answers.length) await answer("fail");
      expect(useOnlineSaves.getState().unsaved).toBe(1);
      await deleteIt(id);
      expect(useOnlineSaves.getState().unsaved).toBe(0);
    });

    it("a rematch deleted in Games before its save began does not come back", async () => {
      hooks.friendOffersRematch();
      await settle();
      store().answerRematch(true);
      await settle();
      await play(["d2d4", "d7d5"]);
      const rematch = session().onlineGameId;
      hooks.friendLeaves();
      await settle();
      await leave();
      await deleteIt(rematch);
      while (answers.length) await answer("done");
      expect([...rows.values()]).toMatchObject([end]);
    });

    it.each(["done", "fail"] as const)(
      "deleted while its own save runs: once that has ended (%s), and it stays deleted",
      async (how) => {
        const id = session().onlineGameId;
        await leave();
        const deleted = deleteIt(id);
        await settle();
        expect(remove).not.toHaveBeenCalled();
        await answer(how);
        await deleted;
        expect(remove).toHaveBeenCalledOnce();
        useOnlineSaves.getState().retry();
        await settle();
        expect(answers).toEqual([]);
        expect(rows.size).toBe(0);
        expect(useOnlineSaves.getState()).toMatchObject({ unsaved: 0, saving: false });
      },
    );

    it("a deletion that fails says so, and the result that waited is saved", async () => {
      const id = session().onlineGameId;
      await leave();
      remove.mockImplementationOnce(() => {
        throw new Error("database is locked");
      });
      const deleted = expect(deleteIt(id)).rejects.toThrow("database is locked");
      await answer("fail");
      await deleted;
      await answer("done");
      expect([...rows.values()]).toMatchObject([end]);
      expect(useOnlineSaves.getState().unsaved).toBe(0);
      await deleteIt(id);
      expect(rows.size).toBe(0);
    });

    it("says while a save runs, also after its board is left", async () => {
      expect(useOnlineSaves.getState().saving).toBe(true);
      await leave();
      expect(useOnlineSaves.getState().saving).toBe(true);
      await answer("fail");
      expect(useOnlineSaves.getState().saving).toBe(true); // Tried once more.
      await answer("done");
      expect(useOnlineSaves.getState()).toMatchObject({ saving: false, unsaved: 0 });
    });
  });

  it("a game going on is not counted as unsaved: its next move saves it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stops.push(startOnlineService({ save: () => Promise.reject(new Error("disk full")) }));
    await createdGame();
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(useOnlineSaves.getState().unsaved).toBe(0);
    hooks.friendResigns();
    await settle();
    expect(useOnlineSaves.getState().unsaved).toBe(1);
  });

  it("saves each game under the id Rust gave it, never a row's id; a rematch under its own", async () => {
    const saved: [string, GameInput][] = [];
    stops.push(
      startOnlineService({
        save: async (input, onlineGameId) => {
          saved.push([onlineGameId, input]);
          return "row";
        },
      }),
    );
    await createdGame();
    const first = session().onlineGameId;
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    await play(["e2e4", "e7e5"]);
    hooks.friendResigns();
    await settle();
    hooks.friendOffersRematch();
    await settle();
    await store().answerRematch(true);
    await settle();
    expect(session().game).toBe(2);
    const second = session().onlineGameId;
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    await play(["d2d4", "d7d5"]);
    await settle();
    expect(saved.map(([id, g]) => [id, g.id, g.status, g.plyCount])).toEqual([
      [first, null, "in_progress", 2],
      [first, null, "finished", 2],
      [second, null, "in_progress", 2],
    ]);
  });

  it("saves a game returned to after a restart under the id Rust gives for it", async () => {
    const mock = installOnlineMock(new URLSearchParams("online=saved"));
    hooks = mock.hooks;
    setOnlineBackend(mock.backend);
    const saved: [string, GameInput][] = [];
    stops.push(
      startOnlineService({
        save: async (input, onlineGameId) => {
          saved.push([onlineGameId, input]);
          return "row";
        },
      }),
    );
    await settle(40);
    const kept = store().saved?.onlineGameId;
    expect(kept).toMatch(/^[0-9a-f]{32}$/);
    await store().returnToGame();
    await settle(40);
    await play(["g1f3"]);
    await settle();
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every(([id, g]) => id === kept && g.id === null)).toBe(true);
    expect(saved.at(-1)?.[1].plyCount).toBe(3);
  });

  it("a game opened again on a later day is saved as it was: under the friend's name and the day it was played", async () => {
    fakeTimers();
    vi.setSystemTime(new Date(2026, 4, 1, 23, 59, 30)); // 1 May, by this computer's clock
    let saved: GameInput[] = [];
    const save = async (input: GameInput) => {
      saved.push(input);
      return "row";
    };
    const close = startOnlineService({ save });
    await createdGame();
    hooks.friendNamed("Asha");
    await play(["e2e4", "e7e5"]);
    const evening = saved.at(-1) as GameInput;
    expect(evening).toMatchObject({ status: "in_progress", white: "You", black: "Asha", plyCount: 2 });
    expect(evening.pgn).toContain('[Date "2026.05.01"]');

    // The app is closed and opened again after midnight; Rust brings the game back from its file.
    close();
    useOnlineStore.setState(useOnlineStore.getInitialState(), true);
    vi.setSystemTime(new Date(2026, 4, 2, 0, 0, 30));
    saved = [];
    stops.push(startOnlineService({ save }));
    await settle();
    await store().returnToGame();
    await settle(40);
    // Not as "Friend" first, nor as a game of today: a changed PGN moves its row to the top of Games.
    expect(saved).toEqual([evening]);
    hooks.friendResigns();
    await settle();
    expect(saved.at(-1)).toMatchObject({ status: "finished", result: "1-0", black: "Asha" });
    expect(saved.at(-1)?.pgn).toContain('[Date "2026.05.01"]');
  });

  it("never saves chat: not in the Games row or its PGN, and a chat message alone saves nothing", async () => {
    fakeTimers();
    setMonotonicClock(() => Date.now());
    const saved: GameInput[] = [];
    stops.push(
      startOnlineService({
        save: async (input) => {
          saved.push(input);
          return "row-1";
        },
      }),
    );
    await createdGame();
    // Chat asks first: open it (both agreed) before anything is said.
    await store().pressChat("invite");
    hooks.friendAnswersChat(true);
    await settle();
    expect(store().sendChat("Secret plan: castle long")).toBe(true);
    await settle();
    hooks.friendChats("नमस्ते, <b>good luck</b> 👋");
    await play(["e2e4", "e7e5"]);
    await settle();
    expect(saved).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1_000);
    expect(store().sendChat("gg so far")).toBe(true);
    hooks.friendChats("thanks");
    await settle();
    expect(saved).toHaveLength(1);
    store().resign();
    await settle();
    expect(saved.at(-1)).toMatchObject({ status: "finished", plyCount: 2 });
    const everything = JSON.stringify(saved);
    for (const words of ["Secret plan", "castle long", "नमस्ते", "good luck", "gg so far", "thanks"]) {
      expect(everything).not.toContain(words);
    }
    const pgn = saved.at(-1)?.pgn ?? "";
    expect(gameFromPgn(pgn).moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(pgn).not.toMatch(/\{[^}]*(plan|good|thanks)/);
  });

  it("asks at start whether a game is saved to return to", async () => {
    const mock = installOnlineMock(new URLSearchParams("online=saved"));
    setOnlineBackend(mock.backend);
    stops.push(startOnlineService({ save: async () => "row" }));
    await settle();
    expect(store().saved).toMatchObject({ role: "creator", game: 1 });
  });
});

describe("closing the window", () => {
  it("listens for Rust holding the close during a game, and stops listening when stopped", async () => {
    const stop = startOnlineService({ save: async () => "row" });
    await createdGame();
    hooks.requestClose();
    expect(store().confirmClose).toBe(true);
    store().cancelClose();
    stop();
    hooks.requestClose();
    expect(store().confirmClose).toBe(false);
  });

  it("stops a listener that came after the service was stopped, and survives one that fails", async () => {
    let stopped = 0;
    let answer: (stop: () => void) => void = () => undefined;
    const mock = installOnlineMock(new URLSearchParams());
    setOnlineBackend({
      ...mock.backend,
      onCloseRequested: () =>
        new Promise((done) => {
          answer = done;
        }),
    });
    const stop = startOnlineService({ save: async () => "row" });
    stop();
    answer(() => {
      stopped += 1;
    });
    await settle();
    expect(stopped).toBe(1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setOnlineBackend({ ...mock.backend, onCloseRequested: () => Promise.reject(new Error("no events")) });
    stops.push(startOnlineService({ save: async () => "row" }));
    await settle();
    expect(warn).toHaveBeenCalledWith("could not listen for the window closing:", expect.any(Error));
  });
});

describe("flag claims (§6)", () => {
  it("claims the friend's flag when relay time passes the deadline, and again a second later if too early", async () => {
    fakeTimers();
    stops.push(startOnlineService({ save: async () => "row" }));
    await createdGame();
    store().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(10);
    const since = stampedState(session()).clock.since ?? 0;
    // Black's deadline: since + 300 s + 0.5 s.
    await vi.advanceTimersByTimeAsync(since + 300_499 - Date.now());
    expect(hooks.sent().filter((m) => m.type === "flagClaim")).toHaveLength(0);
    // The relay's clock is 1.5 s behind this computer, and the app's estimate does not know it yet:
    // the claims at the deadline and a second later are stamped too early; the third counts.
    hooks.skew(-1_500, false);
    const claims = () => hooks.sent().filter((m) => m.type === "flagClaim").length;
    await vi.advanceTimersByTimeAsync(1);
    expect(claims()).toBe(1);
    expect(stampedState(session()).end).toBeNull();
    await vi.advanceTimersByTimeAsync(999);
    expect(claims()).toBe(1); // one a second at most
    await vi.advanceTimersByTimeAsync(1);
    expect(claims()).toBe(2);
    expect(stampedState(session()).end).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(claims()).toBe(3);
    await vi.advanceTimersByTimeAsync(10);
    expect(stampedState(session()).end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(claims()).toBe(3);
  });

  it("claims the friend's next flag too after a claim that a move in time had crossed", async () => {
    fakeTimers();
    stops.push(startOnlineService({ save: async () => "row" }));
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    const claims = () => hooks.sent().filter((m) => m.type === "flagClaim").length;
    // Black's deadline: since + 300 s + 0.5 s. Its move is on its way: the horizon waits for it.
    const due = (stampedState(session()).clock.since ?? 0) + 300_500;
    hooks.holdHorizon();
    await settle(due + 10 - Date.now());
    expect(claims()).toBe(1);
    hooks.friendMove("e7e5", 299_000, due - 100);
    hooks.releaseHorizon();
    await settle();
    expect(stampedState(session()).end).toBeNull();
    store().tryMove("g1", "f3");
    await settle();
    expect(stampedState(session()).game.moves).toHaveLength(3);
    // Black's move took 300.4 s, less 0.5 s for the network: 0.1 s left, and 3 s more for the move.
    const next = (stampedState(session()).clock.since ?? 0) + 3_100 + 500;
    await settle(next - 1 - Date.now());
    expect(claims()).toBe(1);
    await settle(11);
    expect(claims()).toBe(2);
    expect(stampedState(session()).end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
  });

  it("does not go on claiming a flag that nobody answers", async () => {
    fakeTimers();
    stops.push(startOnlineService({ save: async () => "row" }));
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    // The friend is away and the relay is silent: the horizon stays where it is.
    hooks.holdHorizon();
    const due = (stampedState(session()).clock.since ?? 0) + 300_500;
    await settle(due + 60_000 - Date.now());
    const claims = hooks.sent().filter((m) => m.type === "flagClaim").length;
    expect(claims).toBeGreaterThan(0);
    expect(claims).toBeLessThan(3);
  });

  it("claims nothing while disconnected or on your own turn", async () => {
    fakeTimers();
    stops.push(startOnlineService({ save: async () => "row" }));
    await createdGame();
    store().tryMove("e2", "e4");
    await vi.advanceTimersByTimeAsync(10);
    hooks.friendMove("e7e5");
    await vi.advanceTimersByTimeAsync(10);
    // Your own turn: your friend's app claims your flag, not yours.
    await vi.advanceTimersByTimeAsync(400_000);
    expect(hooks.sent().filter((m) => m.type === "flagClaim")).toHaveLength(0);
    store().tryMove("g1", "f3");
    await vi.advanceTimersByTimeAsync(10);
    hooks.drop();
    await vi.advanceTimersByTimeAsync(400_000);
    expect(hooks.sent().filter((m) => m.type === "flagClaim")).toHaveLength(0);
  });
});

// The update window of a phone with the real saving behind it, not a stand-in for its state (#144).
describe("two online results that could not be saved, and an update of the app", () => {
  const finished = () => useOnlineSaves.getState();
  let rows: Map<string, GameInput>;
  let full: boolean;
  /** The save of this game waits for the test. */
  let slow: { id: string; end: (error?: Error) => void } | null;
  let installs: number;

  async function twoLostResults(): Promise<string[]> {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    rows = new Map();
    full = true;
    slow = null;
    installs = 0;
    mockIPC((command, args) => {
      if (command !== "android_update") return null;
      if ((args as { install: boolean }).install) return new Promise(() => void installs++);
      return "available";
    });
    stops.push(
      startOnlineService({
        save: async (input, id) => {
          if (input.status === "finished") {
            if (full) throw new Error("disk full");
            const wait = slow;
            if (id === wait?.id)
              await new Promise<void>((resolve, reject) => {
                wait.end = (error) => (error ? reject(error) : resolve());
              });
          }
          rows.set(id, input);
          return id;
        },
      }),
    );
    const ids: string[] = [];
    for (let n = 0; n < 2; n++) {
      useOnlineStore.getState().openDialog();
      await settle(40);
      await createdGame();
      await play(["e2e4", "e7e5"]);
      ids.push(session().onlineGameId);
      hooks.friendResigns();
      await settle();
    }
    expect(finished().unsaved).toBe(2);
    return ids;
  }
  const acts = (what: () => unknown) =>
    act(async () => {
      await what();
      await settle();
    });

  it("Retry save: Update is offered only once both are saved, also when the second fails again", async () => {
    const [first, second] = await twoLostResults();
    renderWithMantine(createElement(PhoneUpdate));
    await acts(updatePhone);
    const retry = await screen.findByRole("button", { name: "Retry save" });
    full = false;
    slow = { id: first ?? "", end: () => {} };
    await acts(() => fireEvent.click(retry));
    // The second is saved. The first is still being written, and its board changes: it is left.
    expect(rows.get(second ?? "")?.status).toBe("finished");
    const notYet = () => {
      expect(finished().unsaved).toBe(1);
      expect(screen.getByText(UNSAVED)).toBeVisible();
      expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    };
    notYet();
    await acts(() => {
      hooks.select(1);
      hooks.friendLeaves();
    });
    // The other board is left, which counts again.
    hooks.select(2);
    await acts(() => hooks.friendLeaves());
    await acts(() => useOnlineStore.getState().leave(hooks.ids()[1] ?? ""));
    notYet();
    // It fails, and so does the try that follows by itself.
    await acts(() => {
      const { end } = slow ?? {};
      slow = null;
      full = true;
      end?.(new Error("disk full"));
    });
    notYet();
    expect(finished().saving).toBe(false);
    full = false;
    await acts(() => fireEvent.click(screen.getByRole("button", { name: "Retry save" })));
    expect(finished()).toMatchObject({ unsaved: 0, saving: false });
    expect(rows.get(first ?? "")?.status).toBe("finished");
    expect(screen.getByText("Your game is saved.")).toBeVisible();
    expect(installs).toBe(0);
    await acts(() => fireEvent.click(screen.getByRole("button", { name: "Update" })));
    expect(installs).toBe(1);
  });
});

// An update must see every save that is still to come, not only the one being written.
describe("an update while an online game is being saved", () => {
  let rows: GameInput[];
  /** The saves that wait for the test, in order: each call lets one of them end. */
  let writing: (() => void)[];
  const saving = () => useOnlineSaves.getState().saving;

  /** The saving, where the saves that `waits` picks end only when the test says so. */
  async function savedGame(waits: (input: GameInput) => boolean, moves: string[]): Promise<void> {
    rows = [];
    writing = [];
    stops.push(
      startOnlineService({
        save: async (input) => {
          if (waits(input)) await new Promise<void>((end) => writing.push(end));
          rows.push(input);
          return "row";
        },
      }),
    );
    await createdGame();
    await play(moves);
    await settle();
  }
  /** What Android is asked, in order; for an install, what the database held at that moment. */
  function phone(check: () => Promise<unknown> = async () => {}) {
    const asked: string[] = [];
    mockIPC(async (command, args) => {
      if (command !== "android_update") return;
      if ((args as { install: boolean }).install) asked.push(`install after ${rows.at(-1)?.status}`);
      else {
        asked.push("check");
        await check();
      }
      return "available";
    });
    return asked;
  }

  it("a name the friend takes back while it is being saved is taken back in the saved game too", async () => {
    await savedGame((input) => input.black === "Asha", ["e2e4", "e7e5"]);
    expect(rows.at(-1)?.black).toBe("Friend");
    hooks.friendNamed("Asha");
    await settle();
    expect(saving()).toBe(true);
    hooks.friendNamed(null);
    await settle();
    writing[0]?.();
    await settle();
    expect(saving()).toBe(false);
    expect(rows.map(({ black }) => black).slice(-2)).toEqual(["Asha", "Friend"]);
  });

  it("a save that begins while the phone asks GitHub ends before anything is installed", async () => {
    await savedGame((input) => input.black === "Asha", ["e2e4", "e7e5"]);
    hooks.friendResigns();
    await settle();
    let answer = () => {};
    const asked = phone(
      () =>
        new Promise<void>((done) => {
          answer = done;
        }),
    );
    const update = updatePhone();
    await settle();
    hooks.friendNamed("Asha");
    await settle();
    expect(saving()).toBe(true);
    answer();
    await settle();
    expect(asked).toEqual(["check"]);
    writing[0]?.();
    await update;
    expect(rows.at(-1)?.black).toBe("Asha");
    expect(asked).toEqual(["check", "install after finished"]);
  });

  it("a name that could not be saved, and is taken back, leaves nothing unsaved", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let full = false;
    stops.push(
      startOnlineService({
        save: async () => {
          if (full) throw new Error("disk full");
          return "row";
        },
      }),
    );
    await createdGame();
    await play(["e2e4", "e7e5"]);
    hooks.friendResigns();
    await settle();
    full = true;
    hooks.friendNamed("Asha");
    await settle();
    expect(useOnlineSaves.getState().unsaved).toBe(1);
    hooks.friendNamed(null);
    await settle();
    // The database holds that already: nothing is written, and nothing keeps an update waiting.
    expect(useOnlineSaves.getState()).toMatchObject({ unsaved: 0, saving: false });
  });

  /** 1.e4 e5 2.Nf3 is being written when the friend resigns; the board is left. */
  async function resultBehindAWrite(): Promise<string> {
    await savedGame(({ plyCount }) => plyCount === 3, ["e2e4", "e7e5", "g1f3"]);
    const { onlineGameId } = session();
    hooks.friendResigns();
    await settle();
    await store().leave();
    await settle();
    expect(writing).toHaveLength(1);
    return onlineGameId;
  }

  it("two saves of one game, one after the other: no moment between them counts as saved", async () => {
    await resultBehindAWrite();
    const asked = phone();
    const update = updatePhone();
    await settle();
    writing[0]?.();
    await settle();
    expect(writing).toHaveLength(2);
    expect(asked).toEqual([]);
    writing[1]?.();
    await update;
    expect(asked).toEqual(["check", "install after finished"]);
  });

  it("a result that waits for its game's deletion is not saved yet: the deletion can fail", async () => {
    const onlineGameId = await resultBehindAWrite();
    let fail = () => {};
    mockCommands({
      gamesDelete: () =>
        new Promise<boolean>((_, reject) => {
          fail = () => reject(new Error("database is locked"));
        }),
    });
    const deletion = expect(deleteGame({ id: "row", onlineGameId })).rejects.toThrow("database is locked");
    writing[0]?.();
    await settle();
    expect(saving()).toBe(true);
    const asked = phone();
    const update = updatePhone();
    await settle();
    expect(asked).toEqual([]);
    fail();
    await deletion;
    await settle();
    writing[1]?.();
    await update;
    expect(asked).toEqual(["check", "install after finished"]);
  });
});
