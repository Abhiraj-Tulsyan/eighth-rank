/**
 * Learn → Theoretical draws in the whole app (routes, stores, components),
 * with the backend mocked through the generated bindings and the test
 * engine standing in for Stockfish: it plays its first legal move in UCI
 * order and scores it by material for the side to move. Its numbers are not
 * chess judgement (realEngineDraws.test.ts checks the real Stockfish's); here
 * they test the flow: what is asked, what is shown, what is played.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetAppStore } from "@/app/appStore";
import { resetTransportFactory, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { SquareName } from "@/features/game/game";
import { resetLearnStore } from "@/features/learn/learnStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { useDrawsStore } from "./drawsStore";

const draws = () => useDrawsStore.getState();
const move = (uci: string) =>
  act(() => draws().move(uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName));
const explanation = () => screen.getByTestId("draws-explanation");
const verdict = () => screen.getByTestId("draws-verdict");

/** The backend, with the settings kept as the database would keep them. */
function backend(stored: Record<string, string> = {}) {
  const saved: { key: string; valueJson: string }[] = [];
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data/org.eighthrank.chess",
      database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => Object.entries(stored).map(([key, valueJson]) => ({ key, valueJson })),
    settingsSet: (args) => {
      saved.push(args);
      stored[args.key] = args.valueJson;
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesList: () => [],
  });
  return saved;
}

const engines: FakeEngineTransport[] = [];

beforeEach(async () => {
  resetAppStore();
  await useEngineStore.getState().stop();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  resetLearnStore();
  engines.length = 0;
  setTransportFactory(() => {
    const e = new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 });
    engines.push(e);
    return e;
  });
  setAudioBackend({ play: async () => undefined });
  return () => {
    resetTransportFactory();
    setAudioBackend(undefined);
  };
});

async function openLesson(title: string) {
  renderApp("/learn/draws");
  const list = await screen.findByRole("list", { name: "Theoretical draws lessons" });
  await userEvent.click(within(list).getByRole("button", { name: title }));
  expect(await screen.findByTestId("draws-lesson")).toHaveTextContent(title);
}

