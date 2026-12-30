import { describe, expect, it } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { type EngineOption, parseOptionLine } from "@/engine/engineService";
import { COMPUTER_LEVELS, computerLevel, DEFAULT_LEVEL, levelLabel } from "./levels";

const stockfishOptions = new Map(
  handshake
    .split("\n")
    .map(parseOptionLine)
    .filter((o): o is EngineOption => o !== null)
    .map((o) => [o.name, o]),
);

describe("computer levels", () => {
  it("has levels 1 to 8 with a default in the middle", () => {
    expect(COMPUTER_LEVELS.map((l) => l.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(computerLevel(DEFAULT_LEVEL).name).toBe("Casual");
  });

  it.each(COMPUTER_LEVELS)("level $level only uses options Stockfish 19 has, with valid values", (level) => {
    for (const [name, value] of Object.entries(level.options)) {
      const option = stockfishOptions.get(name);
      expect(option, `Stockfish 19 has no option "${name}"`).toBeDefined();
      if (option?.type === "spin") {
        expect(typeof value).toBe("number");
        expect(value).toBeGreaterThanOrEqual(option.min ?? Number.NEGATIVE_INFINITY);
        expect(value).toBeLessThanOrEqual(option.max ?? Number.POSITIVE_INFINITY);
      }
      if (option?.type === "check") expect(typeof value).toBe("boolean");
    }
    expect(Object.keys(level.limits).length).toBeGreaterThan(0);
  });

  it("gets stronger with every level: one scale, Stockfish's own rating, rising from its weakest", () => {
    expect(computerLevel(1)).toMatchObject({
      options: { UCI_LimitStrength: false, "Skill Level": 0 },
      limits: { depth: 1 },
    });
    let below = 1320; // the lowest Stockfish takes: as weak as level 1's Skill Level 0
    let depth = 1;
    for (const { level, rating, options, limits } of COMPUTER_LEVELS.slice(1, 7)) {
      expect(options.UCI_LimitStrength, `level ${level}`).toBe(true);
      expect(Number(options.UCI_Elo), `level ${level}`).toBeGreaterThan(below);
      below = Number(options.UCI_Elo);
      expect(rating, "the number people see is the one asked for").toBe(`~${below}`);
      expect(limits.depth, `level ${level} stops soon after its choice`).toBeGreaterThan(depth);
      depth = Number(limits.depth);
    }
    expect(computerLevel(8).options).toEqual({ UCI_LimitStrength: false, "Skill Level": 20 });
  });

  it("levels 1–7 search with the opponent's small sizes, Maximum with more (engine/resources.ts)", () => {
    expect(COMPUTER_LEVELS.map((l) => l.use)).toEqual([
      ...Array<string>(7).fill("opponent"),
      "maximumOpponent",
    ]);
    // Levels 1–7 search for under a second: 64 MB is plenty (the owner's measurements, 2026-12-21).
    for (const level of COMPUTER_LEVELS.slice(0, 7)) {
      expect(level.limits.movetime ?? 0, `level ${level.level}`).toBeLessThan(1000);
    }
  });

  it("labels levels for people", () => {
    expect(levelLabel(4)).toBe("Level 4 · Club (~1700)");
    expect(() => computerLevel(9)).toThrow(RangeError);
  });
});
