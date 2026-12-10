import { beforeEach, describe, expect, it } from "vitest";
import { currentFen, INITIAL_FEN, newGame, outcomeOf } from "./game";
import { isHumanTurn, useGameStore } from "./gameStore";

const store = () => useGameStore.getState();
const vsComputer = (color: "white" | "black" | "random") => ({ color, level: 4 }) as const;

beforeEach(() => {
  store().newBoard();
});

describe("two players on one board", () => {
  it("both sides move", () => {
    expect(store().tryMove("e2", "e4")).toBe("played");
    expect(store().tryMove("e7", "e5")).toBe("played");
    expect(store().game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(store().mode).toBe("two_player");
  });

  it("rejects illegal moves and asks the board to redraw", () => {
    const sync = store().boardSync;
    expect(store().tryMove("e2", "e5")).toBe("illegal");
    expect(store().boardSync).toBe(sync + 1);
  });

  it("asks for a promotion piece, then promotes, or cancels cleanly", () => {
    useGameStore.setState({ game: newGame("8/P7/8/8/8/8/7P/k6K w - - 0 1") });
    expect(store().tryMove("a7", "a8")).toBe("promotion");
    store().cancelPromotion();
    expect(store().game.moves).toEqual([]);
    store().tryMove("a7", "a8");
    expect(store().promote("knight")).toBe(true);
    expect(store().game.moves[0]?.san).toBe("a8=N");
    expect(store().promote("queen")).toBe(false); // nothing pending
  });

  it("promote() recovers if the pending move became impossible", () => {
    useGameStore.setState({ pendingPromotion: { from: "a7", to: "a8" } });
    expect(store().promote("queen")).toBe(false);
    expect(store().pendingPromotion).toBeNull();
  });

  it("take-back removes one move; resign ends the game for the side to move", () => {
    store().tryMove("e2", "e4");
    store().tryMove("e7", "e5");
    store().takeBack();
    expect(store().game.moves.map((m) => m.san)).toEqual(["e4"]);
    store().resign(); // Black to move resigns
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "white" });
    store().resign(); // already over: nothing changes
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "white" });
  });

  it("take-back with no moves does nothing", () => {
    const generation = store().generation;
    store().takeBack();
    expect(store().generation).toBe(generation);
  });
});

describe("against the computer", () => {
  it("starts a fresh game with the chosen colour and level", () => {
    store().tryMove("e2", "e4");
    const serial = store().gameSerial;
    store().startGame(vsComputer("black"));
    expect(currentFen(store().game)).toBe(INITIAL_FEN);
    expect(store().mode).toBe("vs_engine");
    expect(store().playerColor).toBe("black");
    expect(store().orientation).toBe("black");
    expect(store().level).toBe(4);
    expect(store().savedId).toBeNull();
    expect(store().gameSerial).toBe(serial + 1);
  });

  it("picks a random colour", () => {
    store().startGame(vsComputer("random"), () => 0.2);
    expect(store().playerColor).toBe("white");
    store().startGame(vsComputer("random"), () => 0.8);
    expect(store().playerColor).toBe("black");
  });

  it("plays again with the same choices: the same colour and level, at once", () => {
    store().startGame({ color: "black", level: 6 });
    store().resign();
    expect(outcomeOf(store().game)).not.toBeNull();
    const serial = store().gameSerial;
    store().playAgain();
    expect(store()).toMatchObject({ mode: "vs_engine", playerColor: "black", level: 6, savedId: null });
    expect(currentFen(store().game)).toBe(INITIAL_FEN);
    expect(outcomeOf(store().game)).toBeNull();
    expect(store().gameSerial).toBe(serial + 1);
  });

  it("'random colour' stays random when playing again", () => {
    store().startGame(vsComputer("random"), () => 0.2);
    expect(store().playerColor).toBe("white");
    store().playAgain(() => 0.8);
    expect(store().playerColor).toBe("black");
    expect(store().lastSettings).toEqual({ color: "random", level: 4 });
  });

  it("after a saved game is loaded, playing again keeps that game's colour and level", () => {
    store().startGame({ color: "white", level: 2 });
    store().loadGame({
      id: "abc",
      game: newGame(),
      mode: "vs_engine",
      playerColor: "black",
      level: 6,
      startedAt: 1,
    });
    store().playAgain();
    expect(store()).toMatchObject({ mode: "vs_engine", playerColor: "black", level: 6, savedId: null });
  });

  it("the person cannot move the computer's pieces or on its turn", () => {
    store().startGame(vsComputer("white"));
    expect(isHumanTurn(store())).toBe(true);
    store().tryMove("e2", "e4");
    expect(isHumanTurn(store())).toBe(false);
    expect(store().tryMove("e7", "e5")).toBe("illegal");
    expect(store().game.moves).toHaveLength(1);
  });

  it("plays the computer's move only for the current generation", () => {
    store().startGame(vsComputer("white"));
    store().tryMove("e2", "e4");
    const generation = store().generation;
    expect(store().applyComputerMove("e7e5", generation - 1)).toBe(false); // stale
    expect(store().game.moves).toHaveLength(1);
    expect(store().applyComputerMove("e7e5", generation)).toBe(true);
    expect(store().game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
  });

  it("reports an impossible engine move instead of playing it", () => {
    store().startGame(vsComputer("white"));
    store().tryMove("e2", "e4");
    expect(store().applyComputerMove("e2e4", store().generation)).toBe(false);
    expect(store().engineError).toContain("impossible move (e2e4)");
  });

  it("take-back goes back to the person's turn (two half-moves)", () => {
    store().startGame(vsComputer("white"));
    store().tryMove("e2", "e4");
    store().applyComputerMove("e7e5", store().generation);
    store().tryMove("g1", "f3");
    store().applyComputerMove("b8c6", store().generation);
    const generation = store().generation;
    store().takeBack();
    expect(store().game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(store().generation).toBe(generation + 1);
  });

  it("take-back while the computer is thinking removes only the person's move", () => {
    store().startGame(vsComputer("white"));
    store().tryMove("e2", "e4");
    store().setThinking(true);
    store().takeBack();
    expect(store().game.moves).toEqual([]);
    expect(store().thinking).toBe(false);
  });

  it("resigning always resigns for the person", () => {
    store().startGame(vsComputer("black"));
    store().applyComputerMove("e2e4", store().generation);
    store().resign();
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "white" });
  });

  it("loads a saved game and keeps its id", () => {
    store().loadGame({
      id: "abc",
      game: newGame(),
      mode: "vs_engine",
      playerColor: "black",
      level: 6,
      startedAt: 123,
    });
    expect(store()).toMatchObject({ savedId: "abc", playerColor: "black", level: 6, orientation: "black" });
    store().setSavedId("def");
    expect(store().savedId).toBe("def");
  });

  it("flips the board", () => {
    store().flip();
    expect(store().orientation).toBe("black");
    store().setEngineError("x");
    expect(store().engineError).toBe("x");
  });
});
