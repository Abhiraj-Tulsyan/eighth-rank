// Chess.com games in 8th Rank: connecting an account in Settings (only after "Is this you?"),
// the Chess.com tab in Games (Sync), and disconnecting. Rust is stood in for by a small fake that
// keeps what the real commands keep (src-tauri/src/db/imports.rs, tested there).
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  ChesscomGame_Serialize as ChesscomGame,
  ChesscomLeftOut,
  ChesscomMonth,
  ChesscomSyncPlan_Serialize as ChesscomSyncPlan,
  GameAccount_Serialize as GameAccount,
  GameSummary_Serialize as GameSummary,
  ImportedGame_Deserialize as ImportedGame,
  Marker,
} from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { chesscomGame, erikLookup, SCHOLARS_MATE_END } from "@/test/chesscomFixtures";
import { renderApp } from "@/test/render";
import { chesscomDetails } from "./chesscomGames";
import {
  longDay,
  NOT_YET,
  SAVE_CHUNK,
  type SyncResult,
  syncMessage,
  timeControlLabel,
  useChesscomStore,
} from "./chesscomStore";

const ERIK = "41474230";

type Fetched = { games: ChesscomGame[]; leftOut?: ChesscomLeftOut[] };

/** Rust, as far as these screens see it. */
function fakeRust(
  start: {
    account?: GameAccount | null;
    newGames?: () => Fetched | Promise<Fetched>;
    /**
     * Chess.com's archive instead of `newGames`: a sync gets the games after the newest one kept,
     * in Rust's order (by when they ended, then by id).
     */
    archive?: ChesscomGame[];
    /** Whether the save with this number (from 1) fails, as a full disk would. */
    saveFails?: (n: number) => boolean;
    lookup?: (username: string) => ReturnType<typeof erikLookup> | Promise<ReturnType<typeof erikLookup>>;
    /** The account's name now, when a sync finds it renamed on Chess.com. */
    renamedTo?: string;
    /** What the sync plan says besides the months (its reach, a gap). */
    plan?: Partial<ChesscomSyncPlan>;
  } = {},
) {
  let account = start.account ?? null;
  const saved: ImportedGame[] = [];
  // The account each game was brought in for (a game put in by a test is Erik's).
  const owners = new Map<string, string>();
  const ownerOf = (g: ImportedGame) => owners.get(g.sourceId) ?? ERIK;
  const calls = {
    lookups: [] as string[],
    connects: [] as { accountId: string; username: string; games: ImportedGame[]; marker: Marker | null }[],
    saves: [] as { accountId: string; games: ImportedGame[]; marker: Marker | null }[],
    disconnects: [] as boolean[],
    months: [] as ChesscomMonth[],
  };
  const keep = (games: ImportedGame[], marker: Marker | null) => {
    let added = 0;
    for (const g of games) {
      if (saved.some((s) => s.sourceId === g.sourceId)) continue;
      saved.push(g);
      if (account) owners.set(g.sourceId, account.accountId);
      added += 1;
    }
    const later =
      account?.lastEndTime == null ||
      (marker !== null && account.lastEndTime < marker.endTime) ||
      (marker !== null &&
        account.lastEndTime === marker.endTime &&
        (account.lastGameId ?? "") < marker.gameId);
    if (account && marker && later)
      account = { ...account, lastEndTime: marker.endTime, lastGameId: marker.gameId };
    return { added, already: games.length - added };
  };
  const summary = (g: ImportedGame, i: number): GameSummary => ({
    id: `01a272c0-0000-7000-8000-00000000000${i}`,
    status: g.input.status,
    mode: g.input.mode,
    white: g.input.white,
    black: g.input.black,
    result: g.input.result,
    termination: g.input.termination ?? null,
    plyCount: g.input.plyCount,
    createdAt: g.startTime,
    updatedAt: g.endTime,
    online: false,
    onlineGameId: null,
    name: null,
    source: "chesscom",
    sourceId: g.sourceId,
    sourceDetailsJson: g.input.engineSetupJson ?? undefined,
  });
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data",
      database: { ok: true, schemaVersion: 7, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [{ key: "updates.checkOnStart", valueJson: "false" }],
    enginesList: () => [],
    gamesLatestUnfinished: () => null,
    myPuzzlesDueCount: () => 0,
    gamesList: ({ opponent }) => (opponent === "chesscom" ? saved.map(summary).reverse() : []),
    importsAccount: () => account,
    chesscomLookup: ({ username }) => {
      calls.lookups.push(username);
      if (start.lookup) return start.lookup(username);
      if (username.toLowerCase() !== "erik")
        throw {
          kind: "import",
          message: `No Chess.com player called ${username}, or the account was closed.`,
        };
      return erikLookup();
    },
    chesscomConnect: ({ accountId, username, games, marker }) => {
      calls.connects.push({ accountId, username, games, marker });
      // The same account again (renamed) keeps where its sync was.
      const same = account?.accountId === accountId ? account : null;
      account = {
        source: "chesscom",
        accountId,
        username,
        lastEndTime: same?.lastEndTime ?? null,
        lastGameId: same?.lastGameId ?? null,
        connectedAt: same?.connectedAt ?? Date.UTC(2026, 11, 19),
        syncedAt: Date.UTC(2026, 11, 19),
      };
      // As Rust: the same account under a new name only takes the name.
      return same ? { added: 0, already: 0 } : keep(games, marker);
    },
    chesscomSyncPlan: async () => {
      if (!account) throw { kind: "import", message: "Connect your Chess.com account in Settings first." };
      const monthOf = (ms: number) => ({
        year: new Date(ms).getUTCFullYear(),
        month: new Date(ms).getUTCMonth() + 1,
      });
      // As Rust: the archive's months from the newest kept game's month on, oldest first; else one month.
      const months = start.archive
        ? [
            ...new Map(
              start.archive.map((g) => [JSON.stringify(monthOf(g.endTime)), monthOf(g.endTime)]),
            ).values(),
          ]
            .filter((m) => {
              const kept = account?.lastEndTime == null ? null : monthOf(account.lastEndTime);
              return !kept || m.year * 12 + m.month >= kept.year * 12 + kept.month;
            })
            .sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month))
        : [{ year: 2026, month: 12 }];
      return {
        accountId: account.accountId,
        username: start.renamedTo ?? account.username,
        renamedTo: start.renamedTo ?? null,
        fromTime: 0,
        gapFrom: null,
        months,
        ...start.plan,
      };
    },
    chesscomMonthGames: async ({ accountId, month }) => {
      calls.months.push(month);
      if (account?.accountId !== accountId)
        throw {
          kind: "import",
          message:
            "Another Chess.com account was connected during the sync, so nothing was saved. Sync again.",
        };
      if (start.archive) {
        // As Rust: the month's games after the newest one kept, by when they ended, then by id.
        const after = account?.lastEndTime ?? null;
        const kept = account?.lastGameId ?? "";
        const games = start.archive.filter((g) => {
          const d = new Date(g.endTime);
          const inMonth = d.getUTCFullYear() === month.year && d.getUTCMonth() + 1 === month.month;
          return (
            inMonth && (after === null || g.endTime > after || (g.endTime === after && g.sourceId > kept))
          );
        });
        return { games, leftOut: [] };
      }
      const found: Fetched = await (start.newGames ?? (() => ({ games: [] })))();
      return { games: found.games, leftOut: found.leftOut ?? [] };
    },
    chesscomSave: ({ accountId, games, marker }) => {
      calls.saves.push({ accountId, games, marker });
      if (start.saveFails?.(calls.saves.length))
        throw { kind: "database", message: "database error: disk full" };
      if (account?.accountId !== accountId)
        throw {
          kind: "import",
          message:
            "Another Chess.com account was connected during the sync, so nothing was saved. Sync again.",
        };
      return keep(games, marker);
    },
    importsDisconnect: ({ removeGames }) => {
      calls.disconnects.push(removeGames);
      // As Rust: only the games brought in for this account go.
      const gone = removeGames ? saved.filter((g) => ownerOf(g) === account?.accountId) : [];
      for (const g of gone) saved.splice(saved.indexOf(g), 1);
      account = null;
      return gone.length;
    },
  });
  return {
    calls,
    saved,
    account: () => account,
    setAccount: (a: GameAccount | null) => {
      account = a;
    },
  };
}

