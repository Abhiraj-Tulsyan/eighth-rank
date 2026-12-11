/**
 * Your-puzzle records for tests, as the backend returns them, and the
 * backend's schedule as the browser tests' stand-in uses it.
 */
import type { NewPersonalPuzzle_Deserialize, PersonalPuzzle_Serialize, ReviewResult } from "@/lib/bindings";

/** 1.Nc7+ forks king and rook: the learner played 1.g3? instead. */
export const FORK_FEN = "r3k3/6pp/8/1N6/8/8/6PP/4K3 w - - 0 1";
/** 1.e4 e5 2.Qh5 Nc6: the learner gave the queen with 3.Qxf7+?? */
export const QUEEN_FEN = "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3";

export function personalPuzzle(overrides: Partial<PersonalPuzzle_Serialize> = {}): PersonalPuzzle_Serialize {
  return {
    id: "01938a6b-0000-7000-8000-0000000000e1",
    gameId: "01938a6b-0000-7000-8000-0000000000aa",
    gameExists: true,
    gameStartedAt: new Date(2026, 11, 10, 18, 30).getTime(),
    opponent: "Stockfish 19 · Level 3",
    ply: 4,
    fen: QUEEN_FEN,
    lastMove: "b8c6",
    lastMoveSan: "Nc6",
    played: "h5f7",
    kind: "safe",
    solution: ["f1c4"],
    accepted: ["f1c4", "b1c3", "h5d1"],
    evalsJson: JSON.stringify({ best: { kind: "cp", value: -35 }, played: { kind: "cp", value: -820 } }),
    wcLost: 0.42,
    materialLost: 8,
    theme: "material",
    explanationKey: "betterMove",
    explanationParamsJson: JSON.stringify({ best: "Bc4", played: "Qxf7+", before: 47, after: 5 }),
    explanationText: "Bc4 was better: your winning chances went from 47% to 5%.",
    engine: "Stockfish 19",
    depth: 16,
    stage: 0,
    learned: false,
    dueOn: "2026-12-11",
    lapses: 0,
    tries: 0,
    createdAt: new Date(2026, 11, 10, 19, 0).getTime(),
    reviewedAt: null,
    ...overrides,
  };
}

/** The fork puzzle: "find the win", Nc7+ then Nxa8. */
export function forkPuzzle(overrides: Partial<PersonalPuzzle_Serialize> = {}): PersonalPuzzle_Serialize {
  return personalPuzzle({
    id: "01938a6b-0000-7000-8000-0000000000e2",
    ply: 0,
    fen: FORK_FEN,
    lastMove: null,
    lastMoveSan: null,
    played: "g2g3",
    kind: "win",
    solution: ["b5c7", "e8d7", "c7a8"],
    accepted: ["b5c7"],
    evalsJson: JSON.stringify({ best: { kind: "cp", value: 400 } }),
    materialLost: 0,
    theme: "win",
    explanationParamsJson: JSON.stringify({ best: "Nc7+", played: "g3", before: 81, after: 34 }),
    explanationText: "Nc7+ was better: your winning chances went from 81% to 34%.",
    ...overrides,
  });
}

const INTERVALS = [1, 3, 7, 16, 35];

function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  return date.toISOString().slice(0, 10);
}

/**
 * The backend's schedule (src-tauri/src/db/my_puzzles.rs, tested there), for
 * the stand-in backend of the browser tests.
 */
export function scheduleLikeTheBackend(
  stage: number,
  result: ReviewResult,
  today: string,
): { stage: number; dueOn: string | null } {
  if (result === "missed") return { stage: 0, dueOn: addDays(today, 1) };
  if (result === "with_hint") return { stage, dueOn: addDays(today, 1) };
  const days = INTERVALS[stage];
  return days === undefined ? { stage: 6, dueOn: null } : { stage: stage + 1, dueOn: addDays(today, days) };
}

/** A saved puzzle as the backend reads it back, from what the review sent. */
export function storedFrom(
  input: NewPersonalPuzzle_Deserialize,
  id: string,
  today: string,
): PersonalPuzzle_Serialize {
  return {
    id,
    gameId: input.gameId ?? null,
    gameExists: input.gameId != null,
    gameStartedAt: input.gameStartedAt ?? null,
    opponent: input.opponent,
    ply: input.ply,
    fen: input.fen,
    lastMove: input.lastMove ?? null,
    lastMoveSan: input.lastMoveSan ?? null,
    played: input.played,
    kind: input.kind,
    solution: input.solution,
    accepted: input.accepted,
    evalsJson: input.evalsJson,
    wcLost: input.wcLost,
    materialLost: input.materialLost,
    theme: input.theme,
    explanationKey: input.explanationKey,
    explanationParamsJson: input.explanationParamsJson,
    explanationText: input.explanationText,
    engine: input.engine,
    depth: input.depth,
    stage: 0,
    learned: false,
    dueOn: today,
    lapses: 0,
    tries: 0,
    createdAt: Date.now(),
    reviewedAt: null,
  };
}
