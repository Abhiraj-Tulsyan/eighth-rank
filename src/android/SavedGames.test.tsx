import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setOnlineBackend } from "@/features/online/backend";
import { startOnlineService } from "@/features/online/onlineService";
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
