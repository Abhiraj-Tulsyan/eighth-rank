import { describe, expect, it } from "vitest";
import type { SquareName } from "@/features/game/game";
import {
  checkPlacement,
  clickSquare,
  currentRound,
  hideNow,
  MAX_SAVED_MS,
  type MemorySession,
  memoryScore,
  memoryToSaved,
  memoryVariant,
  memoryVariantLabel,
  nextPosition,
  POSITIONS_PER_SESSION,
  selectPiece,
  showOnBoard,
  startMemorySession,
  stopMemory,
  tickMemory,
} from "./memorySession";
import { pieceCount } from "./positionMemory";
import { ALL_SQUARES } from "./squares";
import { DEFAULT_VISION_SETTINGS, MAX_SAME_SIDE } from "./visionSession";

const T0 = 1_000_000;

function start(seconds: "5" | "10" | "20" | "30" = "10", side: "white" | "black" | "random" = "white") {
  return startMemorySession({
    settings: { seconds, pieces: "5" },
    vision: { ...DEFAULT_VISION_SETTINGS, side },
    seed: 11,
    now: T0,
  });
}

/** Puts the position's own pieces back, every one of them. */
function placeAll(s: MemorySession): MemorySession {
  let session = s;
  for (const [square, code] of Object.entries(currentRound(session).position.placement)) {
    session = selectPiece(session, null);
    session = selectPiece(session, code);
    session = clickSquare(session, square as SquareName);
  }
  return session;
}