const connected: GameAccount = {
  source: "chesscom",
  accountId: ERIK,
  username: "Erik",
  lastEndTime: SCHOLARS_MATE_END,
  lastGameId: "live/150000001",
  connectedAt: Date.UTC(2026, 11, 1),
  syncedAt: Date.UTC(2026, 11, 18),
};

/** A game as the window saved it (for the fake's list). */
const keptGame = (g: ChesscomGame): ImportedGame => ({
  input: {
    status: "finished",
    mode: "analysis",
    white: "Erik",
    black: "Mira",
    pgn: g.pgn,
    result: "1-0",
    plyCount: 7,
  },
  sourceId: g.sourceId,
  startTime: g.endTime,
  endTime: g.endTime,
});

async function lookUp(name: string) {
  await userEvent.type(await screen.findByLabelText("Your Chess.com username"), `${name}{Enter}`);
  return screen.findByTestId("chesscom-found");
}

describe("connecting a Chess.com account in Settings", () => {
  it("shows who the name belongs to and saves nothing until “Yes, that's me”; then only the latest game", async () => {
    const rust = fakeRust();
    renderApp("/settings#accounts");
    await userEvent.type(await screen.findByLabelText("Your Chess.com username"), " erik ");
    fireEvent.click(screen.getByRole("button", { name: "Find" }));

    const card = await screen.findByTestId("chesscom-found");
    expect(rust.calls.lookups).toEqual(["erik"]);
    expect(within(card).getByText("Is this you?")).toBeVisible();
    expect(within(card).getByTestId("chesscom-found-name")).toHaveTextContent("Erik");
    expect(within(card).getByTestId("chesscom-found-ratings")).toHaveTextContent(
      "Rapid 1492 · Blitz 1301 · Daily 1028",
    );
    expect(within(card).getByTestId("chesscom-found-latest")).toHaveTextContent(
      /^Latest: Won Erik vs Mira · Checkmate — White wins · Blitz 3\+2 · /,
    );
    expect(within(card).getByTestId("chesscom-found-next")).toHaveTextContent(
      "Your last game comes in now. New ones come with Sync as you play.",
    );
    expect(rust.calls.connects, "nothing is saved before the answer").toEqual([]);

    fireEvent.click(within(card).getByRole("button", { name: "Yes, that's me" }));
    expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
      "Connected. Your last game is in Games, under Chess.com.",
    );
    expect(rust.calls.connects).toHaveLength(1);
    const [connect] = rust.calls.connects;
    expect(connect?.accountId).toBe(ERIK);
    expect(connect?.username).toBe("Erik");
    expect(connect?.games.map((g) => g.sourceId)).toEqual(["live/150000001"]);
    expect(connect?.marker).toEqual({ endTime: SCHOLARS_MATE_END, gameId: "live/150000001" });
    // Its opening, from the list Learn → Openings shows.
    expect(chesscomDetails(connect?.games[0]?.input.engineSetupJson)?.opening).toBe(
      "King's Pawn Game: Wayward Queen Attack",
    );
    expect(screen.getByTestId("chesscom-connected")).toHaveTextContent("Connected as Erik");
  });

  it("a latest game 8th Rank does not keep is named so; connecting saves nothing but starts after it", async () => {
    const variant = chesscomGame({ sourceId: "live/150000003", rules: "chess960" });
    const rust = fakeRust({ lookup: () => erikLookup({ latest: variant }) });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-latest")).toHaveTextContent(
      /^Latest: Erik vs Mira · Chess960 · Blitz 3\+2 · /,
    );
    expect(within(card).getByTestId("chesscom-found-next")).toHaveTextContent(
      "No standard chess game this month (variants do not come in).",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Yes, that's me" }));
    expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
      "Connected. New games come with Sync in Games.",
    );
    expect(rust.calls.connects[0]?.games).toEqual([]);
    expect(rust.calls.connects[0]?.marker).toEqual({ endTime: variant.endTime, gameId: "live/150000003" });
  });

  it("a player with no finished game yet: Sync brings every game from now on", async () => {
    const rust = fakeRust({ lookup: () => erikLookup({ latest: null }) });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-latest")).toHaveTextContent(
      "No finished games on Chess.com yet.",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Yes, that's me" }));
    expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
      "Connected. New games come with Sync in Games.",
    );
    expect(rust.calls.connects[0]).toMatchObject({ games: [], marker: null });
  });

  it("the name field lets go of the keyboard when the lookup starts (on a phone it would cover the card)", async () => {
    fakeRust();
    renderApp("/settings#accounts");
    const box = await screen.findByLabelText("Your Chess.com username");
    await userEvent.type(box, "erik");
    expect(box).toHaveFocus();
    await userEvent.type(box, "{Enter}");
    await screen.findByTestId("chesscom-found");
    expect(box).not.toHaveFocus();
  });

  it("connecting brings the last games of the newest month (30 here), and says so", async () => {
    const recent = Array.from({ length: 30 }, (_, i) =>
      chesscomGame({ sourceId: `live/${150000100 + i}`, endTime: SCHOLARS_MATE_END + i * 1000 }),
    );
    const rust = fakeRust({ lookup: () => erikLookup({ latest: recent[29], recent }) });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-next")).toHaveTextContent(
      "Your last 30 games come in now. New ones come with Sync as you play.",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Yes, that's me" }));
    expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
      "Connected. Your last 30 games are in Games, under Chess.com.",
    );
    expect(
      await screen.findByText("Your last 30 games are in Games. New games come with Sync as you play."),
    ).toBeVisible();
    expect(rust.calls.connects[0]?.games).toHaveLength(30);
    // The next sync starts after the newest of them.
    expect(rust.calls.connects[0]?.marker).toEqual({
      endTime: SCHOLARS_MATE_END + 29_000,
      gameId: "live/150000129",
    });
  });

  it("“No, change it” leaves nothing behind", async () => {
    const rust = fakeRust();
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    fireEvent.click(within(card).getByRole("button", { name: "No, change it" }));
    expect(screen.queryByTestId("chesscom-found")).toBeNull();
    expect(screen.getByLabelText("Your Chess.com username")).toHaveValue("");
    expect(rust.calls.connects).toEqual([]);
  });

  it("a name nobody has says so, and shows no card", async () => {
    fakeRust();
    renderApp("/settings#accounts");
    await userEvent.type(await screen.findByLabelText("Your Chess.com username"), "nobody_here{Enter}");
    expect(await screen.findByTestId("chesscom-error")).toHaveTextContent(
      "No Chess.com player called nobody_here, or the account was closed.",
    );
    expect(screen.queryByTestId("chesscom-found")).toBeNull();
  });

  it("an account renamed on Chess.com is looked up by its new name and goes on where its sync was", async () => {
    const rust = fakeRust({ account: { ...connected, username: "erik_old" } });
    renderApp("/settings#accounts");
    fireEvent.click(await screen.findByRole("button", { name: "Change username" }));
    expect(screen.getByTestId("chesscom-changing")).toBeVisible();
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-next")).toHaveTextContent(
      "Already connected as erik_old: your games stay, and Sync goes on from where it was.",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Yes, that's me" }));
    expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
      "Your Chess.com account is now called Erik. Your games stay, and Sync goes on from where it was.",
    );
    expect(rust.account()).toMatchObject({ username: "Erik", lastGameId: "live/150000001" });
    expect(screen.getByTestId("chesscom-connected")).toHaveTextContent("Connected as Erik");
  });

  it("another account takes the place of the one connected, whose games stay", async () => {
    fakeRust({
      account: { ...connected, accountId: "99", username: "Mira" },
    });
    renderApp("/settings#accounts");
    fireEvent.click(await screen.findByRole("button", { name: "Change username" }));
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-next")).toHaveTextContent(
      "It replaces Mira; their games stay.",
    );
  });

  it("disconnecting keeps the games unless asked to remove them too, ticked each time anew", async () => {
    for (const remove of [false, true]) {
      const rust = fakeRust({ account: connected });
      rust.saved.push(keptGame(chesscomGame()), keptGame(chesscomGame({ sourceId: "live/2" })));
      const view = renderApp("/settings#accounts");
      // Ticked, then "Keep it": the next time the box is clear again.
      fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
      const box = await screen.findByLabelText("Also remove the games brought in from Chess.com");
      fireEvent.click(box);
      expect(box).toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
      expect(
        await screen.findByLabelText("Also remove the games brought in from Chess.com"),
      ).not.toBeChecked();

      if (remove) fireEvent.click(screen.getByLabelText("Also remove the games brought in from Chess.com"));
      fireEvent.click(await screen.findByTestId("chesscom-disconnect"));
      expect(await screen.findByTestId("chesscom-notice")).toHaveTextContent(
        remove
          ? "Disconnected. 2 games from Chess.com removed."
          : "Disconnected. The games brought in from Chess.com stay in Games.",
      );
      expect(rust.calls.disconnects).toEqual([remove]);
      expect(await screen.findByLabelText("Your Chess.com username")).toBeVisible();
      view.unmount();
      useChesscomStore.setState(useChesscomStore.getInitialState());
    }
  });

  it("while a sync runs, the account is not changed or disconnected", async () => {
    fakeRust({ account: connected });
    renderApp("/settings#accounts");
    await screen.findByTestId("chesscom-connected");
    useChesscomStore.setState({ syncing: true });
    expect(await screen.findByTestId("chesscom-syncing")).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Change username" })).toBeDisabled();
  });
});

