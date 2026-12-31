/**
 * Opening a saved game takes a moment: it is read first. The rule (`askForBoard`): the game asked for
 * last goes on the board, unless anything was done there meanwhile. Nobody's move, clock or new game
 * is undone by an answer that comes late.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AndroidApp } from "@/android/AndroidApp";
import { goBack } from "@/android/back";
import { SavedGames } from "@/android/SavedGames";
import type { EngineConnection } from "@/engine/engineService";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { mainLineGame, newTree, playLine, ROOT } from "@/features/analysis/tree";
import { timeLeft } from "@/features/game/clock";
import { useGameStore } from "@/features/game/gameStore";
import { setOnlineBackend } from "@/features/online/backend";
import { startComputerOpponent } from "@/features/play/computerOpponent";
import type {
  GameRecord_Serialize as GameRecord,
  GameSummary_Serialize as GameSummary,
  MockCommandHandlers,
} from "@/lib/bindings";
import { mockCommands } from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { renderApp, renderWithMantine } from "@/test/render";
import { isolate } from "@/test/setup";
import { askForBoard, deleteGame, openSavedGame, readSavedGame, stopOpening } from "./deleteGame";
import { fromRecord, shownPages, startAutosave, useAutosaveStore } from "./savedGames";

const A = "01a272c0-5394-7035-9207-7dcb8bd8ad59";
const B = "01a272c0-5394-7035-9207-7dcb8bd8ad60";
const START = "01a272c0-5394-7035-9207-7dcb8bd8ad61";
const game = useGameStore.getState;
const later = () => new Promise((done) => setTimeout(done));

function record(id: string, pgn: string, setup: object): GameRecord & GameSummary {
  return {
    id,
    status: "in_progress",
    mode: "opponent" in setup ? "two_player" : "vs_engine",
    white: "White",
    black: "Black",
    engineSetupJson: JSON.stringify(setup),
    startFen: null,
    pgn,
    result: "*",
    termination: null,
    plyCount: 1,
    createdAt: 1,
    updatedAt: 1,
    online: false,
    onlineGameId: null,
    name: null,
  };
}
/** A game with 5 minutes each after 1.e4: Black's clock runs once it is on the board. */
const timed = record(A, "1. e4 {[%clk 0:05:00]} *", {
  opponent: "friend",
  timeControl: { minutes: 5, increment: 0 },
  turnBoard: false,
});
const untimed = record(B, "1. d4 *", { opponent: "friend", timeControl: null, turnBoard: false });
const unfinished = record(START, "1. c4 *", { engine: "Stockfish 19", level: 2, playerColor: "black" });

/** An answer of Rust that the test gives. */
function held<T>() {
  let answer = (_: T) => {};
  let asked = false;
  const wait = () =>
    new Promise<T>((done) => {
      asked = true;
      answer = done;
    });
  return { wait, asked: () => asked, answer: (value: T) => act(async () => answer(value)) };
}

function app(more: Partial<MockCommandHandlers>, at = "/games") {
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data",
      database: { ok: true, schemaVersion: 6, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [{ key: "updates.checkOnStart", valueJson: "false" }],
    settingsSet: () => null,
    enginesList: () => [],
    myPuzzlesDueCount: () => 0,
    gamesLatestUnfinished: () => null,
    gamesList: () => [timed],
    gamesGet: () => timed,
    gamesSave: ({ input }) => input.id ?? "new",
    ...more,
  });
  return renderApp(at);
}
const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));
const go = async (name: RegExp) => userEvent.click(await screen.findByRole("link", { name }));

