/**
 * The step engine: right moves, wrong and illegal ones (put back and
 * explained), hints after two misses, scripted replies, taps and answers.
 * Positions and expected legality follow the FIDE Laws (articles named).
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { lessonById } from "./lessons";
import { stepBoard } from "./stepBoard";
import {
  boardDests,
  type ChoiceStep,
  choose,
  HINT_AFTER_MISSES,
  hintFor,
  needsPromotionChoice,
  orientationOf,
  type PlayStep,
  playMove,
  playReply,
  readTyped,
  type Step,
  type StepState,
  shortestWay,
  startStep,
  type TapStep,
  tap,
} from "./steps";

const play = (fields: Omit<PlayStep, "kind" | "id" | "text" | "solution"> & Partial<PlayStep>): PlayStep => ({
  kind: "play",
  id: "test",
  text: "Test.",
  solution: [],
  ...fields,
});

/** Moves in UCI, one after another (replies played as they come). */
function moves(step: Step, ...list: string[]): StepState {
  let s = startStep(step);
  for (const uci of list) {
    s = playMove(step, s, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName);
    if (s.status === "waiting") s = playReply(s);
  }
  return s;
}

function from(step: Step, state: StepState, uci: string, promotion?: "queen" | "rook" | "bishop" | "knight") {
  return playMove(step, state, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName, promotion);
}

describe("collecting stars (practice board, the other side does not move)", () => {
  const rook = play({
    fen: "8/8/8/8/8/8/8/7R w - - 0 1",
    goal: { type: "collect", targets: ["h6", "b6"] },
    par: 2,
  });

  it("a move onto a star collects it; the step is done when all are collected", () => {
    let s = from(rook, startStep(rook), "h1h6");
    expect(s.found).toEqual(["h6"]);
    expect(s.status).toBe("playing");
    expect(s.lastMove).toEqual(["h1", "h6"]);
    expect(s.lastSan).toBe("Rh6");
    expect(s.fen.split(" ")[1]).toBe("w"); // still the learner's move
    s = from(rook, s, "h6b6");
    expect(s.status).toBe("done");
    expect(s.feedback).toMatchObject({ kind: "done", text: "Done." });
  });

  it("more moves than needed: done, with the shortest count said", () => {
    const s = moves(rook, "h1h2", "h2h6", "h6b6");
    expect(s.status).toBe("done");
    expect(s.moves).toBe(3);
    expect(s.feedback?.text).toMatch(/You used 3 moves; it can be done in 2/);
  });

  it("an illegal move is put back and explained (3.3), and counts as a miss", () => {
    const s = from(rook, startStep(rook), "h1g2");
    expect(s.fen).toBe(rook.fen);
    expect(s.misses).toBe(1);
    expect(s.feedback).toMatchObject({ kind: "illegal" });
    expect(s.feedback?.text).toMatch(/\(3\.3\)/);
  });

  it("after two misses a hint is offered: the first move of a shortest way from where it stands", () => {
    let s = from(rook, startStep(rook), "h1g2");
    expect(s.misses).toBeLessThan(HINT_AFTER_MISSES);
    s = from(rook, s, "h1a8");
    expect(s.misses).toBe(HINT_AFTER_MISSES);
    expect(hintFor(rook, s)?.arrow).toEqual(["h1", "h6"]);
    s = from(rook, s, "h1b1"); // a different way: the hint follows it
    expect(hintFor(rook, s)?.arrow).toEqual(["b1", "b6"]);
  });

  it("with `safe`, a square an opponent's piece attacks is refused, with the attacker pointed at", () => {
    const safe = play({
      fen: "8/8/8/8/8/2b5/8/R7 w - - 0 1",
      goal: { type: "collect", targets: ["a8"], safe: true },
    });
    const s = from(safe, startStep(safe), "a1e1"); // the bishop on c3 attacks e1
    expect(s.misses).toBe(1);
    expect(s.feedback?.text).toMatch(/The bishop on c3 attacks e1: your rook could be taken there/);
    expect(s.feedback?.cause).toEqual(["c3"]);
    expect(s.feedback?.arrows).toEqual([["c3", "e1"]]);
    expect(from(safe, startStep(safe), "a1a8").status).toBe("done");
  });

  it("only the pieces the step names may move", () => {
    const step = lessonById("rook")?.steps.find((x) => x.id === "blocked") as PlayStep;
    const s = startStep(step);
    expect(from(step, s, "a4a5")).toBe(s); // the pawn may not move here
    expect([...boardDests(step, s).keys()]).toEqual(["a1"]);
  });
});

