import { mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAppStore } from "@/app/appStore";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { AnalysisBoardPage } from "@/features/analysis/AnalysisPage";
import { useAnalysisStore } from "@/features/analysis/analysis";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { positionKey } from "@/features/analysis/moveQuality";
import { newTree, playLine, ROOT } from "@/features/analysis/tree";
import { useGameStore } from "@/features/game/gameStore";
import { toGameInput, useAutosaveStore } from "@/features/games/savedGames";
import { useBasicsStore } from "@/features/learn/basics/basicsStore";
import { nativeOnline, setOnlineBackend } from "@/features/online/backend";
import { useClassroom } from "@/features/sessions/classroom";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type GameInput, type GameSummary_Serialize as GameSummary, mockCommands } from "@/lib/bindings";
import { SUPPORT_URL, setLinkOpener } from "@/lib/links";
import { LICHESS_00008, TWO_MATES } from "@/test/e2e/puzzleFixtures";
import { renderWithMantine } from "@/test/render";
import { AndroidApp } from "./AndroidApp";
import { PhoneSettings, reminderOnLaunch } from "./PhoneSettings";
import { PhoneUpdate } from "./PhoneUpdate";

it("starts on an unsaved practice board and keeps it while switching tabs", async () => {
  const save = vi.fn(() => "game-id");
  const stockfish = {
    id: 1,
    name: "Stockfish 19",
    isBundled: true,
    path: "bundled:stockfish",
    optionsJson: "{}",
  };
  const { calls } = mockCommands({
    enginesList: () => [stockfish],
    settingsGetAll: () => [],
    gamesList: () => [],
    gamesSave: save,
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  for (const name of ["Friend", "Computer"]) {
    expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
  }
  act(() => {
    const { tryMove } = useGameStore.getState();
    tryMove("d2", "d4");
    tryMove("e7", "e5");
    tryMove("d4", "e5");
  });
  expect(screen.queryByRole("button", { name: "Game options" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Learn" }));
  fireEvent.click(screen.getByRole("button", { name: "Basics" }));
  expect(screen.getByRole("button", { name: "The board" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(screen.getByText("Black to move")).toBeInTheDocument();
  expect(useAppStore.getState().engines).toEqual([stockfish]);
  expect(calls.map((c) => c.command)).toEqual(["enginesList", "settingsGetAll"]);
});

it("Games opens on Computer; one filter is always on and the search is kept", async () => {
  const list = vi.fn(() => []);
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesList: list });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  fireEvent.click(screen.getByRole("button", { name: "Games" }));
  expect(screen.getByRole("button", { name: "Computer" })).toHaveAttribute("aria-pressed", "true");
  await waitFor(() =>
    expect(list).toHaveBeenLastCalledWith({ limit: 30, offset: 0, search: null, opponent: "computer" }),
  );
  expect(await screen.findByText("Your games against the computer will appear here.")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "test" } });
  for (const [name, opponent] of [
    ["Local Friend", "friend"],
    ["Online", "online"],
    // A second tap keeps the filter on: there is no "no filter".
    ["Online", "online"],
    ["Computer", "computer"],
  ] as const) {
    const filter = screen.getByRole("button", { name });
    fireEvent.click(filter);
    expect(filter).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getAllByRole("button", { pressed: true }).filter((b) => b.closest("fieldset")),
    ).toHaveLength(1);
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ limit: 30, offset: 0, search: "test", opponent }),
    );
  }
  expect(await screen.findByText("No matching games.")).toBeVisible();
});

it("opens an unfinished game from Games and keeps its saved ID", async () => {
  useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false });
  useGameStore.getState().tryMove("d2", "d4");
  const input = toGameInput(useGameStore.getState(), "");
  const record = {
    ...input,
    online: false,
    termination: input.termination ?? null,
    engineSetupJson: input.engineSetupJson ?? null,
    startFen: input.startFen ?? null,
    id: "saved",
    createdAt: 123,
    updatedAt: 456,
    onlineGameId: null,
    name: null,
  };
  useGameStore.getState().newBoard();
  const save = vi.fn(() => "saved");
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [record],
    gamesGet: () => record,
    gamesSave: save,
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  fireEvent.click(screen.getByRole("button", { name: "Games" }));
  fireEvent.click(await screen.findByRole("button", { name: /White vs Black/ }));
  await screen.findByText("Black to move");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useGameStore.getState().savedId).toBe("saved");
  expect(save).not.toHaveBeenCalled();
  act(() => {
    useGameStore.getState().tryMove("d7", "d5");
  });
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ id: "saved", plyCount: 2 }) }),
    ),
  );
});

it.each([null, { minutes: 10, increment: 0 }])(
  "only offers Friend actions in a live game and resets on Home (%j)",
  async (timeControl) => {
    const save = vi.fn(() => "match");
    mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesList: () => [], gamesSave: save });
    renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    const store = useGameStore.getState();
    act(() => store.startFriendGame({ timeControl, turnBoard: false }));
    const menu = () => screen.queryByRole("button", { name: "Game options" });
    expect(menu()).toBeNull();
    act(() => store.tryMove("e2", "e4"));
    await waitFor(() => expect(useGameStore.getState().savedId).toBe("match"));
    expect(menu()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(menu()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await waitFor(() => expect(screen.getByText("Return to Home?")).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useGameStore.getState().savedId).toBe("match");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(await screen.findByRole("button", { name: "Go Home" }));
    expect(useGameStore.getState()).toMatchObject({
      mode: "two_player",
      clock: null,
      savedId: null,
      game: { moves: [] },
    });
    expect(menu()).toBeNull();
    expect(save).toHaveBeenCalledOnce();
  },
);

