/**
 * What the board shows in each drill, before and after an answer. Square
 * marks never rely on colour alone: a tick, a cross, a dashed outline or a dot.
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import { answerOf, makeQuestion, type Question } from "./drills";
import { boardView, EMPTY_FEN, heatMark, mark, pieceFen } from "./marks";
import { Rng } from "./random";
import {
  answer,
  DEFAULT_VISION_SETTINGS,
  huntDone,
  huntTry,
  next,
  startVisionSession,
  stop,
  togglePick,
  type VisionSession,
} from "./visionSession";

const T0 = 1_765_000_000_000;

function session(
  drill: Question["drill"],
  pieces: "all" | "knight" | "bishop" = "all",
  seed = 3,
): VisionSession {
  return startVisionSession({
    drill,
    pieces,
    settings: { ...DEFAULT_VISION_SETTINGS, side: "white" },
    history: { white: [], black: [] },
    seed,
    now: T0,
  });
}

/** The marks as "kind square", sorted. */
const shown = (s: VisionSession) =>
  boardView(s)
    .marks.map((m) => {
      const [, kind, square] = /data-mark="(\w+)" data-square="(\w+)"/.exec(m.svg) ?? [];
      return `${kind} ${square}`;
    })
    .sort();

const other = (sq: string): SquareName => (sq === "a1" ? "h8" : "a1");

