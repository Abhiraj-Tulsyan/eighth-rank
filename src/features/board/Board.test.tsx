import * as chessground from "@lichess-org/chessground";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { currentPosition, legalDests, newGame } from "@/features/game/game";
import { renderWithMantine } from "@/test/render";
import { Board, type BoardProps, badgeSvg } from "./Board";

vi.mock("@lichess-org/chessground", { spy: true });

const start = newGame();

function props(overrides: Partial<BoardProps> = {}): BoardProps {
  return {
    fen: start.startFen,
    orientation: "white",
    turnColor: "white",
    dests: legalDests(currentPosition(start)),
    lastMove: undefined,
    check: false,
    coordinates: true,
    interactive: true,
    syncToken: 0,
    onMove: vi.fn(),
    ...overrides,
  };
}

const wrap = () => screen.getByTestId("board").querySelector("cg-container")?.parentElement;
// chessground keeps one hidden "ghost" piece for drag previews; count real pieces only.
const pieces = () => screen.getByTestId("board").querySelectorAll("piece:not(.ghost)");

describe("Board", () => {
  async function firstTouch() {
    // Allow synthetic touches on this instance only. Force first-touch behaviour.
    const { Chessground: create } = await vi.importActual<typeof chessground>("@lichess-org/chessground");
    vi.mocked(chessground.Chessground).mockImplementationOnce((el, config) => {
      const api = create(el, { ...config, trustAllEvents: true });
      api.state.stats.dragged = false;
      return api;
    });
    const onMove = vi.fn();
    try {
      renderWithMantine(<Board {...props({ onMove })} />);
    } finally {
      vi.mocked(chessground.Chessground).mockReset();
    }
    const board = screen.getByTestId("board").querySelector("cg-board");
    if (!board) throw new Error("Expected Chessground board");
    vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    const finger = (y: number) => ({ clientX: 175, clientY: y });
    const swipe = (startY: number, endY: number, lastY = startY) => {
      // All events in one task. No animation frame can run before the lift.
      fireEvent.touchStart(board, { touches: [finger(startY)], targetTouches: [finger(startY)] });
      fireEvent.touchMove(board, { touches: [finger(lastY)], targetTouches: [finger(lastY)] });
      fireEvent.touchEnd(board, { touches: [], changedTouches: [finger(endY)] });
    };
    return { onMove, swipe };
  }

  it("uses the lift square when the first swipe finishes before the next animation frame", async () => {
    const { onMove, swipe } = await firstTouch();
    swipe(325, 225, 275); // d2, last move on d3, lift on d4
    await waitFor(() => expect(onMove).toHaveBeenCalledWith("d2", "d4"));
    expect(onMove).toHaveBeenCalledOnce();
  });

  it.each([175, -5])("ignores an illegal or off-board first swipe ending at y=%i", async (endY) => {
    const { onMove, swipe } = await firstTouch();
    swipe(325, endY, 275);
    swipe(325, 225);
    await waitFor(() => expect(onMove).toHaveBeenCalledWith("d2", "d4"));
    expect(onMove).toHaveBeenCalledOnce();
  });

  it("keeps tap selection when the finger shifts slightly", async () => {
    const { onMove, swipe } = await firstTouch();
    swipe(325, 324);
    swipe(225, 225);
    await waitFor(() => expect(onMove).toHaveBeenCalledWith("d2", "d4"));
    expect(onMove).toHaveBeenCalledOnce();
  });

  it("draws the position with chessground", () => {
    renderWithMantine(<Board {...props()} />);
    expect(screen.getByTestId("board")).toHaveClass("cg-wrap");
    expect(pieces()).toHaveLength(32);
    expect(screen.getByTestId("board").querySelectorAll("coords")).toHaveLength(2);
  });

  it("puts bars right above and under the board when given (the players' clocks), and none otherwise", () => {
    const { rerender } = renderWithMantine(<Board {...props()} />);
    expect(screen.queryByTestId("board-above")).toBeNull();
    expect(screen.queryByTestId("board-below")).toBeNull();
    rerender(<Board {...props({ above: <span>Black 5:00</span>, below: <span>White 5:00</span> })} />);
    const column = screen.getByTestId("board").parentElement?.parentElement;
    const parts = [...(column?.children ?? [])].map(
      (el) => el.getAttribute("data-testid") ?? el.firstElementChild?.getAttribute("data-testid"),
    );
    expect(parts).toEqual(["board-above", "board", "board-below"]);
    expect(screen.getByTestId("board-above")).toHaveTextContent("Black 5:00");
    expect(screen.getByTestId("board-below")).toHaveTextContent("White 5:00");
    // The board leaves room for them: the frame says they are there.
    expect(column?.closest("[data-above]")?.hasAttribute("data-below")).toBe(true);
  });

  it("is a group named Chess board, for assistive technology (the macOS real-app tests find it so)", () => {
    renderWithMantine(<Board {...props()} />);
    expect(screen.getByRole("group", { name: "Chess board" })).toBe(screen.getByTestId("board"));
  });

  it("follows the orientation prop", () => {
    const { rerender } = renderWithMantine(<Board {...props()} />);
    expect(wrap()).toHaveClass("orientation-white");
    rerender(<Board {...props({ orientation: "black" })} />);
    expect(wrap()).toHaveClass("orientation-black");
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  });

  it("redraws when the position changes", () => {
    const { rerender } = renderWithMantine(<Board {...props()} />);
    rerender(<Board {...props({ fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1" })} />);
    expect(pieces()).toHaveLength(2);
  });

  it("can hide coordinates", () => {
    const { rerender } = renderWithMantine(<Board {...props()} />);
    rerender(<Board {...props({ coordinates: false })} />);
    expect(screen.getByTestId("board").querySelectorAll("coords")).toHaveLength(0);
  });

  it("highlights the king in check and the last move", () => {
    renderWithMantine(
      <Board {...props({ fen: "4k3/8/8/8/8/8/8/4KQ2 b - - 0 1", check: "black", lastMove: ["f2", "f1"] })} />,
    );
    const board = screen.getByTestId("board");
    expect(board.querySelector("square.check")).not.toBeNull();
    expect(board.querySelectorAll("square.last-move")).toHaveLength(2);
  });

  it("cleans up when unmounted", () => {
    const { unmount } = renderWithMantine(<Board {...props()} />);
    unmount();
    expect(screen.queryByTestId("board")).not.toBeInTheDocument();
  });
});

describe("square drawings, square presses and coordinates", () => {
  it("keeps supplied annotations visible when switching to and from view-only", async () => {
    const board = props({ interactive: false, annotations: [{ orig: "d5", dest: "d6", brush: "green" }] });
    const { rerender } = renderWithMantine(<Board {...board} />);
    const arrow = () => screen.getByTestId("board").querySelector("svg.cg-shapes line");
    await waitFor(() => expect(arrow()).not.toBeNull());
    rerender(<Board {...board} viewOnly />);
    expect(wrap()).not.toHaveClass("manipulable");
    await waitFor(() => expect(arrow()).not.toBeNull());
    rerender(<Board {...board} />);
    expect(wrap()).toHaveClass("manipulable");
    await waitFor(() => expect(arrow()).not.toBeNull());
  });

  it("draws SVG on squares under the pieces, and replaces them", async () => {
    const svg = (square: "e4" | "d5") => ({
      square,
      svg: `<g data-mark="target" data-square="${square}"></g>`,
    });
    const { rerender } = renderWithMantine(<Board {...props({ squareSvgs: [svg("e4")] })} />);
    const marks = () =>
      [...screen.getByTestId("board").querySelectorAll(".cg-custom-below [data-mark]")].map((m) =>
        m.getAttribute("data-square"),
      );
    await waitFor(() => expect(marks()).toEqual(["e4"]));
    rerender(<Board {...props({ squareSvgs: [svg("d5")] })} />);
    await waitFor(() => expect(marks()).toEqual(["d5"]));
    // Recreated with other coordinates, the board still shows them.
    rerender(<Board {...props({ squareSvgs: [svg("d5")], coordinates: false })} />);
    await waitFor(() => expect(marks()).toEqual(["d5"]));
  });

  it("puts coordinates on every square when asked", () => {
    renderWithMantine(<Board {...props({ coordinates: "squares" })} />);
    const board = screen.getByTestId("board");
    expect(board.querySelectorAll("coords.squares")).toHaveLength(8);
    expect(board.querySelectorAll("coords.files")).toHaveLength(0);
  });
});

describe("move badges", () => {
  it("draw a coloured circle with the mark in the square's top-right corner", () => {
    const svg = badgeSvg({ square: "a7", text: "??", color: "#e03131", name: "blunder" });
    expect(svg).toContain('data-quality="blunder"');
    expect(svg).toContain('data-square="a7"'); // which square it marks, for tests and tools
    expect(svg).toContain('fill="#e03131"');
    expect(svg).toContain(">??</text>");
    expect(svg).toMatch(/translate\(6\d -?\d+\)/); // right side, at the top
  });
});
