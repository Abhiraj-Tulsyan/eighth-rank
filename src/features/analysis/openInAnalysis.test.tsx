/**
 * One rule for whatever opens a game in Analysis on a computer: it asks first when moves of your own
 * there would be lost, and at once otherwise. (The phone's: AndroidApp.test.tsx, openingGames.test.tsx.)
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { useGameStore } from "@/features/game/gameStore";
import type {
  GameRecord_Serialize as GameRecord,
  GameSummary_Serialize as GameSummary,
} from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { useAnalysisBoard } from "./analysisBoard";
import { mainLineGame, newTree, playLine, ROOT } from "./tree";

const saved: GameRecord & GameSummary = {
  id: "g1",
  status: "finished",
  mode: "two_player",
  white: "White",
  black: "Black",
  engineSetupJson: JSON.stringify({ opponent: "friend", timeControl: null, turnBoard: false }),
  startFen: null,
  pgn: "1. d4 d5 1-0",
  result: "1-0",
  termination: "resignation",
  plyCount: 2,
  createdAt: 1,
  updatedAt: 1,
  online: false,
  onlineGameId: null,
  name: null,
};

/** The whole app, with a game pasted into Analysis: its move is nowhere else. */
function app(path: string) {
  const read = vi.fn(() => saved);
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
    gamesList: () => [saved],
    gamesGet: read,
    gamesSave: ({ input }) => input.id ?? "new",
  });
  useAnalysisBoard.getState().load(playLine(newTree(), ROOT, ["c2c4"]).tree);
  return { ...renderApp(path), read };
}
const analysed = () => mainLineGame(useAnalysisBoard.getState().tree).moves.map((m) => m.san);
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }));
const go = async (name: RegExp) => userEvent.click(await screen.findByRole("link", { name }));
const asked = () => screen.findByRole("dialog", { name: "Replace your analysis?" });
const answer = async (name: "Cancel" | "Replace") =>
  userEvent.click(within(await asked()).getByRole("button", { name }));
const nothingAsked = () => expect(screen.queryByRole("dialog")).toBeNull();

it("Games asks before the game is read; opened and not changed, it gives way at once", async () => {
  const { router, read } = app("/games");
  const analyse = /^Analyse the game/;
  await press(analyse);
  expect(await asked()).toHaveTextContent("This removes all the moves on the Analysis board.");
  await answer("Cancel");
  await waitFor(nothingAsked);
  expect(router.state.location.pathname).toBe("/games");
  expect(read).not.toHaveBeenCalled();
  expect(analysed()).toEqual(["c4"]);

  await press(analyse);
  await answer("Replace");
  await waitFor(() => expect(analysed()).toEqual(["d4", "d5"]));
  // Its address is gone: a reload, or coming back, does not open it again.
  await waitFor(() => expect(router.state.location).toMatchObject({ pathname: "/analysis", search: {} }));

  // The same game, and only looked at since: nothing to lose.
  act(() => useAnalysisBoard.getState().toEnd());
  act(() => useAnalysisBoard.getState().flip());
  await go(/^Games/);
  await press(analyse);
  await screen.findByRole("heading", { name: "Analysis" });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  nothingAsked();

  // A side line of your own in it: asked again.
  act(() => void useAnalysisBoard.getState().play("e2e4"));
  await go(/^Games/);
  await press(analyse);
  await asked();
});

it("the result card asks, and stays when the answer is no", async () => {
  const { router } = app("/");
  await screen.findByTestId("board");
  act(() => {
    const { tryMove } = useGameStore.getState();
    for (const [from, to] of [
      ["f2", "f3"],
      ["e7", "e5"],
      ["g2", "g4"],
      ["d8", "h4"],
    ] as const)
      tryMove(from, to);
  });
  const card = await screen.findByRole("alertdialog");
  await userEvent.click(within(card).getByRole("button", { name: "Analyse" }));
  // Enter keeps the moves.
  await waitFor(async () =>
    expect(within(await asked()).getByRole("button", { name: "Cancel" })).toHaveFocus(),
  );
  await userEvent.keyboard("{Enter}");
  await waitFor(nothingAsked);
  expect(card).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/");
  expect(analysed()).toEqual(["c4"]);
  await userEvent.click(within(card).getByRole("button", { name: "Analyse" }));
  await answer("Replace");
  await screen.findByRole("heading", { name: "Analysis" });
  expect(analysed()).toEqual(["f3", "e5", "g4", "Qh4#"]);
});

it("another page takes the question away, as a no", async () => {
  const { router } = app("/games");
  await press(/^Analyse the game/);
  await asked();
  // An online notice can be pressed over it.
  await act(() => router.navigate({ to: "/online" }));
  await waitFor(nothingAsked);
  await act(() => router.navigate({ to: "/games" }));
  nothingAsked();
  expect(analysed()).toEqual(["c4"]);
});
