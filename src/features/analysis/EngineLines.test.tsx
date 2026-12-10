import { screen } from "@testing-library/react";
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
    useAnalysisStore.setState({ lines: [], finished: true });
    const { unmount } = renderWithMantine(
      <EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />,
    );
    expect(screen.getByText("No moves: the game is over.")).toBeInTheDocument();
    unmount();
    useAnalysisStore.setState({ status: "error", error: "The analysis engine stopped unexpectedly." });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.getByText("The analysis engine stopped unexpectedly.")).toBeInTheDocument();
  });

  it("names the engine the lines come from", () => {
    useAnalysisStore.setState({ engineName: "Stockfish 19" });
    renderWithMantine(<EngineLines fen={INITIAL_FEN} selected={null} onSelect={() => undefined} />);
    expect(screen.getByTestId("engine-name")).toHaveTextContent("Stockfish 19");
  });
});
