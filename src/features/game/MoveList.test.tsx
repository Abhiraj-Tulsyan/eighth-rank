import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
  it("selects the matching ply by tapping the grade on either side", () => {
    const onSelect = vi.fn();
    renderWithMantine(
      <MoveList
        game={play(["e2e4", "e7e5"])}
        onSelect={onSelect}
        qualities={["best", "good"]}
        words={false}
      />,
    );
    for (const [ply, san] of ["e4", "e5"].entries()) {
      const button = screen.getByRole("button", { name: san });
      fireEvent.click(within(button).getByTestId("move-quality"));
      expect(onSelect).toHaveBeenLastCalledWith(ply);
    }
  });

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

  it("with both sides' moves judged and no words, marks each move with its symbol only", () => {
    const game = play(["e2e4", "e7e5", "h2h3"]);
    renderWithMantine(<MoveList game={game} qualities={["best", "inaccuracy", "good"]} words={false} />);
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual(["1.e4★e5?!", "2.h3✓…"]);
    expect(screen.getAllByTestId("move-quality").map((m) => m.getAttribute("title"))).toEqual([
      "Best move",
      "Inaccuracy",
      "Good move",
    ]);
    expect(screen.queryAllByTestId("move-quality-word")).toHaveLength(0);
    for (const row of rows) expect(row).not.toHaveAttribute("data-with-quality");
  });
});

describe("MoveList with the coach", () => {
  it("puts the coach's sentence under the row of the move it explains", () => {
    const game = play(["e2e4", "e7e5", "d1h5", "b8c6", "h5e5"]);
    renderWithMantine(
      <MoveList
        game={game}
        qualities={["best", null, "good", null, "blunder"]}
        coach={{ ply: 4, text: "Your queen on e5 can be taken for free. Nxe5 wins it.", key: "hangs" }}
      />,
    );
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    const coach = screen.getByTestId("coach");
    expect(rows[2]).toContainElement(coach);
    expect(coach).toHaveTextContent("Your queen on e5 can be taken for free. Nxe5 wins it.");
    expect(coach).toHaveAttribute("data-key", "hangs");
    // Under the mark in words: the row reads move, mark, word, then the sentence.
    expect(rows[2]?.textContent).toBe(
      "3.Qxe5+??…BlunderYour queen on e5 can be taken for free. Nxe5 wins it.",
    );
  });

  it("finds Black's move in its row, and shows nothing without a sentence", () => {
    const game = play(["e2e4", "f7f6", "d2d4", "g7g5"]);
    const { unmount } = renderWithMantine(
      <MoveList
        game={game}
        qualities={[null, "mistake", null, "blunder"]}
        coach={{ ply: 3, text: "After g5, White can checkmate with Qh5#.", key: "allowsMate" }}
      />,
    );
    const rows = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem");
    expect(rows[1]).toContainElement(screen.getByTestId("coach"));
    unmount();
    renderWithMantine(<MoveList game={game} qualities={[null, "mistake", null, "blunder"]} />);
    expect(screen.queryByTestId("coach")).toBeNull();
  });
});
