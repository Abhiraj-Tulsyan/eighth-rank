import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAutosaveStore } from "@/features/games/savedGames";
import { setOnlineBackend } from "@/features/online/backend";
import { startOnlineService, useOnlineSaves } from "@/features/online/onlineService";
import { useOnlineStore } from "@/features/online/onlineStore";
import { type GameInput, mockCommands } from "@/lib/bindings";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { renderWithMantine } from "@/test/render";
import { SavedGames } from "./SavedGames";

const leaveBoard = () => useOnlineStore.getState().leave(oneBoard().gameId as string);
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

/** An online game (1. e4 e5) whose end could not be saved: Games still has it unfinished. */
async function endNotSaved(before = async () => {}) {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const rows = new Map<string, GameInput>();
  const disk = { full: false };
  const { backend, hooks } = installOnlineMock(new URLSearchParams());
  setOnlineBackend(backend);
  mockCommands({
    settingsSet: () => null,
    gamesList: () =>
      [...rows].map(([onlineGameId, game]) => ({ ...game, id: "a", online: true, onlineGameId })) as never,
    gamesDelete: () => {
      rows.clear();
      return true;
    },
    // As games.rs: a save writes its row again when it is gone.
    gamesSaveOnline: ({ input, onlineGameId }) => {
      if (disk.full) throw new Error("disk full");
      rows.set(onlineGameId, input);
      return "a";
    },
  });
  const stop = startOnlineService();
  await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
  await settle();
  act(() => hooks.friendJoins());
  await settle();
  act(() => void oneBoard().tryMove("e2", "e4"));
  await settle();
  act(() => void hooks.friendMove("e7e5"));
  await settle();
  await act(before);
  disk.full = true;
  act(() => hooks.friendResigns());
  await settle();
  expect([...rows.values()]).toMatchObject([{ status: "in_progress", plyCount: 2 }]);
  return { rows, disk, hooks, stop };
}
const list = () => renderWithMantine(<SavedGames onOpen={() => {}} onSettings={() => {}} start="online" />);

it("counts whole moves, as a Chess.com game in the same place does", async () => {
  const rows = [2, 3, 20].map((plyCount) => ({
    id: `${plyCount}`,
    white: "White",
    black: `Black ${plyCount}`,
    result: "*",
    plyCount,
    status: "in_progress",
    mode: "vs_friend",
    online: false,
    updatedAt: 0,
  }));
  mockCommands({ settingsSet: () => null, gamesList: () => rows as never });
  list();
  await screen.findByText(/vs Black 20/);
  expect(screen.getAllByText(/ · \d+ moves?$/).map((line) => line.textContent?.split(" · ")[1])).toEqual([
    "1 move",
    "2 moves",
    "10 moves",
  ]);
});

it("a deleted online game does not come back with its rematch's next move", async () => {
  const { rows, disk, hooks, stop } = await endNotSaved();
  const [first] = rows.keys();
  act(() => hooks.friendOffersRematch());
  await settle();
  act(() => oneBoard().answerRematch(true));
  await waitFor(() => expect(oneBoard().session?.game).toBe(2));
  await settle();
  disk.full = false;
  list();
  await press("Saved game actions");
  await press("Delete game");
  await press("Delete");
  await waitFor(() => expect(rows.size).toBe(0));
  const white = oneBoard().session?.you === "white";
  act(() => void (white ? oneBoard().tryMove("d2", "d4") : hooks.friendMove("d2d4")));
  await settle();
  expect([...rows.keys()]).not.toContain(first);
  stop();
});

it("a finished game whose board Play no longer shows can be deleted, and stays deleted", async () => {
  // Left in the middle, which only hides its board; then the friend resigned and went.
  const { rows, disk, hooks, stop } = await endNotSaved(leaveBoard);
  act(() => hooks.friendLeaves());
  await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
  disk.full = false;
  list();
  await press("Saved game actions");
  await press("Delete game");
  await press("Delete");
  await waitFor(() => expect(rows.size).toBe(0));
  await act(leaveBoard);
  await settle();
  expect(rows.size).toBe(0);
  stop();
});

it("a finished game deleted while its board is hidden stays deleted when that board is used again", async () => {
  // As above, but Online then shows the ended board, and what changes there would save its game again (#140).
  const { rows, disk, hooks, stop } = await endNotSaved(leaveBoard);
  act(() => hooks.friendLeaves());
  await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
  const id = oneBoard().gameId as string;
  disk.full = false;
  list();
  await press("Saved game actions");
  await press("Delete game");
  await press("Delete");
  await waitFor(() => expect(rows.size).toBe(0));
  await act(() => useOnlineStore.getState().returnToGame());
  act(() => useOnlineStore.getState().setChatExpanded(id, false));
  act(() => useOnlineStore.getState().setChatExpanded(id, true));
  await settle();
  expect(rows.size).toBe(0);
  stop();
});

it("one whose file Rust keeps goes on counting as open until Online leaves its board", async () => {
  // Hidden mid-game; the friend resigned, and then the relay had trouble: Rust would open it again.
  const { rows, disk, hooks, stop } = await endNotSaved(leaveBoard);
  disk.full = false;
  act(() => hooks.end({ kind: "relayError" }));
  await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
  list();
  await press("Saved game actions");
  const button = await screen.findByRole("button", { name: "Delete game" });
  expect(button).toBeDisabled();
  expect(
    screen.getByText("The board of this online game is still open. Tap Online in Play to leave it first."),
  ).toBeInTheDocument();
  await act(leaveBoard); // as a tap on Online
  await settle();
  expect(hooks.calls().leave).toBe(1);
  expect(button).toBeEnabled();
  await press("Delete game");
  await press("Delete");
  await waitFor(() => expect(rows.size).toBe(0));
  stop();
});