it.each(["Friend", "Computer"])(
  "offers the saved %s match on Home and resumes the same game",
  async (mode) => {
    const store = useGameStore.getState();
    if (mode === "Friend") store.startFriendGame({ timeControl: null, turnBoard: false });
    else store.startGame({ color: "white", level: 3 });
    store.tryMove("e2", "e4");
    const input = toGameInput(useGameStore.getState(), "Stockfish");
    const record = {
      ...input,
      id: "existing",
      createdAt: 123,
      updatedAt: 456,
      engineSetupJson: input.engineSetupJson ?? null,
      startFen: null,
      termination: null,
    };
    store.newBoard();
    const latest = vi.fn(() => record);
    const save = vi.fn(() => "existing");
    mockCommands({
      settingsGetAll: () => [],
      enginesList: () => [],
      gamesLatestUnfinished: latest,
      gamesGet: () => record,
      gamesSave: save,
    });
    renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    press(mode);
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(latest).toHaveBeenCalledWith({ opponent: mode.toLowerCase() });
    await waitFor(() => expect(useGameStore.getState().savedId).toBe("existing"));
    expect(useGameStore.getState()).toMatchObject({
      savedId: "existing",
      mode: mode === "Friend" ? "vs_friend" : "vs_engine",
    });
    expect(save).not.toHaveBeenCalled();
    press("Home");
    await waitFor(() => expect(screen.getByText("Return to Home?")).toBeVisible());
    press("Go Home");
    expect(useGameStore.getState().mode).toBe("two_player");
    expect(save).not.toHaveBeenCalled();
  },
);

it("the unfinished game on Home says how many whole moves it has", async () => {
  const store = useGameStore.getState();
  store.startFriendGame({ timeControl: null, turnBoard: false });
  store.tryMove("e2", "e4");
  store.tryMove("e7", "e5");
  store.tryMove("g1", "f3");
  const record = { ...toGameInput(useGameStore.getState(), ""), id: "existing", updatedAt: 456 };
  store.newBoard();
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesLatestUnfinished: () => record as never,
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  fireEvent.click(screen.getByRole("button", { name: "Friend" }));
  expect(await screen.findByText(/ · 2 moves$/)).toBeInTheDocument();
});

it.each(["Computer", "Friend"])("asks before leaving a new %s game with no moves", async (mode) => {
  const save = vi.fn(() => "unused");
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: save });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    if (mode === "Computer") store.startGame({ color: "white", level: 3 });
    else store.startFriendGame({ timeControl: null, turnBoard: false });
  });
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByText(/No moves yet/)).toBeInTheDocument();
  expect(screen.queryByText(/Your game is saved/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go Home" }));
  expect(useGameStore.getState().mode).toBe("two_player");
  expect(save).not.toHaveBeenCalled();
});

it("ignores a late Stockfish reply after going Home while the engine thinks", async () => {
  const save = vi.fn(() => "saved");
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: save });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startGame({ color: "white", level: 3 });
    store.tryMove("e2", "e4");
    store.setThinking(true);
  });
  const generation = useGameStore.getState().generation;
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  await screen.findByText(/Your game is saved/);
  fireEvent.click(screen.getByRole("button", { name: "Go Home" }));
  expect(store.applyComputerMove("e7e5", generation)).toBe(false);
  expect(useGameStore.getState().game.moves).toHaveLength(0);
  expect(save).toHaveBeenCalledOnce();
});

it.each(["Computer", "Friend"])("opens Home during a %s save and waits for the final move", async (mode) => {
  let finish = () => {};
  const save = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = () => resolve("slow");
      }),
  );
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: save });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    if (mode === "Computer") store.startGame({ color: "white", level: 3 });
    else store.startFriendGame({ timeControl: null, turnBoard: false });
    store.tryMove("e2", "e4");
    if (mode === "Computer") store.setThinking(true);
  });
  const home = screen.getByRole("button", { name: "Home" });
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  fireEvent.click(home);
  const go = await screen.findByRole("button", { name: "Go Home" });
  expect(go).toBeDisabled();
  expect(screen.getByText("Saving your game…")).toBeInTheDocument();
  act(() => {
    if (mode === "Computer") store.applyComputerMove("e7e5", useGameStore.getState().generation);
    else store.tryMove("e7", "e5");
  });
  await act(async () => finish());
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ id: "slow", plyCount: 2 }) }),
  );
  expect(go).toBeDisabled();
  await act(async () => finish());
  await waitFor(() => expect(go).toBeEnabled());
  expect(screen.getByText(/Your game is saved/)).toBeInTheDocument();
  fireEvent.click(go);
  expect(useGameStore.getState().game.moves).toHaveLength(0);
});

it("switches the Home prompt to a warning if a pending Computer save fails", async () => {
  let fail = () => {};
  const save = () =>
    new Promise<string>((_, reject) => {
      fail = () => reject(new Error("disk full"));
    });
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: save });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startGame({ color: "white", level: 3 });
    store.tryMove("e2", "e4");
  });
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("button", { name: "Go Home" })).toBeDisabled();
  await act(async () => fail());
  expect(await screen.findByText("Game not saved")).toBeInTheDocument();
  expect(screen.queryByText(/Your game is saved/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stay" }));
  expect(useGameStore.getState().game.moves).toHaveLength(1);
});

it.each(["Computer", "Friend"])("closes Home if the %s game ends during confirmation", async (mode) => {
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: () => "game" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    if (mode === "Computer") {
      store.startGame({ color: "white", level: 3 });
      store.tryMove("f2", "f3");
      store.applyComputerMove("e7e5", useGameStore.getState().generation);
      store.tryMove("g2", "g4");
    } else {
      store.startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
      store.tryMove("e2", "e4");
    }
  });
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  await waitFor(() => expect(screen.getByText("Return to Home?")).toBeVisible());
  act(() => {
    if (mode === "Computer") store.applyComputerMove("d8h4", useGameStore.getState().generation);
    else {
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
      try {
        expect(store.checkFlag()).toBe(true);
      } finally {
        now.mockRestore();
      }
    }
  });
  await waitFor(() => expect(screen.queryByText("Return to Home?")).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: "Rematch" }));
  expect(useGameStore.getState().game.moves).toHaveLength(0);
  expect(screen.queryByText("Return to Home?")).toBeNull();
});