describe("the Chess.com tab in Games", () => {
  it("without an account, leads to Settings to connect one", async () => {
    fakeRust();
    const { router } = renderApp("/games#chesscom");
    expect(await screen.findByTestId("chesscom-connect-first")).toHaveTextContent(
      "Connect your Chess.com account to get your Chess.com games.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect in Settings" }));
    await waitFor(() => expect(router.state.location.hash).toBe("accounts"));
    expect(router.state.location.pathname).toBe("/settings");
    expect(await screen.findByLabelText("Your Chess.com username")).toBeVisible();
  });

  it("Sync brings in the new games, says what it did, and lists them with what Chess.com says", async () => {
    const newer = SCHOLARS_MATE_END + 60_000;
    const rust = fakeRust({
      account: connected,
      newGames: () => ({
        games: [
          chesscomGame({ sourceId: "live/150000002", endTime: newer }),
          chesscomGame({ sourceId: "live/150000003", endTime: newer + 1000, rules: "chess960" }),
        ],
        // A game Rust could not read (no moves), the newest of all.
        leftOut: [{ sourceId: "live/150000004", endTime: newer + 2000 }],
      }),
    });
    renderApp("/games#chesscom");
    expect(await screen.findByTestId("chesscom-account")).toHaveTextContent("Chess.com: Erik");
    expect(await screen.findByTestId("games-none")).toHaveTextContent("No Chess.com games here yet.");

    fireEvent.click(screen.getByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent(
      "1 new game. 2 games were left out: a chess variant such as Chess960, an aborted game, or a game 8th Rank could not read.",
    );
    expect(rust.calls.saves).toEqual([
      {
        // For the account the games were fetched for.
        accountId: ERIK,
        games: [expect.objectContaining({ sourceId: "live/150000002" })],
        // Games left out are never asked for again: the next sync starts after them.
        marker: { endTime: newer + 2000, gameId: "live/150000004" },
      },
    ]);
    const row = (await screen.findAllByRole("row"))[1] as HTMLElement;
    expect(within(row).getByTestId("games-chesscom-kind")).toHaveTextContent("Blitz 3+2");
    expect(row).toHaveTextContent("Erik (1301)");
    expect(row).toHaveTextContent("Mira (1288)");
    expect(within(row).getByTestId("games-accuracy")).toHaveTextContent("Accuracy 91.5 · 40.3");
    expect(within(row).getByTestId("games-opening")).toHaveTextContent(
      "King's Pawn Game: Wayward Queen Attack",
    );
    expect(within(row).getByTestId("games-chesscom-id")).toHaveTextContent("chess.com …50000002");
    // Played on Chess.com: analysed here, never continued.
    expect(within(row).getByRole("button", { name: /Analyse/ })).toBeVisible();
    expect(within(row).queryByRole("button", { name: /^(Open|Continue)$/ })).toBeNull();
  });

  it("after disconnecting with the games kept, they are still listed under the way to connect again", async () => {
    const rust = fakeRust();
    rust.saved.push(keptGame(chesscomGame()));
    renderApp("/games#chesscom");
    expect(await screen.findByTestId("chesscom-connect-first")).toBeVisible();
    expect(await screen.findByTestId("games-chesscom-id")).toHaveTextContent("chess.com …50000001");
  });

  it("with no account and no game, only the way to connect", async () => {
    fakeRust();
    renderApp("/games#chesscom");
    expect(await screen.findByTestId("chesscom-connect-first")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.queryByTestId("games-none")).toBeNull();
  });

  it("a sync that fails says why", async () => {
    fakeRust({
      account: connected,
      newGames: () => {
        throw { kind: "import", message: "Chess.com is busy right now. Try again in a minute." };
      },
    });
    renderApp("/games#chesscom");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-error")).toHaveTextContent(
      "Chess.com games could not be synced: Chess.com is busy right now. Try again in a minute.",
    );
  });

  it("the first tab lists only the games played in 8th Rank", async () => {
    fakeRust({ account: connected });
    renderApp("/games");
    expect(await screen.findByRole("tab", { name: "Played in 8th Rank", selected: true })).toBeVisible();
    expect(await screen.findByTestId("games-none")).toHaveTextContent("No games yet.");
  });
});