describe("capturing everything", () => {
  const pawn = lessonById("pawn")?.steps.find((x) => x.id === "captures") as PlayStep;

  it("done when no opponent's piece is left", () => {
    expect(moves(pawn, "b2c3", "c3d4").status).toBe("playing");
    expect(moves(pawn, "b2c3", "c3d4", "d4e5").status).toBe("done");
  });

  it("a move after which the step could not be finished is refused (a pawn never moves back, 3.7.1)", () => {
    const s = from(pawn, startStep(pawn), "b2b3");
    expect(s.misses).toBe(1);
    expect(s.fen).toBe(pawn.fen);
    expect(s.feedback?.text).toMatch(/could not be finished: a pawn never moves back \(3\.7\.1\)/);
    const rook = play({
      fen: "8/8/8/8/8/8/1P6/R2n4 w - - 0 1",
      goal: { type: "captureAll" },
      movable: ["rook"],
    });
    // Not a pawn: the plain sentence (the rook can always come back, so use a board where it cannot capture at all).
    const stuck = play({
      fen: "8/8/8/8/8/8/PP6/Kn6 w - - 0 1",
      goal: { type: "captureAll" },
      movable: ["king"],
    });
    expect(from(stuck, startStep(stuck), "a1b1").status).toBe("done");
    expect(from(rook, startStep(rook), "a1d1").status).toBe("done");
  });

  it("`safe`: taking a protected piece is refused (3.1.2), the protector pointed at", () => {
    const s = play({ fen: "8/8/3p4/4n3/8/8/8/4R3 w - - 0 1", goal: { type: "captureAll", safe: true } });
    const after = from(s, startStep(s), "e1e5");
    expect(after.feedback?.text).toMatch(
      /The pawn on d6 protects e5: after that capture your rook would be taken back/,
    );
    expect(after.feedback?.cause).toEqual(["d6"]);
  });
});