it("waits for the result to be saved before listing games that can be reopened or deleted", async () => {
  let finish = () => {};
  const save = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = () => resolve("queued");
      }),
  );
  const list = vi.fn(() => []);
  mockCommands({ settingsGetAll: () => [], enginesList: () => [], gamesSave: save, gamesList: list });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startFriendGame({ timeControl: null, turnBoard: false });
    store.tryMove("e2", "e4");
    store.resign("black");
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Games" }));
  await screen.findByText("Your games");
  await act(async () => finish());
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(list).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(list).toHaveBeenCalledOnce());
});

it("a deleted game does not come back with Retry save, also when its end was not saved", async () => {
  const id = "01a2a2a2-0000-7000-8000-00000000ad01";
  const saved: GameSummary = {
    id,
    status: "in_progress",
    mode: "two_player",
    white: "White",
    black: "Black",
    result: "*",
    termination: null,
    plyCount: 1,
    createdAt: 1,
    updatedAt: 1,
    online: false,
    onlineGameId: null,
    name: null,
  };
  let row: GameInput | null = null;
  let full = false;
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesSave: ({ input }) => {
      if (full) throw new Error("disk full");
      row = input;
      return id;
    },
    gamesList: () => (row ? [saved] : []),
    gamesDelete: () => {
      row = null;
      return true;
    },
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startFriendGame({ timeControl: null, turnBoard: false });
    store.tryMove("e2", "e4");
  });
  await waitFor(() => expect(useGameStore.getState().savedId).toBe(id));
  full = true;
  act(() => store.resign("black"));
  await waitFor(() => expect(useAutosaveStore.getState().error).toContain("disk full"));
  full = false;
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await press("Close");
  await press("Games");
  await press("Local Friend");
  await press("Saved game actions");
  await press("Delete game");
  await press("Delete");
  await waitFor(() => expect(row).toBeNull());
  await waitFor(() => expect(useGameStore.getState().savedId).toBeNull());
  await act(async () => useAutosaveStore.getState().retryPrevious());
  expect(row).toBeNull();
});

it("warns before Home discards a failed save, and lets the player stay", async () => {
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesSave: () => {
      throw new Error("disk full");
    },
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startFriendGame({ timeControl: null, turnBoard: false });
    store.tryMove("e2", "e4");
  });
  await screen.findByText(/disk full/);
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await press("Home");
  await screen.findByText("Game not saved");
  await press("Stay");
  expect(useGameStore.getState().game.moves).toHaveLength(1);
  await press("Home");
  await press("Leave without saving");
  expect(useGameStore.getState().game.moves).toHaveLength(0);
  expect(useAutosaveStore.getState().unsavedPrevious).toBe(0);
  expect(screen.queryByText(/disk full/)).toBeNull();
});

it("a result that could not be saved can be saved from the Home warning, instead of thrown away", async () => {
  const saved: GameInput[] = [];
  let full = false;
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesSave: ({ input }) => {
      if (full) throw new Error("disk full");
      saved.push(input);
      return "game";
    },
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => {
    useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false });
    useGameStore.getState().tryMove("e2", "e4");
  });
  await waitFor(() => expect(saved).toHaveLength(1));
  full = true;
  act(() => useGameStore.getState().resign("black"));
  await screen.findByText(/disk full/);
  full = false;
  fireEvent.click(await screen.findByRole("button", { name: "Home" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry save" }));
  await waitFor(() => expect(screen.queryByText("Game not saved")).toBeNull());
  expect(saved[1]).toMatchObject({ status: "finished", result: "1-0", plyCount: 1 });
  expect(screen.queryByText(/disk full/)).toBeNull();
});

it.each(["resignation", "mate"])(
  "cannot undo a Computer %s and resign again at an earlier position",
  async (end) => {
    mockCommands({
      settingsGetAll: () => [],
      enginesList: () => [],
      gamesList: () => [],
      gamesSave: () => "computer",
    });
    renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    const store = useGameStore.getState();
    const button = (name: string) => screen.getByRole("button", { name });
    act(() => {
      store.startGame({ color: "white", level: 3 });
      store.tryMove("f2", "f3");
      store.applyComputerMove("e7e5", useGameStore.getState().generation);
      store.tryMove("g2", "g4");
      store.applyComputerMove(end === "mate" ? "d8h4" : "b8c6", useGameStore.getState().generation);
      if (end === "resignation") store.resign();
    });
    const finished = useGameStore.getState().game;
    expect(finished.moves).toHaveLength(4);
    expect(button("Analyse")).toBeEnabled();
    fireEvent.click(button("Close"));
    expect(button("Home")).toHaveTextContent("Home");
    expect(button("Home").parentElement).toBe(button("New game").parentElement);
    fireEvent.click(button("Back"));
    fireEvent.click(button("Take back"));
    expect(useGameStore.getState().game).toBe(finished);
    expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Review (this )?game/ })).toBeNull();
    fireEvent.click(button("Forward"));
    expect(button("Take back")).toBeDisabled();
    await waitFor(() => expect(button("Home")).toBeEnabled());
    fireEvent.click(button("Home"));
    expect(useGameStore.getState()).toMatchObject({ mode: "two_player", game: { moves: [] } });
  },
);

it("keeps resignation and Take back unavailable during Computer history", async () => {
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesList: () => [],
    gamesSave: () => "computer",
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startGame({ color: "white", level: 3 });
    store.tryMove("d2", "d4");
    store.applyComputerMove("e7e5", useGameStore.getState().generation);
  });
  const button = (name: string) => screen.getByRole("button", { name });
  fireEvent.click(button("Back"));
  expect(button("Resign")).toBeDisabled();
  expect(button("Take back")).toBeDisabled();
  fireEvent.click(button("Forward"));
  expect(button("Resign")).toBeEnabled();
  expect(button("Take back")).toBeEnabled();
});

