/**
 * The Basics lessons checked against the rules of chess. Expected values come
 * from the FIDE Laws of Chess (2023; the article is named in each test) and
 * are checked with chessops, never with the lesson code's own output: every
 * position is valid, every move a lesson calls legal is legal and every move
 * it calls illegal is illegal, and every step can be finished by playing its
 * solution through the step engine.
 */
import { attacks } from "chessops/attacks";
import { Chess, normalizeMove } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { SquareSet } from "chessops/squareSet";
import type { Role } from "chessops/types";
import { makeSquare, parseSquare, parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import {
  gameOutcome,
  newGame,
  outcomeOf,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { LESSONS, type Lesson, lessonById } from "./lessons";
import { isGamePosition, lessonPosition } from "./position";
import {
  type ChoiceStep,
  choose,
  isMultiMove,
  type PlayStep,
  playMove,
  playReply,
  type Step,
  type StepState,
  shortestWay,
  startStep,
  type TapStep,
  tap,
} from "./steps";

const ROLES: Record<string, Role> = { q: "queen", r: "rook", b: "bishop", n: "knight" };

/** A game position as chessops makes it (both kings), independent of the lesson code. */
function chess(fen: string): Chess {
  return Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
}

/** True if `uci` is legal in `fen` per chessops (castling as the king's two-square move, as written). */
function legal(fen: string, uci: string): boolean {
  const pos = chess(fen);
  const move = parseUci(uci);
  if (!move || !("from" in move)) return false;
  // chessops writes castling as the king onto its rook.
  const piece = pos.board.get(move.from);
  if (piece?.role === "king" && Math.abs(move.to - move.from) === 2) {
    const rook = pos.castles.rook[pos.turn][move.to > move.from ? "h" : "a"];
    if (rook === undefined) return false;
    return pos.isLegal({ from: move.from, to: rook });
  }
  return pos.isLegal(move);
}

/** The position after playing UCI moves from `fen`, by chessops (each must be legal). */
function positionAfter(fen: string, ...moves: string[]): string {
  const pos = chess(fen);
  for (const uci of moves) {
    const parsed = parseUci(uci);
    if (!parsed || !("from" in parsed)) throw new Error(`not a move: ${uci}`);
    const move = normalizeMove(pos, parsed);
    if (!pos.isLegal(move)) throw new Error(`illegal ${uci} in ${makeFen(pos.toSetup())}`);
    pos.play(move);
  }
  return makeFen(pos.toSetup());
}

function step(lesson: string, id: string): Step {
  const s = lessonById(lesson)?.steps.find((x) => x.id === id);
  if (!s) throw new Error(`no step ${lesson}/${id}`);
  return s;
}

const playStep = (lesson: string, id: string) => step(lesson, id) as PlayStep;
const tapStep = (lesson: string, id: string) => step(lesson, id) as TapStep;
const choiceStep = (lesson: string, id: string) => step(lesson, id) as ChoiceStep;

/** Plays a step's solution through the step engine (scripted replies included). */
function solve(s: Step): StepState {
  let state = startStep(s);
  if (s.kind === "play") {
    for (const uci of s.solution) {
      expect(state.status, `${s.id}: still playing before ${uci}`).toBe("playing");
      const promotion = uci[4] ? ROLES[uci[4]] : undefined;
      const before = state.misses;
      state = playMove(s, state, uci.slice(0, 2) as SquareName, uci.slice(2, 4) as SquareName, promotion);
      const illegalTry = s.goal.type === "tryIllegal" && uci === s.solution.at(-1);
      if (!illegalTry)
        expect(state.misses, `${s.id}: ${uci} was refused: ${state.feedback?.text}`).toBe(before);
      if (state.status === "waiting") state = playReply(state);
    }
  } else if (s.kind === "tap") {
    for (const square of s.targets.slice(0, s.need ?? s.targets.length)) state = tap(s, state, square);
  } else {
    state = choose(s, state, s.answer);
  }
  return state;
}

/** Squares a piece on a board with nothing else reaches by its move (Art. 3.2–3.6), by chessops's tables. */
function reachOf(fen: string, from: SquareName): SquareName[] {
  const board = parseFen(fen).unwrap().board;
  const sq = parseSquare(from) as number;
  const piece = board.get(sq);
  if (!piece) throw new Error(`no piece on ${from}`);
  return [...attacks(piece, sq, board.occupied).diff(board[piece.color])].map(makeSquare).sort();
}

describe("the lessons as data", () => {
  it("has the sixteen lessons in the suggested order", () => {
    expect(LESSONS.map((l) => l.id)).toEqual([
      "board",
      "rook",
      "bishop",
      "queen",
      "king",
      "knight",
      "pawn",
      "capture",
      "check",
      "out-of-check",
      "mate-in-one",
      "castling",
      "en-passant",
      "promotion",
      "stalemate",
      "draws",
    ]);
  });

  it("every lesson has 5 to 8 steps, with ids unique and fit to be stored", () => {
    const id = /^[a-z0-9-]{1,40}$/;
    for (const lesson of LESSONS) {
      expect(lesson.id).toMatch(id);
      expect(lesson.steps.length, lesson.id).toBeGreaterThanOrEqual(5);
      expect(lesson.steps.length, lesson.id).toBeLessThanOrEqual(8);
      expect(new Set(lesson.steps.map((s) => s.id)).size, lesson.id).toBe(lesson.steps.length);
      for (const s of lesson.steps) expect(s.id, `${lesson.id}/${s.id}`).toMatch(id);
      expect(lesson.title.length).toBeGreaterThan(0);
      expect(lesson.summary.length).toBeGreaterThan(0);
      expect(lesson.articles).toMatch(/^\d/);
    }
  });

  it("every question has two or three answers, one of them right, and a reason that cites the Laws", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "choice") continue;
        expect(s.choices.length, s.id).toBeGreaterThanOrEqual(2);
        expect(s.choices.length, s.id).toBeLessThanOrEqual(3);
        expect(
          s.choices.map((c) => c.value),
          s.id,
        ).toContain(s.answer);
        // An article of the Laws, or (for trades) the piece values, which the lesson calls a guide.
        expect(s.reason, `${lesson.id}/${s.id}`).toMatch(/\(\d+\.\d|\(about \d\)/);
      }
    }
  });

  it("the Draws lesson is questions only", () => {
    expect(lessonById("draws")?.steps.every((s) => s.kind === "choice")).toBe(true);
  });

  it("every text with a placeholder uses only the known ones", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "tap" || !s.wrong) continue;
        for (const [name] of s.wrong.matchAll(/\{[a-z]+\}/g)) {
          expect(["{square}", "{file}", "{rank}", "{piece}"], `${lesson.id}/${s.id}`).toContain(name);
        }
      }
    }
  });
});