describe("Continue", () => {
  it("on the game that is on the board already gives nobody time back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    app({});
    await press("Continue");
    await waitFor(() => expect(game().savedId).toBe(A));
    vi.setSystemTime(Date.now() + 295_000);
    await go(/^Games/);
    await press("Continue");
    await screen.findByRole("button", { name: "New game" });
    const { clock } = game();
    expect(clock && timeLeft(clock, "black", Date.now())).toBe(5_000);
    // One second too late: Black's flag has fallen, and the move does not count.
    vi.setSystemTime(Date.now() + 6_000);
    act(() => void game().tryMove("e7", "e5"));
    expect(game().game).toMatchObject({ flagged: "black", moves: { length: 1 } });
  });

  it("on that game asks the computer again after it could not move", async () => {
    mockAppCommands({});
    let dead = true;
    const connection = {
      info: { name: "Stockfish 19", author: "", options: [] },
      setOption: async () => {},
      configure: async () => {},
      newGame: async () => {},
      stop: async () => {},
      bestMove: async () => {
        if (dead) throw new Error("Stockfish 19 stopped unexpectedly");
        return "e7e5";
      },
    } as unknown as EngineConnection;
    const stop = startComputerOpponent({
      getConnection: () => connection,
      subscribeEngine: () => () => {},
      sleep: async () => {},
      sizes: async () => ({ threads: 1, hashMb: 16 }),
    });
    act(() => {
      game().startGame({ color: "white", level: 2, maia: null });
      game().tryMove("e2", "e4");
      game().setSavedId(A);
    });
    await waitFor(() => expect(game().engineError).toContain("stopped unexpectedly"));
    dead = false; // Restart on the Engines page
    await act(() => openSavedGame(A));
    await waitFor(() => expect(game().game.moves).toHaveLength(2));
    stop();
  });

  it("read after Games was left for another game puts nothing on the board", async () => {
    const read = held<GameRecord>();
    app({ gamesGet: read.wait });
    await press("Continue");
    await waitFor(() => expect(read.asked()).toBe(true));
    await go(/^Learn/);
    await read.answer(timed);
    expect(game()).toMatchObject({ savedId: null, clock: null });
    // The page chosen stays too.
    expect(screen.queryByRole("button", { name: "New game" })).toBeNull();
  });

  it("the game the app starts with never replaces one opened before it was read", async () => {
    const last = held<GameRecord>();
    app({ gamesLatestUnfinished: last.wait });
    await waitFor(() => expect(last.asked()).toBe(true));
    await press("Continue");
    await waitFor(() => expect(game().savedId).toBe(A));
    await last.answer(unfinished);
    expect(game()).toMatchObject({ savedId: A, mode: "vs_friend" });
  });

  it("nor what was begun on the board; with nothing done, it comes", async () => {
    for (const played of [true, false]) {
      isolate();
      const last = held<GameRecord>();
      app({ gamesLatestUnfinished: last.wait }, "/");
      await waitFor(() => expect(last.asked()).toBe(true));
      if (played) act(() => void game().tryMove("e2", "e4"));
      await last.answer(unfinished);
      expect(game().savedId).toBe(played ? null : START);
      expect(game().game.moves.map((m) => m.san)).toEqual([played ? "e4" : "c4"]);
    }
  });
});

describe("a clock that runs out while another page is open", () => {
  /** A game with a clock on the board and Games open; `minutes` each, after 1.e4. */
  async function leftRunning(minutes: number) {
    const saved: string[] = [];
    app({
      gamesList: () => [untimed],
      gamesGet: () => untimed,
      gamesSave: ({ input }) => {
        if (input.id !== B) saved.push(input.result);
        return input.id ?? "new";
      },
    });
    await screen.findByRole("button", { name: "Continue" });
    act(() => {
      game().startFriendGame({ timeControl: { minutes, increment: 0 }, turnBoard: false });
      game().tryMove("e2", "e4");
    });
    await waitFor(() => expect(saved).toEqual(["*"]));
    return saved;
  }

  it("ends the game at once, and its result is saved", async () => {
    const saved = await leftRunning(0.01);
    await waitFor(() => expect(saved.at(-1)).toBe("1-0"));
    expect(game().game.flagged).toBe("black");
  });

  it.each([
    ["the app comes back from sleep", () => fireEvent(document, new Event("visibilitychange"))],
    ["another game is opened", () => press("Continue")],
  ])("the timer slept with the computer: it ends when %s", async (_, then) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const saved = await leftRunning(5);
    vi.setSystemTime(Date.now() + 301_000);
    await then();
    await waitFor(() => expect(saved.at(-1)).toBe("1-0"));
  });
});