describe("a sync", () => {
  /**
   * 2,005 games after the kept one, a second apart as Chess.com times them (whole seconds), except
   * that the 1,000th and 1,001st end in the same second: right where the first save ends.
   */
  const longGap = () =>
    Array.from({ length: 2005 }, (_, i) =>
      chesscomGame({
        sourceId: `live/${i + 1}`,
        endTime: SCHOLARS_MATE_END + 1000 * (1 + (i === 1000 ? 999 : i)),
      }),
    );

  it("saves a long gap in pieces of 1,000, each moving the next sync's start forward", async () => {
    expect(SAVE_CHUNK).toBe(1000);
    const many = longGap();
    const rust = fakeRust({ account: connected, newGames: () => ({ games: many }) });
    await useChesscomStore.getState().load();
    const result = await useChesscomStore.getState().sync();
    expect(result).toEqual({ added: 2005, already: 0, skipped: 0, renamedTo: null, gap: null });
    expect(rust.calls.saves.map((s) => [s.games.length, s.marker?.gameId])).toEqual([
      [1000, "live/1000"],
      [1000, "live/2000"],
      [5, "live/2005"],
    ]);
    expect(rust.account()?.lastGameId).toBe("live/2005");
  });

  it("stopped part way, the next sync brings every game left exactly once, ties at the cut too", async () => {
    const archive = longGap();
    const rust = fakeRust({ account: connected, archive, saveFails: (n) => n === 2 });
    await useChesscomStore.getState().load();
    await expect(useChesscomStore.getState().sync()).rejects.toMatchObject({
      message: "database error: disk full",
    });
    // The first 1,000 are kept, and the next sync starts after the 1,000th...
    expect(rust.saved).toHaveLength(1000);
    expect(rust.account()?.lastGameId).toBe("live/1000");
    // ...which ended in the same second as the 1,001st: that one still comes.
    const result = await useChesscomStore.getState().sync();
    expect(result.added).toBe(1005);
    const ids = rust.saved.map((g) => g.sourceId);
    expect(new Set(ids).size).toBe(2005);
    expect(ids).toContain("live/1001");
    expect(rust.account()?.lastGameId).toBe("live/2005");
  });

  it("follows a renamed account: its games are still the account's own", async () => {
    const rust = fakeRust({
      account: connected,
      renamedTo: "Erik_The_Red",
      newGames: () => ({
        games: [chesscomGame({ white: { username: "Erik_The_Red", rating: 1310, result: "win" } })],
      }),
    });
    await useChesscomStore.getState().load();
    const result = await useChesscomStore.getState().sync();
    expect(syncMessage(result)).toBe("Your Chess.com account is now called Erik_The_Red. 1 new game.");
    expect(chesscomDetails(rust.calls.saves[0]?.games[0]?.input.engineSetupJson)?.playerColor).toBe("white");
  });

  it("never saves into an account connected while the games were fetched", async () => {
    const rust = fakeRust({
      account: connected,
      newGames: () => {
        // Mira is connected in Settings while Erik's games are on their way.
        rust.setAccount({
          ...connected,
          accountId: "99",
          username: "Mira",
          lastEndTime: null,
          lastGameId: null,
        });
        return { games: [chesscomGame({ sourceId: "live/150000002" })] };
      },
    });
    await useChesscomStore.getState().load();
    await expect(useChesscomStore.getState().sync()).rejects.toMatchObject({
      message: "Another Chess.com account was connected during the sync, so nothing was saved. Sync again.",
    });
    expect(rust.saved).toEqual([]);
    expect(rust.account()).toMatchObject({ accountId: "99", lastGameId: null });
    expect(useChesscomStore.getState()).toMatchObject({ syncing: false, account: { username: "Mira" } });
  });

  it("with nothing new still marks the sync done", async () => {
    const rust = fakeRust({ account: connected });
    await useChesscomStore.getState().load();
    expect(syncMessage(await useChesscomStore.getState().sync())).toBe("No new games.");
    expect(rust.calls.saves).toEqual([{ accountId: ERIK, games: [], marker: null }]);
    expect(useChesscomStore.getState().syncing).toBe(false);
  });
});

