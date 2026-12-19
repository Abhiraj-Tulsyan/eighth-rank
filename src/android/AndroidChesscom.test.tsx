// Android: Settings as a short menu of its parts, and games from Chess.com (Settings → Accounts,
// and the Chess.com filter in Your games), for an adult or a child a parent lets go online.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useChesscomStore } from "@/features/imports/chesscomStore";
import { type GameAccount_Serialize as GameAccount, mockCommands } from "@/lib/bindings";
import { useFamily } from "@/lib/family";
import { chesscomGame, SCHOLARS_MATE, SCHOLARS_MATE_END } from "@/test/chesscomFixtures";
import { renderWithMantine } from "@/test/render";
import { PhoneSettings } from "./PhoneSettings";
import { SavedGames } from "./SavedGames";

const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

const erik: GameAccount = {
  source: "chesscom",
  accountId: "41474230",
  username: "Erik",
  lastEndTime: SCHOLARS_MATE_END - 60_000,
  lastGameId: "live/150000000",
  connectedAt: SCHOLARS_MATE_END - 86_400_000,
  syncedAt: SCHOLARS_MATE_END - 3_600_000,
};

/** A child whose parent has not allowed going online. */
const restrictedChild = () => useFamily.setState({ age: "child", safety: true, enabled: false, pin: null });