describe("Games, open while a game is saved", () => {
  /** Rust's list, whose rows a save changes. */
  function listed(rows: GameSummary[], more: Partial<MockCommandHandlers> = {}) {
    const save = (id: string, input: { status: string; result: string }) => {
      const at = rows.findIndex((r) => r.id === id);
      const [row = untimed] = at < 0 ? [] : rows.splice(at, 1);
      rows.unshift({ ...row, ...input, id } as GameSummary);
      return id;
    };
    app({
      gamesList: ({ limit, offset }) => rows.slice(offset, offset + limit),
      gamesSave: ({ input }) => save(input.id ?? "new", input),
      ...more,
    });
    return save;
  }

  it("shows the result of the game whose clock runs out, and does not offer to continue it", async () => {
    listed([timed]);
    await screen.findByText("In progress");
    act(() => {
      game().startFriendGame({ timeControl: { minutes: 0.01, increment: 0 }, turnBoard: false });
      game().setSavedId(A);
      game().tryMove("e2", "e4");
    });
    expect(await screen.findByRole("cell", { name: "1-0" })).toBeInTheDocument();
    expect(screen.queryByText("In progress")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
  });

  it("shows the result of an online game whose friend resigns", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const save = listed([], { gamesSaveOnline: ({ input }) => save(B, input) });
    await screen.findByText(/^No games yet/);
    await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    act(() => hooks.friendJoins());
    await waitFor(() => expect(oneBoard().session).not.toBeNull());
    act(() => void oneBoard().tryMove("e2", "e4"));
    act(() => hooks.friendMove("e7e5"));
    expect(await screen.findByText("In progress")).toBeInTheDocument();
    act(() => hooks.friendResigns());
    expect(await screen.findByRole("cell", { name: "1-0" })).toBeInTheDocument();
    expect(screen.queryByText("In progress")).toBeNull();
  });

  it("puts a game saved again at the top of a long list, and keeps what was shown and said", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      ...untimed,
      id: `game-${i}`,
      white: `Player ${i}`,
    }));
    const rows = [...many];
    const save = listed(rows, {
      gamesGet: () => {
        throw new Error("the disk is gone");
      },
    });
    await press("Show older games");
    await waitFor(() => expect(screen.getAllByRole("row")).toHaveLength(101));
    await userEvent.click(screen.getAllByRole("button", { name: "Continue" })[0] as HTMLElement);
    await screen.findByText(/^That game could not be opened/);
    act(() => useAutosaveStore.setState({ saving: true }));
    save("game-110", { status: "in_progress", result: "*" });
    act(() => useAutosaveStore.setState({ saving: false }));
    const whites = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.querySelectorAll("td")[1]?.textContent);
    await waitFor(() => expect(whites()).toEqual(rows.slice(0, 100).map((r) => r.white)));
    expect(whites()[0]).toBe("Player 110");
    expect(screen.getByText(/^That game could not be opened/)).toBeInTheDocument();
    // The oldest ones can still be asked for.
    await press("Show older games");
    await waitFor(() => expect(whites()).toEqual(rows.map((r) => r.white)));
  });

  it("lists no game twice when older ones are asked for while a save's new list is being read", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({
      ...untimed,
      id: `game-${i}`,
      white: `Player ${i}`,
    }));
    let answer = Promise.resolve();
    const save = listed(rows, {
      gamesList: async ({ limit, offset }) => {
        const page = rows.slice(offset, offset + limit);
        await answer;
        return page;
      },
    });
    const older = await screen.findByRole("button", { name: "Show older games" });
    let read = () => {};
    answer = new Promise((done) => {
      read = done;
    });
    act(() => useAutosaveStore.setState({ saving: true }));
    save("new", { status: "in_progress", result: "*" });
    act(() => useAutosaveStore.setState({ saving: false }));
    await userEvent.click(older);
    await act(async () => read());
    const whites = () => screen.getAllByRole("row").map((r) => r.querySelectorAll("td")[1]?.textContent);
    await waitFor(() => expect(whites().slice(1)).toEqual(rows.slice(0, 50).map((r) => r.white)));
    // Once it has been read, the older ones come as always.
    await userEvent.click(older);
    await waitFor(() => expect(whites().slice(1)).toEqual(rows.slice(0, 100).map((r) => r.white)));
  });

  it("asks for no more games than Rust gives at once: the list never seems to end there", () => {
    // `list` in db/games.rs: at most 500.
    expect([0, 50, 51, 500, 550].map((shown) => shownPages(50, shown))).toEqual([50, 50, 100, 500, 500]);
  });

  it("says that its games, or one of them, could not be read until they can be or it is closed", async () => {
    let gone = true;
    const read = <T,>(value: T) => {
      if (gone) throw new Error("the disk is gone");
      return value;
    };
    app({ gamesList: () => read([timed]), gamesGet: () => read(timed) });
    const saved = () => {
      act(() => useAutosaveStore.setState({ saving: true }));
      act(() => useAutosaveStore.setState({ saving: false }));
    };
    const close = async () => userEvent.click(within(screen.getByRole("alert")).getByRole("button"));
    const list = /^Your games could not be loaded/;
    const one = /^That game could not be opened/;
    expect(await screen.findByText(list)).toBeInTheDocument();
    expect(screen.queryByText(/^No games yet/)).toBeNull(); // Nobody knows that now.
    gone = false;
    saved();
    await screen.findByRole("button", { name: "Continue" });
    expect(screen.queryByText(list)).toBeNull();
    gone = true;
    saved();
    await screen.findByText(list);
    await press("Continue");
    expect(await screen.findByText(one)).toBeInTheDocument();
    await close();
    expect(screen.queryByText(one)).toBeNull();
    expect(screen.getByText(list)).toBeInTheDocument();
    await close();
    expect(screen.queryByText(list)).toBeNull();
  });
});

