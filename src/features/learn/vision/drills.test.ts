/**
 * The questions each drill asks and how answers are judged. Expected values
 * come from the geometry of the board (counted here), never from the code.
 */
import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import {
  answerOf,
  choiceForKey,
  colorReason,
  DRILL_GROUPS,
  type DrillId,
  diagonalReason,
  distanceChoices,
  goesOnByItself,
  groupOf,
  itemName,
  itemsOf,
  judge,
  keyOf,
  makeQuestion,
  moveSan,
  moveWords,
  nameChoices,
  OWN_SESSION_DRILLS,
  type Question,
  squaresOfItem,
  yesChance,
} from "./drills";
import { DIAGONALS, diagonalById, rotateDiagonal, VISION_PIECES, type VisionPiece } from "./geometry";
import { Rng } from "./random";
import { ALL_SQUARES, fileOf, rankOf, rotate180, squareColor } from "./squares";

const df = (a: SquareName, b: SquareName) => Math.abs(fileOf(a) - fileOf(b));
const dr = (a: SquareName, b: SquareName) => Math.abs(rankOf(a) - rankOf(b));
const onOneDiagonal = (a: SquareName, b: SquareName) => a !== b && df(a, b) === dr(a, b);

function ask<K extends Question["kind"]>(
  drill: DrillId,
  target: string,
  seed: number,
  pieces: VisionPiece | "all" = "all",
): Extract<Question, { kind: K }> {
  return makeQuestion(
    drill,
    { target, review: false },
    { rng: new Rng(seed), pieces, yesNo: { yes: 0, no: 0 } },
  ) as Extract<Question, { kind: K }>;
}

describe("the drills", () => {
  it("are nine in the section, the piece and diagonal drills with several modes", () => {
    expect(DRILL_GROUPS.map((g) => g.title)).toEqual([
      "Find the square",
      "Name the square",
      "Light or dark",
      "Piece moves",
      "Diagonals",
      "Piece distance",
      "Checks and captures",
      "Remember a position",
      "Moves in your head",
    ]);
    expect(groupOf("piece-reach").modes.map((m) => m.drill)).toEqual(["piece-move", "piece-reach"]);
    expect(groupOf("diagonal-name").modes).toHaveLength(3);
    expect(itemsOf("find-square")).toHaveLength(64);
    expect(itemsOf("diagonal-name")).toHaveLength(26);
    expect(goesOnByItself("find-square")).toBe(true);
    expect(goesOnByItself("distance")).toBe(false); // the route and the reason need reading
    expect(goesOnByItself("piece-reach")).toBe(false);
    expect(goesOnByItself("checks-captures")).toBe(false); // what was missed needs reading
    // Checks and captures: the positions with that side to move.
    expect(itemsOf("checks-captures", "white")).toHaveLength(250);
    expect(itemsOf("checks-captures", "black")).toHaveLength(250);
    expect(squaresOfItem(itemsOf("checks-captures", "white")[0] ?? "")).toEqual([]); // no heat map
  });

  it("leave Remember a position and Moves in your head to sessions of their own", () => {
    expect(OWN_SESSION_DRILLS).toEqual(["remember-position", "moves-in-head"]);
    for (const drill of OWN_SESSION_DRILLS) expect(() => ask(drill, "e4", 1)).toThrow(/its own session/);
  });

  it("map items to the squares of the heat map", () => {
    expect(squaresOfItem("e4")).toEqual(["e4"]);
    expect(squaresOfItem("a7-b8")).toEqual(["a7", "b8"]);
    expect(squaresOfItem("nonsense")).toEqual([]);
  });
});

describe("find the square", () => {
  it("is right on the square named; a wrong click is told where it was", () => {
    const q = ask<"find">("find-square", "e4", 1);
    expect(answerOf(q)).toBe("e4");
    expect(judge(q, "e4", "white")).toMatchObject({ correct: true, given: "e4", answer: "e4", sentence: "" });
    expect(judge(q, "d4", "white")).toMatchObject({
      correct: false,
      sentence: "You clicked d4: one file to the left of e4.",
    });
    expect(judge(q, "d5", "black").sentence).toBe(
      "You clicked d5: that is where e4 would be if the board were turned round.",
    );
  });
});