it("Continue takes the game as it is saved now, not as it was found", async () => {
  const store = useGameStore.getState();
  store.startFriendGame({ timeControl: null, turnBoard: false });
  store.tryMove("e2", "e4");
  const record = (input = toGameInput(useGameStore.getState(), "")) => ({
    ...input,
    id: "existing",
    createdAt: 123,
    updatedAt: 456,
    engineSetupJson: input.engineSetupJson ?? null,
    startFen: null,
    termination: input.termination ?? null,
  });
  const found = record();
  store.resign("black");
  const now = record();
  store.newBoard();
  const get = vi
    .fn(() => now)
    .mockImplementationOnce(() => {
      throw new Error("database is locked");
    });
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesLatestUnfinished: () => found,
    gamesGet: get,
    gamesSave: () => "existing",
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  // It cannot be read: said, and the board stays as it was.
  await press("Friend");
  await press("Continue");
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Continue" })).toBeNull());
  expect(useGameStore.getState().savedId).toBeNull();
  await press("Cancel");
  await press("Friend");
  await press("Continue");
  await waitFor(() => expect(useGameStore.getState().savedId).toBe("existing"));
  expect(useGameStore.getState().game.resigned).toBe("black");
});

it("Cancel while Continue reads the saved game keeps the board as it is", async () => {
  const store = useGameStore.getState();
  store.startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
  store.tryMove("e2", "e4");
  const input = toGameInput(useGameStore.getState(), "");
  const record = {
    ...input,
    id: "existing",
    createdAt: 123,
    updatedAt: 456,
    engineSetupJson: input.engineSetupJson ?? null,
    startFen: null,
    termination: null,
  };
  store.newBoard();
  let answer = () => {};
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [],
    gamesLatestUnfinished: () => record,
    gamesGet: () =>
      new Promise((done) => {
        answer = () => done(record);
      }),
    gamesSave: () => "existing",
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await press("Friend");
  await press("Continue");
  await press("Cancel");
  act(() => void useGameStore.getState().tryMove("d2", "d4"));
  await act(async () => answer());
  expect(useGameStore.getState()).toMatchObject({ savedId: null, mode: "two_player", clock: null });
  expect(useGameStore.getState().game.moves.map(({ san }) => san)).toEqual(["d4"]);
});

it("offers a retry if local storage is unavailable and never overwrites the previous game", async () => {
  const save = vi.fn(() => "id");
  mockCommands({
    settingsGetAll: vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue([]),
    gamesSave: save,
  });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByText("White to move");
  expect(save).not.toHaveBeenCalled();
});

it("reviews local moves in the strip without an extra sheet or return banner", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "id" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  expect(screen.queryByRole("banner")).toBeNull();
  expect(screen.getByRole("button", { name: "Analysis" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Settings" })).toBeEnabled();
  act(() => useGameStore.getState().tryMove("e2", "e4"));
  expect(screen.queryByRole("button", { name: "All moves" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.queryByText("Return to game")).toBeNull();
  expect(screen.queryByText(/Move 0 of/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Voice move" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /e4/ }));
  expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();
  expect(screen.queryByTestId("eval-bar")).toBeNull();
  expect(screen.queryByRole("button", { name: "Computer settings" })).toBeNull();
});

it("keeps progress beside Puzzles for the selected level and skips without recording a result", async () => {
  const next = vi.fn(() => TWO_MATES);
  const record = vi.fn();
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [],
    myPuzzlesDueCount: () => 2,
    puzzlesNext: next,
    puzzlesThemes: () => [],
    puzzlesStats: ({ levels }) => levels.map((_, i) => ({ solved: i, total: 60000 })),
    puzzlesRecord: record,
  });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Puzzles" }));
  const stats = await screen.findByTestId("puzzle-stats");
  expect(screen.queryByRole("tab")).toBeNull();
  expect(stats.parentElement).toContainElement(screen.getByRole("heading", { name: "Puzzles" }));
  expect(stats).toHaveTextContent("1 / 60,000 solved");
  expect(screen.queryByText(`Puzzle ${TWO_MATES.id}`)).toBeNull();
  expect(screen.queryByTestId("puzzle-last-move")).toBeNull();
  expect(screen.queryByText(/Your turn: find the best move/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  const skip = screen.getByRole("button", { name: "Skip puzzle" });
  expect(skip.textContent).toBe("");
  fireEvent.click(skip);
  await screen.findByRole("button", { name: "Hint" });
  expect(next).toHaveBeenCalledTimes(2);
  expect(record).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Hard"));
  expect(stats).toHaveTextContent("3 / 60,000 solved");
  await waitFor(() => expect(next).toHaveBeenCalledTimes(3));
});

it("replays a puzzle starting with Black on move 24 without renumbering the moves", async () => {
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [],
    puzzlesNext: () => LICHESS_00008,
    puzzlesThemes: () => [],
    puzzlesStats: () => [],
    puzzlesRecord: ({ puzzleId, solved }) => ({
      puzzleId,
      solved,
      attempts: 1,
      firstTriedAt: 1,
      lastTriedAt: 1,
    }),
  });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Puzzles" }));
  fireEvent.click(await screen.findByRole("button", { name: "Solution" }));
  const strip = await screen.findByTestId("move-strip");
  expect(strip).toHaveTextContent("24…Bxg3");
  expect(strip).toHaveTextContent("25.Rxe7");
  expect(screen.queryByText("Here is the solution.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Rxe7/ }));
  expect(strip.querySelector("[aria-current]")).toHaveTextContent("25.Rxe7");
  fireEvent.click(screen.getByRole("button", { name: "First move" }));
  expect(strip.querySelector("[aria-current]")).toBeNull();
});

it("opens Learn on just the lesson list, with touch-only answers in a lesson", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [] });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Learn" }));
  expect(screen.queryByTestId("board")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Basics" }));
  fireEvent.click(screen.getByRole("button", { name: "The board" }));
  expect(screen.getByTestId("board")).toBeVisible();
  expect(screen.queryByLabelText("Or type a square")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to the lessons" }));
  expect(screen.queryByTestId("board")).toBeNull();
});

it("lets a learner replay a completed exercise and navigate between steps", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], settingsSet: () => null });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Learn" }));
  fireEvent.click(screen.getByRole("button", { name: "Basics" }));
  fireEvent.click(screen.getByRole("button", { name: "The board" }));
  const complete = () =>
    act(() => {
      for (const square of ["e1", "e2", "e3"] as const) useBasicsStore.getState().tap(square);
    });
  complete();
  fireEvent.click(screen.getByRole("button", { name: "Start the step again" }));
  expect(screen.getByText(/Tap three squares of the e-file/)).toBeVisible();
  complete();
  fireEvent.click(screen.getByRole("button", { name: "Next step" }));
  expect(screen.getByText(/Tap three squares of the 4th rank/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Step 1/ }));
  expect(screen.getByText(/Tap three squares of the e-file/)).toBeVisible();
});

