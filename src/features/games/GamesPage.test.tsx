// The Games page: each game's board name and both its ids (short, the whole id on hover, copied
// with a click), the search by name or id, which Rust answers (src-tauri/src/db/games.rs), and
// deleting a game whose board is still open.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGameStore } from "@/features/game/gameStore";
import { setOnlineBackend } from "@/features/online/backend";
import { useOnlineStore } from "@/features/online/onlineStore";
import type { GameInput, GameSummary_Serialize as GameSummary, MockCommandHandlers } from "@/lib/bindings";
import { setClipboardWriter } from "@/lib/clipboard";
import { mockAppCommands } from "@/test/appCommands";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { renderApp } from "@/test/render";
import { PAGE_SIZE } from "./GamesPage";
import { useAutosaveStore } from "./savedGames";

const GAME_ID = "01a272c0-5394-7035-9207-7dcb8bd8ad59";
const ONLINE_ID = "9f86d081884c7d659a2feaa0c55ad015";

function row(id: string, name: string | null, onlineGameId: string | null, white = "You"): GameSummary {
  return {
    id,
    status: "finished",
    mode: onlineGameId ? "two_player" : "vs_engine",
    white,
    black: onlineGameId ? "Friend" : "Stockfish 19 · Level 4",
    result: "1-0",
    termination: null,
    plyCount: 20,
    createdAt: 1,
    updatedAt: 1,
    online: onlineGameId !== null,
    onlineGameId,
    name,
  };
}

const online = row(GAME_ID, "Tuesday blitz", ONLINE_ID);
const computer = row("01a272c0-538d-715d-b08a-703e850873eb", null, null);

/** Starts the app on Games with Rust answering the list with `list` (and `more` commands). */
function start(
  list: (args: { limit: number; offset: number; search: string | null }) => unknown,
  more: Partial<MockCommandHandlers> = {},
) {
  const asked: { limit: number; offset: number; search: string | null }[] = [];
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data",
      database: { ok: true, schemaVersion: 6, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [{ key: "updates.checkOnStart", valueJson: "false" }],
    enginesList: () => [],
    gamesLatestUnfinished: () => null,
    gamesList: (args) => {
      asked.push(args);
      return list(args) as GameSummary[];
    },
    myPuzzlesDueCount: () => 0,
    ...more,
  });
  renderApp("/games");
  return asked;
}

const rows = async () => (await screen.findAllByRole("row")).slice(1);

let copied: string[];
beforeEach(() => {
  copied = [];
  setClipboardWriter(async (text) => void copied.push(text));
});