describe("name the square", () => {
  it("offers three names of the target's colour: its own, the square turned round and a near neighbour", () => {
    for (const target of ALL_SQUARES) {
      for (let seed = 0; seed < 4; seed++) {
        const names = nameChoices(new Rng(seed * 64 + fileOf(target)), target);
        expect(names).toHaveLength(3);
        expect(new Set(names).size).toBe(3);
        expect(names.filter((n) => n === target)).toHaveLength(1);
        expect(names).toContain(rotate180(target));
        for (const n of names) expect(squareColor(n), `${target}: ${n}`).toBe(squareColor(target));
        const near = names.find((n) => n !== target && n !== rotate180(target)) as SquareName;
        expect(Math.max(df(near, target), dr(near, target))).toBeLessThanOrEqual(2);
      }
    }
  });

  it("puts the right name at a random place", () => {
    const places = [0, 0, 0];
    for (let seed = 0; seed < 3000; seed++) {
      const target = ALL_SQUARES[seed % 64] as SquareName;
      const index = nameChoices(new Rng(seed), target).indexOf(target);
      places[index] = (places[index] ?? 0) + 1;
    }
    for (const n of places) expect(n / 3000).toBeGreaterThan(0.28);
  });

  it("explains the turned-round name and a neighbour's", () => {
    const q = ask<"name">("name-square", "e4", 3);
    expect(q.choices.map((c) => c.value)).toContain("d5");
    expect(judge(q, "d5", "white").sentence).toBe(
      "You chose d5: that would be this square's name with the board turned round.",
    );
    expect(judge(q, "f5", "white").sentence).toBe(
      "You chose f5, which is one file to the right and one rank above e4.",
    );
    expect(judge(q, "e4", "white").correct).toBe(true);
  });
});

describe("light or dark", () => {
  it("is judged by FIDE Art. 2.1 (h1 light, a1 dark) and explained by the file and rank", () => {
    expect(answerOf(ask("light-dark", "h1", 1))).toBe("light");
    expect(answerOf(ask("light-dark", "a1", 1))).toBe("dark");
    expect(answerOf(ask("light-dark", "e4", 1))).toBe("light");
    expect(answerOf(ask("light-dark", "d4", 1))).toBe("dark");
    const q = ask<"color">("light-dark", "e4", 1);
    expect(q.choices.map((c) => [c.label, c.key])).toEqual([
      ["Light", "l"],
      ["Dark", "d"],
    ]);
    expect(judge(q, "dark", "white")).toMatchObject({ correct: false, answer: "Light" });
    expect(colorReason("e4")).toBe(
      "e4 is light: e is file 5, and 5 + 4 = 9 is odd (even sums are dark like a1, odd sums light like h1).",
    );
    expect(colorReason("a1")).toMatch(/^a1 is dark: a is file 1, and 1 \+ 1 = 2 is even/);
  });
});

describe("piece moves", () => {
  it("asks only moves the piece can make on an empty board, named in words and notation", () => {
    for (const piece of VISION_PIECES) {
      for (const to of ALL_SQUARES) {
        const q = ask<"move">("piece-move", to, fileOf(to) * 8 + rankOf(to), piece);
        expect(q.piece).toBe(piece);
        expect(q.to).toBe(to);
        const [x, y] = [df(q.from, to), dr(q.from, to)];
        const legal = {
          knight: (x === 1 && y === 2) || (x === 2 && y === 1),
          bishop: x === y && x > 0,
          rook: (x === 0) !== (y === 0),
          queen: (x === y && x > 0) || (x === 0) !== (y === 0),
          king: Math.max(x, y) === 1,
        }[piece];
        expect(legal, `${piece} ${q.from}-${to}`).toBe(true);
      }
    }
    expect(moveSan("knight", "c3")).toBe("Nc3");
    expect(moveWords("knight", "c3")).toBe("Knight to c3");
    expect(moveSan("king", "e2")).toBe("Ke2");
  });

  it("with any piece, uses all five", () => {
    const pieces = new Set(ALL_SQUARES.map((sq, i) => ask<"move">("piece-move", sq, i).piece));
    expect([...pieces].sort()).toEqual([...VISION_PIECES].sort());
  });

  it("explains a move to the wrong square, and says when the piece cannot go there", () => {
    const q = { ...ask<"move">("piece-move", "c3", 1, "knight"), from: "b1" as SquareName };
    expect(q.code).toMatch(/^N[a-h][1-8]-c3$/);
    expect(judge(q, "c3", "white").correct).toBe(true);
    expect(judge(q, "a3", "white").sentence).toBe("You moved to a3, two files to the left of c3.");
    expect(judge(q, "d3", "white").sentence).toBe(
      "You moved to d3, one file to the right of c3, which a knight on b1 cannot reach in one move.",
    );
  });

  it("every square it reaches: right only when exactly those squares are clicked", () => {
    const q = ask<"reach">("piece-reach", "b1", 2, "knight");
    expect(q.squares).toEqual(["d2", "a3", "c3"]);
    expect(answerOf(q)).toBe("d2 a3 c3");
    expect(judge(q, ["c3", "a3", "d2"], "white")).toMatchObject({
      correct: true,
      given: "d2 a3 c3",
      sentence: "You found 3 of 3 squares.",
    });
    expect(judge(q, ["a3", "d3"], "white")).toMatchObject({
      correct: false,
      given: "a3 d3",
      sentence: "You found 1 of 3 squares; missed d2 and c3; d3 is not a knight move from b1.",
    });
    expect(judge(q, ["d2", "a3", "c3", "b3", "e4"], "white").sentence).toBe(
      "You found 3 of 3 squares; b3 and e4 are not knight moves from b1.",
    );
    expect(judge(q, "", "white").correct).toBe(false);
  });
});

