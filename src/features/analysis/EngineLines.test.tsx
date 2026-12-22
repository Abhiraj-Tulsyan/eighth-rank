import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InfoLine } from "@/engine/uciInfo";
import { INITIAL_FEN } from "@/features/game/game";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { renderWithMantine } from "@/test/render";
import { useAnalysisStore } from "./analysis";
import { EngineLines } from "./EngineLines";

const line = (multipv: number, cp: number, pv: string[], depth = 18): InfoLine => ({
  depth,
  multipv,
  score: { kind: "cp", value: cp },
  bound: null,
  pv,
  nodes: 1000,
});

beforeEach(() => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, engineLineCount: 2 } });
  useAnalysisStore.setState({
    status: "running",
    engineName: null,
    error: null,
    fen: INITIAL_FEN,
    finished: false,
    lines: [line(1, 31, ["e2e4", "e7e5", "g1f3"]), line(2, 25, ["d2d4", "d7d5"]), line(3, 10, ["c2c4"])],
  });
});

describe("engine lines", () => {
  it("shows the chosen number of lines with scores, numbered moves and the depth", () => {
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    const rows = screen.getAllByTestId("engine-line");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("+0.31. e4 e5 2. Nf3");
    expect(rows[1]).toHaveTextContent("+0.31. d4 d5");
    expect(screen.getByTestId("engine-depth")).toHaveTextContent("depth 18");
  });

  it("opens a line when it is clicked, and marks the open one", async () => {
    const onSelect = vi.fn();
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={2} onSelect={onSelect} />);
    const rows = screen.getAllByTestId("engine-line");
    expect(rows[1]).toHaveAttribute("data-selected", "true");
    await userEvent.click(rows[0] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ multipv: 1, pv: ["e2e4", "e7e5", "g1f3"] }),
    );
  });

  it("never shows lines that belong to another position", () => {
    useAnalysisStore.setState({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1" });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.queryAllByTestId("engine-line")).toHaveLength(0);
    expect(screen.getByText("Thinking…")).toBeInTheDocument();
  });

  it("says so when the game is over, and shows engine errors", () => {
    // Fool's mate: 1.f3 e5 2.g4 Qh4#. Nothing is searched in it.
    const mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    useAnalysisStore.setState({ fen: mated, lines: [], finished: true, reached: false });
    const { unmount } = renderWithMantine(
      <EngineLines fen={mated} selected={null} onSelect={() => undefined} />,
    );
    expect(screen.getByText("No moves: the game is over.")).toBeInTheDocument();
    unmount();
    useAnalysisStore.setState({ status: "error", error: "The analysis engine stopped unexpectedly." });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.getByText("The analysis engine stopped unexpectedly.")).toBeInTheDocument();
  });

  it("says time's up next to the depth when the time limit ended the search: a minute on a computer, 20 seconds on a phone", () => {
    useAnalysisStore.setState({ finished: true, reached: false, timeUp: { limitMs: 60_000, depth: 22 } });
    useAnalysisStore.setState({ lines: [line(1, 31, ["e2e4"], 19), line(2, 25, ["d2d4"], 19)] });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.getByTestId("engine-depth")).toHaveTextContent(/^Time's up \(1 minute\) · depth 19 of 22$/);
    // The lines found stay.
    expect(screen.getAllByTestId("engine-line")).toHaveLength(2);

    act(() =>
      useAnalysisStore.setState({
        lines: [line(1, 31, ["e2e4"], 12), line(2, 25, ["d2d4"], 12)],
        timeUp: { limitMs: 20_000, depth: 15 },
      }),
    );
    expect(screen.getByTestId("engine-depth")).toHaveTextContent(
      /^Time's up \(20 seconds\) · depth 12 of 15$/,
    );

    // A search that reached its depth says the depth only.
    act(() => useAnalysisStore.setState({ reached: true, timeUp: null, lines: [line(1, 31, ["e2e4"], 22)] }));
    expect(screen.getByTestId("engine-depth")).toHaveTextContent(/^depth 22$/);
  });

  it("also says time's up in short at the end of the first line, for phones, and marks the long one", () => {
    // A phone's search of depth 9 stopped by its 20 seconds at depth 6. Phones show the short one
    // and hide the long one (src/android/AndroidApp.module.css; e2e/android/timeUp.spec.ts).
    useAnalysisStore.setState({
      finished: true,
      reached: false,
      timeUp: { limitMs: 20_000, depth: 9 },
      lines: [line(1, 31, ["e2e4", "e7e5"], 6), line(2, 25, ["d2d4"], 6)],
    });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    const [first, second] = screen.getAllByTestId("engine-line") as [HTMLElement, HTMLElement];
    expect(within(first).getByTestId("engine-time-up")).toHaveTextContent(/^Time's up · 6\/9$/);
    // After the moves, once.
    expect(first.lastElementChild?.lastElementChild).toBe(within(first).getByTestId("engine-time-up"));
    expect(within(second).queryByTestId("engine-time-up")).toBeNull();
    expect(screen.getByTestId("engine-depth")).toHaveAttribute("data-time-up");

    // A search that reached its depth has neither.
    act(() => useAnalysisStore.setState({ reached: true, timeUp: null, lines: [line(1, 31, ["e2e4"], 9)] }));
    expect(screen.queryByTestId("engine-time-up")).toBeNull();
    expect(screen.getByTestId("engine-depth")).not.toHaveAttribute("data-time-up");
  });

  it("says Thinking while a search has no line yet, time's up once the time limit ended it before its first, and that the engine stopped if it answered without one", () => {
    useAnalysisStore.setState({ lines: [], finished: false, reached: false, timeUp: null });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    const box = screen.getByTestId("engine-lines");
    const spinner = () => box.querySelector(".mantine-Loader-root");
    expect(box).toHaveTextContent("Thinking…");
    expect(box).not.toHaveTextContent("Time's up");
    expect(spinner()).not.toBeNull();

    act(() => useAnalysisStore.setState({ finished: true, timeUp: { limitMs: 60_000, depth: 22 } }));
    expect(box).toHaveTextContent("Time's up: the engine found no line.");
    expect(box).not.toHaveTextContent("Thinking…");
    expect(box).not.toHaveTextContent("the game is over");
    expect(screen.queryByTestId("engine-depth")).toBeNull();
    expect(spinner()).toBeNull();

    // An engine that ends a search without a line, before its depth and its time.
    act(() => useAnalysisStore.setState({ timeUp: null }));
    expect(box).toHaveTextContent("The engine stopped before finding a line.");
    expect(box).not.toHaveTextContent("Time's up");

    // A finished search of another position says nothing about this one.
    act(() =>
      useAnalysisStore.setState({
        fen: "8/8/8/8/8/8/8/K6k w - - 0 1",
        timeUp: { limitMs: 60_000, depth: 22 },
      }),
    );
    expect(box).toHaveTextContent("Thinking…");
    expect(box).not.toHaveTextContent("Time's up");
    expect(box).not.toHaveTextContent("The engine stopped");
  });

  it("names the engine the lines come from", () => {
    useAnalysisStore.setState({ engineName: "Stockfish 19" });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.getByTestId("engine-name")).toHaveTextContent("Stockfish 19");
  });
});
