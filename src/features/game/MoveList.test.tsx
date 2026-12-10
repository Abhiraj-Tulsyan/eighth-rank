import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithMantine } from "@/test/render";
import { type Game, newGame, playUci } from "./game";
import { MoveList } from "./MoveList";

function play(ucis: string[], start = newGame()): Game {
  return ucis.reduce((g, u) => playUci(g, u) as Game, start);
}

describe("MoveList", () => {
  it("invites the first move when empty", () => {
    renderWithMantine(<MoveList game={newGame()} />);
    expect(screen.getByText(/No moves yet/)).toBeInTheDocument();
  });

  it("shows numbered rows in SAN and marks the latest move", () => {
    renderWithMantine(<MoveList game={play(["e2e4", "e7e5", "g1f3"])} />);
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["1.e4e5", "2.Nf3…"]);
    expect(screen.getByText("Nf3")).toHaveAttribute("data-current", "true");
    expect(screen.getByText("e4")).not.toHaveAttribute("data-current");
  });

  it("shows an ellipsis for White when Black moved first", () => {
    const start = newGame("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
    renderWithMantine(<MoveList game={play(["e7e5"], start)} />);
    expect(screen.getByRole("listitem").textContent).toBe("1.…e5");
  });
});

describe("MoveList with move feedback", () => {
  it("marks each judged move and says what the mark means at the end of its row", () => {
    const game = play(["e2e4", "e7e5", "h2h3", "b8c6", "d2d4"]);
    renderWithMantine(<MoveList game={game} qualities={["best", null, "inaccuracy", null, "blunder"]} />);
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["1.e4★e5Best", "2.h3?!Nc6Inaccuracy", "3.d4??…Blunder"]);
    expect(screen.getAllByTestId("move-quality-word").map((w) => w.getAttribute("data-quality"))).toEqual([
      "best",
      "inaccuracy",
      "blunder",
    ]);
  });

  it("leaves the space empty for rows without a judged move, and has no column without feedback", () => {
    const game = play(["e2e4", "e7e5"]);
    const { unmount } = renderWithMantine(<MoveList game={game} qualities={[null, null]} />);
    expect(screen.queryAllByTestId("move-quality-word")).toHaveLength(0);
    unmount();
    renderWithMantine(<MoveList game={game} />);
    expect(screen.getByRole("listitem")).not.toHaveAttribute("data-with-quality");
  });

  it("works when you play Black", () => {
    const game = play(["e2e4", "c7c5"]);
    renderWithMantine(<MoveList game={game} qualities={[null, "good"]} />);
    expect(screen.getByRole("listitem").textContent).toBe("1.e4c5✓Good");
  });
});