describe("every position is a valid one", () => {
  for (const lesson of LESSONS) {
    for (const s of lesson.steps) {
      it(`${lesson.id}/${s.id}`, () => {
        const setup = parseFen(s.fen);
        expect(setup.isOk, s.fen).toBe(true);
        const kings = setup.unwrap().board.king.size();
        if (kings === 2) {
          // A game position (Art. 2, 3.10.3): chessops accepts it, and so does the app's own check.
          expect(Chess.fromSetup(setup.unwrap()).isOk, s.fen).toBe(true);
          expect(() => positionFromFen(s.fen)).not.toThrow();
        } else {
          // A practice board: no other king, no pawn on a back rank (a pawn there must have promoted, 3.7.3.3).
          expect(() => lessonPosition(s.fen)).not.toThrow();
          // Without both kings there is no check or mate: only these goals make sense.
          if (s.kind === "play")
            expect(["collect", "captureAll", "capture", "safe", "moves"]).toContain(s.goal.type);
        }
      });
    }
  }

  it("5.2.2: outside the Draws lesson, no game position is dead (a game there would already be over)", () => {
    for (const lesson of LESSONS) {
      if (lesson.id === "draws") continue;
      for (const s of lesson.steps) {
        const pos = lessonPosition(s.fen);
        if (isGamePosition(pos))
          expect(chess(s.fen).isInsufficientMaterial(), `${lesson.id}/${s.id}`).toBe(false);
      }
    }
  });

  it("check, mate, castling, en passant, promotion and escape steps are game positions (both kings)", () => {
    const needsKings = new Set(["check", "mate", "castle", "enPassant", "promote", "escape", "tryIllegal"]);
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind === "play" && needsKings.has(s.goal.type)) {
          expect(isGamePosition(lessonPosition(s.fen)), `${lesson.id}/${s.id}`).toBe(true);
        }
        if (s.kind === "play" && isMultiMove(s.goal)) {
          expect(isGamePosition(lessonPosition(s.fen)), `${lesson.id}/${s.id}`).toBe(false);
        }
      }
    }
  });
});