describe("words", () => {
  it.each<[SyncResult, string]>([
    [{ added: 0, already: 0, skipped: 0, renamedTo: null }, "No new games."],
    [{ added: 1, already: 2, skipped: 0, renamedTo: null }, "1 new game."],
    [
      { added: 1200, already: 0, skipped: 1, renamedTo: null },
      `${(1200).toLocaleString()} new games. 1 game was left out: a chess variant such as Chess960, an aborted game, or a game 8th Rank could not read.`,
    ],
  ])("%o: %s", (result, text) => expect(syncMessage(result)).toBe(text));

  it.each([
    ["180+2", "3+2"],
    ["600", "10+0"],
    ["60", "1+0"],
    ["30", "30s"],
    ["1/86400", "1 day a move"],
    ["1/259200", "3 days a move"],
    ["odd", "odd"],
  ])("time control %s reads %s", (tc, label) => expect(timeControlLabel(tc)).toBe(label));
});

describe("the “Is this you?” card is only ever for the name looked up", () => {
  it("editing the name takes the card away: Yes can never connect a name not looked up", async () => {
    const rust = fakeRust();
    renderApp("/settings#accounts");
    await lookUp("erik");
    await userEvent.type(screen.getByLabelText("Your Chess.com username"), "x");
    expect(screen.queryByTestId("chesscom-found")).toBeNull();
    expect(screen.queryByRole("button", { name: "Yes, that's me" })).toBeNull();
    expect(rust.calls.connects).toEqual([]);
  });

  it("a slow answer to a lookup given up on never brings its card back", async () => {
    let answer: (found: ReturnType<typeof erikLookup>) => void = () => undefined;
    fakeRust({ lookup: () => new Promise((resolve) => (answer = resolve)) });
    renderApp("/settings#accounts");
    const box = await screen.findByLabelText("Your Chess.com username");
    await userEvent.type(box, "erik{Enter}");
    // While Chess.com is answering, the name is changed: that lookup is out of date.
    await userEvent.type(box, "x");
    answer(erikLookup());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("chesscom-found")).toBeNull();
    expect(screen.getByRole("button", { name: "Find" })).toBeEnabled();
  });

  it("a closed account says so before anything is connected", async () => {
    fakeRust({
      lookup: () => {
        const found = erikLookup();
        return { ...found, player: { ...found.player, status: "closed:fair_play_violations" } };
      },
    });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-found-closed")).toHaveTextContent(
      "Chess.com closed this account for breaking its fair-play rules.",
    );
  });

  it.each([
    ["XE", "England"],
    ["XS", "Scotland"],
    ["XX", "International"],
    ["IN", "India"],
    ["XI", null],
  ])("country %s shows as %s", async (code, name) => {
    fakeRust({
      lookup: () => {
        const found = erikLookup();
        return { ...found, player: { ...found.player, country: code } };
      },
    });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    const line = within(card).getByText(/^Erik Allebest/);
    // Name, country and when they joined, on one line; a code nobody knows is not shown.
    expect(line).toHaveTextContent(name ? `Erik Allebest · ${name} · joined` : /^Erik Allebest · joined /);
  });
});