describe("each game's name and ids", () => {
  it("the board's name, and both ids short: the whole id on hover and to screen readers; a click copies it", async () => {
    start(() => [online, computer]);
    const table = await screen.findByRole("table", { name: "Saved games" });
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    // The first columns as before (Result stays the fourth cell); the name and ids after the moves.
    expect(heads).toEqual(["Played", "White", "Black", "Result", "Moves", "Name and IDs", ""]);
    const [first, second] = (await rows()) as [HTMLElement, HTMLElement];
    expect(within(first).getByTestId("games-name")).toHaveTextContent("Tuesday blitz");
    // The end of each id (a game id starts with the time it was made, the same for many games).
    expect(within(first).getByTestId("games-id")).toHaveTextContent(/^game …8bd8ad59$/);
    expect(within(first).getByTestId("games-online-id")).toHaveTextContent(/^online …c55ad015$/);
    // A game that was not played online: no name, no online game id.
    expect(within(second).queryByTestId("games-name")).toBeNull();
    expect(within(second).queryByTestId("games-online-id")).toBeNull();
    expect(within(second).getByTestId("games-id")).toHaveTextContent(/^game …850873eb$/);
    // The whole id: in the button's name, and on hover.
    const copyOnline = within(first).getByRole("button", { name: `Copy the online game ID ${ONLINE_ID}` });
    await userEvent.hover(copyOnline);
    expect(await screen.findByText(ONLINE_ID)).toBeInTheDocument();
    // A click copies the whole id, and says so.
    fireEvent.click(copyOnline);
    expect(await screen.findByText("Online game ID copied.")).toBeInTheDocument();
    fireEvent.click(within(first).getByRole("button", { name: `Copy the game ID ${GAME_ID}` }));
    expect(await screen.findByText("Game ID copied.")).toBeInTheDocument();
    expect(copied).toEqual([ONLINE_ID, GAME_ID]);
    // The clipboard can refuse: said, nothing else breaks.
    setClipboardWriter(() => Promise.reject(new Error("refused")));
    fireEvent.click(within(second).getByRole("button", { name: `Copy the game ID ${computer.id}` }));
    expect(await screen.findByText("The game ID could not be copied.")).toBeInTheDocument();
  });

  it("no games at all: no search box, and the usual words", async () => {
    start(() => []);
    expect(
      await screen.findByText("No games yet. Games are saved automatically as you play."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("games-search")).toBeNull();
  });
});

describe("the search", () => {
  /** Rust's search, as games.rs does it (any case; name, ids, players). */
  const rust =
    (all: GameSummary[]) =>
    ({ search }: { search: string | null }) =>
      all.filter(
        (g) =>
          !search ||
          [g.name, g.id, g.onlineGameId, g.white, g.black].some((t) =>
            t?.toLowerCase().includes(search.toLowerCase()),
          ),
      );

  it("asks Rust for what was typed once typing stops; none found says so; clearing shows every game", async () => {
    const asked = start(rust([online, computer]));
    const box = await screen.findByRole("textbox", { name: "Search your games" });
    expect(box).toHaveAttribute("placeholder", "Search by name or id");
    await userEvent.type(box, "tues");
    await waitFor(() => expect(asked.at(-1)?.search).toBe("tues"));
    // Asked once for what was typed, not once a letter.
    expect(asked.map((a) => a.search)).toEqual([null, "tues"]);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(within((await rows())[0] as HTMLElement).getByTestId("games-name")).toHaveTextContent(
      "Tuesday blitz",
    );
    // By a piece of an online game id, with spaces around (Rust is asked without them).
    await userEvent.clear(box);
    await userEvent.type(box, "  884c7d  ");
    await waitFor(() => expect(asked.at(-1)?.search).toBe("884c7d"));
    // Nothing found: said; the box stays to change the search.
    await userEvent.clear(box);
    await userEvent.type(box, "zzz");
    expect(await screen.findByTestId("games-none")).toHaveTextContent("No games match “zzz”.");
    expect(screen.getByTestId("games-search")).toBeInTheDocument();
    // Emptied with the keyboard: the box stays, with the focus, and every game comes back.
    await userEvent.clear(box);
    expect(screen.getByRole("textbox", { name: "Search your games" })).toBe(box);
    expect(box).toHaveFocus();
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    expect(box).toHaveFocus();
    // Cleared with its button: every game again.
    await userEvent.type(box, "zzz");
    expect(await screen.findByTestId("games-none")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear the search" }));
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    expect(asked.at(-1)?.search).toBeNull();
  });

  it("an older search answered last never replaces the newer one", async () => {
    const answers = new Map<string | null, (rows: GameSummary[]) => void>();
    start(
      ({ search }) =>
        new Promise<GameSummary[]>((done) => {
          if (search === null) done([online, computer]);
          else answers.set(search, done);
        }),
    );
    const box = await screen.findByRole("textbox", { name: "Search your games" });
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    fireEvent.change(box, { target: { value: "tu" } });
    await waitFor(() => expect(answers.has("tu")).toBe(true));
    fireEvent.change(box, { target: { value: "stock" } });
    await waitFor(() => expect(answers.has("stock")).toBe(true));
    answers.get("stock")?.([computer]);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    // The older search answers now: what is shown stays the newer one's.
    answers.get("tu")?.([online]);
    await new Promise((done) => setTimeout(done, 50));
    const [only] = (await rows()) as [HTMLElement];
    expect(within(only).getByTestId("games-id")).toHaveTextContent("…850873eb");
  });

  it("Show older games goes on with the same search", async () => {
    const many = Array.from({ length: PAGE_SIZE }, (_, i) =>
      row(
        `01a272c0-0000-7000-8000-${String(i).padStart(12, "0")}`,
        "Rahul",
        ONLINE_ID.replace(/.{2}$/, String(10 + (i % 90))),
      ),
    );
    const asked = start(({ search, offset }) =>
      search === "rahul" && offset === 0 ? many : search ? [] : many,
    );
    const box = await screen.findByRole("textbox", { name: "Search your games" });
    await userEvent.type(box, "rahul");
    await waitFor(() => expect(asked.at(-1)?.search).toBe("rahul"));
    fireEvent.click(await screen.findByRole("button", { name: "Show older games" }));
    await waitFor(() =>
      // The first tab lists the games played in 8th Rank (Chess.com games have their own tab).
      expect(asked.at(-1)).toEqual({
        limit: PAGE_SIZE,
        offset: PAGE_SIZE,
        search: "rahul",
        opponent: "here",
      }),
    );
  });
});

describe("deleting a game", () => {
  /** Starts the app with one saved game at most, kept as games.rs keeps it: a save writes its row
   * again when it is gone. */
  function startWithOneRow() {
    const rust = { saved: null as GameInput | null, full: false };
    const save = (input: GameInput) => {
      if (rust.full) throw { kind: "database", message: "database or disk is full" };
      rust.saved = input;
      return GAME_ID;
    };
    let onlineId: string | null = null;
    start(() => (rust.saved ? [row(GAME_ID, null, onlineId)] : []), {
      gamesSave: ({ input }) => save(input),
      gamesSaveOnline: ({ input, onlineGameId }) => {
        onlineId = onlineGameId;
        return save(input);
      },
      gamesDelete: () => {
        rust.saved = null;
        return true;
      },
    });
    return rust;
  }
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
  const game = () => useGameStore.getState();
  const bin = () => screen.findByRole("button", { name: /^Delete the game/ });
  /** Reads the list again, as opening the page does. */
  async function openGames() {
    await userEvent.click(await screen.findByRole("link", { name: /^Learn/ }));
    await userEvent.click(screen.getByRole("link", { name: /^Games/ }));
  }
  async function deleteIt() {
    await userEvent.click(await bin());
    const dialog = await screen.findByRole("dialog", { name: "Delete this game?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText(/^No games yet/)).toBeInTheDocument();
  }

  it("the game on the Play board does not come back: not with the computer's answer, not by going on", async () => {
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    act(() => {
      game().startGame({ color: "white", level: 3 });
      game().tryMove("e2", "e4");
    });
    const asked = game().generation; // The computer thinks about 1.e4 while Games is open.
    await waitFor(() => expect(game().savedId).toBe(GAME_ID));
    await openGames();
    await deleteIt();
    act(() => void game().applyComputerMove("e7e5", asked));
    act(() => void game().tryMove("g1", "f3"));
    await settle();
    expect(rust.saved).toBeNull();
  });

  it("nor does a game whose last save failed: there is nothing left to retry", async () => {
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    act(() => {
      game().startFriendGame({ timeControl: null, turnBoard: false });
      game().tryMove("e2", "e4");
    });
    await waitFor(() => expect(game().savedId).toBe(GAME_ID));
    rust.full = true;
    act(() => void game().tryMove("e7", "e5"));
    await waitFor(() => expect(useAutosaveStore.getState().error).toContain("disk is full"));
    rust.full = false;
    await openGames();
    await deleteIt();
    await settle();
    expect(screen.queryByText("Previous game not saved")).toBeNull();
    act(() => useAutosaveStore.getState().retryPrevious());
    await settle();
    expect(rust.saved).toBeNull();
  });

  it("nor does an earlier game whose end was not saved, once another game is on the board", async () => {
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    act(() => {
      game().startGame({ color: "white", level: 3 });
      game().tryMove("e2", "e4");
    });
    await waitFor(() => expect(game().savedId).toBe(GAME_ID));
    rust.full = true;
    act(() => game().resign());
    await waitFor(() => expect(useAutosaveStore.getState().error).toContain("disk is full"));
    rust.full = false;
    act(() => game().startGame({ color: "white", level: 3 }));
    expect(await screen.findByText("Previous game not saved")).toBeInTheDocument();
    await openGames();
    await deleteIt();
    await waitFor(() => expect(screen.queryByText("Previous game not saved")).toBeNull());
    act(() => useAutosaveStore.getState().retryPrevious());
    await settle();
    expect(rust.saved).toBeNull();
  });

  it("nor does an online game whose end was not saved, once a rematch is on its board", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    await settle();
    act(() => hooks.friendJoins());
    await settle();
    act(() => void oneBoard().tryMove("e2", "e4"));
    await settle();
    act(() => void hooks.friendMove("e7e5"));
    await waitFor(() => expect(rust.saved?.plyCount).toBe(2));
    rust.full = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    act(() => hooks.friendResigns());
    await settle();
    act(() => hooks.friendOffersRematch());
    await settle();
    act(() => oneBoard().answerRematch(true));
    await waitFor(() => expect(oneBoard().session?.game).toBe(2));
    rust.full = false;
    await openGames();
    await deleteIt();
    // The rematch's first move: a game is saved from its second move on, so nothing is saved now.
    const white = oneBoard().session?.you === "white";
    act(() => void (white ? oneBoard().tryMove("d2", "d4") : hooks.friendMove("d2d4")));
    await settle();
    expect(rust.saved).toBeNull();
  });

  it("an online result that could not be saved is shown once its board is left, and Retry save keeps it", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    await settle();
    act(() => hooks.friendJoins());
    await settle();
    act(() => void oneBoard().tryMove("e2", "e4"));
    await settle();
    act(() => void hooks.friendMove("e7e5"));
    await waitFor(() => expect(rust.saved?.plyCount).toBe(2));
    rust.full = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    act(() => hooks.friendResigns());
    await settle();
    await act(() => oneBoard().leave());
    expect(await screen.findByText("Previous game not saved")).toBeInTheDocument();
    expect(rust.saved).toMatchObject({ status: "in_progress", result: "*" });
    rust.full = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(screen.queryByText("Previous game not saved")).toBeNull());
    expect(rust.saved).toMatchObject({ status: "finished", result: "1-0" });
  });

  it("an online game that can go on cannot be deleted, not even with its board gone", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    await settle();
    act(() => hooks.friendJoins());
    await settle();
    act(() => void oneBoard().tryMove("e2", "e4"));
    await settle();
    act(() => void hooks.friendMove("e7e5"));
    await waitFor(() => expect(rust.saved?.plyCount).toBe(2));
    act(() => hooks.end({ kind: "relayError" }));
    await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
    await act(() => useOnlineStore.getState().leave(oneBoard().gameId as string));
    expect(useOnlineStore.getState().kept).toHaveLength(1);
    await openGames();
    expect(await bin()).toBeDisabled();
  });

  it("an online game can be deleted once its board is left, not before", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const rust = startWithOneRow();
    await screen.findByText(/^No games yet/);
    await act(() => oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    await settle();
    act(() => hooks.friendJoins());
    await settle();
    act(() => void oneBoard().tryMove("e2", "e4"));
    await settle();
    act(() => void hooks.friendMove("e7e5"));
    await waitFor(() => expect(rust.saved?.plyCount).toBe(2));
    await openGames();
    expect(await bin()).toBeDisabled();
    expect(await bin()).toHaveAttribute(
      "title",
      "This online game is still open. Go back to it, finish it and leave its board first.",
    );
    // Over, and the friend gone: a new name for the board still saves the game again.
    act(() => oneBoard().resign());
    await settle();
    act(() => hooks.friendLeaves());
    await waitFor(() => expect(oneBoard().session?.ended).not.toBeNull());
    expect(await bin()).toBeDisabled();
    await act(() => useOnlineStore.getState().leave(oneBoard().gameId as string));
    expect(await bin()).toBeEnabled();
    await deleteIt();
    await settle();
    expect(rust.saved).toBeNull();
  });
});