describe("every step can be finished", () => {
  for (const lesson of LESSONS) {
    for (const s of lesson.steps) {
      it(`${lesson.id}/${s.id}: its solution reaches the end of the step`, () => {
        const state = solve(s);
        expect(state.status).toBe("done");
        expect(state.feedback?.kind).toBe("done");
      });
    }
  }

  it("every scripted reply is legal after every move the line accepts (FIDE Art. 3)", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "play" || !s.line) continue;
        // Walk the line along the solution, trying every accepted move at each point.
        let fen = s.fen;
        s.line.forEach((part, i) => {
          for (const uci of part.moves) {
            expect(legal(fen, uci), `${lesson.id}/${s.id}: ${uci} in ${fen}`).toBe(true);
            if (part.reply) {
              expect(
                legal(positionAfter(fen, uci), part.reply),
                `${lesson.id}/${s.id}: reply ${part.reply}`,
              ).toBe(true);
            }
          }
          const chosen = s.solution[i] as string;
          expect(part.moves, `${lesson.id}/${s.id}`).toContain(chosen);
          fen = part.reply ? positionAfter(fen, chosen, part.reply) : positionAfter(fen, chosen);
        });
      }
    }
  });

  it("3.10.2: every move a step asks the learner to try and fail is illegal there, by chessops", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "play" || s.goal.type !== "tryIllegal") continue;
        const before = s.solution.slice(0, -1);
        const replies = (s.line ?? []).map((p) => p.reply as string);
        const line = before.flatMap((m, i) => [m, replies[i] as string]);
        const fen = positionAfter(s.fen, ...line);
        for (const uci of s.goal.moves) expect(legal(fen, uci), `${lesson.id}/${s.id}: ${uci}`).toBe(false);
      }
    }
  });

  it("every move named in a step's explanations is a move of the learner's own pieces", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "play") continue;
        const learner = parseFen(s.fen).unwrap().turn;
        for (const uci of Object.keys(s.explain ?? {})) {
          const from = parseSquare(uci.slice(0, 2)) as number;
          expect(parseFen(s.fen).unwrap().board.get(from)?.color, `${lesson.id}/${s.id}: ${uci}`).toBe(
            learner,
          );
        }
      }
    }
  });

  it("each multi-move step's best is the fewest moves (by search), and its solution uses exactly that many", () => {
    for (const lesson of LESSONS) {
      for (const s of lesson.steps) {
        if (s.kind !== "play" || !isMultiMove(s.goal)) continue;
        const best = shortestWay(s, startStep(s));
        expect(best, `${lesson.id}/${s.id}`).not.toBeNull();
        expect(best?.length, `${lesson.id}/${s.id}`).toBe(s.par);
        expect(s.solution.length, `${lesson.id}/${s.id}`).toBe(s.par);
      }
    }
  });
});

