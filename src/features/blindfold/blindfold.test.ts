import { beforeEach, describe, expect, it } from "vitest";
import { type Game, newGame, playUci } from "@/features/game/game";
import { lastMoveInfo, lastMover, lastMoveSaid, useBlindfoldStore, writtenMove } from "./blindfold";

function play(start: Game, ...ucis: string[]): Game {
  return ucis.reduce((game, uci) => {
    const next = playUci(game, uci);
    if (!next) throw new Error(`illegal: ${uci}`);
    return next;
  }, start);
}

/** The last move as shown on screen. */
const written = (game: Game) => lastMoveSaid(game)?.written;

describe("the last move, in words", () => {
  it("nothing before the first move", () => {
    expect(lastMoveInfo(newGame())).toBeNull();
    expect(lastMoveSaid(newGame())).toBeNull();
  });

  it("a pawn move, then a knight move by Black", () => {
    const g = play(newGame(), "e2e4");
    expect(lastMoveInfo(g)).toMatchObject({ san: "e4", piece: "p", from: "e2", to: "e4" });
    expect(lastMover(g)).toBe("white");
    expect(lastMoveSaid(g)).toEqual({ spoken: "e 4", written: "e4" });
    const g2 = play(g, "g8f6");
    expect(lastMover(g2)).toBe("black");
    expect(lastMoveSaid(g2)).toEqual({ spoken: "knight f 6", written: "knight f6" });
  });

  it("a pawn capture names the file it came from", () => {
    const g = play(newGame(), "e2e4", "d7d5", "e4d5");
    expect(lastMoveInfo(g)).toMatchObject({ san: "exd5", captured: "p" });
    expect(written(g)).toBe("e takes d5");
  });

  it("castling is said as short or long castle", () => {
    const start = newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    expect(written(play(start, "e1g1"))).toBe("short castle");
    expect(written(play(start, "e1g1", "e8c8"))).toBe("long castle");
  });

  it("a promotion with check: e8=Q+ next to the king on a8", () => {
    const g = play(newGame("k7/4P3/8/8/8/8/8/K7 w - - 0 1"), "e7e8q");
    expect(lastMoveInfo(g)).toMatchObject({ san: "e8=Q+", promotion: "q" });
    expect(lastMoveSaid(g)).toEqual({
      spoken: "e 8 promotes to queen, check",
      written: "e8 promotes to queen, check",
    });
  });

  it("a knight move that needs its starting file says where it came from", () => {
    const g = play(newGame(), "d2d4", "d7d5", "g1f3", "g8f6", "b1d2");
    expect(lastMoveInfo(g)?.san).toBe("Nbd2");
    expect(written(g)).toBe("knight b1 d2");
  });

  it("squares are written together, other words are left alone", () => {
    expect(writtenMove("knight b 1 d 2")).toBe("knight b1 d2");
    expect(writtenMove("e takes d 5, check")).toBe("e takes d5, check");
    expect(writtenMove("Eva 4")).toBe("Eva 4");
  });
});

describe("blindfold mode", () => {
  beforeEach(() => useBlindfoldStore.getState().setOn(false));

  it("turning it on or off hides the pieces again", () => {
    const store = useBlindfoldStore.getState();
    store.setOn(true);
    useBlindfoldStore.getState().setRevealed(true);
    expect(useBlindfoldStore.getState()).toMatchObject({ on: true, revealed: true });
    useBlindfoldStore.getState().setOn(false);
    useBlindfoldStore.getState().setOn(true);
    expect(useBlindfoldStore.getState()).toMatchObject({ on: true, revealed: false });
  });
});
