import { beforeEach, describe, expect, it, vi } from "vitest";
import { timeLeft } from "./clock";
import { currentFen, flag, INITIAL_FEN, newGame, outcomeOf } from "./game";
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

describe("two people on this computer", () => {
  const fiveThree = { timeControl: { minutes: 5, increment: 3 }, turnBoard: false };
  /** Fake time: every step of the test says exactly when it happens (in ms from the start). */
  const at = (ms: number) => vi.setSystemTime(ms);
  const left = (color: "white" | "black") => {
    const clock = store().clock;
    if (!clock) throw new Error("no clock");
    return timeLeft(clock, color, Date.now());
  };
  beforeEach(() => {
    vi.useFakeTimers();
    at(0);
  });

  it("starts a game with the chosen clock, White to move, nothing running yet", () => {
    store().tryMove("e2", "e4"); // on the free board first
    const serial = store().gameSerial;
    store().startFriendGame(fiveThree);
    expect(store()).toMatchObject({
      mode: "vs_friend",
      friend: fiveThree,
      orientation: "white",
      drawOffer: null,
    });
    expect(store().game.moves).toEqual([]);
    expect(store().gameSerial).toBe(serial + 1);
    expect(store().clock?.running).toBeNull();
    at(60_000); // a minute before the first move: not counted
    expect(left("white")).toBe(300_000);
    expect(isHumanTurn(store())).toBe(true);
  });

  it("the clocks start after White's first move; each move adds the increment and starts the other clock", () => {
    store().startFriendGame(fiveThree);
    at(10_000);
    store().tryMove("e2", "e4");
    expect(left("white")).toBe(303_000); // the first move is not timed, and earns 3 s
    expect(store().clock?.running).toEqual({ color: "black", since: 10_000 });
    at(17_500);
    expect(left("black")).toBe(292_500);
    expect(left("white")).toBe(303_000);
    store().tryMove("e7", "e5");
    expect(left("black")).toBe(295_500); // 7.5 s spent, 3 s added
    expect(store().clock?.running?.color).toBe("white");
    at(27_500);
    store().tryMove("g1", "f3");
    expect(left("white")).toBe(296_000);
    expect(store().clock?.history).toEqual([303_000, 295_500, 296_000]);
  });

  it("a promotion's clock runs while the piece is chosen", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    useGameStore.setState({ game: newGame("4k3/P7/8/8/8/8/8/4K3 w - - 0 1") });
    store().tryMove("e1", "d1"); // the clocks start; Black's runs
    at(2_000);
    store().tryMove("e8", "e7"); // White's runs
    at(5_000);
    expect(store().tryMove("a7", "a8")).toBe("promotion");
    at(9_000);
    expect(store().promote("queen")).toBe(true);
    expect(left("white")).toBe(53_000);
    expect(store().clock?.running?.color).toBe("black");
  });

  it("the flag falling while the piece is chosen ends the game; the choice comes too late", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    useGameStore.setState({ game: newGame("4k3/P7/8/8/8/8/8/4K3 w - - 0 1") });
    store().tryMove("e1", "d1");
    store().tryMove("e8", "e7"); // White's clock runs from 0
    store().tryMove("a7", "a8");
    at(60_000);
    expect(store().checkFlag()).toBe(true);
    expect(store().pendingPromotion).toBeNull();
    expect(store().promote("queen")).toBe(false);
    // White ran out; Black has a lone king and cannot checkmate: a draw (FIDE 6.9).
    expect(outcomeOf(store().game)).toEqual({ kind: "timeoutDraw", flagged: "white" });
  });

  it("the flag falls at zero: the game is lost on time and the clocks stop", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    store().tryMove("e2", "e4"); // Black's clock runs from 0
    at(59_999);
    expect(store().checkFlag()).toBe(false);
    expect(outcomeOf(store().game)).toBeNull();
    at(60_000);
    expect(store().checkFlag()).toBe(true);
    expect(outcomeOf(store().game)).toEqual({ kind: "timeout", winner: "white" });
    expect(store().clock?.running).toBeNull();
    expect(store().clock?.left.black).toBe(0);
    expect(store().checkFlag()).toBe(true); // already over on time
    expect(store().tryMove("e7", "e5")).toBe("illegal");
    expect(isHumanTurn(store())).toBe(false);
  });

  it("a move made after the time ran out does not count", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    store().tryMove("e2", "e4");
    at(61_000); // the flag fell a second ago; nobody looked
    expect(store().tryMove("e7", "e5")).toBe("illegal");
    expect(store().game.moves).toHaveLength(1);
    expect(outcomeOf(store().game)).toEqual({ kind: "timeout", winner: "white" });
  });

  it("running out of time is a draw when the opponent cannot checkmate (FIDE 6.9)", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    // White has king and queen, Black a lone king.
    useGameStore.setState({ game: newGame("4k3/8/8/8/8/8/8/3QK3 w - - 0 1") });
    store().tryMove("d1", "d2"); // Black's clock runs
    at(1_000);
    store().tryMove("e8", "f7"); // White's clock runs
    at(62_000);
    expect(store().checkFlag()).toBe(true);
    expect(outcomeOf(store().game)).toEqual({ kind: "timeoutDraw", flagged: "white" });
  });

  it("without a clock nobody runs out of time", () => {
    store().startFriendGame({ timeControl: null, turnBoard: false });
    expect(store().clock).toBeNull();
    store().tryMove("e2", "e4");
    at(10 * 3_600_000);
    expect(store().checkFlag()).toBe(false);
    expect(store().tryMove("e7", "e5")).toBe("played");
  });

  it("either side can resign at any moment; the clocks stop", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    at(4_000);
    store().resign("white"); // White resigns while Black's clock runs
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "black" });
    expect(store().clock?.running).toBeNull();
    expect(store().clock?.left.black).toBe(296_000);
    store().resign("black"); // over already
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "black" });
  });

  it("resigning without saying who resigns for the side to move", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    store().resign();
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "white" });
  });

  it("a draw offer: the other player accepts, and the game is drawn", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    store().offerDraw(); // Black, to move, offers
    expect(store().drawOffer).toBe("black");
    store().offerDraw(); // one offer at a time
    expect(store().drawOffer).toBe("black");
    at(2_000);
    store().answerDraw(true);
    expect(outcomeOf(store().game)).toEqual({ kind: "drawAgreed" });
    expect(store().drawOffer).toBeNull();
    expect(store().clock?.running).toBeNull();
    store().offerDraw(); // the game is over
    expect(store().drawOffer).toBeNull();
  });

  it("a draw offer declined, or answered with a move, and the game goes on (FIDE 9.1.2)", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    store().offerDraw();
    store().answerDraw(false);
    expect(store().drawOffer).toBeNull();
    expect(outcomeOf(store().game)).toBeNull();
    store().answerDraw(true); // nothing offered: nothing happens
    expect(outcomeOf(store().game)).toBeNull();
    // Black offers, then moves: the offer stands for White, whose move declines it.
    store().offerDraw();
    store().tryMove("e7", "e5");
    expect(store().drawOffer).toBe("black");
    store().tryMove("g1", "f3");
    expect(store().drawOffer).toBeNull();
  });

  it("the flag falling during a draw offer ends the game on time, not as a draw", () => {
    store().startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false });
    store().tryMove("e2", "e4");
    store().offerDraw();
    at(60_000);
    store().answerDraw(true);
    expect(outcomeOf(store().game)).toEqual({ kind: "timeout", winner: "white" });
  });

  it("has no take-backs", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    store().takeBack();
    expect(store().game.moves).toHaveLength(1);
  });

  it("turns the board for each player when asked, and not otherwise", () => {
    store().startFriendGame({ ...fiveThree, turnBoard: true });
    expect(store().orientation).toBe("white");
    store().tryMove("e2", "e4");
    expect(store().orientation).toBe("black");
    store().tryMove("e7", "e5");
    expect(store().orientation).toBe("white");
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    expect(store().orientation).toBe("white");
  });

  it("plays again with the same clock and board setting", () => {
    store().startFriendGame({ timeControl: { minutes: 3, increment: 2 }, turnBoard: true });
    store().tryMove("e2", "e4");
    store().resign("black");
    store().playAgain();
    expect(store()).toMatchObject({
      mode: "vs_friend",
      friend: { timeControl: { minutes: 3, increment: 2 }, turnBoard: true },
    });
    expect(store().game.moves).toEqual([]);
    expect(store().clock?.left).toEqual({ white: 180_000, black: 180_000 });
  });

  it("a saved game goes on with its clocks: the side to move's runs from when it is opened", () => {
    const played = useGameStore.getState();
    played.startFriendGame(fiveThree);
    played.tryMove("e2", "e4");
    store().tryMove("e7", "e5");
    const { game } = store();
    at(1_000_000);
    store().loadGame({
      id: "abc",
      game,
      mode: "vs_friend",
      playerColor: "white",
      level: 3,
      startedAt: 5,
      friend: { ...fiveThree, turnBoard: true, clocks: [303_000, 250_000] },
    });
    expect(store()).toMatchObject({ mode: "vs_friend", savedId: "abc", orientation: "white" });
    expect(store().friend).toEqual({ timeControl: { minutes: 5, increment: 3 }, turnBoard: true });
    expect(store().clock?.running).toEqual({ color: "white", since: 1_000_000 });
    at(1_010_000);
    expect(left("white")).toBe(293_000);
    expect(left("black")).toBe(250_000);
    // Lost on time: nothing runs, and the clock that ran out shows zero.
    store().loadGame({
      id: "ghi",
      game: flag(game),
      mode: "vs_friend",
      playerColor: "white",
      level: 3,
      startedAt: 5,
      friend: { ...fiveThree, clocks: [303_000, 250_000] },
    });
    expect(store().clock?.running).toBeNull();
    expect(store().clock?.left).toEqual({ white: 0, black: 250_000 });
    // Without a clock: no clock.
    store().loadGame({
      id: "def",
      game: store().game,
      mode: "vs_friend",
      playerColor: "white",
      level: 3,
      startedAt: 5,
      friend: { timeControl: null, turnBoard: false, clocks: [null, null] },
    });
    expect(store().clock).toBeNull();
  });

  it("leaving for another game or the free board forgets the clock and any offer", () => {
    store().startFriendGame(fiveThree);
    store().tryMove("e2", "e4");
    store().offerDraw();
    store().newBoard();
    expect(store()).toMatchObject({ mode: "two_player", clock: null, drawOffer: null });
    store().startFriendGame(fiveThree);
    store().startGame({ color: "white", level: 3 });
    expect(store()).toMatchObject({ mode: "vs_engine", clock: null });
    expect(store().checkFlag()).toBe(false);
    store().offerDraw(); // only between two people
    expect(store().drawOffer).toBeNull();
  });
});