it("updates the Computer meter with the new depth while preserving the score used to grade moves", async () => {
  const stockfish = {
    id: 1,
    name: "Stockfish 19",
    isBundled: true,
    path: "bundled:stockfish",
    optionsJson: "{}",
  };
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [],
    gamesSave: () => "g",
    enginesList: () => [stockfish],
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
  const fen = useGameStore.getState().game.startFen;
  act(() => {
    const settings = useSettingsStore.getState().settings;
    useSettingsStore.setState({
      settings: { ...settings, showEvalBar: true, showEngineLines: true, analysisDepth: 10 },
    });
    useAnalysisStore.setState({
      fen,
      finished: true,
      status: "running",
      evals: {
        [positionKey(fen)]: {
          score: { kind: "cp", value: 20 },
          turn: "white",
          depth: 9,
          best: "e2e4",
          line: ["e2e4"],
          final: true,
        },
      },
      lines: [
        { score: { kind: "cp", value: 90 }, depth: 10, pv: ["e2e4"], bound: null, multipv: 1, nodes: 100 },
      ],
    });
  });
  expect(screen.getByTestId("engine-line")).toHaveTextContent("+0.9");
  expect(screen.getByTestId("play-score")).toHaveTextContent("+0.9");
  expect(screen.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+0.9");
  expect(useAnalysisStore.getState().evals[positionKey(fen)]?.depth).toBe(9);
});
it("hints from a line at depth 12, or from any line once the search has ended (its depth reached, or cut by the time limit)", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "g" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
  const fen = useGameStore.getState().game.startFen;
  /** The search of the position is at `depth`; `finished`: it has ended; `reached`: at the depth chosen. */
  const searched = (depth: number, finished: boolean, reached = false) =>
    act(() =>
      useAnalysisStore.setState({
        fen,
        status: "running",
        finished,
        reached,
        lines: [
          { score: { kind: "cp", value: 30 }, depth, pv: ["e2e4"], bound: null, multipv: 1, nodes: 100 },
        ],
      }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  const where = () => screen.getByRole("button", { name: "Show where" });
  searched(9, false); // still searching, at depth 9 of 15
  expect(where()).toBeDisabled();
  searched(9, true); // stopped by the time limit (20 s on a phone), depth 9 of 15
  expect(where()).toBeEnabled();
  searched(1, false);
  expect(where()).toBeDisabled();
  searched(9, true, true); // the phone's default depth, 9, reached
  expect(where()).toBeEnabled();
  searched(12, false); // still searching, at depth 12 of 15
  expect(where()).toBeEnabled();
});
it("says time's up when the time limit ended the search before its first line: no move for the hint", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "g" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
  const fen = useGameStore.getState().game.startFen;
  const searching = {
    fen,
    status: "running" as const,
    lines: [],
    finished: false,
    reached: false,
    timeUp: null,
  };
  act(() => useAnalysisStore.setState(searching));
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  expect(screen.getByRole("button", { name: "Show where" })).toBeDisabled();
  expect(screen.queryByText("Time's up: no move found.")).toBeNull();
  // Stopped after 20 s with no line.
  act(() => useAnalysisStore.setState({ finished: true, timeUp: { limitMs: 20_000, depth: 15 } }));
  expect(screen.getByText("Time's up: no move found.")).toBeVisible();
  expect(screen.queryByText("White to move")).toBeNull();
  expect(screen.queryByRole("button", { name: "Show where" })).toBeNull();
  // The time limit of another position says nothing about this one.
  act(() => useAnalysisStore.setState({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1" }));
  expect(screen.queryByText("Time's up: no move found.")).toBeNull();
  expect(screen.getByText("White to move")).toBeVisible();
  // Without a hint asked for, the time limit's end shows nothing here.
  act(() => useAnalysisStore.setState({ fen, hintStep: 0 }));
  expect(screen.queryByText("Time's up: no move found.")).toBeNull();
  expect(screen.getByText("White to move")).toBeVisible();
  expect(screen.getByRole("button", { name: "Hint" })).toBeEnabled();
});
it("a saved game against Maia: Continue asks Maia, and Stockfish gives the score and the hint", async () => {
  const store = useGameStore.getState();
  store.startGame({ color: "white", level: 3, maia: 1200 });
  store.tryMove("e2", "e4");
  const input = toGameInput(useGameStore.getState(), "Stockfish");
  const record = {
    ...input,
    id: "existing",
    createdAt: 123,
    updatedAt: 456,
    engineSetupJson: input.engineSetupJson ?? null,
    startFen: null,
    termination: null,
  };
  store.newBoard();
  const started: FakeEngineTransport[] = [];
  setTransportFactory(() => {
    const engine = new FakeEngineTransport({ thinkMs: 5 });
    started.push(engine);
    return engine;
  });
  const { calls } = mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesList: () => [],
    gamesSave: () => "existing",
    gamesLatestUnfinished: () => record,
    gamesGet: () => record,
    maiaAnswer: ({ moves }) => ({
      moves: moves.map((m) => (m === "c7c5" ? 1 : 0)),
      win: 0,
      draw: 0,
      loss: 1,
    }),
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  fireEvent.click(screen.getByRole("button", { name: "Computer" }));
  fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
  await waitFor(() => expect(useGameStore.getState().game.moves.map((m) => m.san)).toEqual(["e4", "c5"]), {
    timeout: 5_000,
  });
  const asked = calls.filter((c) => c.command === "maiaAnswer");
  expect(asked.map((c) => (c.args as { rating: number }).rating)).toEqual([1200]);
  expect(screen.getByText("1200").textContent).toBe("Maia 1200");
  await waitFor(() => expect(screen.getByTestId("play-score")).toHaveTextContent(/\d/));
  fireEvent.click(await screen.findByRole("button", { name: "Hint" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Show where" })).toBeEnabled());
  // One Stockfish, which judges: none is started to move for Maia.
  expect(started.filter((t) => !t.stopped)).toHaveLength(1);
});
it("a hint says there is none when Stockfish is not running", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "g" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3, maia: 1000 }));
  act(() =>
    useAnalysisStore.setState({ status: "error", error: "The analysis engine could not start: gone" }),
  );
  expect(screen.getByText("White to move")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  expect(screen.getByText("No hint: Stockfish is not running.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show where" })).toBeNull();
});
it("a hint says there is none when Stockfish cannot even be found, only for the position it was asked in", async () => {
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [],
    gamesSave: () => "g",
    enginesList: () => Promise.reject(new Error("the list cannot be read")),
    maiaAnswer: ({ moves }) => ({
      moves: moves.map((m) => (m === "c7c5" ? 1 : 0)),
      win: 0,
      draw: 0,
      loss: 1,
    }),
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3, maia: 1000 }));
  await screen.findByText("Stockfish analysis could not start.");
  fireEvent.click(screen.getByRole("button", { name: "Hint" }));
  expect(screen.getByText("No hint: Stockfish is not running.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show where" })).toBeNull();
  // Your next turn: nobody asked for a hint there.
  act(() => void useGameStore.getState().tryMove("e2", "e4"));
  expect(await screen.findByRole("button", { name: "Hint" }, { timeout: 5_000 })).toBeEnabled();
  expect(useGameStore.getState().game.moves.map((m) => m.san)).toEqual(["e4", "c5"]);
  expect(screen.queryByText("No hint: Stockfish is not running.")).toBeNull();
});
it.each([
  ["Stockfish", undefined],
  ["Maia", 1000],
])(
  "after Stockfish could not start, a new game against %s has its score and its hint again",
  async (_, maia) => {
    let broken = true;
    setTransportFactory(() => {
      if (broken) throw new Error("no such program");
      return new FakeEngineTransport({ thinkMs: 5 });
    });
    mockCommands({
      settingsGetAll: () => [],
      enginesList: () => [
        { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
      ],
      gamesList: () => [],
      gamesSave: () => "g",
    });
    renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    const start = () => act(() => useGameStore.getState().startGame({ color: "white", level: 1, maia }));
    start();
    await waitFor(() => expect(useAnalysisStore.getState().status).toBe("error"));
    fireEvent.click(screen.getByRole("button", { name: "Hint" }));
    expect(screen.getByText("No hint: Stockfish is not running.")).toBeVisible();
    broken = false;
    start();
    await waitFor(() => expect(screen.getByTestId("play-score")).toHaveTextContent(/\d/));
    fireEvent.click(await screen.findByRole("button", { name: "Hint" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show where" })).toBeEnabled());
    expect(screen.queryByText("No hint: Stockfish is not running.")).toBeNull();
  },
);
it("a hint stays with its game: another saved game opens without one", async () => {
  const store = useGameStore.getState();
  store.startGame({ color: "white", level: 3, maia: 1000 });
  for (const [from, to, answer] of [["d2", "d4", "d7d5"]] as const) {
    store.tryMove(from, to);
    store.applyComputerMove(answer, useGameStore.getState().generation);
  }
  const saved = toGameInput(useGameStore.getState(), "Stockfish");
  store.newBoard();
  setTransportFactory(() => new FakeEngineTransport({ thinkMs: 5 }));
  const row = {
    ...saved,
    id: "saved",
    createdAt: 123,
    updatedAt: 456,
    engineSetupJson: saved.engineSetupJson ?? null,
    startFen: null,
    termination: null,
  };
  mockCommands({
    settingsGetAll: () => [],
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesList: () => [{ ...row, moveCount: 2, online: false, source: null } as never],
    gamesGet: () => row as never,
    gamesSave: () => "g",
  });
  const { container } = renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
  fireEvent.click(await screen.findByRole("button", { name: "Hint" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Show where" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Show where" }));
  await waitFor(() => expect(useAnalysisStore.getState().hintStep).toBe(2));
  fireEvent.click(screen.getByRole("button", { name: "Games" }));
  fireEvent.click(await screen.findByRole("button", { name: /Maia 1000/ }));
  await waitFor(() => expect(useGameStore.getState().game.moves.map((m) => m.san)).toEqual(["d4", "d5"]));
  await waitFor(() => expect(screen.getByTestId("play-score")).toHaveTextContent(/\d/));
  expect(await screen.findByRole("button", { name: "Hint" })).toBeEnabled();
  expect(useAnalysisStore.getState().hintStep).toBe(0);
  expect(container.querySelector("cg-board square.marked, svg.cg-shapes line")).toBeNull();
});
it("names the engines, their licences and their source in Help and about", async () => {
  const open = vi.fn(async () => {});
  setLinkOpener(open);
  mockCommands({ settingsGetAll: () => [], gamesList: () => [] });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Help and about" }));
  const entries = within(screen.getByRole("list", { name: "Engines" })).getAllByRole("listitem");
  expect(entries).toHaveLength(2);
  expect(entries[0]).toHaveTextContent(/Stockfish 19.*Licence: GPL-3.0/);
  expect(entries[1]).toHaveTextContent(/Maia-3 5M.*Licence: AGPL-3.0.*University of Toronto/);
  for (const [link, url] of [
    ["github.com/CSSLab/maia3", "https://github.com/CSSLab/maia3"],
    ["AGPL-3.0", "https://www.gnu.org/licenses/agpl-3.0.html"],
  ] as const) {
    fireEvent.click(within(entries[1] as HTMLElement).getByText(link));
    expect(open).toHaveBeenLastCalledWith(url);
  }
});
it("offers computer and same-device play without replacing a game on cancel", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "g" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false }));
  act(() => useGameStore.getState().tryMove("d2", "d4"));
  expect(screen.getByRole("button", { name: "Friend" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Computer" }));
  await screen.findByText("Computer level");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(useGameStore.getState().game.moves[0]?.san).toBe("d4");
});

it("shows a rematch after mate and keeps move review independent of the game", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], gamesSave: () => "g" });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false }));
  const move = useGameStore.getState().tryMove;
  act(() => {
    move("f2", "f3");
    move("e7", "e5");
    move("g2", "g4");
    move("d8", "h4");
  });
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Black wins");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: /g4/ })).toHaveAttribute("aria-current", "step");
  fireEvent.click(screen.getByRole("button", { name: "Forward" }));
  expect(useGameStore.getState().game.moves).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Game result" })).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByText("Checkmate — Black wins")).toBeVisible();
  expect(useGameStore.getState().mode).toBe("vs_friend");
});

