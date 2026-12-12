import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithMantine } from "@/test/render";
import { GameOverCard, gameOverText } from "./GameOverCard";
import { outcomeReason, winnerOf } from "./game";

const SF = "Stockfish 19";

describe("who won, as the person reads it", () => {
  it("against the computer: your win, its win, a draw", () => {
    expect(gameOverText({ kind: "checkmate", winner: "white" }, true, "white", SF)).toEqual({
      title: "You won!",
      reason: "Checkmate · 1-0",
      tone: "win",
    });
    expect(gameOverText({ kind: "checkmate", winner: "white" }, true, "black", SF)).toEqual({
      title: "Stockfish 19 won",
      reason: "Checkmate · 1-0",
      tone: "loss",
    });
    expect(gameOverText({ kind: "stalemate" }, true, "black", SF)).toEqual({
      title: "Draw",
      reason: "Stalemate · ½-½",
      tone: "neutral",
    });
  });

  it("says 'You resigned' rather than naming your colour", () => {
    expect(gameOverText({ kind: "resignation", winner: "black" }, true, "white", SF)).toMatchObject({
      title: "Stockfish 19 won",
      reason: "You resigned · 0-1",
    });
  });

  it("on the free board names the colour", () => {
    expect(gameOverText({ kind: "checkmate", winner: "black" }, false, "white", SF)).toEqual({
      title: "Black wins",
      reason: "Checkmate · 0-1",
      tone: "neutral",
    });
    expect(gameOverText({ kind: "threefoldRepetition" }, false, "white", SF).title).toBe("Draw");
  });

  it.each([
    [{ kind: "checkmate", winner: "white" }, "Checkmate", "white"],
    [{ kind: "resignation", winner: "white" }, "Black resigned", "white"],
    [{ kind: "stalemate" }, "Stalemate", null],
    [{ kind: "insufficientMaterial" }, "Insufficient material", null],
    [{ kind: "threefoldRepetition" }, "Threefold repetition", null],
    [{ kind: "fiftyMoveRule" }, "50-move rule", null],
  ] as const)("%o: %s", (outcome, reason, winner) => {
    expect(outcomeReason(outcome)).toBe(reason);
    expect(winnerOf(outcome)).toBe(winner);
  });
});

describe("the card's buttons", () => {
  const text = { title: "Stockfish 19 won", reason: "You resigned · 0-1", tone: "loss" as const };
  const handlers = () => ({ onNewGame: vi.fn(), onPlayAgain: vi.fn(), onAnalyse: vi.fn(), onClose: vi.fn() });

  it("offers 'Review this game' only when there is a review to give, and opens it", async () => {
    const h = handlers();
    const onReview = vi.fn();
    const { unmount } = renderWithMantine(<GameOverCard text={text} {...h} onReview={onReview} />);
    await userEvent.click(screen.getByRole("button", { name: "Review this game" }));
    expect(onReview).toHaveBeenCalledOnce();
    expect(h.onAnalyse).not.toHaveBeenCalled();
    unmount();
    renderWithMantine(<GameOverCard text={text} {...handlers()} />);
    expect(screen.queryByRole("button", { name: "Review this game" })).toBeNull();
    expect(screen.getByRole("button", { name: "Analyse" })).toBeInTheDocument();
  });

  it("online: Rematch and Leave, what follows under the reason, and no Reset board when no rematch can be offered", async () => {
    const onPlayAgain = vi.fn();
    const onLeave = vi.fn();
    const { unmount } = renderWithMantine(
      <GameOverCard
        text={text}
        onPlayAgain={onPlayAgain}
        playAgainLabel="Rematch"
        onLeave={onLeave}
        onAnalyse={vi.fn()}
        onClose={vi.fn()}
        testIds={{ playAgain: "rematch", leave: "leave" }}
      >
        <span>Your friend wants a rematch.</span>
      </GameOverCard>,
    );
    await userEvent.click(screen.getByTestId("rematch"));
    await userEvent.click(screen.getByTestId("leave"));
    expect(onPlayAgain).toHaveBeenCalledOnce();
    expect(onLeave).toHaveBeenCalledOnce();
    expect(screen.getByText("Your friend wants a rematch.")).toBeInTheDocument();
    unmount();
    renderWithMantine(<GameOverCard text={text} onAnalyse={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Reset board" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
    expect(screen.getByRole("button", { name: "Analyse" })).toBeInTheDocument();
  });
});