describe("Settings on Android is a menu of its parts", () => {
  it("lists them, opens one at a time, and goes back", () => {
    mockCommands({ settingsGetAll: () => [], importsAccount: () => null });
    renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
    const menu = screen.getByRole("navigation", { name: "Settings" });
    expect(
      within(menu)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["General", "Analysis", "Accounts", "Updates", "Help and about"]);
    // Nothing of a part shows until it is opened.
    expect(screen.queryByLabelText("Your name")).toBeNull();
    tap("General");
    expect(screen.getByLabelText("Your name")).toBeVisible();
    expect(screen.getByRole("heading", { name: "General" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
    tap("Back to Settings");
    tap("Analysis");
    expect(screen.getByRole("switch", { name: "Eval bar" })).toBeVisible();
    tap("Back to Settings");
    tap("Updates");
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeVisible();
    tap("Back to Settings");
    tap("Help and about");
    expect(screen.getByText("Privacy policy")).toBeVisible();
  });

  it("Accounts holds Chess.com, and its games open from there", async () => {
    const show = vi.fn();
    mockCommands({ settingsGetAll: () => [], importsAccount: () => erik });
    renderWithMantine(<PhoneSettings showChesscomGames={show} />);
    tap("Accounts");
    expect(await screen.findByTestId("chesscom-connected")).toHaveTextContent("Connected as Erik");
    tap("Your Chess.com games");
    expect(show).toHaveBeenCalledOnce();
  });

  it("a child a parent has not let go online has no Accounts", () => {
    restrictedChild();
    mockCommands({ settingsGetAll: () => [] });
    renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Accounts" })).toBeNull();
    expect(screen.getByRole("button", { name: "General" })).toBeVisible();
  });
});

describe("Your games on Android: the Chess.com filter", () => {
  /** Rust as far as Your games sees it: one Chess.com game comes with a sync. */
  function rust(account: GameAccount | null) {
    const kept: string[] = [];
    const saves: unknown[] = [];
    mockCommands({
      settingsGetAll: () => [],
      importsAccount: () => account,
      gamesList: ({ opponent }) =>
        opponent === "chesscom"
          ? kept.map((id) => ({
              id: "01a272c0-0000-7000-8000-000000000001",
              status: "finished",
              mode: "analysis",
              white: "Erik",
              black: "Mira",
              result: "1-0",
              termination: "Checkmate — White wins",
              plyCount: 7,
              createdAt: SCHOLARS_MATE_END - 60_000,
              updatedAt: SCHOLARS_MATE_END,
              online: false,
              onlineGameId: null,
              name: null,
              source: "chesscom",
              sourceId: id,
              sourceDetailsJson:
                '{"source":"chesscom","timeClass":"blitz","timeControl":"180+2","playerColor":"white"}',
            }))
          : [],
      chesscomSyncPlan: () => ({
        accountId: erik.accountId,
        username: "Erik",
        renamedTo: null,
        fromTime: 0,
        gapFrom: null,
        months: [{ year: 2026, month: 11 }],
      }),
      chesscomMonthGames: () => ({ games: [chesscomGame()], leftOut: [] }),
      chesscomSave: ({ games }) => {
        saves.push(games);
        for (const g of games) kept.push(g.sourceId);
        return { added: games.length, already: 0 };
      },
      gamesGet: () => ({
        id: "01a272c0-0000-7000-8000-000000000001",
        status: "finished",
        mode: "analysis",
        white: "Erik",
        black: "Mira",
        engineSetupJson: '{"source":"chesscom"}',
        startFen: null,
        pgn: SCHOLARS_MATE,
        result: "1-0",
        termination: "Checkmate — White wins",
        plyCount: 7,
        createdAt: SCHOLARS_MATE_END - 60_000,
        updatedAt: SCHOLARS_MATE_END,
      }),
    });
    return { saves };
  }

  it("without an account, leads to Settings to connect one", async () => {
    rust(null);
    const settings = vi.fn();
    renderWithMantine(<SavedGames onOpen={() => undefined} onSettings={settings} />);
    tap("Chess.com");
    expect(await screen.findByTestId("chesscom-connect-first")).toBeVisible();
    tap("Connect in Settings");
    expect(settings).toHaveBeenCalledOnce();
  });

  it("Sync brings the new game in; it shows what kind of game it was and opens in Analysis", async () => {
    const { saves } = rust(erik);
    const open = vi.fn();
    renderWithMantine(<SavedGames onOpen={open} onSettings={() => undefined} start="chesscom" />);
    expect(screen.getByRole("button", { name: "Chess.com" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await screen.findByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent("1 new game.");
    // On a phone the result is one small line, not a box.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saves).toHaveLength(1);
    const row = await screen.findByRole("button", { name: /Erik vs Mira/ });
    expect(row).toHaveTextContent(/Blitz 3\+2 ·/);
    // Erik had White and won 1-0: a green tick, no "Won" and no "1-0" written out.
    const mark = within(row).getByTestId("chesscom-outcome");
    expect(mark).toHaveAttribute("data-outcome", "won");
    expect(mark).toHaveAccessibleName("Won");
    expect(mark).toHaveTextContent("");
    expect(row).not.toHaveTextContent(/1-0|Won/);
    expect(row).toHaveAccessibleName("Erik vs Mira, won");
    // The other player and what kind of game, in one line (Erik had White).
    expect(row).toHaveTextContent("vs Mira");
    expect(row).toHaveTextContent(/Blitz 3\+2 · White · 4 moves/);
    fireEvent.click(row);
    await waitFor(() => expect(open).toHaveBeenCalledWith(true));
    expect(useChesscomStore.getState().syncs).toBe(1);
  });

  it("after More games, a sync reads the list again from the top: the new game first, no row twice", async () => {
    const row = (n: number) => ({
      id: `01a272c0-0000-7000-8000-${String(n).padStart(12, "0")}`,
      status: "finished",
      mode: "analysis",
      white: "Erik",
      black: `Player ${n}`,
      result: "1-0",
      termination: "Checkmate — White wins",
      plyCount: 7,
      createdAt: SCHOLARS_MATE_END - n * 60_000,
      updatedAt: SCHOLARS_MATE_END - n * 60_000,
      online: false,
      onlineGameId: null,
      name: null,
      source: "chesscom",
      sourceId: `live/${150_000_000 + n}`,
      sourceDetailsJson:
        '{"source":"chesscom","timeClass":"blitz","timeControl":"180+2","playerColor":"white"}',
    });
    // 40 games kept (newest first); the sync brings game 0, newer than all of them.
    let kept = Array.from({ length: 40 }, (_, i) => row(i + 1));
    const list = vi.fn(({ limit, offset }: { limit: number; offset: number }) =>
      kept.slice(offset, offset + limit),
    );
    mockCommands({
      settingsGetAll: () => [],
      importsAccount: () => erik,
      gamesList: list,
      chesscomSyncPlan: () => ({
        accountId: erik.accountId,
        username: "Erik",
        renamedTo: null,
        fromTime: 0,
        gapFrom: null,
        months: [{ year: 2026, month: 11 }],
      }),
      chesscomMonthGames: () => ({ games: [chesscomGame()], leftOut: [] }),
      chesscomSave: ({ games }) => {
        kept = [row(0), ...kept];
        return { added: games.length, already: 0 };
      },
    });
    renderWithMantine(<SavedGames onOpen={() => undefined} onSettings={() => undefined} start="chesscom" />);
    const names = () =>
      screen
        .queryAllByRole("button", { name: /^Erik vs Player \d+,/ })
        .map((b) => b.getAttribute("aria-label"));
    await waitFor(() => expect(names()).toHaveLength(30));
    tap("More games");
    await waitFor(() => expect(names()).toHaveLength(40));
    fireEvent.click(screen.getByTestId("chesscom-sync"));
    expect(await screen.findByTestId("chesscom-sync-notice")).toHaveTextContent("1 new game.");
    await waitFor(() => expect(names()[0]).toMatch(/^Erik vs Player 0,/));
    expect(list).toHaveBeenLastCalledWith({ limit: 30, offset: 0, search: null, opponent: "chesscom" });
    expect(names()).toHaveLength(30);
    expect(new Set(names()).size).toBe(names().length);
  });

  it("a child a parent has not let go online has no Chess.com filter", () => {
    restrictedChild();
    rust(null);
    renderWithMantine(<SavedGames onOpen={() => undefined} onSettings={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Chess.com" })).toBeNull();
    expect(screen.getByRole("button", { name: "Online" })).toBeVisible();
  });
});