describe("diagonals", () => {
  it("same diagonal: the answer is geometry, close to half yes, and many no's share the colour", () => {
    let yes = 0;
    let noSameColour = 0;
    const count = { yes: 0, no: 0 };
    for (let i = 0; i < 1000; i++) {
      const target = ALL_SQUARES[i % 64] as SquareName;
      const q = makeQuestion(
        "diagonal-same",
        { target, review: false },
        { rng: new Rng(i), pieces: "all", yesNo: count },
      ) as Extract<Question, { kind: "same-diagonal" }>;
      expect([q.a, q.b]).toContain(target);
      expect(q.a).not.toBe(q.b);
      const answer = answerOf(q);
      expect(answer).toBe(onOneDiagonal(q.a, q.b) ? "yes" : "no");
      if (answer === "yes") {
        yes++;
        count.yes++;
      } else {
        count.no++;
        expect(df(q.a, q.b)).toBeGreaterThan(0); // never on one file or rank
        expect(dr(q.a, q.b)).toBeGreaterThan(0);
        if (squareColor(q.a) === squareColor(q.b)) noSameColour++;
      }
    }
    expect(yes / 1000).toBeGreaterThan(0.46);
    expect(yes / 1000).toBeLessThan(0.54);
    expect(noSameColour / (1000 - yes)).toBeGreaterThan(0.55);
    expect(yesChance({ yes: 5, no: 1 })).toBeCloseTo(0.1);
    expect(yesChance({ yes: 0, no: 0 })).toBe(0.5);
  });

  it("same diagonal: explained by the distances or the colours", () => {
    expect(diagonalReason("b2", "f6")).toBe(
      "b2 and f6 are on the a1–h8 diagonal, 4 files and 4 ranks apart.",
    );
    expect(diagonalReason("b2", "f5")).toBe(
      "b2 is dark and f5 is light, and a diagonal never changes colour.",
    );
    expect(diagonalReason("b2", "f4")).toBe(
      "b2 and f4 are 4 files and 2 ranks apart; squares on one diagonal are as many files apart as ranks.",
    );
  });

  it("which shares it: exactly one of three squares of the anchor's colour does, at a random place", () => {
    const places = [0, 0, 0];
    for (let i = 0; i < 640; i++) {
      const anchor = ALL_SQUARES[i % 64] as SquareName;
      const q = ask<"pick-diagonal">("diagonal-pick", anchor, i);
      const values = q.choices.map((c) => c.value as SquareName);
      expect(new Set(values).size).toBe(3);
      expect(values.filter((v) => onOneDiagonal(anchor, v))).toHaveLength(1);
      for (const v of values) expect(squareColor(v)).toBe(squareColor(anchor));
      const answer = answerOf(q) as SquareName;
      expect(onOneDiagonal(anchor, answer)).toBe(true);
      places[values.indexOf(answer)] = (places[values.indexOf(answer)] ?? 0) + 1;
    }
    for (const n of places) expect(n / 640).toBeGreaterThan(0.25);
  });

  it("which shares it: a wrong pick is explained", () => {
    const q = ask<"pick-diagonal">("diagonal-pick", "c1", 5);
    const answer = answerOf(q);
    const wrong = q.choices.find((c) => c.value !== answer)?.value as SquareName;
    expect(judge(q, wrong, "white").sentence).toMatch(
      new RegExp(
        `^You chose ${wrong}, ${df(wrong, "c1")} files? and ${dr(wrong, "c1")} ranks? apart from c1; ${answer} shares the`,
      ),
    );
  });

  it("name the diagonal: three names of the same length, its turned-round twin among them", () => {
    for (const d of DIAGONALS) {
      for (let seed = 0; seed < 5; seed++) {
        const q = ask<"name-diagonal">("diagonal-name", d.id, seed);
        const ids = q.choices.map((c) => c.value);
        expect(new Set(ids).size).toBe(3);
        expect(ids.filter((id) => id === d.id)).toHaveLength(1);
        const lengths = ids.map((id) => diagonalById(id)?.squares.length);
        if (d.squares.length < 8) {
          expect(lengths).toEqual([d.squares.length, d.squares.length, d.squares.length]);
          expect(ids).toContain(rotateDiagonal(d).id);
        } else {
          // Only two diagonals have eight squares: the third has seven.
          expect(ids).toContain("a1-h8");
          expect(ids).toContain("a8-h1");
          expect(lengths.filter((l) => l === 7)).toHaveLength(1);
        }
        expect(q.choices.find((c) => c.value === d.id)?.label).toBe(d.id.replace("-", "–"));
      }
    }
  });

  it("name the diagonal: explains the turned-round twin, the other direction and another length", () => {
    const q = ask<"name-diagonal">("diagonal-name", "b1-h7", 1);
    expect(judge(q, "a2-g8", "white").sentence).toBe(
      "You chose a2–g8: that is b1–h7 seen with the board turned round.",
    );
    expect(judge(q, "a7-g1", "white").sentence).toBe(
      "You chose a7–g1, which runs the other way: from a7 down to g1.",
    );
    const long = ask<"name-diagonal">("diagonal-name", "a1-h8", 1);
    expect(judge(long, "b1-h7", "white").sentence).toBe(
      "You chose b1–h7, which has 7 squares; the marked one has 8.",
    );
  });
});

