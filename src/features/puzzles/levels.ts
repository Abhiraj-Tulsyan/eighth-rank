/**
 * Puzzle levels and themes, as the bundled lichess set uses them
 * (scripts/select-puzzles.mjs picks puzzles for the same levels).
 */

export type LevelName = "beginner" | "easy" | "medium" | "hard" | "expert";

export interface Level {
  name: LevelName;
  label: string;
  /** Lichess puzzle ratings in this level. */
  min: number;
  max: number;
}

export const LEVELS: readonly Level[] = [
  { name: "beginner", label: "Beginner", min: 0, max: 999 },
  { name: "easy", label: "Easy", min: 1000, max: 1399 },
  { name: "medium", label: "Medium", min: 1400, max: 1799 },
  { name: "hard", label: "Hard", min: 1800, max: 2199 },
  { name: "expert", label: "Expert", min: 2200, max: 9999 },
];

export const PHASES = ["opening", "middlegame", "endgame"] as const;

/** Which puzzles to show: a level, and a phase and a theme (null: any). */
export interface PuzzleChoice {
  level: LevelName;
  phase: string | null;
  theme: string | null;
}

/** The choice as it was saved, if it can be read (its theme may be gone: PuzzlesPage looks). */
export function parsePuzzleChoice(value: unknown): PuzzleChoice | undefined {
  const { level, phase, theme } = (value ?? {}) as Record<string, unknown>;
  const known = LEVELS.find((l) => l.name === level);
  if (!known || (phase !== null && !PHASES.some((p) => p === phase))) return undefined;
  if (theme !== null && (typeof theme !== "string" || theme === "" || theme.length > 64)) return undefined;
  return { level: known.name, phase: phase as string | null, theme };
}

/** Lichess theme names that read better written out. */
const SPECIAL: Record<string, string> = {
  mateIn1: "Mate in 1",
  mateIn2: "Mate in 2",
  mateIn3: "Mate in 3",
  mateIn4: "Mate in 4",
  mateIn5: "Mate in 5",
  oneMove: "One-move puzzle",
  short: "Short puzzle",
  long: "Long puzzle",
  veryLong: "Very long puzzle",
  attackingF2F7: "Attacking f2 or f7",
  superGM: "Super GM games",
  masterVsMaster: "Master vs master games",
  master: "Master games",
  enPassant: "En passant",
  xRayAttack: "X-ray attack",
  doubleBishopMate: "Double bishop mate",
  killBoxMate: "Kill box mate",
};

/** "discoveredAttack" → "Discovered attack"; "anastasiaMate" → "Anastasia mate". */
export function themeLabel(theme: string): string {
  const special = SPECIAL[theme];
  if (special) return special;
  const words = theme.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
