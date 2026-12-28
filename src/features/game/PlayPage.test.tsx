/**
 * The Play page's hint while the analysis has no move to give. The analysis
 * store is set here as the analysis service sets it; e2e/analysis.spec.ts
 * drives the service itself to its time limit with the page's clock.
 * And a game that could not be saved, saved again from its own board.
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { useAnalysisStore } from "@/features/analysis/analysis";
import type { GameInput } from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { useGameStore } from "./gameStore";

const started: Parameters<typeof mockAppCommands>[0] = {
  appInfo: () => ({
    version: "0.1.0",
    dataDir: "/data/org.eighthrank.chess",
    database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
  }),
  settingsGetAll: () => [],
  settingsSet: () => null,
  enginesList: () => [
    { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
  ],
  gamesLatestUnfinished: () => null,
  gamesSave: () => "01938a6b-0000-7000-8000-0000000000aa",
  gamesList: () => [],
};
beforeEach(() => {
  mockAppCommands(started);
  // An engine that never ends a search: what the analysis found is set by the test.
  setTransportFactory(() => new FakeEngineTransport({ silentSearch: true }));
});

it("the hint says time's up when the time limit ended the search before its first line", async () => {
  renderApp("/");
  await screen.findByTestId("board");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
  const fen = useGameStore.getState().game.startFen;
  const analysis = (patch: Partial<ReturnType<typeof useAnalysisStore.getState>>) =>
    act(() => useAnalysisStore.setState(patch));
  // The analysis searches this position (and never ends by itself).
  await waitFor(() =>
    expect(useAnalysisStore.getState()).toMatchObject({ fen, status: "running", finished: false }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Hint" }));
  const hint = screen.getByTestId("hint");
  expect(hint).toHaveTextContent(/^Looking for a good move…$/);

  // Stopped after a minute, before its first line.
  analysis({ finished: true, timeUp: { limitMs: 60_000, depth: 22 } });
  expect(hint).toHaveTextContent(/^Time's up: no move found\.$/);
  expect(screen.getByRole("button", { name: "Show where" })).toBeDisabled();

  // A line found before the limit is the hint.
  analysis({
    lines: [{ score: { kind: "cp", value: 20 }, pv: ["a2a3"], multipv: 1, bound: null, nodes: 1, depth: 9 }],
  });
  expect(hint).toHaveTextContent(/^Hint: move your pawn$/);

  // The time limit of another position says nothing about this one.
  analysis({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", lines: [] });
  expect(hint).toHaveTextContent(/^Looking for a good move…$/);
  // Nor does a search that ended without a line before its time.
  analysis({ fen, timeUp: null });
  expect(hint).toHaveTextContent(/^Looking for a good move…$/);
});

it("a hint says why there is none when Stockfish cannot start; the game against Maia goes on", async () => {
  mockAppCommands({
    ...started,
    maiaAnswer: ({ moves }) => ({
      moves: moves.map((m) => (m === "e7e5" ? 1 : 0)),
      win: 0,
      draw: 0,
      loss: 1,
    }),
  });
  setTransportFactory(() => {
    throw new Error("the engine program is missing");
  });
  renderApp("/");
  await screen.findByTestId("board");
  act(() => useGameStore.getState().startGame({ color: "white", level: 3, maia: 1000 }));
  act(() => void useGameStore.getState().tryMove("e2", "e4"));
  await waitFor(() => expect(useGameStore.getState().game.moves).toHaveLength(2), { timeout: 5_000 });
  await userEvent.click(screen.getByRole("button", { name: "Hint" }));
  await waitFor(() =>
    expect(screen.getByTestId("hint")).toHaveTextContent(
      "The analysis engine could not start: the engine program is missing",
    ),
  );
  expect(useGameStore.getState().engineError).toBeNull();
});

it("a result that could not be saved can be saved from its own board", async () => {
  const saved: GameInput[] = [];
  let full = false;
  mockAppCommands({
    ...started,
    gamesSave: ({ input }) => {
      if (full) throw { kind: "database", message: "database or disk is full" };
      saved.push(input);
      return "01938a6b-0000-7000-8000-0000000000aa";
    },
  });
  renderApp("/");
  await screen.findByTestId("board");
  act(() => {
    useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false });
    useGameStore.getState().tryMove("e2", "e4");
  });
  await waitFor(() => expect(saved).toHaveLength(1));
  full = true;
  act(() => useGameStore.getState().resign("black"));
  const message = "The game could not be saved: database or disk is full";
  expect(await screen.findByText(message)).toBeInTheDocument();
  // There is room again.
  full = false;
  await userEvent.click(screen.getByRole("button", { name: "Retry save" }));
  await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  expect(saved[1]).toMatchObject({ status: "finished", result: "1-0", plyCount: 1 });
  expect(screen.queryByRole("button", { name: "Retry save" })).toBeNull();
});