describe("the board (FIDE Art. 2)", () => {
  it("2.4: the files, ranks and the diagonal tapped are what the Laws call them", () => {
    expect(tapStep("board", "files").targets.every((sq) => sq[0] === "e")).toBe(true);
    expect(tapStep("board", "files").targets).toHaveLength(8);
    expect(tapStep("board", "ranks").targets.every((sq) => sq[1] === "4")).toBe(true);
    // The diagonal a5–e1: one file and one rank per step, all the same colour.
    const diagonal = ["a5", ...tapStep("board", "diagonal").targets, "e1"];
    expect(diagonal).toEqual(["a5", "b4", "c3", "d2", "e1"]);
  });

  it("2.1: the near right-hand corner is light for both players (h1 for White, a8 for Black)", () => {
    expect(tapStep("board", "corner-white").targets).toEqual(["h1"]);
    expect(tapStep("board", "corner-black").targets).toEqual(["a8"]);
    // chessops: h1 and a8 are light squares, a1 and h8 dark.
    const light = (sq: string) => SquareSet.lightSquares().has(parseSquare(sq) as number);
    expect([light("h1"), light("a8"), light("a1"), light("h8")]).toEqual([true, true, false, false]);
    // The diagonal tapped never changes colour.
    expect(new Set(["a5", "b4", "c3", "d2", "e1"].map(light))).toEqual(new Set([false]));
  });

  it("2.3: the white queen starts on d1, a knight next to each rook", () => {
    const start = chess("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    expect(start.board.get(parseSquare("d1") as number)).toMatchObject({ role: "queen", color: "white" });
    expect(tapStep("board", "queen").targets).toEqual(["d1"]);
    expect(start.board.get(parseSquare("b1") as number)?.role).toBe("knight");
    expect(start.board.get(parseSquare("g8") as number)?.role).toBe("knight");
    expect(choiceStep("board", "neighbour").answer).toBe("knight");
  });
});

describe("the pieces (FIDE Art. 3.2–3.8)", () => {
  it("3.6: a knight on d4 reaches exactly these eight squares, from a1 only two", () => {
    const eight = ["b3", "b5", "c2", "c6", "e2", "e6", "f3", "f5"];
    expect([...tapStep("knight", "eight").targets].sort()).toEqual(eight);
    expect(reachOf(tapStep("knight", "eight").fen, "d4")).toEqual(eight);
    expect([...tapStep("knight", "corner").targets].sort()).toEqual(["b3", "c2"]);
    expect(reachOf(tapStep("knight", "corner").fen, "a1")).toEqual(["b3", "c2"]);
  });

  it("3.6: the next square needs three knight moves (a knight never moves one square, and changes colour each move)", () => {
    const s = playStep("knight", "next-door");
    expect(reachOf(s.fen, "e4")).not.toContain("e5");
    expect(s.par).toBe(3);
  });

  it("3.2: a bishop on c1 can never reach e4, a square of the other colour", () => {
    // Every square a bishop from c1 can ever reach on an empty board, move after move.
    const seen = new Set(["c1"]);
    let frontier = ["c1"];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const sq of frontier) {
        for (const to of reachOf(`${placeBishop(sq)} w - - 0 1`, sq as SquareName)) {
          if (!seen.has(to)) {
            seen.add(to);
            next.push(to);
          }
        }
      }
      frontier = next;
    }
    expect(seen.size).toBe(32);
    expect(seen.has("e4")).toBe(false);
    expect(choiceStep("bishop", "never").answer).toBe("never");
  });

  it("3.4: the queen goes from a1 to h8 in one move", () => {
    expect(reachOf(choiceStep("queen", "corner").fen, "a1")).toContain("h8");
    expect(choiceStep("queen", "corner").answer).toBe("1");
  });

  it("3.4, 3.5: the queen on d4 can capture d7, a7 and g7, not the knight (no line) or h8 (behind the pawn)", () => {
    const s = tapStep("queen", "what-can-she-take");
    const board = parseFen(s.fen).unwrap().board;
    const captures = reachOf(s.fen, "d4").filter(
      (sq) => board.get(parseSquare(sq) as number)?.color === "black",
    );
    expect(captures).toEqual(["a7", "d7", "g7"]);
    expect([...s.targets].sort()).toEqual(captures);
  });

  it("3.3, 3.5: the rook cannot pass its own pawn; the queen behind her pawn needs three moves", () => {
    expect(reachOf(playStep("rook", "blocked").fen, "a1")).not.toContain("a7");
    expect(playStep("rook", "blocked").par).toBe(3);
    expect(reachOf(playStep("queen", "blocked").fen, "d1")).not.toContain("d8");
  });

  it("3.8.1, 3.9.2: kings never stand side by side; the king may not take a protected piece", () => {
    const kings = choiceStep("king", "two-kings").fen;
    expect(legal(kings, "e4e5")).toBe(false);
    expect(legal(kings, "e4d4")).toBe(true);
    expect(choiceStep("king", "two-kings").answer).toBe("no");
    // The king lesson's captures on a game board with a far-away black king: f5 is protected by the rook.
    const withKing = "7k/p7/8/3r1b2/4K3/8/8/8 w - - 0 1";
    expect(legal(withKing, "e4f5")).toBe(false);
    expect(legal(withKing, "e4d5")).toBe(true);
    expect(legal(positionAfter(withKing, "e4d5", "a7a6"), "d5e4")).toBe(false); // the bishop guards e4
  });

  it("3.9.2: the bishop guards e3 and d4, so the walk to e6 goes round them", () => {
    const withKing = "7k/8/8/2b5/8/8/4K3/8 w - - 0 1";
    expect(legal(withKing, "e2e3")).toBe(false);
    expect(legal(withKing, "e2f3")).toBe(true);
  });

  it("3.7.1–3.7.3: pawn moves", () => {
    // 3.7.2: two squares from the start, not when a square in front is taken.
    expect(reachOf("8/8/8/8/8/8/3P4/8 w - - 0 1", "d2")).toEqual(["c3", "e3"]); // its captures, by the table
    expect(legal("4k3/8/8/8/8/8/3P4/4K3 w - - 0 1", "d2d4")).toBe(true);
    expect(legal("4k3/8/8/8/8/4p3/4P3/4K3 w - - 0 1", "e2e4")).toBe(false);
    expect(legal("4k3/8/8/8/8/4p3/4P3/4K3 w - - 0 1", "e2e3")).toBe(false);
    expect(choiceStep("pawn", "blocked").answer).toBe("no");
    // 3.7.3: captures diagonally, never straight ahead.
    const capture = "4k3/8/8/4nb2/4P3/8/8/4K3 w - - 0 1";
    expect(legal(capture, "e4f5")).toBe(true);
    expect(legal(capture, "e4e5")).toBe(false);
    expect(playStep("pawn", "capture").solution).toEqual(["e4f5"]);
    // Black's pawns move towards rank 1.
    expect(legal("4k3/4p3/8/8/8/8/8/4K3 b - - 0 1", "e7e5")).toBe(true);
    expect(legal("4k3/4p3/8/8/8/8/8/4K3 b - - 0 1", "e7e8")).toBe(false);
  });
});