describe("piece distance", () => {
  it("offers neighbouring numbers that hold the answer once; a bishop 1, 2 or never; a rook or queen 1 to 3", () => {
    for (let i = 0; i < 2000; i++) {
      const piece = VISION_PIECES[i % 5] as VisionPiece;
      const q = ask<"distance">("distance", ALL_SQUARES[i % 64] as SquareName, i, piece);
      const values = q.choices.map((c) => c.value);
      const answer = answerOf(q);
      expect(values.filter((v) => v === answer)).toHaveLength(1);
      expect(q.from).not.toBe(q.to);
      if (piece === "bishop") expect(values).toEqual(["1", "2", "never"]);
      else if (piece === "rook" || piece === "queen") expect(values).toEqual(["1", "2", "3"]);
      else {
        const [a, b, c] = values.map(Number) as [number, number, number];
        expect([b - a, c - b]).toEqual([1, 1]);
        expect(a).toBeGreaterThanOrEqual(1);
        expect(c).toBeLessThanOrEqual(piece === "knight" ? 6 : 7);
      }
    }
    expect(distanceChoices(new Rng(1), "knight", 6)).toEqual([4, 5, 6]);
    expect(distanceChoices(new Rng(1), "knight", 1)).toEqual([1, 2, 3]);
  });

  it("spreads the answers instead of making one the safe guess", () => {
    const seen = new Map<string, number>();
    for (let i = 0; i < 900; i++) {
      const q = ask<"distance">("distance", ALL_SQUARES[i % 64] as SquareName, i, "bishop");
      seen.set(answerOf(q), (seen.get(answerOf(q)) ?? 0) + 1);
    }
    for (const answer of ["1", "2", "never"]) expect((seen.get(answer) ?? 0) / 900).toBeGreaterThan(0.25);
  });

  it("gives one shortest route and the reason in one sentence", () => {
    const knight = { ...ask<"distance">("distance", "a1", 1, "knight"), to: "b2" as SquareName };
    const route = ["a1", "c2", "e1", "d3", "b2"] as SquareName[];
    const k = { ...knight, route };
    expect(answerOf(k)).toBe("4");
    expect(judge(k, "2", "white")).toMatchObject({
      correct: false,
      answer: "4",
      sentence:
        "a1 and b2 are the same colour, and a knight changes colour on every move, so it needs an even number of moves: 4.",
    });
    const bishop = { ...ask<"distance">("distance", "c1", 1, "bishop"), to: "c2" as SquareName, route: null };
    expect(answerOf(bishop)).toBe("never");
    expect(judge(bishop, "never", "white")).toMatchObject({
      correct: true,
      answer: "Never",
      sentence: "c1 is dark and c2 is light: a bishop never leaves its colour.",
    });
    const rook = {
      ...ask<"distance">("distance", "a1", 1, "rook"),
      to: "h8" as SquareName,
      route: ["a1", "a8", "h8"] as SquareName[],
    };
    expect(judge(rook, "2", "white").sentence).toBe(
      "a1 and h8 share no file or rank, so the rook turns once, at a8.",
    );
    const king = { ...ask<"distance">("distance", "a1", 1, "king"), to: "c7" as SquareName };
    expect(
      judge({ ...king, route: ["a1", "b2", "b3", "b4", "b5", "b6", "c7"] as SquareName[] }, "6", "white")
        .sentence,
    ).toBe("A king needs as many moves as the larger of the two distances: 2 files and 6 ranks, so 6.");
  });
});

