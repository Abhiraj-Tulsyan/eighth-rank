import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithMantine } from "@/test/render";
import { EvalBar, evalBarState } from "./EvalBar";

describe("eval bar state", () => {
  it("is even with no evaluation yet", () => {
    expect(evalBarState({ score: null, turn: "white", outcome: null })).toEqual({ white: 50, label: "…" });
  });

  it("shows the result once the position is over", () => {
    const ended = (outcome: Parameters<typeof evalBarState>[0]["outcome"]) =>
      evalBarState({ score: { kind: "cp", value: 300 }, turn: "white", outcome });
    expect(ended({ kind: "checkmate", winner: "white" })).toEqual({ white: 100, label: "1-0" });
    expect(ended({ kind: "checkmate", winner: "black" })).toEqual({ white: 0, label: "0-1" });
    expect(ended({ kind: "stalemate" })).toEqual({ white: 50, label: "½-½" });
    expect(ended({ kind: "insufficientMaterial" })).toEqual({ white: 50, label: "½-½" });
  });

  it("gives White more of the bar when White is better, whoever is to move", () => {
    const whiteToMove = evalBarState({ score: { kind: "cp", value: 150 }, turn: "white", outcome: null });
    const blackToMove = evalBarState({ score: { kind: "cp", value: -150 }, turn: "black", outcome: null });
    expect(whiteToMove.white).toBeGreaterThan(60);
    expect(blackToMove.white).toBeCloseTo(whiteToMove.white, 10);
    expect(whiteToMove.label).toBe("+1.5");
    expect(blackToMove.label).toBe("+1.5");
  });

  it("fills the bar for a forced mate", () => {
    expect(evalBarState({ score: { kind: "mate", value: 2 }, turn: "black", outcome: null })).toEqual({
      white: 0,
      label: "#-2",
    });
  });
});

describe("eval bar", () => {
  it("draws White's share from White's side of the board", () => {
    const { rerender } = renderWithMantine(
      <EvalBar score={{ kind: "cp", value: 0 }} turn="white" orientation="white" outcome={null} />,
    );
    const bar = screen.getByRole("meter", { name: "Evaluation" });
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    expect(bar).toHaveAttribute("aria-valuetext", "0.0");
    const whitePart = bar.firstElementChild as HTMLElement;
    expect(whitePart.style.bottom).toBe("0px");
    rerender(<EvalBar score={{ kind: "cp", value: 0 }} turn="white" orientation="black" outcome={null} />);
    expect((screen.getByRole("meter").firstElementChild as HTMLElement).style.top).toBe("0px");
  });
});