describe("one-move goals", () => {
  it("check (3.9.1): a quiet move is not check", () => {
    const s = lessonById("check")?.steps[0] as PlayStep;
    const wrong = from(s, startStep(s), "a1a2");
    expect(wrong.feedback?.text).toMatch(/not check \(3\.9\.1\)/);
    expect(from(s, startStep(s), "a1e1").status).toBe("done"); // Re1+ also checks
  });

  it("mate (1.4.1, 5.2.1): stalemate and a check that is not mate are explained", () => {
    const s = lessonById("stalemate")?.steps.find((x) => x.id === "mate-not-stalemate") as PlayStep;
    const stalemate = from(s, startStep(s), "f1f7");
    expect(stalemate.feedback?.text).toMatch(
      /Stalemate: Black has no legal move but is not in check.*\(5\.2\.1\)/,
    );
    const check = from(s, startStep(s), "f1h3");
    expect(check.feedback?.text).toMatch(/Check, but not mate: Black can answer Kg8.*\(1\.4\.1\)/);
    const quiet = from(s, startStep(s), "f1f2");
    expect(quiet.feedback?.text).toMatch(/not even check/);
    expect(from(s, startStep(s), "f1f8").status).toBe("done");
  });

  it("castling (3.8.2): the other side, or not castling at all, are explained", () => {
    const king = lessonById("castling")?.steps[0] as PlayStep;
    expect(from(king, startStep(king), "e1c1").feedback?.text).toMatch(/castles on the other side/);
    expect(from(king, startStep(king), "e1f1").feedback?.text).toMatch(
      /move the king two squares.*\(3\.8\.2\)/,
    );
    // The king dropped onto its rook castles too.
    expect(from(king, startStep(king), "e1h1").status).toBe("done");
  });

  it("an illegal castling is explained, not just put back (3.8.2.2)", () => {
    const s = lessonById("castling")?.steps.find((x) => x.id === "through-attack") as PlayStep;
    const tried = from(s, startStep(s), "e1g1");
    expect(tried.feedback).toMatchObject({ kind: "illegal", cause: ["f8"] });
    expect(tried.feedback?.text).toMatch(/pass over f1, which the rook on f8 attacks/);
    expect(from(s, tried, "e1c1").status).toBe("done");
  });

  it("en passant (3.7.3.1): another move is explained", () => {
    const s = lessonById("en-passant")?.steps[0] as PlayStep;
    expect(from(s, startStep(s), "e1e2").feedback?.text).toMatch(/diagonally to d6/);
    const black = lessonById("en-passant")?.steps.find((x) => x.id === "black") as PlayStep;
    expect(from(black, startStep(black), "e8e7").feedback?.text).toMatch(/diagonally to e3/);
  });

  it("promotion (3.7.3.3): the piece must be chosen; another piece is explained", () => {
    const s = lessonById("promotion")?.steps.find((x) => x.id === "knight") as PlayStep;
    const start = startStep(s);
    expect(needsPromotionChoice(s, start, "e7", "e8")).toBe(true);
    expect(needsPromotionChoice(s, start, "h1", "h2")).toBe(false);
    expect(from(s, start, "e7e8", "queen").feedback?.text).toMatch(/A queen on e8 gives no check/); // the step's own
    expect(from(s, start, "e7e8", "rook").feedback?.text).toBe(
      "That makes a rook; this step asks for a knight.",
    );
    expect(from(s, start, "h1g1").feedback?.text).toMatch(/Move a pawn to the last rank/);
    expect(from(s, start, "e7e8", "knight").status).toBe("done");
  });

  it("escape (3.9.2): any legal move ends the check; a step about one way explains the others", () => {
    const capture = lessonById("out-of-check")?.steps.find((x) => x.id === "capture") as PlayStep;
    expect(from(capture, startStep(capture), "e1d1").feedback?.text).toMatch(
      /another way: capture the piece that gives check/,
    );
    const block = lessonById("out-of-check")?.steps.find((x) => x.id === "block") as PlayStep;
    expect(from(block, startStep(block), "e1d1").feedback?.text).toMatch(/put a piece between/);
    const king = lessonById("out-of-check")?.steps.find((x) => x.id === "move") as PlayStep;
    const pinned = lessonById("out-of-check")?.steps.find((x) => x.id === "pinned-blocker") as PlayStep;
    expect(from(pinned, startStep(pinned), "d2e3").feedback?.text).toMatch(/pinned/);
    expect(from(king, startStep(king), "e1f2").status).toBe("done");
    const anyWay = lessonById("out-of-check")?.steps.find((x) => x.id === "any") as PlayStep;
    for (const uci of ["e1d1", "d3e5", "g4e2"])
      expect(from(anyWay, startStep(anyWay), uci).status).toBe("done");
    const kingOnly = play({ fen: "k3r3/8/8/8/8/8/1R6/4K3 w - - 0 1", goal: { type: "escape", by: "king" } });
    expect(from(kingOnly, startStep(kingOnly), "b2e2").feedback?.text).toMatch(/move your king to a square/);
  });

  it("capture: a quiet move is explained; with `safe`, a protected piece too", () => {
    const s = lessonById("capture")?.steps.find((x) => x.id === "unprotected") as PlayStep;
    expect(from(s, startStep(s), "e1e2").feedback?.text).toBe("Capture one of the other side's pieces.");
    expect(from(s, startStep(s), "e1e5").feedback?.cause).toEqual(["d6"]);
    expect(from(s, startStep(s), "e1b1").status).toBe("done");
  });

  it("safe: a square an opponent's piece attacks is explained", () => {
    const s = lessonById("capture")?.steps.find((x) => x.id === "safe-square") as PlayStep;
    const wrong = from(s, startStep(s), "e4f6");
    expect(wrong.feedback?.text).toMatch(/attacks f6: your knight could be taken there/);
    for (const uci of ["e4c3", "e4c5", "e4d2"]) expect(from(s, startStep(s), uci).status).toBe("done");
  });

  it("moves: the step's own sentence for a move it names, else its general one", () => {
    const s = lessonById("capture")?.steps.find((x) => x.id === "values") as PlayStep;
    expect(from(s, startStep(s), "d3b5").feedback?.text).toMatch(/The rook is worth about 5/);
    expect(from(s, startStep(s), "d3e2").feedback?.text).toBe(
      "Capture one of the black pieces: the more valuable one.",
    );
    const bare = play({ fen: "8/8/8/8/8/8/8/R7 w - - 0 1", goal: { type: "moves", moves: ["a1a8"] } });
    expect(from(bare, startStep(bare), "a1a2").feedback?.text).toBe(
      "That is not the move this step asks for.",
    );
  });

  it("tryIllegal: the illegal move tried is the point; a legal one is not, another illegal one is explained", () => {
    const s = lessonById("castling")?.steps.find((x) => x.id === "into-check") as PlayStep;
    const legalMove = from(s, startStep(s), "e1d1");
    expect(legalMove.feedback?.text).toMatch(/Try castling on the king's side/);
    const otherIllegal = from(s, startStep(s), "e1e3");
    expect(otherIllegal.feedback?.kind).toBe("illegal");
    const tried = from(s, startStep(s), "e1g1");
    expect(tried.status).toBe("done");
    expect(tried.feedback?.text).toMatch(/A king may never castle into check/);
    expect(tried.feedback?.cause).toEqual(["g8"]);
    const general = play({ fen: s.fen, goal: { type: "tryIllegal", moves: ["e1g1"] } });
    expect(from(general, startStep(general), "e1d1").feedback?.text).toMatch(/That move is allowed/);
    expect(from(general, startStep(general), "e1g1").feedback?.text).toMatch(/would land on g1/);
  });
});

describe("scripted lines: the learner's moves, each answered by the opponent", () => {
  const lost = lessonById("castling")?.steps.find((x) => x.id === "rights-lost") as PlayStep;

  it("a move off the line is refused, naming the move to play", () => {
    const s = from(lost, startStep(lost), "e1g1"); // legal now, but not this step's way
    expect(s.feedback?.text).toBe("Not yet: in this step, play Kf1 now.");
    expect(s.misses).toBe(1);
  });

  it("an accepted move waits for the reply; the reply comes, then the goal", () => {
    let s = from(lost, startStep(lost), "e1f1");
    expect(s.status).toBe("waiting");
    expect(s.reply).toBe("e8d8");
    expect(boardDests(lost, s).size).toBe(0); // nothing to move while waiting
    expect(from(lost, s, "f1e1")).toBe(s);
    s = playReply(s);
    expect(s).toMatchObject({ status: "playing", reply: null, lastMove: ["e8", "d8"], lastSan: "Kd8" });
    s = playReply(from(lost, s, "f1e1"));
    expect(hintFor(lost, { ...s, misses: 2 })?.arrow).toEqual(["e1", "g1"]);
    const tried = from(lost, s, "e1g1");
    expect(tried.status).toBe("done");
    expect(tried.feedback?.text).toMatch(/lost the right to castle.*\(3\.8\.2\.1\)/);
  });

  it("the hint during a line is its next move", () => {
    expect(hintFor(lost, { ...startStep(lost), misses: 2 })?.arrow).toEqual(["e1", "f1"]);
  });

  it("no reply due: nothing happens; a scripted reply that is not legal is a broken lesson", () => {
    const s = startStep(lost);
    expect(playReply(s)).toBe(s);
    expect(() => playReply({ ...s, status: "waiting", reply: "e8e1" })).toThrow(/illegal scripted reply/);
  });

  it("a line part with no reply goes straight on (practice boards)", () => {
    const step = play({
      fen: "8/8/8/8/8/8/8/R7 w - - 0 1",
      line: [{ moves: ["a1a2"] }],
      goal: { type: "moves", moves: ["a2h2"] },
    });
    const s = from(step, startStep(step), "a1a2");
    expect(s.status).toBe("playing");
    expect(from(step, s, "a2h2").status).toBe("done");
  });
});

describe("tapping squares", () => {
  const files = lessonById("board")?.steps[0] as TapStep;

  it("right squares are found; a wrong one is explained with its file (2.4)", () => {
    let s = tap(files, startStep(files), "e2");
    expect(s.found).toEqual(["e2"]);
    expect(tap(files, s, "e2")).toBe(s); // found already
    s = tap(files, s, "d4");
    expect(s.wrong).toBe("d4");
    expect(s.feedback?.text).toBe("d4 is on the d-file. The e-file is the fifth column from the left.");
    s = tap(files, s, "e5");
    expect(s.wrong).toBeNull();
    s = tap(files, s, "e8");
    expect(s.status).toBe("done"); // three were needed
    expect(tap(files, s, "e1")).toBe(s);
  });

  it("where a piece cannot go, its rule explains it (3.6)", () => {
    const knight = lessonById("knight")?.steps.find((x) => x.id === "eight") as TapStep;
    const s = tap(knight, startStep(knight), "d5");
    expect(s.feedback?.text).toMatch(/in an L.*\(3\.6\)/);
    const queen = lessonById("queen")?.steps.find((x) => x.id === "what-can-she-take") as TapStep;
    const behind = tap(queen, startStep(queen), "h8");
    expect(behind.feedback?.text).toMatch(/the pawn on g7 is in the way \(3\.5\)/);
    expect(behind.feedback?.cause).toEqual(["g7"]);
    // A square she reaches but that holds no piece: the step's own sentence.
    expect(tap(queen, startStep(queen), "d5").feedback?.text).toBe(
      "d5 is not a piece she can capture: tap the black pieces.",
    );
  });

  it("{piece} names what stands on the square; with no sentence, a plain one", () => {
    const who = lessonById("check")?.steps.find((x) => x.id === "who-checks") as TapStep;
    expect(tap(who, startStep(who), "a8").feedback?.text).toBe(
      "Not that one: the rook on a8 does not attack your king on e1.",
    );
    const bare: TapStep = {
      kind: "tap",
      id: "t",
      text: "",
      fen: "8/8/8/8/8/8/8/8 w - - 0 1",
      targets: ["a1"],
    };
    expect(tap(bare, startStep(bare), "b2").feedback?.text).toBe("b2 is not one of them.");
    expect(hintFor(bare, startStep(bare))).toEqual({ square: "a1" });
  });
});

describe("questions", () => {
  const q = lessonById("bishop")?.steps.find((x) => x.id === "never") as ChoiceStep;

  it("a wrong answer shows the reason and is marked; the right one ends the step", () => {
    let s = choose(q, startStep(q), "2");
    expect(s).toMatchObject({ status: "playing", wrong: "2", misses: 1 });
    expect(s.feedback?.text).toMatch(/always stays on its own colour \(3\.2\)/);
    expect(choose(q, s, "maybe")).toBe(s); // not one of its answers
    s = choose(q, s, "never");
    expect(s.status).toBe("done");
    expect(hintFor(q, startStep(q))).toBeNull();
  });

  it("each kind of step ignores the other kinds' actions", () => {
    const s = startStep(q);
    expect(tap(q, s, "e4")).toBe(s);
    expect(playMove(q, s, "c1", "e3")).toBe(s);
    const files = lessonById("board")?.steps[0] as TapStep;
    expect(choose(files, startStep(files), "x").status).toBe("playing");
    expect(boardDests(files, startStep(files)).size).toBe(0);
  });
});

describe("the board for a step", () => {
  it("stars on the squares still to collect, the learner's side at the bottom", () => {
    const s = lessonById("rook")?.steps.find((x) => x.id === "three-stars") as PlayStep;
    let state = startStep(s);
    const kinds = (st: StepState) =>
      stepBoard(s, st, null).marks.map((m) => m.svg.match(/data-mark="(\w+)"/)?.[1]);
    expect(kinds(state)).toEqual(["star", "star", "star"]);
    state = from(s, state, "h1h6");
    expect(stepBoard(s, state, null).marks.map((m) => m.square)).toEqual(["b6", "b2"]);
    const view = stepBoard(s, state, null);
    expect(view).toMatchObject({ orientation: "white", turn: "white", interactive: true, check: false });
    expect(view.lastMove).toEqual(["h1", "h6"]);
  });

  it("a mistake's cause in a dashed ring with a red arrow; a hint as a green arrow or a marked square", () => {
    const s = lessonById("castling")?.steps.find((x) => x.id === "through-attack") as PlayStep;
    const state = from(s, startStep(s), "e1g1");
    const view = stepBoard(s, state, { arrow: ["e1", "c1"] });
    expect(view.marks.map((m) => m.svg)).toEqual([
      expect.stringContaining('data-mark="cause" data-square="f8"'),
    ]);
    expect(view.arrows).toEqual([
      { from: "f8", to: "f1", brush: "red" },
      { from: "e1", to: "c1", brush: "green" },
    ]);
    const files = lessonById("board")?.steps[0] as TapStep;
    expect(stepBoard(files, startStep(files), { square: "e1" }).marked).toEqual(["e1"]);
  });

  it("tap steps: found squares ticked, the wrong one crossed; step marks and arrows from the start", () => {
    const d = lessonById("board")?.steps.find((x) => x.id === "diagonal") as TapStep;
    let state = tap(d, startStep(d), "b4");
    state = tap(d, state, "h8");
    const marks = stepBoard(d, state, null).marks.map((m) =>
      m.svg.match(/data-mark="(\w+)" data-square="(\w+)"/)?.slice(1),
    );
    expect(marks).toEqual([
      ["target", "a5"],
      ["target", "e1"],
      ["right", "b4"],
      ["wrong", "h8"],
    ]);
    const trade = lessonById("capture")?.steps.find((x) => x.id === "bad-trade") as ChoiceStep;
    expect(stepBoard(trade, startStep(trade), null).arrows).toEqual([
      { from: "c3", to: "d5", brush: "paleBlue" },
    ]);
  });

  it("the king in check is shown; a black-to-move step is seen from Black unless it says otherwise", () => {
    const s = lessonById("out-of-check")?.steps[0] as PlayStep;
    expect(stepBoard(s, startStep(s), null).check).toBe("white");
    const black = lessonById("mate-in-one")?.steps.find((x) => x.id === "black") as PlayStep;
    expect(orientationOf(black)).toBe("black");
    const stale = lessonById("stalemate")?.steps[0] as ChoiceStep;
    expect(orientationOf(stale)).toBe("white");
  });

  it("where pieces may be dropped: anywhere but on their own pieces, and the castling squares", () => {
    const s = lessonById("castling")?.steps.find((x) => x.id === "in-between") as PlayStep;
    const dests = boardDests(s, startStep(s));
    const king = dests.get("e1") ?? [];
    expect(king).toContain("g1"); // taken by the knight, but a castling try is explained
    expect(king).toContain("c1");
    expect(king).not.toContain("h1"); // castling not allowed: the rook square is not offered
    expect(dests.get("g1")).not.toContain("h1");
    const free = lessonById("castling")?.steps[0] as PlayStep;
    expect(boardDests(free, startStep(free)).get("e1")).toContain("h1"); // the king onto its rook castles
  });
});

describe("typing a move or a square", () => {
  const rook = lessonById("rook")?.steps[0] as PlayStep;
  const s = startStep(rook);

  it("reads squares, SAN and castling", () => {
    expect(readTyped(rook, s, "c2c7")).toEqual({ kind: "move", from: "c2", to: "c7" });
    expect(readTyped(rook, s, " C2-C7 ")).toEqual({ kind: "move", from: "c2", to: "c7" });
    expect(readTyped(rook, s, "Rc7")).toEqual({ kind: "move", from: "c2", to: "c7" });
    expect(readTyped(rook, s, "Rd3").kind).toBe("unclear");
    const castle = lessonById("castling")?.steps.find((x) => x.id === "in-check") as PlayStep;
    // Read even though it is not allowed, so the rules can say why.
    expect(readTyped(castle, startStep(castle), "O-O")).toEqual({ kind: "move", from: "e1", to: "g1" });
    expect(readTyped(castle, startStep(castle), "0-0-0")).toEqual({ kind: "move", from: "e1", to: "c1" });
    const promo = lessonById("promotion")?.steps.find((x) => x.id === "knight") as PlayStep;
    expect(readTyped(promo, startStep(promo), "e8=N")).toEqual({
      kind: "move",
      from: "e7",
      to: "e8",
      promotion: "knight",
    });
    expect(readTyped(promo, startStep(promo), "e7e8q")).toEqual({
      kind: "move",
      from: "e7",
      to: "e8",
      promotion: "queen",
    });
  });

  it("reads a square in tap steps; questions are answered with their buttons", () => {
    const files = lessonById("board")?.steps[0] as TapStep;
    expect(readTyped(files, startStep(files), "E4")).toEqual({ kind: "square", square: "e4" });
    expect(readTyped(files, startStep(files), "e9").kind).toBe("unclear");
    const q = lessonById("bishop")?.steps.find((x) => x.id === "never") as ChoiceStep;
    expect(readTyped(q, startStep(q), "e4").kind).toBe("unclear");
  });
});

describe("the shortest way", () => {
  it("is null for steps that are not multi-move, or already done", () => {
    const check = lessonById("check")?.steps[0] as PlayStep;
    expect(shortestWay(check, startStep(check))).toBeNull();
    const rook = lessonById("rook")?.steps[0] as PlayStep;
    expect(shortestWay(rook, { ...startStep(rook), status: "done" })).toBeNull();
  });
});