describe("a list that is changed while a game is read", () => {
  const change = {
    "another search": () => fireEvent.change(screen.getByRole("searchbox"), { target: { value: "x" } }),
    "another filter": () => fireEvent.click(screen.getByRole("button", { name: "Online" })),
  };
  it.each([
    ["another search", "continue"],
    ["another filter", "continue"],
    ["another search", "analyse"],
    ["another filter", "analyse"],
  ] as const)(
    "phone, %s: the game to %s does not open, and the list says what it does",
    async (how, what) => {
      const [read, search] = [held<GameRecord>(), held<GameSummary[]>()];
      const analyse = what === "analyse";
      const row = { ...timed, source: analyse ? "chesscom" : null } as typeof timed;
      let first = true;
      mockCommands({
        gamesList: () => {
          if (!first) return search.wait();
          first = false;
          return [row];
        },
        gamesGet: read.wait,
      });
      const onOpen = vi.fn();
      renderWithMantine(
        <SavedGames onOpen={onOpen} onSettings={() => {}} start={analyse ? "chesscom" : "friend"} />,
      );
      await userEvent.click(await screen.findByRole("button", { name: /White vs Black/ }));
      await waitFor(() => expect(read.asked()).toBe(true));
      change[how]();
      await waitFor(() => expect(search.asked()).toBe(true));
      await read.answer(row);
      await act(later);
      expect(onOpen).not.toHaveBeenCalled();
      expect(game()).toMatchObject({ savedId: null, clock: null });
      // The new list is still being read: nobody knows yet that it is empty.
      const none = /^(No matching games\.|Your online games will appear here\.)$/;
      const spins = () => document.querySelector(".mantine-Loader-root");
      expect(screen.queryByText(none)).toBeNull();
      expect(spins()).not.toBeNull();
      await search.answer([]);
      expect(await screen.findByText(none)).toBeInTheDocument();
      expect(spins()).toBeNull();
    },
  );

  it("phone: the new list can be used before the game asked for in the old one is read", async () => {
    const read = held<GameRecord>();
    mockCommands({ gamesList: () => [timed], gamesGet: read.wait });
    renderWithMantine(<SavedGames onOpen={() => {}} onSettings={() => {}} start="friend" />);
    await userEvent.click(await screen.findByRole("button", { name: /White vs Black/ }));
    await waitFor(() => expect(read.asked()).toBe(true));
    change["another filter"]();
    await waitFor(() => expect(screen.getByRole("button", { name: /White vs Black/ })).toBeEnabled());
  });

  it("computer, another search: the game does not open", async () => {
    const read = held<GameRecord>();
    const { router } = app({ gamesGet: read.wait });
    await press("Continue");
    await waitFor(() => expect(read.asked()).toBe(true));
    fireEvent.change(screen.getByRole("textbox", { name: "Search your games" }), { target: { value: "x" } });
    await read.answer(timed);
    await act(later);
    expect(router.state.location.pathname).toBe("/games");
    expect(game()).toMatchObject({ savedId: null, clock: null });
  });

  it("computer, another game to analyse: the first does not open under the question", async () => {
    useAnalysisBoard.getState().load(playLine(newTree(), ROOT, ["c2c4"]).tree);
    const read = held<GameRecord>();
    const { router } = app({ gamesList: () => [timed, untimed], gamesGet: read.wait });
    await userEvent.click((await screen.findAllByRole("button", { name: "Continue" }))[0] as HTMLElement);
    await waitFor(() => expect(read.asked()).toBe(true));
    await userEvent.click(screen.getAllByRole("button", { name: /^Analyse the game/ })[1] as HTMLElement);
    await screen.findByRole("dialog", { name: "Replace your analysis?" });
    await read.answer(timed);
    await act(later);
    expect(router.state.location.pathname).toBe("/games");
    expect(game()).toMatchObject({ savedId: null, clock: null });
    expect(screen.getByRole("dialog", { name: "Replace your analysis?" })).toBeInTheDocument();
  });
});

