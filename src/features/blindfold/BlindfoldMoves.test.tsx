import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { newGame, playUci } from "@/features/game/game";
import { BlindfoldMoves } from "./BlindfoldMoves";

afterEach(() => {
  vi.useRealTimers();
});
function play(game: ReturnType<typeof newGame>, move: string) {
  const next = playUci(game, move);
  if (!next) throw Error(move);
  return next;
}

it("keeps quick replies readable for 2.5 seconds each without blocking the board", () => {
  vi.useFakeTimers();
  const game = newGame();
  const white = play(game, "e2e4");
  const black = play(white, "e7e5");
  const { rerender } = render(<BlindfoldMoves game={game} />);
  rerender(<BlindfoldMoves game={white} />);
  act(() => vi.advanceTimersByTime(500));
  rerender(<BlindfoldMoves game={black} />);
  expect(screen.getByText("White e4")).toBeVisible();
  expect(screen.getByText("Black e5")).toBeVisible();
  act(() => vi.advanceTimersByTime(500));
  rerender(<BlindfoldMoves game={play(black, "g1f3")} />);
  expect(screen.getAllByTestId("blindfold-move")).toHaveLength(3);
  act(() => vi.advanceTimersByTime(1500));
  expect(screen.queryByText("White e4")).toBeNull();
  expect(screen.getByText("Black e5")).toBeVisible();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.queryByTestId("blindfold-move")).toBeNull();
});
it("does not replay the last move when enabling Blindfold or taking back", () => {
  const root = newGame();
  const white = play(root, "e2e4");
  const black = play(white, "e7e5");
  const { rerender } = render(<BlindfoldMoves game={white} />);
  expect(screen.queryByTestId("blindfold-move")).toBeNull();
  rerender(<BlindfoldMoves game={black} />);
  expect(screen.getByText("Black e5")).toBeVisible();
  rerender(<BlindfoldMoves game={white} />);
  expect(screen.queryByTestId("blindfold-move")).toBeNull();
});

it("shows a mating move for exactly 2.5 seconds when returning from history", () => {
  vi.useFakeTimers();
  const game = ["f2f3", "e7e5", "g2g4"].reduce(play, newGame());
  const { rerender } = render(<BlindfoldMoves game={game} live={false} />);
  const mate = play(game, "d8h4");
  rerender(<BlindfoldMoves game={mate} finished />);
  const cue = screen.getByText("Black Qh4#");
  expect(cue).toHaveAttribute("data-side", "black");
  expect(cue).toBeVisible();
  act(() => vi.advanceTimersByTime(2499));
  expect(cue).toBeVisible();
  act(() => vi.advanceTimersByTime(1));
  expect(cue).not.toBeInTheDocument();
});
