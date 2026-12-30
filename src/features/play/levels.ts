/**
 * The computer's strength levels, for Stockfish.
 *
 * Levels 2–7 use Stockfish's own rating setting (UCI_LimitStrength + UCI_Elo),
 * and the rating shown is the one asked for. Its scale starts at 1320: level 1
 * is the weakest Stockfish there is. Level 8 is full strength.
 *
 * Stockfish chooses a weakened move at a small depth (1 at 1400, 7 at 2400).
 * The depth limit stops it just after that. Thinking on for the whole time
 * leaves deep results in its memory, which the next move's choice then uses:
 * levels 3, 4 and 5 came out almost equally strong that way, and a fast
 * computer's would be stronger than a phone's. The time is only a cap.
 *
 * Measured on 2026-12-30, 100 games each: levels 2 to 7 scored 59, 84, 74, 63,
 * 62 and 85 percent against the level below.
 *
 * A test checks every option and value here against the options Stockfish 19
 * actually announces, and another plays each level with the real engine.
 */
import type { OptionValue, SearchLimits } from "@/engine/engineService";
import type { EngineUse } from "@/engine/resources";

export interface ComputerLevel {
  level: number;
  name: string;
  /** Rough playing strength, for the label. */
  rating: string;
  options: Readonly<Record<string, OptionValue>>;
  limits: SearchLimits;
  /** The computer waits at least this long before moving, so it feels natural. */
  minThinkMs: number;
  /**
   * Its engine's threads and memory (engine/resources.ts): levels 1–7 search
   * for under a second and get little, Maximum gets more.
   */
  use: Extract<EngineUse, "opponent" | "maximumOpponent">;
}

const skill = (value: number) => ({ UCI_LimitStrength: false, "Skill Level": value });
const elo = (value: number) => ({ "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: value });

export const COMPUTER_LEVELS: readonly ComputerLevel[] = [
  {
    level: 1,
    name: "Beginner",
    rating: "~1300",
    options: skill(0),
    limits: { depth: 1 },
    minThinkMs: 500,
    use: "opponent",
  },
  {
    level: 2,
    name: "Novice",
    rating: "~1400",
    options: elo(1400),
    limits: { depth: 2, movetime: 300 },
    minThinkMs: 600,
    use: "opponent",
  },
  {
    level: 3,
    name: "Casual",
    rating: "~1550",
    options: elo(1550),
    limits: { depth: 3, movetime: 300 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 4,
    name: "Club",
    rating: "~1700",
    options: elo(1700),
    limits: { depth: 4, movetime: 400 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 5,
    name: "Intermediate",
    rating: "~1850",
    options: elo(1850),
    limits: { depth: 5, movetime: 500 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 6,
    name: "Advanced",
    rating: "~2050",
    options: elo(2050),
    limits: { depth: 6, movetime: 600 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 7,
    name: "Expert",
    rating: "~2400",
    options: elo(2400),
    limits: { depth: 8, movetime: 800 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 8,
    name: "Maximum",
    rating: "3000+",
    options: skill(20),
    limits: { movetime: 1500 },
    minThinkMs: 0,
    use: "maximumOpponent",
  },
];

export const DEFAULT_LEVEL = 3;

export function computerLevel(level: number): ComputerLevel {
  const found = COMPUTER_LEVELS.find((l) => l.level === level);
  if (!found) throw new RangeError(`no computer level ${level}`);
  return found;
}

export function levelLabel(level: number): string {
  const l = computerLevel(level);
  return `Level ${l.level} · ${l.name} (${l.rating})`;
}