describe("the phone's Games", () => {
  it("asks before a game takes the place of your own moves in Analysis, over the window it is pressed in", async () => {
    mockCommands({
      settingsGetAll: () => [],
      enginesList: () => [],
      gamesList: () => [timed],
      gamesGet: () => timed,
    });
    renderWithMantine(<AndroidApp />);
    await press("Games");
    useAnalysisBoard.getState().load(playLine(newTree(), ROOT, ["c2c4"]).tree);
    const analysed = () => mainLineGame(useAnalysisBoard.getState().tree).moves.map((m) => m.san);
    const onTab = (name: string) =>
      expect(screen.getByRole("button", { name })).toHaveAttribute("aria-current", "page");
    await press("Saved game actions");
    await press("Analyse");
    const question = await screen.findByRole("dialog", { name: "Replace your analysis?" });
    await waitFor(() => expect(question).toHaveStyle({ opacity: 1 }));
    // The last window in the page is the one on top, and the one Android's Back closes (back.ts).
    expect(screen.getAllByRole("dialog").at(-1)).toBe(question);
    goBack();
    await waitFor(() => expect(question).not.toBeInTheDocument());
    onTab("Games");
    expect(analysed()).toEqual(["c4"]);
    const actions = screen.getByRole("dialog", { name: "Game actions" });
    // The list can be used again after a no.
    expect(screen.getByRole("button", { name: "Saved game actions" })).toBeEnabled();
    await userEvent.click(within(actions).getByRole("button", { name: "Analyse" }));
    await press("Replace");
    onTab("Analysis");
    expect(analysed()).toEqual(["e4"]);
    // Not changed since: the next one opens at once.
    await press("Games");
    await press("Saved game actions");
    await press("Analyse");
    await waitFor(() => onTab("Analysis"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["a game to continue", false],
    ["a game to analyse", true],
  ])("left while it reads %s: the board and the page stay", async (_, analyse) => {
    const read = held<GameRecord>();
    const row = { ...timed, online: analyse, onlineGameId: analyse ? "f".repeat(32) : null };
    mockCommands({ gamesList: () => [row], gamesGet: read.wait });
    const opened: unknown[] = [];
    const { unmount } = renderWithMantine(
      <SavedGames
        onOpen={(a) => opened.push(a)}
        onSettings={() => {}}
        start={analyse ? "online" : "friend"}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: /White vs Black/ }));
    await waitFor(() => expect(read.asked()).toBe(true));
    unmount();
    await read.answer(timed);
    await act(later);
    expect(opened).toEqual([]);
    expect(game()).toMatchObject({ savedId: null, clock: null });
  });

  /** Continue on one game and Analyse on another, `first` first, before either is read. */
  async function twoChosen(first: "Continue" | "Analyse") {
    const online = { ...untimed, white: "Asha", online: true, onlineGameId: "f".repeat(32) };
    const [friends, asha] = [held<GameRecord | null>(), held<GameRecord | null>()];
    mockCommands({
      gamesList: ({ opponent }) => [opponent === "online" ? online : timed],
      gamesGet: async ({ id }) => {
        const row = await (id === A ? friends : asha).wait();
        if (!row) throw new Error("the disk is gone");
        return row;
      },
    });
    const opened: unknown[] = [];
    renderWithMantine(
      <SavedGames
        onOpen={(analysis) => opened.push(analysis ? "Analysis" : "Play")}
        onSettings={() => {}}
        start={first === "Continue" ? "friend" : "online"}
      />,
    );
    const choose = {
      Continue: async () => {
        await press("Local Friend");
        await userEvent.click(await screen.findByRole("button", { name: /White vs Black/ }));
        await waitFor(() => expect(friends.asked()).toBe(true));
        return (ok: boolean) => friends.answer(ok ? timed : null);
      },
      Analyse: async () => {
        await press("Online");
        await userEvent.click(await screen.findByRole("button", { name: /Asha vs Black/ }));
        await waitFor(() => expect(asha.asked()).toBe(true));
        return (ok: boolean) => asha.answer(ok ? online : null);
      },
    };
    const early = await choose[first]();
    const last = await choose[first === "Continue" ? "Analyse" : "Continue"]();
    return { opened, early, last };
  }
  const FIRST = ["Continue", "Analyse"] as const;

  it.each(FIRST)(
    "%s, then the other on another game before the first is read: only that one opens",
    async (first) => {
      const { opened, early, last } = await twoChosen(first);
      await early(true);
      await act(later);
      expect(opened).toEqual([]);
      expect(game().savedId).toBeNull();
      await last(true);
      await waitFor(() => expect(opened).toEqual([first === "Continue" ? "Analysis" : "Play"]));
      expect(game().savedId).toBe(first === "Continue" ? null : A);
    },
  );

  it.each(FIRST)("%s, then the other, and neither can be read: only that one is said", async (first) => {
    const { opened, early, last } = await twoChosen(first);
    const said = () => screen.queryByText(/^Could not complete that action/);
    await early(false);
    await act(later);
    expect(said()).toBeNull();
    await last(false);
    await waitFor(() => expect(said()).toBeInTheDocument());
    expect(opened).toEqual([]);
  });

  it("a game to analyse gives way to a new game on the board, and the list goes on", async () => {
    const read = held<GameRecord>();
    const row = { ...timed, online: true, onlineGameId: "f".repeat(32) };
    mockCommands({ gamesList: () => [row], gamesGet: read.wait });
    const onOpen = vi.fn();
    renderWithMantine(<SavedGames onOpen={onOpen} onSettings={() => {}} start="online" />);
    const button = await screen.findByRole("button", { name: /White vs Black/ });
    await userEvent.click(button);
    await waitFor(() => expect(read.asked()).toBe(true));
    expect(button).toBeDisabled();
    act(() => game().newBoard());
    await read.answer(row);
    await waitFor(() => expect(button).toBeEnabled());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("a game asked for while it is being deleted is not analysed", async () => {
    const [read, deletion] = [held<GameRecord>(), held<boolean>()];
    mockCommands({ gamesGet: read.wait, gamesDelete: deletion.wait });
    const deleted = deleteGame({ id: A });
    await waitFor(() => expect(deletion.asked()).toBe(true));
    const reading = readSavedGame(A);
    await deletion.answer(true);
    await deleted;
    await read.answer(timed);
    expect(await reading).toBeNull();
  });
});

describe("in every order", () => {
  /**
   * What can happen, each at most once. "read …": the answer for the game asked for with "open …",
   * or for the one the app starts with, which is asked for first of all.
   */
  const EVENTS = [
    "open A",
    "read A",
    "open B",
    "read B",
    "read start",
    "move",
    "new game",
    "leave the list",
    "delete A",
    "delete start",
  ] as const;
  type Event = (typeof EVENTS)[number];
  const MOST = 5;

  function orders(): Event[][] {
    const all: Event[][] = [];
    const add = (order: Event[]) => {
      if (order.length) all.push(order);
      if (order.length === MOST) return;
      for (const event of EVENTS) {
        const asked = event === "read A" ? "open A" : event === "read B" ? "open B" : null;
        if (!order.includes(event) && (!asked || order.includes(asked))) add([...order, event]);
      }
    };
    add([]);
    return all;
  }

  const FIRST: Record<string, string> = { [A]: "e4", [B]: "d4", [START]: "c4" };
  /**
   * The rule, read off the order itself: an answer counts when nothing came between it and its
   * question but other answers, or the deletion of another game.
   */
  function expected(order: Event[]) {
    const db = new Map(Object.entries(FIRST).map(([id, san]) => [id, [san]]));
    let board = { id: null as string | null, moves: [] as string[] };
    order.forEach((event, at) => {
      const read = { "read A": A, "read B": B, "read start": START }[event as string];
      if (read) {
        const from = order.indexOf(read === A ? "open A" : "open B");
        const since = order.slice(read === START ? 0 : from + 1, at);
        const drops = (e: Event) =>
          e === "move" ||
          e === "new game" ||
          e.startsWith("open") ||
          (e === "leave the list" && read !== START) ||
          (e === "delete A" && read === A) ||
          (e === "delete start" && read === START);
        const moves = db.get(read);
        // Deleted before it was asked for: there is nothing to read.
        if (!since.some(drops) && moves) board = { id: read, moves };
      } else if (event === "move") {
        board = { ...board, moves: [...board.moves, board.moves.length ? "a6" : "a3"] };
        if (board.id) db.set(board.id, board.moves);
      } else if (event === "new game") board = { id: null, moves: [] };
      else if (event === "delete A" || event === "delete start") {
        const id = event === "delete A" ? A : START;
        db.delete(id);
        if (board.id === id) board = { id: null, moves: [] };
      }
    });
    return { board, db: Object.fromEntries(db) };
  }

  async function play(order: Event[]) {
    const db = new Map([timed, untimed, unfinished].map((r) => [r.id, r]));
    const answers: Record<string, () => void> = {};
    mockCommands({
      gamesGet: ({ id }) =>
        new Promise((done, fail) => {
          // Read when it is asked for, so as old as it can be when the answer comes.
          const row = db.get(id);
          answers[id] = () => (row ? done(row) : fail(new Error("no such game")));
        }),
      gamesSave: ({ input }) => {
        // As games.rs: a save writes its row again when it is gone.
        const id = input.id as string;
        db.set(id, { ...(db.get(id) ?? timed), pgn: input.pgn });
        return id;
      },
      gamesDelete: ({ id }) => db.delete(id),
    });
    const stop = startAutosave({ engineName: () => "Stockfish 19" });
    const start = askForBoard(null);
    const run: Record<Event, () => unknown> = {
      "open A": () => void openSavedGame(A).catch(() => {}),
      "open B": () => void openSavedGame(B).catch(() => {}),
      "read A": () => answers[A]?.(),
      "read B": () => answers[B]?.(),
      "read start": () => start.put(fromRecord(unfinished)),
      move: () => (game().game.moves.length ? game().tryMove("a7", "a6") : game().tryMove("a2", "a3")),
      "new game": () => game().newBoard(),
      "leave the list": stopOpening,
      "delete A": () => void deleteGame({ id: A }),
      "delete start": () => void deleteGame({ id: START }),
    };
    for (const event of order) {
      run[event]();
      await new Promise((done) => setImmediate(done));
    }
    stop();
    const moves = (pgn: string) => pgn.match(/\b[a-h][1-8]\b/g) ?? [];
    return {
      board: { id: game().savedId, moves: game().game.moves.map((m) => m.san) },
      db: Object.fromEntries(
        [...db].map(([id, r]) => [id, moves(r.pgn.replace(/\[[^\]]*\]|\{[^}]*\}/g, ""))]),
      ),
    };
  }

  // One test for each first event: thousands of orders take a slow computer too long for a single test.
  const all = orders();
  const firsts = [...new Set(all.map(([first]) => first))];

  it("tries thousands of orders", () => {
    expect(all.length).toBeGreaterThan(5_000);
  });

  it.each(firsts)(
    "%s first: the board and Games are what the person did last, whatever comes late",
    async (first) => {
      const wrong: object[] = [];
      for (const order of all.filter((o) => o[0] === first)) {
        isolate();
        const [got, want] = [await play(order), expected(order)];
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ order: order.join(", "), got, want });
      }
      expect(wrong.slice(0, 5)).toEqual([]);
    },
  );
});
