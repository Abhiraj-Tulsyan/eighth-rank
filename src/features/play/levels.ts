/**
 * The computer's strength levels, for Stockfish.
 *
 * Levels 1–3 use Stockfish's "Skill Level" with a shallow search (Stockfish's
 * Elo setting cannot go below 1320). Levels 4–7 use its calibrated
 * UCI_LimitStrength + UCI_Elo. Level 8 is full strength. The ratings are
 * approximate and only meant as a guide.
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
    rating: "~800",
    options: skill(0),
    limits: { depth: 1 },
    minThinkMs: 500,
    use: "opponent",
  },
  {
    level: 2,
    name: "Novice",
    rating: "~1000",
    options: skill(3),
    limits: { depth: 3 },
    minThinkMs: 600,
    use: "opponent",
  },
  {
    level: 3,
    name: "Casual",
    rating: "~1200",
    options: skill(6),
    limits: { depth: 5, movetime: 300 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 4,
    name: "Club",
    rating: "~1400",
    options: elo(1400),
    limits: { movetime: 400 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 5,
    name: "Intermediate",
    rating: "~1700",
    options: elo(1700),
    limits: { movetime: 500 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 6,
    name: "Advanced",
    rating: "~2000",
    options: elo(2000),
    limits: { movetime: 600 },
    minThinkMs: 700,
    use: "opponent",
  },
  {
    level: 7,
    name: "Expert",
    rating: "~2400",
    options: elo(2400),
    limits: { movetime: 800 },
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
