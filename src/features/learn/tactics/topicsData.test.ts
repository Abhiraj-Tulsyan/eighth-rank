/**
 * Every topic of Tactics and mates against the puzzle set the app ships
 * (src-tauri/resources/puzzles.tsv.gz, lichess puzzles, CC0): there are
 * puzzles enough for many rounds, and the first rounds (picked as the Rust
 * store picks them: easiest first by rating, then id) are sound: every move
 * legal in chessops, and every mate puzzle ends in checkmate. The test
 * fixtures (src/test/e2e/tacticsPuzzles.ts) are the real first rounds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import type { Move } from "chessops/types";
import { parseUci } from "chessops/util";
import { describe, expect, it } from "vitest";
import type { Puzzle } from "@/lib/bindings";
import { BACK_RANK_ROUND, FORKS_ROUND, MATE_IN_1_ROUND, roundFrom } from "@/test/e2e/tacticsPuzzles";
import { ROUND_SIZE } from "./progress";
import { PATH, PATTERNS, type Topic } from "./topics";

const SET = join(__dirname, "../../../../src-tauri/resources/puzzles.tsv.gz");

function load(): Puzzle[] {
  const lines = gunzipSync(readFileSync(SET)).toString("utf8").split("\n");
  expect(lines[0]).toBe("id\tfen\tmoves\trating\tthemes");
  return lines
    .slice(1)
    .filter((l) => l.length > 0)
    .map((line) => {
      const [id, fen, moves, rating, themes] = line.split("\t") as [string, string, string, string, string];
      return { id, fen, moves: moves.split(" "), rating: Number(rating), themes: themes.split(" ") };
    });
}

const PUZZLES = load();

/** The topic's matching puzzles, easiest first. */
function matching(topic: Topic): Puzzle[] {
  const { themes, without, maxRating } = topic.puzzles;
  return PUZZLES.filter(
    (p) =>
      p.rating <= maxRating &&
      themes.every((t) => p.themes.includes(t)) &&
      !without.some((t) => p.themes.includes(t)),
  ).sort((a, b) => a.rating - b.rating || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Plays the whole puzzle; the position at its end. */
function playThrough(p: Puzzle): Chess {
  const pos = Chess.fromSetup(parseFen(p.fen).unwrap()).unwrap();
  for (const uci of p.moves) {
    const move = parseUci(uci) as Move;
    expect(pos.isLegal(move), `${p.id}: ${uci}`).toBe(true);
    pos.play(move);
  }
  return pos;
}

describe("the bundled puzzle set has each topic's puzzles", () => {
  it.each([...PATH, ...PATTERNS].map((t) => [t.title, t] as const))(
    "%s: enough for many rounds, and the first rounds are sound",
    (_, topic) => {
      const all = matching(topic);
      // Rare patterns have the fewest (Dovetail: 171 up to 1399); the tactics have over a thousand each.
      expect(all.length).toBeGreaterThanOrEqual(topic.puzzles.maxRating === 999 ? 1000 : 150);
      const mates = topic.puzzles.without.length === 0;
      for (const p of all.slice(0, 3 * ROUND_SIZE)) {
        const end = playThrough(p);
        expect(p.rating).toBeLessThanOrEqual(topic.puzzles.maxRating);
        if (mates) expect(end.isCheckmate(), p.id).toBe(true);
        else expect(p.themes).not.toContain("mate");
      }
      // Easiest first: the first round is never harder than the next.
      const [first, second] = [all.slice(0, ROUND_SIZE), all.slice(ROUND_SIZE, 2 * ROUND_SIZE)];
      expect(Math.max(...first.map((p) => p.rating))).toBeLessThanOrEqual(
        Math.min(...second.map((p) => p.rating)),
      );
    },
  );

  it("how many puzzles each topic has in this set (a new set changes these on purpose only)", () => {
    expect(Object.fromEntries([...PATH, ...PATTERNS].map((t) => [t.id, matching(t).length]))).toEqual({
      "mate-in-1": 23088,
      "hanging-pieces": 1011,
      forks: 8910,
      pins: 1161,
      skewers: 1521,
      "discovered-attacks": 2173,
      "mate-in-2": 13163,
      "back-rank": 3253,
      smothered: 1391,
      anastasia: 238,
      arabian: 277,
      hook: 369,
      opera: 1429,
      boden: 289,
      "double-bishop": 293,
      dovetail: 171,
      "swallows-tail": 365,
    });
  });

  it("the test fixtures are the real first rounds, puzzle for puzzle", () => {
    const byId = new Map(PUZZLES.map((p) => [p.id, p]));
    for (const [id, fixture] of [
      ["mate-in-1", MATE_IN_1_ROUND],
      ["forks", FORKS_ROUND],
      ["back-rank", BACK_RANK_ROUND],
    ] as const) {
      const topic = [...PATH, ...PATTERNS].find((t) => t.id === id) as Topic;
      expect(fixture.map((p) => p.id)).toEqual(
        matching(topic)
          .slice(0, ROUND_SIZE)
          .map((p) => p.id),
      );
      for (const p of fixture) expect(p).toEqual(byId.get(p.id));
      // The tests' stand-in for the Rust store picks the same round.
      const filter = {
        ...topic.puzzles,
        themes: [...topic.puzzles.themes],
        without: [...topic.puzzles.without],
      };
      expect(roundFrom(PUZZLES, { ...filter, round: 0, size: ROUND_SIZE }).puzzles).toEqual(fixture);
    }
  });
});