describe("a Remember a position session", () => {
  it("has five positions; the first is shown for the time chosen, then hidden by itself", () => {
    let s = start("5");
    expect(POSITIONS_PER_SESSION).toBe(5);
    expect(s.positions).toHaveLength(5);
    expect(s.status).toBe("showing");
    expect(currentRound(s)).toMatchObject({ shownAt: T0, hideAt: T0 + 5000, hiddenAt: null, placed: {} });
    for (const p of s.positions) expect(pieceCount(p.placement)).toBe(5);
    expect(tickMemory(s, T0 + 4999)).toBe(s); // not yet
    s = tickMemory(s, T0 + 5200);
    expect(s.status).toBe("placing");
    expect(currentRound(s).hiddenAt).toBe(T0 + 5000); // hidden when the time was up
  });

  it("can be hidden early, and the time to put the pieces back runs from then", () => {
    let s = hideNow(start("30"), T0 + 3000);
    expect(s.status).toBe("placing");
    expect(currentRound(s).hiddenAt).toBe(T0 + 3000);
    s = checkPlacement(s, T0 + 10_000);
    expect(memoryScore(s).medianMs).toBe(7000);
  });

  it("places the palette's piece on an empty square, takes a placed piece off, and needs a piece picked", () => {
    let s = hideNow(start(), T0 + 100);
    expect(clickSquare(s, "a1")).toBe(s); // nothing picked: nothing happens
    s = selectPiece(s, "N");
    s = clickSquare(s, "c3");
    s = clickSquare(s, "f3");
    expect(currentRound(s).placed).toEqual({ c3: "N", f3: "N" });
    s = selectPiece(s, "q");
    s = clickSquare(s, "c3"); // a placed piece: taken off, whatever is picked
    expect(currentRound(s).placed).toEqual({ f3: "N" });
    s = clickSquare(s, "c3");
    expect(currentRound(s).placed).toEqual({ f3: "N", c3: "q" });
    expect(selectPiece(s, "q")).toBe(s); // picking it again keeps it
    expect(selectPiece(s, null).selected).toBeNull();
  });

  it("ignores clicks while the position is shown and after Check", () => {
    const shown = selectPiece(start(), "K");
    expect(clickSquare(shown, "e1")).toBe(shown);
    const checked = checkPlacement(hideNow(shown, T0 + 1), T0 + 2);
    expect(clickSquare(checked, "e1")).toBe(checked);
    expect(checkPlacement(checked, T0 + 3)).toBe(checked);
    expect(hideNow(checked, T0 + 3)).toBe(checked);
  });

  it("checks every square, shows either board, and goes on to the next position", () => {
    let s = placeAll(hideNow(start(), T0 + 100));
    s = checkPlacement(s, T0 + 5000);
    const r = currentRound(s);
    expect(s.status).toBe("checked");
    expect(r.score).toMatchObject({ right: 5, total: 5, perfect: true });
    expect(s.shows).toBe("position");
    expect(showOnBoard(s, "placed").shows).toBe("placed");
    s = nextPosition(showOnBoard(s, "placed"), T0 + 6000);
    expect(s.status).toBe("showing");
    expect(s.shows).toBe("position");
    expect(s.rounds).toHaveLength(2);
    expect(currentRound(s).position).toBe(s.positions[1]);
    expect(currentRound(s).hideAt).toBe(T0 + 6000 + 10_000);
  });

  it("ends after the fifth position, with its score and what is saved: one answer per square judged", () => {
    let s = start("5", "black");
    let now = T0;
    for (let i = 0; i < 5; i++) {
      now += 1000;
      s = hideNow(s, now);
      if (i === 0) {
        // The first position: one piece wrong (a white queen where the first piece is), the rest right.
        s = placeAll(s);
        const first = Object.keys(currentRound(s).position.placement)[0] as SquareName;
        s = clickSquare(s, first); // off…
        s = selectPiece(s, currentRound(s).position.placement[first] === "Q" ? "R" : "Q");
        s = clickSquare(s, first); // …and a wrong piece on
        s = selectPiece(s, null);
        // and an extra piece on an empty square
        const empty = ALL_SQUARES.find((sq) => !currentRound(s).position.placement[sq]);
        s = selectPiece(s, "p");
        s = clickSquare(s, empty as SquareName);
      } else {
        s = placeAll(s);
      }
      now += 4000;
      s = checkPlacement(s, now);
      now += 500;
      s = nextPosition(s, now);
    }
    expect(s.status).toBe("done");
    expect(nextPosition(s, now)).toBe(s);
    const score = memoryScore(s);
    expect(score).toMatchObject({ positions: 5, perfect: 4, right: 24, total: 25, medianMs: 4000 });
    const saved = memoryToSaved(s);
    expect(saved).toMatchObject({
      drill: "remember-position",
      variant: "five-five",
      side: "black",
      coordinates: "edges",
      plannedQuestions: 5,
      sprintSeconds: null,
      startedAt: T0,
      endedAt: now,
      completed: true,
    });
    // 5 squares in each position, and the extra piece in the first: 26 answers, 24 right.
    expect(saved?.answers).toHaveLength(26);
    expect(saved?.answers.filter((a) => a.correct)).toHaveLength(24);
    const extra = saved?.answers.find((a) => a.prompt === "1 -");
    expect(extra).toMatchObject({ given: "p", correct: false, side: "black", review: false, ms: 4000 });
    for (const a of saved?.answers ?? []) expect(a.target).toMatch(/^[a-h][1-8]$/);
  });

  it("saves an answer slower than an hour (the backend's limit) as an hour", () => {
    const s = stopMemory(
      checkPlacement(hideNow(start(), T0 + 1), T0 + 1 + 2 * MAX_SAVED_MS),
      T0 + 3 * MAX_SAVED_MS,
    );
    expect(MAX_SAVED_MS).toBe(3_600_000);
    expect(memoryScore(s).medianMs).toBe(2 * MAX_SAVED_MS);
    expect(memoryToSaved(s)?.answers.every((a) => a.ms === MAX_SAVED_MS)).toBe(true);
  });

  it("stopped: the positions checked count; none checked: nothing to save", () => {
    const s = start();
    expect(memoryToSaved(stopMemory(s, T0 + 1))).toBeNull();
    let one = checkPlacement(hideNow(s, T0 + 1), T0 + 2);
    one = stopMemory(nextPosition(one, T0 + 3), T0 + 4);
    expect(one).toMatchObject({ status: "done", stopped: true, endedAt: T0 + 4 });
    expect(stopMemory(one, T0 + 9)).toBe(one);
    const saved = memoryToSaved(one);
    expect(saved?.completed).toBe(false);
    // Nothing was placed: every piece of the first position missing.
    expect(saved?.answers.map((a) => [a.given, a.correct])).toEqual(Array(5).fill(["", false]));
    expect(memoryScore(one)).toMatchObject({ positions: 1, right: 0, total: 5, accuracy: 0 });
    expect(memoryScore(s).accuracy).toBeNull();
  });

  it("with Random, each position has its side, never more than three the same in a row", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const s = startMemorySession({
        settings: { seconds: "5", pieces: "8" },
        vision: { ...DEFAULT_VISION_SETTINGS, side: "random" },
        seed,
        now: T0,
      });
      expect(s.sides).toHaveLength(5);
      const runs = s.sides.join("").match(/(white)+|(black)+/g) ?? [];
      for (const run of runs) expect(run.length / 5).toBeLessThanOrEqual(MAX_SAME_SIDE);
      expect(currentRound(s).side).toBe(s.sides[0]);
    }
  });

  it("positions from real games need the games", () => {
    expect(() =>
      startMemorySession({
        settings: { seconds: "5", pieces: "games" },
        vision: DEFAULT_VISION_SETTINGS,
        seed: 1,
        now: T0,
      }),
    ).toThrow(/need the games/);
  });

  it("saves its settings as lower-case words, and lists them in plain words", () => {
    expect(memoryVariant({ pieces: "8", seconds: "10" })).toBe("eight-ten");
    expect(memoryVariant({ pieces: "games", seconds: "30" })).toBe("games-thirty");
    expect(memoryVariantLabel("eight-ten")).toBe("8 pieces, 10 s");
    expect(memoryVariantLabel("games-thirty")).toBe("Real games, 30 s");
    expect(memoryVariantLabel("twelve-five")).toBe("12 pieces, 5 s");
    expect(memoryVariantLabel("nonsense")).toBe("nonsense");
  });
});
