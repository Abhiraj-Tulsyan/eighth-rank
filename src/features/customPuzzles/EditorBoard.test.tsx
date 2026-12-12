/** The puzzle editor's board, drawn by the real chessground (jsdom has no layout, so drags are tested in e2e/). */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithMantine } from "@/test/render";
import { EditorBoard, type EditorBoardProps, placementOfPieces } from "./EditorBoard";

function props(overrides: Partial<EditorBoardProps> = {}): EditorBoardProps {
  return {
    placement: { e1: "K", e8: "k", d2: "P" },
    orientation: "white",
    coordinates: true,
    picked: null,
    onChange: vi.fn(),
    onPlace: vi.fn(),
    onPick: vi.fn(),
    ...overrides,
  };
}

const pieces = () => screen.getByTestId("board").querySelectorAll("piece:not(.ghost)");

describe("the editor's board", () => {
  it("draws the pieces it is given, and follows them", async () => {
    const { rerender } = renderWithMantine(<EditorBoard {...props()} />);
    expect(pieces()).toHaveLength(3);
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", "4k3/8/8/8/8/8/3P4/4K3");
    rerender(<EditorBoard {...props({ placement: { e1: "K" } })} />);
    // Without animation, chessground draws on the next frame.
    await waitFor(() => expect(pieces()).toHaveLength(1));
  });

  it("has a palette of six pieces above (the far side's) and under (the near side's) the board", () => {
    const { rerender } = renderWithMantine(<EditorBoard {...props()} />);
    const groups = screen
      .getAllByRole("group")
      .filter((g) => g.getAttribute("aria-label")?.endsWith("pieces"));
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Black pieces", "White pieces"]);
    expect(
      within(groups[1] as HTMLElement)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["White king", "White queen", "White rook", "White bishop", "White knight", "White pawn"]);
    rerender(<EditorBoard {...props({ orientation: "black" })} />);
    const flipped = screen
      .getAllByRole("group")
      .filter((g) => g.getAttribute("aria-label")?.endsWith("pieces"));
    expect(flipped.map((g) => g.getAttribute("aria-label"))).toEqual(["White pieces", "Black pieces"]);
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  });

  it("shows the board's own buttons last, under the lower palette, only when given", () => {
    const { rerender } = renderWithMantine(<EditorBoard {...props()} />);
    expect(screen.queryByTestId("editor-tools")).not.toBeInTheDocument();
    rerender(<EditorBoard {...props({ tools: <button type="button">Clear board</button> })} />);
    const tools = screen.getByTestId("editor-tools");
    expect(within(tools).getByRole("button", { name: "Clear board" })).toBeInTheDocument();
    const lower = screen.getByRole("group", { name: "White pieces" });
    // After the lower palette in the page's order: under it on screen.
    expect(lower.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("picks a piece with a click, and the picked one again puts it down", async () => {
    const onPick = vi.fn();
    const { rerender } = renderWithMantine(<EditorBoard {...props({ onPick })} />);
    await userEvent.click(screen.getByRole("button", { name: "Black knight" }));
    expect(onPick).toHaveBeenLastCalledWith("n");
    rerender(<EditorBoard {...props({ onPick, picked: "n" })} />);
    const knight = screen.getByRole("button", { name: "Black knight" });
    expect(knight).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "White knight" })).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(knight);
    expect(onPick).toHaveBeenLastCalledWith(null);
  });

  it("reads chessground's pieces as a placement, leaving out a piece still being dragged in", () => {
    const pieces = new Map([
      ["e1", { role: "king", color: "white" }],
      ["h7", { role: "pawn", color: "black" }],
      ["a0", { role: "queen", color: "white" }],
    ] as const);
    expect(placementOfPieces(pieces)).toEqual({ e1: "K", h7: "p" });
  });
});