it("an online game cannot be deleted before its board is left, also when the friend has gone", async () => {
  const { rows, disk, hooks, stop } = await endNotSaved();
  act(() => hooks.friendLeaves());
  await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
  list();
  await press("Saved game actions");
  const button = await screen.findByRole("button", { name: "Delete game" });
  expect(button).toBeDisabled();
  expect(screen.getByText(/^This online game is still open\./)).toBeInTheDocument();
  disk.full = false;
  await act(leaveBoard);
  await settle();
  expect([...rows.values()]).toMatchObject([{ status: "finished", result: "1-0" }]);
  expect(button).toBeEnabled();
  stop();
});

it("a finished game whose board Play shows says to leave it there: Play has no Online button then", async () => {
  const { disk, hooks, stop } = await endNotSaved();
  disk.full = false;
  act(() => hooks.friendLeaves());
  await act(async () => void (await useOnlineSaves.getState().retry()));
  await settle();
  list();
  await press("Saved game actions");
  expect(await screen.findByRole("button", { name: "Delete game" })).toBeDisabled();
  expect(
    screen.getByText("The board of this online game is still open. Go to Play and leave it first."),
  ).toBeInTheDocument();
  stop();
});

/** `n` games against the computer, as Games lists them. */
const computerGames = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `game-${i}`,
    status: "in_progress",
    mode: "vs_engine",
    white: `Player ${i}`,
    black: "Stockfish",
    result: "*",
    termination: null,
    plyCount: 4,
    createdAt: 1,
    updatedAt: 1,
    online: false,
    onlineGameId: null,
    name: null,
  }));

it.each([
  ["computer", (saving: boolean) => useAutosaveStore.setState({ saving })],
  ["online", (saving: boolean) => useOnlineSaves.setState({ saving })], // Its friend moved, or resigned.
] as const)(
  "a game saved while a long list is open goes to the top: every game is listed once (%s)",
  async (start, save) => {
    const all = computerGames(70);
    mockCommands({ gamesList: ({ limit, offset }) => all.slice(offset, offset + limit) as never });
    renderWithMantine(<SavedGames onOpen={() => {}} onSettings={() => {}} start={start} />);
    const listed = () => screen.getAllByRole("button", { name: /^Player/ }).map((b) => b.textContent);
    const inOrder = (n: number) => all.slice(0, n).map((g) => expect.stringContaining(`${g.white} vs`));
    await press("More games");
    await waitFor(() => expect(listed()).toEqual(inOrder(60)));
    // One further down is saved: its last change had failed, and Retry save was pressed.
    act(() => save(true));
    all.unshift(...all.splice(65, 1));
    act(() => save(false));
    await waitFor(() => expect(listed()).toEqual(inOrder(60)));
    expect(listed()[0]).toContain("Player 65 vs");
    await press("More games");
    await waitFor(() => expect(listed()).toEqual(inOrder(70)));
  },
);

it("a page of the list is never added twice, also when Continue cannot save the game first", async () => {
  const all = computerGames(70);
  mockCommands({
    gamesList: ({ limit, offset }) => all.slice(offset, offset + limit) as never,
    gamesGet: () => {
      throw new Error("not reached");
    },
  });
  // As the autosave does when the save that Continue tries again fails.
  useAutosaveStore.setState({
    settle: async () => {
      useAutosaveStore.setState({ saving: true });
      await Promise.resolve();
      useAutosaveStore.setState({ saving: false });
      return false;
    },
  });
  renderWithMantine(<SavedGames onOpen={() => {}} onSettings={() => {}} />);
  await press("More games");
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Player/ })).toHaveLength(60));
  fireEvent.click(screen.getByRole("button", { name: /^Player 40 / }));
  expect(await screen.findByText(/Could not complete that action/)).toBeInTheDocument();
  await settle();
  expect(screen.getAllByRole("button", { name: /^Player/ })).toHaveLength(60);
});

/** An online game (1. e4 e5) stopped by trouble at the relay: it can go on later. */
async function stoppedByTheRelay() {
  const { backend, hooks } = installOnlineMock(new URLSearchParams());
  setOnlineBackend(backend);
  const rows = new Map<string, GameInput>();
  mockCommands({
    settingsSet: () => null,
    gamesList: () =>
      [...rows].map(([onlineGameId, game]) => ({ ...game, id: "a", online: true, onlineGameId })) as never,
    gamesSaveOnline: ({ input, onlineGameId }) => {
      rows.set(onlineGameId, input);
      return "a";
    },
  });
  const stop = startOnlineService();
  await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
  await settle();
  act(() => hooks.friendJoins());
  await settle();
  act(() => void oneBoard().tryMove("e2", "e4"));
  await settle();
  act(() => void hooks.friendMove("e7e5"));
  await settle();
  return { stop, trouble: () => act(() => hooks.end({ kind: "relayError" })) };
}

it.each(["left", "hidden"])(
  "an online game to go on with later cannot be deleted before it is over (%s)",
  async (how) => {
    const { stop, trouble } = await stoppedByTheRelay();
    if (how === "hidden") await act(leaveBoard); // Mid-game: only hides it.
    trouble();
    await settle();
    if (how === "left") await act(leaveBoard);
    const { kept, hidden } = useOnlineStore.getState();
    expect({ kept: kept.length, hidden }).toEqual(
      how === "left" ? { kept: 1, hidden: false } : { kept: 0, hidden: true },
    );
    list();
    await press("Saved game actions");
    expect(await screen.findByRole("button", { name: "Delete game" })).toBeDisabled();
    stop();
  },
);