describe("disconnecting with the games removed", () => {
  it("removes only the games brought in for that account, never another account's", async () => {
    const mira = { ...connected, accountId: "99", username: "Mira", lastEndTime: null, lastGameId: null };
    const rust = fakeRust({
      account: mira,
      newGames: () => ({ games: [chesscomGame({ sourceId: "live/77" })] }),
    });
    // Erik's two games, brought in when Erik was connected, are still in Games.
    rust.saved.push(keptGame(chesscomGame()), keptGame(chesscomGame({ sourceId: "live/2" })));
    await useChesscomStore.getState().load();
    await useChesscomStore.getState().sync();
    expect(rust.saved.map((g) => g.sourceId)).toEqual(["live/150000001", "live/2", "live/77"]);
    expect(await useChesscomStore.getState().disconnect(true)).toBe(1);
    expect(rust.saved.map((g) => g.sourceId)).toEqual(["live/150000001", "live/2"]);
  });
});

describe("a sync goes on while Games is left or its tab changed", () => {
  it("the Chess.com tab shown when it ends still says how it ended, and lists the new games", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    fakeRust({
      account: connected,
      // Chess.com answers only when the test lets it.
      newGames: () => held.then(() => ({ games: [chesscomGame({ sourceId: "live/150000002" })] })),
    });
    const { router } = renderApp("/games#chesscom");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    await waitFor(() => expect(useChesscomStore.getState().syncing).toBe(true));
    // Away to the other tab and back while it runs: a new Chess.com tab is shown.
    fireEvent.click(screen.getByRole("tab", { name: "Played in 8th Rank" }));
    await waitFor(() => expect(router.state.location.hash).toBe(""));
    fireEvent.click(screen.getByRole("tab", { name: "Chess.com" }));
    await screen.findByTestId("chesscom-account");
    expect(screen.queryByTestId("games-chesscom-id")).toBeNull();
    release();
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent("1 new game.");
    expect(await screen.findByTestId("games-chesscom-id")).toHaveTextContent("chess.com …50000002");
  });
});

