import { beforeEach, describe, expect, it } from "vitest";
import { playableLine, shownPosition, stepsAvailable, stepView, useBoardView } from "./boardView";
import { currentFen, type Game, INITIAL_FEN, newGame, playUci } from "./game";

const play = (ucis: string[], g: Game = newGame()) =>
  ucis.reduce((x, u) => {
    const next = playUci(x, u);
    if (!next) throw new Error(`illegal ${u}`);
    return next;
  }, g);

const view = () => useBoardView.getState();
const game = play(["e2e4", "e7e5", "g1f3"]);

beforeEach(() => view().reset());

describe("viewing earlier positions", () => {
  it("shows the live position by default, and only that one can be played on", () => {
    expect(shownPosition(game, view())).toEqual({
      fen: currentFen(game),
      lastMove: ["g1", "f3"],
      live: true,
      ply: 3,
    });
  });

  it("steps back and forward one move at a time, and returns to the live position", () => {
    stepView(game, "back");
    expect(view().ply).toBe(2);
    const shown = shownPosition(game, view());
    expect(shown).toMatchObject({ fen: game.moves[1]?.fenAfter, lastMove: ["e7", "e5"], live: false });
    stepView(game, "back");
    stepView(game, "back");
    expect(shownPosition(game, view())).toMatchObject({ fen: INITIAL_FEN, lastMove: undefined, ply: 0 });
    stepView(game, "back"); // already at the start
    expect(view().ply).toBe(0);
    stepView(game, "forward");
    stepView(game, "forward");
    stepView(game, "forward");
    expect(view().ply).toBeNull(); // back to live
    expect(shownPosition(game, view()).live).toBe(true);
  });

  it("jumps to the first and last move", () => {
    stepView(game, "first");
    expect(view().ply).toBe(0);
    stepView(game, "last");
    expect(view().ply).toBeNull();
  });

  it("knows which steps are possible", () => {
    expect(stepsAvailable(game, view())).toEqual({ first: true, back: true, forward: false, last: false });
    stepView(game, "first");
    expect(stepsAvailable(game, view())).toEqual({ first: false, back: false, forward: true, last: true });
    expect(stepsAvailable(newGame(), { ply: null, line: null })).toEqual({
      first: false,
      back: false,
      forward: false,
      last: false,
    });
  });

  it("clamps a ply outside the game", () => {
    expect(shownPosition(game, { ply: 99, line: null }).live).toBe(true);
    expect(shownPosition(game, { ply: -5, line: null }).ply).toBe(0);
  });
});

describe("looking at an engine line", () => {
  const base = currentFen(game);

  it("opens on the line's first move, off the live position", () => {
    view().openLine(base, ["b8c6", "f1b5", "a7a6"], 2);
    expect(view().line).toMatchObject({ sans: ["Nc6", "Bb5", "a6"], step: 1, multipv: 2 });
    const shown = shownPosition(game, view());
    expect(shown.live).toBe(false);
    expect(shown.lastMove).toEqual(["b8", "c6"]);
  });

  it("steps through the line and closes when stepping back past its start", () => {
    view().openLine(base, ["b8c6", "f1b5", "a7a6"], 1);
    stepView(game, "last");
    expect(view().line?.step).toBe(3);
    stepView(game, "forward"); // already at the end
    expect(view().line?.step).toBe(3);
    stepView(game, "first");
    expect(view().line?.step).toBe(1);
    expect(stepsAvailable(game, view())).toEqual({ first: false, back: true, forward: true, last: true });
    stepView(game, "back");
    expect(view().line).toBeNull();
  });

  it("keeps only the legal start of a line, and ignores a line with no legal move", () => {
    expect(playableLine(base, ["b8c6", "e1e8", "a7a6"])).toEqual({
      moves: ["b8c6"],
      sans: ["Nc6"],
      fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    });
    view().openLine(base, ["zz", "b8c6"], 1);
    expect(view().line).toBeNull();
  });

  it("writes castling from the engine (e1g1) as O-O", () => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    expect(playableLine(fen, ["e1g1", "e8c8"]).sans).toEqual(["O-O", "O-O-O"]);
  });

  it("choosing a game move closes the line", () => {
    view().openLine(base, ["b8c6"], 1);
    view().showPly(1);
    expect(view().line).toBeNull();
    expect(view().ply).toBe(1);
  });
});