describe("the drill board", () => {
  it("marks carry a shape as well as a colour", () => {
    expect(mark("e4", "right").svg).toContain('data-mark="right"');
    expect(mark("e4", "right").svg).toContain("<path"); // the tick
    expect(mark("e4", "wrong").svg).toContain("<path"); // the cross
    expect(mark("e4", "missed").svg).toContain("stroke-dasharray");
    expect(mark("e4", "picked").svg).toContain("<circle");
    expect(mark("e4", "target").svg).toContain('stroke="#ffffff"'); // the white inner ring
  });

  it("find the square: nothing while asking; the square (and a miss) afterwards", () => {
    const s = session("find-square");
    const q = s.question as Extract<Question, { kind: "find" }>;
    expect(boardView(s)).toMatchObject({ fen: EMPTY_FEN, marks: [], arrows: [], covered: false });
    expect(shown(answer(s, q.square, T0 + 1))).toEqual([`right ${q.square}`]);
    expect(shown(answer(s, other(q.square), T0 + 1))).toEqual(
      [`target ${q.square}`, `wrong ${other(q.square)}`].sort(),
    );
  });

  it("name the square: the square is marked while asking", () => {
    const s = session("name-square");
    const q = s.question as Extract<Question, { kind: "name" }>;
    expect(shown(s)).toEqual([`target ${q.square}`]);
    const wrong = q.choices.find((c) => c.value !== q.square)?.value as string;
    expect(shown(answer(s, wrong, T0 + 1))).toEqual([`target ${q.square}`, `wrong ${wrong}`].sort());
  });

  it("light or dark: the board is covered until the answer, then shows the square", () => {
    const s = session("light-dark");
    const q = s.question as Extract<Question, { kind: "color" }>;
    expect(boardView(s).covered).toBe(true);
    const done = answer(s, answerOf(q), T0 + 1);
    expect(boardView(done).covered).toBe(false);
    expect(shown(done)).toEqual([`right ${q.square}`]);
  });

  it("piece moves: the piece in the learner's colour; a right move stays, a wrong one goes back with an arrow", () => {
    const s = session("piece-move", "knight");
    const q = s.question as Extract<Question, { kind: "move" }>;
    expect(boardView(s).fen).toBe(pieceFen("knight", q.from, "white"));
    expect(boardView(s).piece).toEqual({ role: "knight", square: q.from });
    const right = answer(s, q.to, T0 + 1);
    expect(boardView(right).piece?.square).toBe(q.to);
    const wrong = answer(s, other(q.to) === q.from ? "b1" : other(q.to), T0 + 1);
    expect(boardView(wrong).piece?.square).toBe(q.from);
    expect(boardView(wrong).arrows).toEqual([{ from: q.from, to: q.to, brush: "green" }]);
    expect(pieceFen("knight", "c3", "black")).toBe("8/8/8/8/8/2n5/8/8");
  });

  it("every square it reaches: dots on the squares clicked; afterwards found, missed and extra", () => {
    let s = session("piece-reach", "knight");
    const q = s.question as Extract<Question, { kind: "reach" }>;
    const [first, second] = q.squares as [SquareName, SquareName];
    const extra = other(q.from) === first ? "b8" : other(q.from);
    s = togglePick(togglePick(s, first), extra);
    expect(shown(s)).toEqual([`picked ${extra}`, `picked ${first}`].sort());
    const checked = answer(s, s.picked, T0 + 1);
    const view = shown(checked);
    expect(view).toContain(`right ${first}`);
    expect(view).toContain(`missed ${second}`);
    expect(view).toContain(`wrong ${extra}`);
  });

  it("diagonals: the shared diagonal after a yes/no; the marked diagonal while naming it", () => {
    const same = session("diagonal-same");
    const q = same.question as Extract<Question, { kind: "same-diagonal" }>;
    const after = shown(answer(same, "yes", T0 + 1));
    expect(after).toContain(`target ${q.a}`);
    expect(after).toContain(`target ${q.b}`);
    const name = session("diagonal-name");
    const d = name.question as Extract<Question, { kind: "name-diagonal" }>;
    expect(shown(name)).toEqual(d.diagonal.squares.map((sq) => `line ${sq}`).sort());
    expect(shown(answer(name, d.diagonal.id, T0 + 1))).toEqual(
      d.diagonal.squares.map((sq) => `right ${sq}`).sort(),
    );
  });

  it("piece distance: worked out with the board covered, then the piece, the square and one shortest route", () => {
    const s = session("distance", "knight");
    const q = s.question as Extract<Question, { kind: "distance" }>;
    // Asking: nothing to count on (no piece, no marked square, no arrows), the board is covered.
    const asking = boardView(s);
    expect(asking.covered).toBe(true);
    expect(asking.piece).toBeNull();
    expect(asking.fen).toBe(EMPTY_FEN);
    expect(shown(s)).toEqual([]);
    expect(asking.arrows).toEqual([]);
    // Answered: uncovered, the knight on its square, the target marked, the route drawn.
    const after = boardView(answer(s, "1", T0 + 1));
    expect(after.covered).toBe(false);
    expect(after.piece).toEqual({ role: "knight", square: q.from });
    expect(after.fen).toBe(pieceFen("knight", q.from, s.side));
    expect(after.marks.map((m) => m.square)).toEqual([q.to]);
    expect(after.arrows).toHaveLength((q.route?.length ?? 1) - 1);
    expect(after.arrows[0]?.from).toBe(q.from);
    expect(after.arrows.at(-1)?.to).toBe(q.to);
  });

  it("piece distance: a bishop that can never get there shows the piece and the square, with no route", () => {
    for (let seed = 1; seed < 400; seed++) {
      const s = session("distance", "bishop", seed);
      const q = s.question as Extract<Question, { kind: "distance" }>;
      if (q.route !== null) continue;
      const after = boardView(answer(s, "never", T0 + 1));
      expect(after.covered).toBe(false);
      expect(after.piece).toEqual({ role: "bishop", square: q.from });
      expect(after.marks.map((m) => m.square)).toEqual([q.to]);
      expect(after.arrows).toEqual([]);
      return;
    }
    throw new Error("no 'never' question in 400 seeds");
  });

  it("checks and captures: the position and the last move; the moves found and a wrong try; then all, found or missed", () => {
    // OKR9A, White to move (Kf3, Ra1; Black Kc3, Rc6, pawns a6, f4): checks Ra3+ and Rc1+, captures Kxf4 and Rxa6.
    let s: VisionSession = {
      ...session("checks-captures"),
      question: makeQuestion(
        "checks-captures",
        { target: "OKR9A", review: false },
        { rng: new Rng(1), pieces: "all", yesNo: { yes: 0, no: 0 } },
      ),
    };
    expect(boardView(s)).toMatchObject({
      fen: "8/8/p1r5/8/5p2/2k2K2/8/R7 w - - 0 65",
      lastMove: ["c4", "c3"],
      arrows: [],
      marks: [],
    });
    s = huntTry(huntTry(s, "a1", "a3"), "a1", "a2");
    expect(boardView(s).arrows).toEqual([
      { from: "a1", to: "a3", brush: "green" },
      { from: "a1", to: "a2", brush: "red" },
    ]);
    expect(shown(s)).toEqual(["wrong a2"]);
    s = huntTry(s, "a1", "c1"); // a check: the red try goes
    expect(shown(s)).toEqual([]);
    s = huntDone(s, T0 + 1000);
    expect(boardView(s).arrows).toEqual([]); // the captures start with none found
    s = huntDone(huntTry(s, "f3", "f4"), T0 + 2000);
    expect(boardView(s).arrows).toEqual([
      { from: "a1", to: "c1", brush: "green" },
      { from: "a1", to: "a3", brush: "green" },
      { from: "f3", to: "f4", brush: "green" },
      { from: "a1", to: "a6", brush: "lastMove" },
    ]);
    expect(shown(s)).toEqual(["missed a6", "right a3", "right c1", "right f4"]);
    expect(boardView(s).lastMove).toBeUndefined();
  });

  it("a finished session shows each square asked, right or wrong", () => {
    let s = session("find-square");
    const first = s.question.target;
    s = next(answer(s, other(first), T0 + 1), T0 + 2);
    const second = s.question.target;
    s = stop(answer(s, second, T0 + 3), T0 + 4);
    expect(shown(s)).toEqual([`right ${second}`, `wrong ${first}`].sort());
  });

  it("heat-map squares carry their number, in dark ink on light shades and white on dark ones", () => {
    const good = heatMark("e4", "accuracy", { answers: 4, correct: 4, accuracy: 1, medianMs: 900 }, 1000);
    expect(good.svg).toContain('data-step="0"');
    expect(good.svg).toContain(">100</text>");
    expect(good.svg).toContain('fill="#10213a"');
    const slow = heatMark("e4", "speed", { answers: 2, correct: 1, accuracy: 0.5, medianMs: 2500 }, 1000);
    expect(slow.svg).toContain('data-step="4"');
    expect(slow.svg).toContain(">2.5</text>");
    expect(slow.svg).toContain('fill="#ffffff"');
  });
});