describe("a sync reads one month at a time, at most the last two", () => {
  /** A game ended on that day (UTC, noon). */
  const on = (id: string, y: number, m: number, d: number) =>
    chesscomGame({ sourceId: id, endTime: Date.UTC(y, m - 1, d, 12) });

  it("reads and saves the months oldest first, each before asking for the next", async () => {
    const archive = [on("live/11", 2026, 11, 25), on("live/12", 2026, 12, 2), on("live/13", 2026, 12, 9)];
    const rust = fakeRust({ account: { ...connected, lastEndTime: Date.UTC(2026, 10, 20, 12) }, archive });
    await useChesscomStore.getState().load();
    const result = await useChesscomStore.getState().sync();
    expect(result.added).toBe(3);
    expect(rust.calls.months).toEqual([
      { year: 2026, month: 11 },
      { year: 2026, month: 12 },
    ]);
    // One save per month, each moving the next sync's start to that month's newest game.
    expect(rust.calls.saves.map((s) => s.marker?.gameId)).toEqual(["live/11", "live/13"]);
  });

  it("stopped between months, the next sync goes on from the month saved", async () => {
    const archive = [on("live/11", 2026, 11, 25), on("live/12", 2026, 12, 2)];
    const rust = fakeRust({
      account: { ...connected, lastEndTime: Date.UTC(2026, 10, 20, 12) },
      archive,
      saveFails: (n) => n === 2,
    });
    await useChesscomStore.getState().load();
    await expect(useChesscomStore.getState().sync()).rejects.toMatchObject({
      message: "database error: disk full",
    });
    expect(rust.saved.map((g) => g.sourceId)).toEqual(["live/11"]);
    expect(rust.account()?.lastGameId).toBe("live/11");
    await useChesscomStore.getState().sync();
    expect(rust.saved.map((g) => g.sourceId)).toEqual(["live/11", "live/12"]);
  });

  it("says which games it did not reach, when the last synced game is older than two months", async () => {
    const lastKept = Date.UTC(2026, 7, 5, 12);
    const reach = Date.UTC(2026, 9, 19);
    fakeRust({ account: connected, plan: { gapFrom: lastKept, fromTime: reach } });
    await useChesscomStore.getState().load();
    const result = await useChesscomStore.getState().sync();
    expect(result.gap).toEqual({ from: lastKept, to: reach });
    expect(syncMessage(result)).toBe(
      `No new games. Your last synced game ended on ${longDay(lastKept)}: games you played between then and ${longDay(reach)} were not brought in, because Sync reaches back two months.`,
    );
  });

  it("shows the month it is reading while it runs, and that it reaches back two months", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    fakeRust({
      account: connected,
      plan: {
        months: [
          { year: 2026, month: 11 },
          { year: 2026, month: 12 },
        ],
      },
      newGames: () => held.then(() => ({ games: [] })),
    });
    renderApp("/games#chesscom");
    expect(await screen.findByTestId("chesscom-sync-reach")).toHaveTextContent(
      "Sync brings in the games you played in the last two months. Chess.com usually lists a game a few minutes after it ends.",
    );
    fireEvent.click(screen.getByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-progress")).toHaveTextContent(
      /^Reading November 2026 \(1 of 2\)…$/,
    );
    release();
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent("No new games.");
    expect(screen.queryByTestId("chesscom-sync-progress")).toBeNull();
  });

  it("Settings says from which game Sync goes on", async () => {
    fakeRust({ account: connected });
    renderApp("/settings#accounts");
    expect(await screen.findByTestId("chesscom-from")).toHaveTextContent(
      /^Sync brings games after your game of .+ \(the last two months at most\)\.$/,
    );
  });
});