it.each([
  [undefined, 9],
  [5, 5],
  [13, 13],
  [16, 15],
  [40, 15],
  [0, 9],
])("uses phone depth limits for saved depth %s", async (saved, expected) => {
  mockCommands({
    settingsGetAll: () => (saved === undefined ? [] : [{ key: "analysis.depth", valueJson: String(saved) }]),
    gamesList: () => [],
    enginesList: () => [],
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  expect(useSettingsStore.getState().settings.analysisDepth).toBe(expected);
});

it("the chart button asks before it replaces moves of your own on the Analysis board", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const analysed = () => Object.keys(useAnalysisBoard.getState().tree.nodes).at(-1);
  const play = (from: "d2" | "e2", to: "d4" | "e4") =>
    act(() => void useGameStore.getState().tryMove(from, to));
  const onTab = (name: string) =>
    expect(within(screen.getByRole("navigation")).getByRole("button", { name })).toHaveAttribute(
      "aria-current",
      "page",
    );
  // A pasted game: its moves are nowhere else in the app.
  act(() => {
    const { load } = useAnalysisBoard.getState();
    load(playLine(newTree(), ROOT, ["c2c4"]).tree);
  });
  // Nothing on the board in Play: Analysis opens as it was left.
  press("Analyse this position");
  onTab("Analysis");
  expect(analysed()).toBe("c2c4");
  press("Play");
  play("e2", "e4");
  press("Analyse this position");
  const question = await screen.findByRole("dialog", { name: "Replace your analysis?" });
  onTab("Play");
  expect(analysed()).toBe("c2c4");
  fireEvent.click(within(question).getByRole("button", { name: "Replace" }));
  onTab("Analysis");
  expect(analysed()).toBe("e2e4");
  // That game as it was opened: another one takes its place at once.
  press("Play");
  press("Reset board");
  play("d2", "d4");
  press("Analyse this position");
  onTab("Analysis");
  expect(analysed()).toBe("d2d4");
  // Nothing on the Analysis board: nothing to ask about.
  act(() => useAnalysisBoard.getState().load(newTree()));
  press("Play");
  press("Analyse this position");
  onTab("Analysis");
  expect(analysed()).toBe("d2d4");
});

it("confirms removal of just the selected Analysis branch and returns to its parent", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  const board = useAnalysisBoard.getState();
  board.load(newTree());
  board.playLine(["e2e4", "e7e5", "g1f3"]);
  board.playLine(["c7c5", "g1f3", "d7d6"]);
  renderWithMantine(<AnalysisBoardPage phone />);
  const button = (name: string) => screen.getByRole("button", { name });
  fireEvent.click(button("Forward"));
  fireEvent.click(button("c5"));
  fireEvent.click(button("Delete move"));
  expect(await screen.findByRole("dialog")).toHaveTextContent("c5");
  fireEvent.click(button("Cancel"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(useAnalysisBoard.getState().current).toBe("e2e4 c7c5");
  expect(button("d6")).toBeVisible();
  fireEvent.click(button("Delete move"));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(useAnalysisBoard.getState().current).toBe("e2e4");
  expect(Object.keys(useAnalysisBoard.getState().tree.nodes)).toEqual([
    ROOT,
    "e2e4",
    "e2e4 e7e5",
    "e2e4 e7e5 g1f3",
  ]);
  fireEvent.click(button("First move"));
  expect(screen.queryByRole("button", { name: "Delete move" })).toBeNull();
});

it("offers feedback after three days, lets Later postpone it once, then respects dismissal", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  localStorage.setItem("android.support.v1", "{}");
  const day = 86400000;
  const start = Date.now();
  const now = vi.spyOn(Date, "now");
  const launch = async (days: number) => {
    now.mockReturnValue(start + days * day);
    const app = renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    return app;
  };
  try {
    (await launch(0)).unmount();
    const early = await launch(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    early.unmount();
    useClassroom.setState({ phase: "opening" });
    const busy = await launch(3);
    expect(screen.queryByRole("dialog")).toBeNull();
    busy.unmount();
    useClassroom.setState({ phase: "idle" });
    const first = await launch(4);
    expect(screen.getByRole("button", { name: "Report an issue" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Request a feature" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    first.unmount();
    const week = await launch(10);
    expect(screen.queryByRole("dialog")).toBeNull();
    week.unmount();
    const last = await launch(11);
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Don’t show again" }));
    last.unmount();
    await launch(120);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    now.mockRestore();
  }
});
it("can skip the first reminder permanently", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  localStorage.setItem("android.feedback.v1", JSON.stringify({ due: Date.now() - 1 }));
  const first = renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Don’t show again" }));
  first.unmount();
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows save failures without dropping a clock in a timed game", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  act(() => {
    useGameStore.getState().startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
    useAutosaveStore.setState({ error: "The game could not be saved: disk full" });
  });
  expect(screen.getAllByRole("timer")).toHaveLength(2);
  expect(screen.getByText(/disk full/)).toBeVisible();
});
it("schedules support by the first local Sunday, snoozes across the year, and can be dismissed forever", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  localStorage.setItem("android.feedback.v1", "{}");
  const now = vi.spyOn(Date, "now");
  const launch = async (year: number, month: number, day: number) => {
    now.mockReturnValue(new Date(year, month - 1, day, 12).getTime());
    const app = renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    return app;
  };
  try {
    const newInstall = await launch(2026, 12, 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    newInstall.unmount();
    const saturday = await launch(2026, 12, 5);
    expect(screen.queryByRole("dialog")).toBeNull();
    saturday.unmount();
    const sunday = await launch(2026, 12, 6);
    fireEvent.click(screen.getByRole("button", { name: "Remind me next month" }));
    sunday.unmount();
    const newYear = await launch(2027, 1, 2);
    expect(screen.queryByRole("dialog")).toBeNull();
    newYear.unmount();
    const monday = await launch(2027, 1, 4);
    fireEvent.click(screen.getByRole("button", { name: "Don’t show again" }));
    monday.unmount();
    await launch(2027, 2, 15);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    now.mockRestore();
  }
});
it("offers feedback before support and opens only the existing support address by explicit choice", async () => {
  mockCommands({ settingsGetAll: () => [], gamesList: () => [], enginesList: () => [] });
  const open = vi.fn(async () => {});
  setLinkOpener(open);
  for (const name of ["feedback", "support"])
    localStorage.setItem(`android.${name}.v1`, JSON.stringify({ due: 1 }));
  const launch = async () => {
    const app = renderWithMantine(<AndroidApp />);
    await screen.findByText("White to move");
    return app;
  };
  const first = await launch();
  expect(screen.getByRole("button", { name: "Report an issue" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Donate now" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Don’t show again" }));
  first.unmount();
  const second = await launch();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Donate now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(open).toHaveBeenCalledExactlyOnceWith(SUPPORT_URL);
  second.unmount();
  await launch();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears an unfinished resignation when time runs out before the rematch", async () => {
  mockCommands({
    settingsGetAll: () => [],
    gamesList: () => [],
    enginesList: () => [],
    gamesSave: () => "id",
  });
  renderWithMantine(<AndroidApp />);
  await screen.findByText("White to move");
  const store = useGameStore.getState();
  act(() => {
    store.startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    store.tryMove("e2", "e4");
  });
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await press("Game options");
  await press("Black resigns");
  await screen.findByRole("button", { name: "Confirm resignation" });
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
  try {
    act(() => {
      store.checkFlag();
    });
  } finally {
    time.mockRestore();
  }
  await press("Rematch");
  await screen.findByText("White to move");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm resignation" })).toBeNull());
  expect(useGameStore.getState().game.moves).toHaveLength(0);
});

it("keeps a due reminder pending until restored online play is over", async () => {
  localStorage.setItem("android.feedback.v1", JSON.stringify({ due: 1 }));
  const game = { id: "saved", name: "Practice", saved: null, life: 1, running: true, over: false };
  const games = vi.fn(async () => [game]);
  setOnlineBackend({ ...nativeOnline, games });
  expect(await reminderOnLaunch(true, true)).toBeNull();
  expect(games).not.toHaveBeenCalled();
  expect(await reminderOnLaunch(false, true)).toBeNull();
  game.over = true;
  expect(await reminderOnLaunch(false, true)).toBe("first");
  expect(await reminderOnLaunch(false, true)).toBeNull();
  expect(games).toHaveBeenCalledTimes(2);
});

it("links Android Settings to the published privacy policy", async () => {
  const open = vi.fn(async () => {});
  setLinkOpener(open);
  mockCommands({ settingsGetAll: () => [], gamesList: () => [] });
  renderWithMantine(<AndroidApp />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Help and about" }));
  fireEvent.click(await screen.findByText("Privacy policy"));
  expect(open).toHaveBeenCalledWith("https://8thrank.app/privacy/");
});

it("Settings checks for an update, then rechecks before it installs one", async () => {
  const calls: boolean[] = [];
  mockIPC((command, args) => {
    if (command !== "android_update") return;
    const { install } = args as { install: boolean };
    calls.push(install);
    if (install) throw "Could not identify the installer.";
    return "available";
  });
  renderWithMantine(
    <>
      <PhoneSettings available showChesscomGames={() => undefined} />
      <PhoneUpdate />
    </>,
  );
  // The menu says an update is ready; Updates has the button.
  expect(screen.getByRole("button", { name: "Updates", description: "An update is ready" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  await waitFor(() => expect(screen.getByText("Could not identify the installer.")).toBeVisible());
  expect(calls).toEqual([false, true]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // The button is still there to try again.
  expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
});

it("Settings, Analysis says that Engine lines is for games, not for the Analysis page", async () => {
  mockCommands({ settingsGetAll: () => [], enginesList: () => [] });
  renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: /^Analysis/ }));
  expect(await screen.findByRole("switch", { name: /^Engine lines/ })).toHaveAccessibleName(
    /Only in games against the computer/,
  );
});

it("Settings says when it could not check for an update, and checks again", async () => {
  let fails = true;
  mockIPC((command) => {
    if (command === "android_update") return fails ? Promise.reject("offline") : "available";
  });
  renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Updates" }));
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  expect(await screen.findByText("Could not check for an update. Try again.")).toBeVisible();
  fails = false;
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  expect(await screen.findByRole("button", { name: "Update" })).toBeEnabled();
});
