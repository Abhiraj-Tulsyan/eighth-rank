import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { currentPosition, legalDests, newGame } from "@/features/game/game";
import { renderWithMantine } from "@/test/render";
import { Board, type BoardProps, badgeSvg } from "./Board";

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
  it("draws the position with chessground", () => {
    renderWithMantine(<Board {...props()} />);
    expect(screen.getByTestId("board")).toHaveClass("cg-wrap");
    expect(pieces()).toHaveLength(32);
    expect(screen.getByTestId("board").querySelectorAll("coords")).toHaveLength(2);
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

describe("move badges", () => {
  it("draw a coloured circle with the mark in the square's top-right corner", () => {
    const svg = badgeSvg({ square: "a7", text: "??", color: "#e03131", name: "blunder" });
    expect(svg).toContain('data-quality="blunder"');
    expect(svg).toContain('fill="#e03131"');
    expect(svg).toContain(">??</text>");
    expect(svg).toMatch(/translate\(6\d -?\d+\)/); // right side, at the top
  });
});