describe("capturing (FIDE Art. 3.1)", () => {
  /** Whether a piece of `by` attacks `square` in `fen` (3.1.2). */
  function attacked(fen: string, square: string, by: "white" | "black"): boolean {
    const board = parseFen(fen).unwrap().board;
    for (const from of board[by]) {
      const piece = board.get(from);
      if (piece && attacks(piece, from, board.occupied).has(parseSquare(square) as number)) return true;
    }
    return false;
  }

  it("3.1.2: e5 is protected by the pawn on d6, b1 by nothing", () => {
    const fen = playStep("capture", "unprotected").fen;
    expect(attacked(fen, "e5", "black")).toBe(true);
    expect(attacked(fen, "b1", "black")).toBe(false);
  });

  it("3.1.2: g5 is protected by the pawn on h6, and d5 by the pawn on e6", () => {
    expect(attacked(playStep("capture", "worth-it").fen, "g5", "black")).toBe(true);
    expect(attacked(choiceStep("capture", "bad-trade").fen, "d5", "black")).toBe(true);
  });

  it("3.1.2: the knight's safe squares are c3, c5 and d2", () => {
    const fen = playStep("capture", "safe-square").fen;
    const safe = reachOf(fen, "e4").filter((sq) => !attacked(fen, sq, "black"));
    expect(safe).toEqual(["c3", "c5", "d2"]);
    expect(attacked(fen, "e4", "black")).toBe(true); // attacked where it stands
  });
});

describe("check (FIDE Art. 3.9)", () => {
  it("3.9.1: the rook, the knight and the pawn give check", () => {
    expect(chess(positionAfter(playStep("check", "rook").fen, "a1a8")).isCheck()).toBe(true);
    expect(chess(positionAfter(playStep("check", "knight").fen, "e4f6")).isCheck()).toBe(true);
    expect(chess(positionAfter(playStep("check", "pawn").fen, "d6d7")).isCheck()).toBe(true);
  });

  it("3.9.1: only the bishop on b4 checks the king", () => {
    const pos = chess(tapStep("check", "who-checks").fen);
    expect([...pos.ctx().checkers].map(makeSquare)).toEqual(["b4"]);
    expect(tapStep("check", "who-checks").targets).toEqual(["b4"]);
  });

  it("3.9.1: in 4k3/8/4n3/8/8/2K5/4R3/8 w the pinned knight still attacks d4, so Kd4 is illegal", () => {
    const fen = "4k3/8/4n3/8/8/2K5/4R3/8 w - - 0 1";
    expect(playStep("check", "pinned-still-checks").fen).toBe(fen);
    expect(legal(fen, "c3d4")).toBe(false);
    expect(legal(fen, "c3c4")).toBe(true);
    expect(legal(fen, "c3b4")).toBe(true);
    // The knight is pinned: with Black to move it has no legal move.
    const black = chess("4k3/8/4n3/8/8/2K5/4R3/8 b - - 0 1");
    expect(black.dests(parseSquare("e6") as number).isEmpty()).toBe(true);
    expect(choiceStep("check", "pinned-question").answer).toBe("no");
  });
});

describe("getting out of check (FIDE Art. 3.9.2)", () => {
  /** Every legal move in `fen`, in UCI (castling as chessops writes it: the king onto its rook). */
  function legalMoves(fen: string): string[] {
    const pos = chess(fen);
    const out: string[] = [];
    for (const [from, dests] of pos.allDests())
      for (const to of dests) out.push(makeSquare(from) + makeSquare(to));
    return out.sort();
  }

  it("each escape step starts in check, and its solution ends the check the way it asks", () => {
    for (const s of lessonById("out-of-check")?.steps ?? []) {
      if (s.kind !== "play") continue;
      expect(chess(s.fen).isCheck(), s.id).toBe(true);
      expect(chess(positionAfter(s.fen, s.solution[0] as string)).isCheck(), s.id).toBe(false);
    }
    expect(legal(playStep("out-of-check", "move").fen, "e1e2")).toBe(false); // still on the rook's file
  });

  it("in the double check only king moves are legal", () => {
    const fen = playStep("out-of-check", "double").fen;
    expect(chess(fen).ctx().checkers.size()).toBe(2);
    expect(legalMoves(fen)).toEqual(["e1d1", "e1f1", "e1f2"]);
    expect(legal(fen, "f4d2")).toBe(false); // blocks the bishop, not the rook
  });

  it("the pinned bishop cannot block: only Kd1, Kf1 and Kf2 are legal", () => {
    const fen = playStep("out-of-check", "pinned-blocker").fen;
    expect(legalMoves(fen)).toEqual(["e1d1", "e1f1", "e1f2"]);
    expect(legal(fen, "d2e3")).toBe(false);
  });

  it("with three ways open, a king move, the capture and the block are all legal", () => {
    const fen = playStep("out-of-check", "any").fen;
    expect(legal(fen, "e1d1")).toBe(true);
    expect(legal(fen, "d3e5")).toBe(true);
    expect(legal(fen, "g4e2")).toBe(true);
  });
});

