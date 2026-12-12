/**
 * Learn → Championships in the whole app: the real routes, stores and
 * components with the bundled games, the Rust backend mocked through the
 * generated bindings. The games and their order are those of the lichess
 * broadcasts (data/README.md); the champions those of FIDE's reports.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { setTransportFactory } from "@/engine/engineStore";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import type { AppInfo_Serialize } from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { useLearnStore } from "./learnStore";

// chessground has no layout in jsdom: a stand-in keeps what the page gives the board.
vi.mock("@/features/board/Board", () => ({
  Board: (p: { fen: string; orientation: string; footer?: ReactNode }) => (
    <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen} />
  ),
}));

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 4, migratedFrom: null, backupPath: null, error: null },
};

function backend() {
  return mockAppCommands({
    appInfo: () => HEALTHY,
    settingsGetAll: () => [],
    settingsSet: () => null,
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    myPuzzlesDueCount: () => 0,
    errorReportsPending: () => [],
  });
}

beforeEach(() => {
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
});

const tab = (name: string) => screen.getByRole("tab", { name });
const moveText = () => screen.getByRole("list", { name: "Moves" }).textContent ?? "";

async function openPart(name: "World Rapid" | "World Blitz") {
  backend();
  renderApp("/learn/championships");
  await screen.findByRole("list", { name: "World Championship matches" });
  await userEvent.click(tab(name));
  return screen.findByRole("list", { name: `${name} editions` });
}

describe("Learn → Championships", () => {
  it("has three parts: the World Championship matches first, then World Rapid and World Blitz", async () => {
    backend();
    renderApp("/learn/championships");
    await screen.findByRole("list", { name: "World Championship matches" });
    const tabs = within(screen.getByRole("tablist", { name: "Championships" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Matches", "World Rapid", "World Blitz"]);
    expect(tab("Matches")).toHaveAttribute("aria-selected", "true");
  });

  it("lists the editions, newest first, each section with its champion", async () => {
    const editions = await openPart("World Rapid");
    const rows = within(editions).getAllByRole("button");
    expect(rows.map((b) => b.getAttribute("aria-label"))).toEqual([
      "World Rapid 2025 · Open",
      "World Rapid 2025 · Women",
      "World Rapid 2024 · Open",
      "World Rapid 2024 · Women",
    ]);
    expect(rows[0]).toHaveTextContent("Magnus Carlsen");
    expect(rows[3]).toHaveTextContent("Humpy Koneru");
    expect(within(editions).getByText("2024 · New York")).toBeInTheDocument();
    expect(screen.getByTestId("swiss-editions-note")).toHaveTextContent(
      "Earlier editions are not in the app yet.",
    );
  });

  it("opens a section's rounds, a round's boards and a game, then goes back the same way", async () => {
    const editions = await openPart("World Rapid");
    await userEvent.click(within(editions).getByRole("button", { name: "World Rapid 2025 · Open" }));
    expect(await screen.findByTestId("swiss-section")).toHaveTextContent("World Rapid 2025 · Open");
    expect(screen.getByTestId("swiss-champion")).toHaveTextContent("Champion: Magnus Carlsen");
    const rounds = screen.getByRole("list", { name: "Rounds" });
    expect(
      within(rounds)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")?.split(",")[0]),
    ).toEqual(Array.from({ length: 13 }, (_, i) => `Round ${i + 1}`));

    await userEvent.click(within(rounds).getByRole("button", { name: /^Round 1, / }));
    expect(screen.getByTestId("swiss-round")).toHaveTextContent("Round 1");
    const boards = screen.getByRole("list", { name: "Boards" });
    const first = within(boards).getAllByRole("button")[0] as HTMLElement;
    expect(first).toHaveAccessibleName("Board 1: Carlsen, Magnus – Lodici, Lorenzo, 1-0");
    expect(first).toHaveTextContent("Carlsen, M. – Lodici, L.");

    await userEvent.click(first);
    expect(await screen.findByTestId("wcc-game")).toHaveTextContent(
      "Carlsen, Magnus – Lodici, Lorenzo · 1-0",
    );
    expect(screen.getByTestId("wcc-game-detail")).toHaveTextContent(
      "Round 1, board 1 · FIDE World Rapid Championship 2025 · Doha · 2025.12.26",
    );
    expect(moveText()).toMatch(/^1\.d4Nf62\.c4e63\.Nf3d5/);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await userEvent.click(screen.getByRole("button", { name: "Analyse" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    expect(useAnalysisBoard.getState()).toMatchObject({ current: "d2d4 g8f6" });

    // Back on Learn: the same game, then its round, then the rounds, then the editions.
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Learn"));
    expect(await screen.findByTestId("wcc-game")).toHaveTextContent("Carlsen, Magnus – Lodici, Lorenzo");
    await userEvent.click(screen.getByRole("button", { name: "Back to the games" }));
    expect(screen.getByTestId("swiss-round")).toHaveTextContent("Round 1");
    await userEvent.click(screen.getByRole("button", { name: "All rounds" }));
    expect(screen.getByRole("list", { name: "Rounds" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All editions" }));
    expect(screen.getByRole("list", { name: "World Rapid editions" })).toBeInTheDocument();
  });

  it("finds every game of a player in the edition, and comes back to them from a game", async () => {
    const editions = await openPart("World Rapid");
    await userEvent.click(within(editions).getByRole("button", { name: "World Rapid 2025 · Open" }));
    const find = await screen.findByRole("textbox", { name: "Find a player" });
    await userEvent.type(find, "c");
    expect(screen.getByTestId("swiss-found")).toHaveTextContent("Type at least two letters of a name");
    await userEvent.clear(find);
    await userEvent.type(find, "qqq");
    expect(screen.getByTestId("swiss-found")).toHaveTextContent("No player of that name");
    await userEvent.clear(find);
    await userEvent.type(find, "CARLSEN"); // any case
    expect(screen.getByTestId("swiss-found")).toHaveTextContent("13 games");
    const games = within(screen.getByRole("list", { name: "Games of the player" })).getAllByRole("button");
    expect(games.map((g) => g.getAttribute("aria-label")?.split(":")[0])).toEqual(
      Array.from({ length: 13 }, (_, i) => expect.stringMatching(new RegExp(`^Round ${i + 1}, board \\d+$`))),
    );
    await userEvent.click(games[12] as HTMLElement);
    expect(await screen.findByTestId("wcc-game-detail")).toHaveTextContent(/^Round 13, board 1 ·/);
    await userEvent.click(screen.getByRole("button", { name: "Back to the games" }));
    expect(screen.getByRole("textbox", { name: "Find a player" })).toHaveValue("CARLSEN");
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("list", { name: "Rounds" })).toBeInTheDocument();
  });

  it("World Blitz shows the knockout after the Swiss; each part keeps its place", async () => {
    const editions = await openPart("World Blitz");
    await userEvent.click(within(editions).getByRole("button", { name: "World Blitz 2025 · Open" }));
    const rounds = await screen.findByRole("list", { name: "Rounds" });
    const names = within(rounds)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label")?.split(",").slice(0, -1).join(","));
    // FIDE's format since 2025: 19 Swiss rounds, then semi-finals and a final of four games.
    expect(names.slice(18)).toEqual([
      "Round 19",
      "Semi-finals, game 1",
      "Semi-finals, game 2",
      "Semi-finals, game 3",
      "Semi-finals, game 4",
      "Final, game 1",
      "Final, game 2",
      "Final, game 3",
      "Final, game 4",
    ]);
    await userEvent.click(within(rounds).getByRole("button", { name: "Final, game 4, 1 game" }));
    expect(within(screen.getByRole("list", { name: "Boards" })).getByRole("button")).toHaveAccessibleName(
      "Board 1: Abdusattorov, Nodirbek – Carlsen, Magnus, 0-1",
    );

    await userEvent.click(tab("World Rapid"));
    expect(await screen.findByRole("list", { name: "World Rapid editions" })).toBeInTheDocument();
    await userEvent.click(tab("Matches"));
    expect(await screen.findByRole("list", { name: "World Championship matches" })).toBeInTheDocument();
    await userEvent.click(tab("World Blitz"));
    expect(await screen.findByTestId("swiss-round")).toHaveTextContent("Final, game 4");
    await waitFor(() => expect(useLearnStore.getState().championship).toBe("blitz"));
  });
});