describe("keys for the choices", () => {
  it("pick by place (1–3), by letter (L/D, Y/N), or a distance by its own number", () => {
    const name = ask<"name">("name-square", "e4", 1);
    expect(name.choices.map((c) => keyOf(name.choices, c))).toEqual(["1", "2", "3"]);
    expect(choiceForKey(name.choices, "2")).toBe(name.choices[1]);
    expect(choiceForKey(name.choices, "4")).toBeUndefined();
    const color = ask<"color">("light-dark", "e4", 1);
    expect(choiceForKey(color.choices, "D")?.value).toBe("dark");
    expect(choiceForKey(color.choices, "1")).toBeUndefined(); // only L and D
    const knight = { ...ask<"distance">("distance", "a1", 1, "knight") };
    const values = knight.choices.map((c) => c.value);
    for (const v of values) expect(choiceForKey(knight.choices, v)?.value).toBe(v); // "3" picks 3
    const bishop = ask<"distance">("distance", "a1", 1, "bishop");
    expect(choiceForKey(bishop.choices, "n")?.value).toBe("never");
  });

  it("write diagonals with an en dash and squares as they are", () => {
    expect(itemName("b1-h7")).toBe("b1–h7");
    expect(itemName("e4")).toBe("e4");
  });
});

describe("questions", () => {
  it("are the same for the same seed", () => {
    for (const drill of [
      "name-square",
      "piece-move",
      "diagonal-same",
      "diagonal-pick",
      "distance",
    ] as DrillId[]) {
      expect(ask(drill, "c3", 42)).toEqual(ask(drill, "c3", 42));
    }
  });
});

describe("checks and captures", () => {
  // OKR9A, White to move (Kf3, Ra1; Black Kc3, Rc6, pawns a6, f4), worked out by hand:
  // checks Ra3+ and Rc1+, captures Kxf4 and Rxa6.
  const q = makeQuestion(
    "checks-captures",
    { target: "OKR9A", review: false },
    { rng: new Rng(1), pieces: "all", yesNo: { yes: 0, no: 0 } },
  );

  it("asks about a real position, and knows its checks and captures", () => {
    if (q.kind !== "checks-captures") throw new Error("not a position");
    expect(q.code).toBe("OKR9A");
    expect(q.position).toEqual({
      id: "OKR9A",
      fen: "8/8/p1r5/8/5p2/2k2K2/8/R7 w - - 0 65",
      last: ["c4", "c3"],
      side: "white",
    });
    expect(q.checks.map((m) => m.san).sort()).toEqual(["Ra3+", "Rc1+"]);
    expect(q.captures.map((m) => m.san).sort()).toEqual(["Kxf4", "Rxa6"]);
    expect(answerOf(q)).toBe("2 checks, 2 captures");
  });

  it("judges what was found: right only with nothing missed and no wrong try", () => {
    expect(judge(q, "checks a1a3 a1c1; captures f3f4 a1a6; wrong 0", "white")).toEqual({
      correct: true,
      given: "checks a1a3 a1c1; captures f3f4 a1a6; wrong 0",
      answer: "2 checks, 2 captures",
      sentence: "You found both checks and both captures.",
    });
    expect(judge(q, "checks a1a3 a1c1; captures f3f4 a1a6; wrong 1", "white").correct).toBe(false);
    expect(judge(q, "checks a1c1; captures a1a6; wrong 0", "white").sentence).toBe(
      "You found 1 of 2 checks and 1 of 2 captures; you missed Ra3+ and Kxf4.",
    );
    expect(judge(q, ["a1"], "white").given).toBe(""); // squares are not an answer here
  });
});