describe("checkmate and stalemate (FIDE Art. 1.4.1, 5.1.1, 5.2.1)", () => {
  /** Every legal move in `fen` that mates (by chessops), in SAN. */
  function mates(fen: string): string[] {
    const pos = chess(fen);
    const out: string[] = [];
    for (const [from, dests] of pos.allDests()) {
      for (const to of dests) {
        const p = pos.clone();
        p.play({ from, to });
        if (p.isCheckmate()) out.push(makeSquare(from) + makeSquare(to));
      }
    }
    return out.sort();
  }

  it("1.4.1: each mate-in-one solution is checkmate, and is the only mate in the position", () => {
    for (const s of lessonById("mate-in-one")?.steps ?? []) {
      if (s.kind !== "play") continue;
      expect(mates(s.fen), s.id).toEqual([s.solution[0]]);
    }
  });

  it("5.2.1: 7k/5Q2/6K1/8/8/8/8/8 b is stalemate; k7/P7/1K6 b is stalemate; 7k/6Q1/6K1 b is mate", () => {
    expect(chess(choiceStep("stalemate", "what-is-it").fen).isStalemate()).toBe(true);
    expect(choiceStep("stalemate", "what-is-it").fen).toBe("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    expect(chess(choiceStep("stalemate", "pawn").fen).isStalemate()).toBe(true);
    expect(chess(choiceStep("stalemate", "and-this").fen).isCheckmate()).toBe(true);
  });

  it("5.2.1: in 7k/8/6K1/8/8/8/8/5Q2 w only Qf8 mates, and Qf7 stalemates; the same for Black", () => {
    const white = playStep("stalemate", "mate-not-stalemate").fen;
    expect(white).toBe("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1");
    expect(mates(white)).toEqual(["f1f8"]);
    expect(chess(positionAfter(white, "f1f7")).isStalemate()).toBe(true);
    const black = playStep("stalemate", "black").fen;
    expect(mates(black)).toEqual(["f8f1"]);
    expect(chess(positionAfter(black, "f8f2")).isStalemate()).toBe(true);
  });
});

describe("castling (FIDE Art. 3.8.2)", () => {
  it("both castlings are legal in 4k3/8/8/8/8/8/8/R3K2R w KQ", () => {
    const fen = "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1";
    expect(playStep("castling", "king-side").fen).toBe(fen);
    expect(legal(fen, "e1g1")).toBe(true);
    expect(legal(fen, "e1c1")).toBe(true);
    expect(positionAfter(fen, "e1g1").split(" ")[0]).toBe("4k3/8/8/8/8/8/8/R4RK1");
    expect(positionAfter(fen, "e1c1").split(" ")[0]).toBe("4k3/8/8/8/8/8/8/2KR3R");
  });

  it("3.8.2.2: a piece between king and rook forbids it, until it has moved", () => {
    const fen = playStep("castling", "in-between").fen;
    expect(legal(fen, "e1g1")).toBe(false);
    expect(legal(fen, "e1c1")).toBe(false);
    expect(legal(positionAfter(fen, "g1f3", "e8d8"), "e1g1")).toBe(true);
  });

  it("3.8.2.2: not out of check (4k3/8/8/4r3/8/8/8/R3K2R w KQ)", () => {
    const fen = playStep("castling", "in-check").fen;
    expect(fen).toBe("4k3/8/8/4r3/8/8/8/R3K2R w KQ - 0 1");
    expect(chess(fen).isCheck()).toBe(true);
    expect(legal(fen, "e1g1")).toBe(false);
    expect(legal(fen, "e1c1")).toBe(false);
  });

  it("3.8.2.2: not through an attacked square (4kr2/…: O-O illegal, O-O-O legal)", () => {
    const fen = playStep("castling", "through-attack").fen;
    expect(fen).toBe("4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(legal(fen, "e1g1")).toBe(false);
    expect(legal(fen, "e1c1")).toBe(true);
  });

  it("3.8.2.2: not into check (4k1r1/…: O-O illegal)", () => {
    const fen = playStep("castling", "into-check").fen;
    expect(fen).toBe("4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(legal(fen, "e1g1")).toBe(false);
    expect(legal(fen, "e1c1")).toBe(true);
  });

  it("3.8.2.2: O-O-O is legal with a1 and b1 attacked: only the king's squares count (1r2k3/8/8/4b3/…)", () => {
    const fen = playStep("castling", "rook-attacked").fen;
    expect(fen).toBe("1r2k3/8/8/4b3/8/8/8/R3K2R w KQ - 0 1");
    const pos = chess(fen);
    const attackedBy = (sq: string) =>
      !pos.kingAttackers(parseSquare(sq) as number, "black", pos.board.occupied).isEmpty();
    expect(attackedBy("a1")).toBe(true);
    expect(attackedBy("b1")).toBe(true);
    expect(["e1", "d1", "c1"].some(attackedBy)).toBe(false);
    expect(legal(fen, "e1c1")).toBe(true);
  });

  it("3.8.2.1: after Ke1-f1, a reply, Kf1-e1 and a reply, castling is illegal for good", () => {
    const s = playStep("castling", "rights-lost");
    const back = positionAfter(s.fen, "e1f1", "e8d8", "f1e1", "d8e8");
    expect(back.split(" ")[0]).toBe(s.fen.split(" ")[0]); // the same squares as at the start…
    expect(legal(back, "e1g1")).toBe(false); // …but no castling any more
    expect(legal(back, "e1c1")).toBe(false);
  });
});

describe("en passant (FIDE Art. 3.7.3.1–3.7.3.2)", () => {
  it("3.7.3.1: in 4k3/8/8/3pP3/8/8/8/4K3 w - d6, exd6 is legal and removes the pawn on d5", () => {
    const fen = playStep("en-passant", "first").fen;
    expect(fen).toBe("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
    expect(legal(fen, "e5d6")).toBe(true);
    expect(positionAfter(fen, "e5d6").split(" ")[0]).toBe("4k3/8/3P4/8/8/8/8/4K3");
  });

  it("3.7.3.2: allowed on the very next move after the two-square advance, not later", () => {
    const start = playStep("en-passant", "at-once").fen;
    expect(legal(positionAfter(start, "e1e2", "d7d5"), "e5d6")).toBe(true);
    expect(legal(positionAfter(start, "e1e2", "d7d5", "e2e3", "e8e7"), "e5d6")).toBe(false);
  });

  it("3.7.3.1: never against a pawn that went d7-d6-d5 in two moves", () => {
    const start = playStep("en-passant", "at-once").fen;
    expect(legal(positionAfter(start, "e1e2", "d7d6", "e2e3", "d6d5"), "e5d6")).toBe(false);
    expect(legal(choiceStep("en-passant", "one-at-a-time").fen, "e5d6")).toBe(false);
  });

  it("Black captures en passant the same way", () => {
    const fen = playStep("en-passant", "black").fen;
    expect(legal(fen, "d4e3")).toBe(true);
    expect(positionAfter(fen, "d4e3").split(" ")[0]).toBe("4k3/8/8/8/8/4p3/8/4K3");
  });
});

describe("promotion (FIDE Art. 3.7.3.3–3.7.3.5)", () => {
  it("3.7.3.3: the pawn must become a queen, rook, bishop or knight: never stay a pawn, never a king", () => {
    const pos = chess(choiceStep("promotion", "must-change").fen);
    const [from, to] = [parseSquare("e7") as number, parseSquare("e8") as number];
    expect(pos.isLegal({ from, to })).toBe(false);
    expect(pos.isLegal({ from, to, promotion: "king" })).toBe(false);
    for (const role of ["queen", "rook", "bishop", "knight"] as const) {
      expect(pos.isLegal({ from, to, promotion: role })).toBe(true);
    }
  });

  it("3.7.3.4: a second queen is allowed", () => {
    const fen = positionAfter(playStep("promotion", "second-queen").fen, "e7e8q");
    expect(parseFen(fen).unwrap().board.pieces("white", "queen").size()).toBe(2);
  });

  it("3.7.3.3: in 8/2q1P3/5k2/8/8/8/8/7K w, e8=N+ gives check and attacks the queen", () => {
    const fen = playStep("promotion", "knight").fen;
    expect(fen).toBe("8/2q1P3/5k2/8/8/8/8/7K w - - 0 1");
    const pos = chess(positionAfter(fen, "e7e8n"));
    expect(pos.isCheck()).toBe(true);
    expect(
      attacks({ role: "knight", color: "white" }, parseSquare("e8") as number, pos.board.occupied).has(
        parseSquare("c7") as number,
      ),
    ).toBe(true);
    // A queen on e8 would do neither.
    expect(chess(positionAfter(fen, "e7e8q")).isCheck()).toBe(false);
    // The next step starts after e8=N+ Kg6, and the knight then takes the queen.
    expect(playStep("promotion", "fork").fen.split(" ")[0]).toBe(
      positionAfter(fen, "e7e8n", "f6g6").split(" ")[0],
    );
    expect(legal(playStep("promotion", "fork").fen, "e8c7")).toBe(true);
  });

  it("3.7.3.5: the new piece acts at once (Black's a1=Q gives check)", () => {
    expect(chess(positionAfter(playStep("promotion", "black").fen, "a2a1q")).isCheck()).toBe(true);
    expect(chess(positionAfter(playStep("promotion", "second-queen").fen, "e7e8q")).isCheck()).toBe(true);
  });
});

describe("draws (FIDE Art. 5.2.2, 9.2, 9.3, 9.6), and what the app does", () => {
  const dead = (id: string) => chess(choiceStep("draws", id).fen).isInsufficientMaterial();

  it("5.2.2: K v K, K+N v K and same-coloured bishops are dead; K+N+N v K and opposite bishops are not", () => {
    expect(dead("two-kings")).toBe(true);
    expect(dead("one-minor")).toBe(true);
    expect(dead("same-bishops")).toBe(true);
    expect(dead("two-knights")).toBe(false);
    expect(dead("opposite-bishops")).toBe(false);
    expect(choiceStep("draws", "two-kings").answer).toBe("no");
    expect(choiceStep("draws", "one-minor").answer).toBe("no");
    expect(choiceStep("draws", "same-bishops").answer).toBe("yes");
    expect(choiceStep("draws", "two-knights").answer).toBe("no");
    expect(choiceStep("draws", "opposite-bishops").answer).toBe("no");
  });

  it("the app ends a game at once in the dead positions the lesson names, and lets the others go on", () => {
    expect(gameOutcome(positionFromFen(choiceStep("draws", "two-kings").fen))?.kind).toBe(
      "insufficientMaterial",
    );
    expect(gameOutcome(positionFromFen(choiceStep("draws", "same-bishops").fen))?.kind).toBe(
      "insufficientMaterial",
    );
    expect(gameOutcome(positionFromFen(choiceStep("draws", "two-knights").fen))).toBeNull();
  });

  it("9.2, 9.6.1: a third repetition is only a claim by the Laws; games against the computer end there, fivefold ends any", () => {
    let game = newGame();
    const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];
    for (const uci of [...shuffle, ...shuffle]) game = playUci(game, uci, "record") ?? game;
    // The start position has now appeared three times.
    expect(outcomeOf(game, "play")?.kind).toBe("threefoldRepetition"); // the Play page
    expect(outcomeOf(game, "fide")).toBeNull(); // the Laws: a claim, not the end (the analysis board)
    for (const uci of [...shuffle, ...shuffle]) game = playUci(game, uci, "record") ?? game;
    expect(outcomeOf(game, "fide")?.kind).toBe("fivefoldRepetition");
    expect(choiceStep("draws", "threefold").answer).toBe("claim");
    expect(choiceStep("draws", "automatic").answer).toBe("five");
  });

  it("9.3, 9.6.2: 50 moves each is a claim by the Laws (the Play page ends there); 75 ends any game", () => {
    const fifty = newGame("4k3/8/8/8/8/8/8/R3K3 w - - 100 80");
    expect(outcomeOf(fifty, "play")?.kind).toBe("fiftyMoveRule");
    expect(outcomeOf(fifty, "fide")).toBeNull();
    expect(outcomeOf(newGame("4k3/8/8/8/8/8/8/R3K3 w - - 150 100"), "fide")?.kind).toBe(
      "seventyFiveMoveRule",
    );
    expect(choiceStep("draws", "fifty").answer).toBe("claim");
  });
});

describe("every lesson is reachable by its id", () => {
  it("lessonById finds each lesson and nothing else", () => {
    for (const l of LESSONS) expect(lessonById(l.id)).toBe(l as Lesson);
    expect(lessonById("nothing")).toBeUndefined();
  });

  it("SAN in the step texts names legal moves: Ra8+, Qf8#, O-O-O, exd6, e8=N+", () => {
    expect(parseSan(chess(playStep("check", "rook").fen), "Ra8+")).toBeDefined();
    expect(parseSan(chess(playStep("stalemate", "mate-not-stalemate").fen), "Qf8#")).toBeDefined();
    expect(parseSan(chess(playStep("castling", "queen-side").fen), "O-O-O")).toBeDefined();
    expect(parseSan(chess(playStep("en-passant", "first").fen), "exd6")).toBeDefined();
    expect(parseSan(chess(playStep("promotion", "knight").fen), "e8=N+")).toBeDefined();
  });
});

/** A board FEN with one white bishop on `square` (for the colour search above). */
function placeBishop(square: string): string {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  const rows: string[] = [];
  for (let r = 8; r >= 1; r--) {
    if (r !== rank) rows.push("8");
    else rows.push(`${file > 0 ? file : ""}B${7 - file > 0 ? 7 - file : ""}`);
  }
  return rows.join("/");
}