describe("a sync that finds nothing new", () => {
  it("says at the top right that Chess.com can take a couple of minutes to list a game", async () => {
    fakeRust({ account: connected });
    renderApp("/games#chesscom");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    expect(await screen.findByText(NOT_YET)).toBeVisible();
    expect(NOT_YET).toBe(
      "Chess.com can take a couple of minutes to list a game you have just finished. If one is missing, Sync again in a moment.",
    );
  });

  it("a sync that brings games says nothing of the kind", async () => {
    fakeRust({
      account: connected,
      newGames: () => ({ games: [chesscomGame({ sourceId: "live/150000002" })] }),
    });
    renderApp("/games#chesscom");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent("1 new game.");
    expect(screen.queryByText(NOT_YET)).toBeNull();
  });
});

describe("won, lost or drawn, for the account's player", () => {
  it("the card says how the latest game went for the player found", async () => {
    // Erik played Black and lost (White resigned is the other way round: here Black was checkmated).
    fakeRust({
      lookup: () =>
        erikLookup({
          latest: chesscomGame({
            white: { username: "Mira", rating: 1288, result: "win" },
            black: { username: "Erik", rating: 1301, result: "checkmated" },
          }),
        }),
    });
    renderApp("/settings#accounts");
    const card = await lookUp("erik");
    expect(within(card).getByTestId("chesscom-outcome")).toHaveTextContent("Lost");
    expect(within(card).getByTestId("chesscom-outcome")).toHaveAttribute("data-outcome", "lost");
  });

  it("each Chess.com game in Games says it too", async () => {
    fakeRust({
      account: connected,
      newGames: () => ({ games: [chesscomGame({ sourceId: "live/150000002" })] }),
    });
    renderApp("/games#chesscom");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    const row = (await screen.findAllByRole("row"))[1] as HTMLElement;
    // Erik had White and won 1-0.
    expect(within(row).getByTestId("chesscom-outcome")).toHaveTextContent("Won");
  });
});