describe("theoretical draws (Learn)", () => {
  it("lists ten lessons, the first suggested, with the progress kept in the settings", async () => {
    backend({
      "learn.draws": '{"done":["not-enough"],"steps":{"king-pawn":["in-front","opposition-white"]}}',
    });
    renderApp("/learn/draws");
    const main = await screen.findByRole("navigation", { name: "Main" });
    expect(await within(main).findByRole("link", { name: "Theoretical draws" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const list = await screen.findByRole("list", { name: "Theoretical draws lessons" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Not enough to mate",
      "King and pawn against king",
      "The rook pawn",
      "The wrong bishop",
      "Rook against bishop",
      "Rook against knight",
      "Queen against a pawn on the seventh",
      "The Philidor position",
      "Opposite-coloured bishops",
      "Stalemate and perpetual check",
    ]);
    expect(screen.getByText(/judged by Stockfish's evaluation/)).toBeInTheDocument();
    expect(rows[0]).toHaveAttribute("data-finished");
    expect(rows[1]).toHaveAttribute("data-suggested");
    expect(rows[1]).toHaveTextContent("2/6");
    expect(screen.getByTestId("draws-overall")).toHaveTextContent("1 of 10 lessons finished.");
    await userEvent.click(rows[1] as HTMLElement);
    expect(await screen.findByTestId("draws-counter")).toHaveTextContent("Step 3 / 6");
  });

  it("a question: the wrong answer explained, the keys answer, Enter goes on", async () => {
    const saved = backend();
    await openLesson("King and pawn against king");
    expect(screen.getByTestId("draws-text")).toHaveTextContent(
      "Black's king stands right in front of the pawn",
    );
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 2 / 6");
    expect(screen.getByTestId("draws-side-tag")).toHaveTextContent("White to move");
    await userEvent.keyboard("1"); // "Yes: White wins": wrong, Black has the opposition
    expect(verdict()).toHaveAttribute("data-kind", "wrong");
    expect(explanation()).toHaveTextContent("Black has the opposition");
    await userEvent.click(screen.getByRole("button", { name: /No: it is a draw/ }));
    expect(verdict()).toHaveAttribute("data-kind", "right");
    await waitFor(() =>
      expect(saved).toContainEqual({
        key: "learn.draws",
        valueJson: '{"done":[],"steps":{"king-pawn":["in-front","opposition-white"]}}',
      }),
    );
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 3 / 6");
  });

  it("a hold step: a losing move put back, with Stockfish's reply and preferred move; a hint after two; the move that holds", async () => {
    backend();
    await openLesson("King and pawn against king");
    await userEvent.click(screen.getByRole("button", { name: "Step 4" }));
    expect(screen.getByTestId("draws-you-play")).toHaveTextContent("You play Black");
    move("e7e8");
    expect(verdict()).toHaveAttribute("data-kind", "loses");
    // The test engine's numbers: its first legal reply, Kc4, scored by material (a pawn up).
    await waitFor(() => expect(verdict()).toHaveTextContent("Stockfish: this loses (+1.0)"));
    expect(explanation()).toHaveTextContent("After Ke8, Stockfish's best reply is Kc4. Try another move.");
    // Asked about the position after the move, then before it (each from a fresh start).
    const sent = engines.flatMap((e) => e.sent).filter((l) => l.startsWith("position") || l.startsWith("go"));
    expect(sent).toEqual([
      "position fen 8/4k3/8/3K4/4P3/8/8/8 b - - 0 1 moves e7e8",
      "go depth 16",
      "position fen 8/4k3/8/3K4/4P3/8/8/8 b - - 0 1",
      "go depth 16",
    ]);
    move("e7f8");
    await waitFor(() => expect(explanation()).toHaveTextContent("Stockfish preferred Kd7."));
    await userEvent.click(screen.getByRole("button", { name: "Show a hint" }));
    expect(draws().hint).toEqual({ arrow: ["e7", "d7"] });
    move("e7d7");
    expect(verdict()).toHaveAttribute("data-kind", "holds");
    await waitFor(() => expect(verdict()).toHaveTextContent("Stockfish: still a draw (+1.0)"));
    expect(explanation()).toHaveTextContent("Black keeps the opposition");
    expect(screen.getByRole("button", { name: "Step 4, done" })).toBeInTheDocument();
  });

  it("a hold step takes a typed move, and says when it is not one", async () => {
    backend();
    await openLesson("The Philidor position");
    await userEvent.click(screen.getByRole("button", { name: "Step 2" }));
    const input = screen.getByLabelText("Or type your move");
    await userEvent.type(input, "Rz9{Enter}");
    expect(await screen.findByText(/Not a move here/)).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "Rb6{Enter}");
    expect(verdict()).toHaveAttribute("data-kind", "holds");
    expect(explanation()).toHaveTextContent("Rb6 is Philidor's move");
  });

  it("the practice: Stockfish's best reply is the computer's move, and a draw held ends it", async () => {
    const saved = backend({
      "learn.draws": '{"done":[],"steps":{"rook-pawn":["corner","stalemate","to-the-corner"]}}',
    });
    await openLesson("The rook pawn");
    expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 4 / 4");
    expect(screen.getByTestId("draws-practice-count")).toHaveTextContent("Your moves: 0 of 10");
    // Kc8 a6 Kb8 a7+ Ka8 Ka5 Kxa7: the test engine's replies are its first legal moves.
    const replies = ["a6", "a7+", "Ka5"];
    for (const [i, uci] of ["d7c8", "c8b8", "b8a8"].entries()) {
      move(uci);
      await waitFor(() =>
        expect(screen.getByRole("list", { name: "Moves" })).toHaveTextContent(replies[i] as string),
      );
      expect(verdict()).toHaveTextContent("Stockfish: still a draw (+1.0)");
    }
    move("a8a7");
    expect(await screen.findByTestId("draws-practice-result")).toHaveTextContent(
      "Draw held · Insufficient material",
    );
    expect(screen.getByTestId("draws-practice-count")).toHaveTextContent("Held for 4 moves.");
    await waitFor(() => expect(saved.at(-1)?.valueJson).toBe('{"done":["rook-pawn"],"steps":{}}'));
    await userEvent.click(screen.getByRole("button", { name: "Finish the lesson" }));
    expect(screen.getByTestId("draws-end")).toHaveTextContent("Lesson finished");
    await userEvent.click(screen.getByRole("button", { name: /Next lesson: The wrong bishop/ }));
    expect(screen.getByTestId("draws-lesson")).toHaveTextContent("4. The wrong bishop");
  });

  it("the practice: a move Stockfish judges to lose is answered on the board and can be taken back", async () => {
    backend();
    await openLesson("Rook against bishop");
    await userEvent.click(screen.getByRole("button", { name: "Step 5" }));
    move("c4d5");
    expect(await screen.findByText("Stockfish is judging your move…")).toBeInTheDocument();
    // The test engine counts the rook against the bishop: two pawns, beyond the margin.
    await waitFor(() => expect(verdict()).toHaveTextContent("Stockfish: this loses (+2.0)"));
    await waitFor(() =>
      expect(explanation()).toHaveTextContent(
        "After Bd5, Stockfish's best reply is Ra1. Stockfish preferred Ba2.",
      ),
    );
    expect(screen.getByRole("list", { name: "Moves" })).toHaveTextContent("Bd5");
    expect(screen.getByRole("list", { name: "Moves" })).toHaveTextContent("Ra1");
    await userEvent.click(screen.getByRole("button", { name: "Take back" }));
    await waitFor(() => expect(draws().practice?.game.moves).toEqual([]));
    expect(screen.queryByTestId("draws-verdict")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(draws().practice?.status).toBe("playing");
  });

  it("the practice takes a typed move", async () => {
    backend();
    await openLesson("King and pawn against king");
    await userEvent.click(screen.getByRole("button", { name: "Step 6" }));
    await userEvent.type(screen.getByLabelText("Or type your move"), "Kd6{Enter}");
    await waitFor(() => expect(draws().practice?.game.moves.map((m) => m.san)).toEqual(["Kd6", "Kc3"]));
    expect(verdict()).toHaveTextContent("Stockfish: still a draw");
    expect(explanation()).toHaveTextContent("Kd6 keeps the draw.");
    expect(screen.getByTestId("draws-practice-count")).toHaveTextContent("Your moves: 1 of 10");
  });

  it("buttons go through a lesson: start a step again, next step, all lessons; Enter at the end does nothing", async () => {
    backend();
    await openLesson("Rook against knight");
    await userEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 2 / 4");
    await userEvent.click(screen.getByRole("button", { name: "Step 3" }));
    move("b2d1"); // next to White's king, which takes it
    await userEvent.click(screen.getByRole("button", { name: "Start the step again" }));
    expect(screen.queryByTestId("draws-verdict")).not.toBeInTheDocument();
    act(() => useDrawsStore.setState({ ended: true }));
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("draws-end")).toHaveTextContent("Still to do");
    await userEvent.click(within(screen.getByTestId("draws-end")).getByRole("button", { name: "Step 2" }));
    expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 2 / 4");
    act(() => useDrawsStore.setState({ ended: true }));
    await userEvent.click(screen.getByRole("button", { name: "All lessons" }));
    expect(await screen.findByRole("list", { name: "Theoretical draws lessons" })).toBeInTheDocument();
    act(() => useDrawsStore.setState({ lesson: "rook-knight", index: 99 }));
    expect(screen.queryByTestId("draws-lesson")).not.toBeInTheDocument();
  });

  it("says when Stockfish cannot judge a move", async () => {
    backend();
    setTransportFactory(() => ({
      start: () => Promise.reject(new Error("engine program not found: /opt/8th-rank/stockfish")),
      send: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    }));
    await openLesson("King and pawn against king");
    await userEvent.click(screen.getByRole("button", { name: "Step 6" }));
    move("e6d6");
    expect(await screen.findByTestId("draws-engine-error")).toHaveTextContent(
      "Stockfish could not judge the move: could not start the engine",
    );
  });
});

/** A score as the eval bar writes one: "+0.4", "-1.2", "0.0", "#3", "#-2". */
const SCORE = /[+-]\d+\.\d|(^|[^\d.])0\.0($|[^\d.])|#-?\d/;

describe("trying moves on a question (Learn → Theoretical draws)", () => {
  it("both sides' moves get their marks and never a score; back to the position; an answer puts the board back", async () => {
    backend();
    await openLesson("Queen against a pawn on the seventh");
    await userEvent.click(screen.getByRole("button", { name: "Step 2" }));
    const part = screen.getByTestId("draws-try");
    const back = within(part).getByRole("button", { name: "Back to the position" });
    expect(back).toBeDisabled();
    expect(part).toHaveTextContent("Stockfish marks each move, without a score");

    // 1.Qe1+ leaves the queen to the pawn (…dxe1=Q). The test engine scores material after its first
    // legal move: +8 before (Qa1, a queen against a pawn), −9 after (…dxe1=Q, its only legal move):
    // 17 pawns lost, a blunder. Black's dxe1=Q is that engine's own choice: best.
    move("h1e1");
    expect(await screen.findByText("Stockfish is marking the move…")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("draws-try-mark")).toHaveTextContent("Qe1+: Blunder"));
    act(() => draws().move("d2", "e1", "queen"));
    await waitFor(() => expect(screen.getByTestId("draws-try-mark")).toHaveTextContent("dxe1=Q: Best move"));
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["1.Qe1+??dxe1=Q★"]);
    expect(screen.queryByTestId("move-quality-word")).not.toBeInTheDocument();
    // No score anywhere: no eval bar, no number as the eval bar writes one.
    expect(screen.queryByTestId("eval-bar")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(SCORE);
    // The positions were asked about in the order played, each from a fresh start.
    const sent = engines.flatMap((e) => e.sent).filter((l) => l.startsWith("position"));
    expect(sent).toEqual([
      "position fen 7K/8/8/8/8/8/3pk3/7Q w - - 0 1",
      "position fen 7K/8/8/8/8/8/3pk3/7Q w - - 0 1 moves h1e1",
      "position fen 7K/8/8/8/8/8/3pk3/7Q w - - 0 1 moves h1e1 d2e1q",
    ]);

    await userEvent.click(back);
    expect(draws().trial?.game.moves).toEqual([]);
    expect(screen.queryByRole("list", { name: "Moves" })).not.toBeInTheDocument();
    expect(back).toBeDisabled();

    // The answer, with a move on the board: right, explained, and the board back on the lesson's position.
    move("h1h2");
    expect(draws().trial?.game.moves).toHaveLength(1);
    await userEvent.keyboard("1");
    expect(verdict()).toHaveAttribute("data-kind", "right");
    expect(explanation()).toHaveTextContent("the queen forces the king in front of its pawn");
    expect(draws().trial?.game.moves).toEqual([]);
    // Still free afterwards.
    move("h1h2");
    expect(draws().trial?.game.moves.map((m) => m.san)).toEqual(["Qh2+"]); // along the second rank
    expect(back).toBeEnabled();
  });

  it("a line that ends by the rules says so and takes no more moves", async () => {
    backend();
    await openLesson("The rook pawn");
    await userEvent.click(screen.getByRole("button", { name: "Step 2" })); // White: Kb6, Pa6; Black: Ka8
    // 1.a7: Black's king has no square and is not in check: stalemate (FIDE 5.2.1).
    move("a6a7");
    expect(screen.getByTestId("draws-try-over")).toHaveTextContent("Stalemate — draw");
    // The test engine's own choice (its first legal move in UCI order): best.
    await waitFor(() => expect(screen.getByTestId("draws-try-mark")).toHaveTextContent("a7: Best move"));
    move("a8b8");
    expect(draws().trial?.game.moves.map((m) => m.san)).toEqual(["a7"]);
    await userEvent.click(screen.getByRole("button", { name: "Back to the position" }));
    expect(screen.queryByTestId("draws-try-over")).not.toBeInTheDocument();
  });

  it("a dead position can be played on: no marks, and once a move is tried it says why; the answer works as before", async () => {
    backend();
    await openLesson("Not enough to mate");
    await userEvent.click(screen.getByRole("button", { name: "Step 3" })); // king and knight: a dead position (5.2.2)
    const part = screen.getByTestId("draws-try");
    expect(part).toHaveTextContent("Test your idea");
    // Not said before a move is tried: it would answer the question.
    expect(screen.queryByTestId("draws-try-dead")).not.toBeInTheDocument();
    move("g1f3");
    expect(await screen.findByTestId("draws-try-dead")).toHaveTextContent(
      "Dead position: whatever either side plays, nobody can ever checkmate. It stays a draw, so no move is better than another.",
    );
    move("e6d5");
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["1.Nf3Kd5"]);
    expect(screen.queryByText("Stockfish is marking the move…")).not.toBeInTheDocument();
    expect(screen.queryByTestId("draws-try-mark")).not.toBeInTheDocument();
    expect(screen.queryByTestId("draws-try-over")).not.toBeInTheDocument();
    await userEvent.click(within(part).getByRole("button", { name: "Back to the position" }));
    expect(draws().trial?.game.moves).toEqual([]);
    expect(screen.queryByTestId("draws-try-dead")).not.toBeInTheDocument();
    await userEvent.keyboard("2");
    expect(verdict()).toHaveAttribute("data-kind", "right");
    await userEvent.click(screen.getByRole("button", { name: "Step 4" })); // two bishops: a mate exists
    expect(screen.getByTestId("draws-try")).toBeInTheDocument();
    await userEvent.keyboard("1");
    expect(verdict()).toHaveAttribute("data-kind", "right");
    expect(screen.getByTestId("draws-try")).toBeInTheDocument();
  });

  it("a stalemate has no move to try, and says so; the answer works as before", async () => {
    backend();
    await openLesson("Stalemate and perpetual check");
    expect(screen.getByTestId("draws-try-none")).toHaveTextContent(
      "Black has no legal move here, so there is nothing to try.",
    );
    expect(screen.queryByRole("button", { name: "Back to the position" })).not.toBeInTheDocument();
    move("e8d7"); // no legal move: nothing happens
    expect(draws().trial?.game.moves).toEqual([]);
    await userEvent.keyboard("2");
    expect(verdict()).toHaveAttribute("data-kind", "right");
  });

  it("says when Stockfish cannot mark a move, and stops saying it is marking", async () => {
    backend();
    setTransportFactory(() => ({
      start: () => Promise.reject(new Error("engine program not found: /opt/8th-rank/stockfish")),
      send: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    }));
    await openLesson("King and pawn against king");
    await userEvent.click(screen.getByRole("button", { name: "Step 2" }));
    move("e5d5");
    expect(await screen.findByTestId("draws-engine-error")).toHaveTextContent(
      "Stockfish could not judge the move: could not start the engine",
    );
    expect(screen.queryByText("Stockfish is marking the move…")).not.toBeInTheDocument();
    expect(screen.queryByTestId("draws-try-mark")).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Moves" })).toHaveTextContent("Kd5");
  });
});
