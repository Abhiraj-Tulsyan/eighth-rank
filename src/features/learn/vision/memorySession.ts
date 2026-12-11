/**
 * One "Remember a position" session as pure data: five positions, each shown
 * for the time chosen, then hidden while the pieces are put back, then
 * checked. Every step takes the time (Unix ms), so tests can replay a session
 * exactly; the store (memoryStore.ts) only holds it.
 */
import type { Color, SquareName } from "@/features/game/game";
import type { VisionSessionInput_Deserialize } from "@/lib/bindings";
import type { Match } from "../championships";
import {
  gamePosition,
  type MemoryPosition,
  type PieceCode,
  type Placement,
  type PlacementScore,
  randomPosition,
  scorePlacement,
} from "./positionMemory";
import { Rng } from "./random";
import { median } from "./selection";
import { chooseSide, type VisionSettings } from "./visionSession";

export type ShowSeconds = "5" | "10" | "20" | "30";
/** How many pieces a random position has, or positions from real games. */
export type MemoryPieces = "5" | "8" | "12" | "games";

export interface MemorySettings {
  seconds: ShowSeconds;
  pieces: MemoryPieces;
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { seconds: "10", pieces: "5" };

export const POSITIONS_PER_SESSION = 5;

/** The database refuses an answer slower than an hour (a clock problem): a longer one is saved as an hour. */
export const MAX_SAVED_MS = 60 * 60 * 1000;

/** The settings as the saved session's variant (lower-case words: "eight-ten" is 8 pieces, 10 s). */
const PIECES_WORD: Record<MemoryPieces, string> = {
  "5": "five",
  "8": "eight",
  "12": "twelve",
  games: "games",
};
const SECONDS_WORD: Record<ShowSeconds, string> = {
  "5": "five",
  "10": "ten",
  "20": "twenty",
  "30": "thirty",
};

export function memoryVariant(settings: MemorySettings): string {
  return `${PIECES_WORD[settings.pieces]}-${SECONDS_WORD[settings.seconds]}`;
}

/** "8 pieces, 10 s" or "Real games, 20 s" for a saved session's variant. */
export function memoryVariantLabel(variant: string): string {
  const [pieces, seconds] = variant.split("-");
  const p = (Object.keys(PIECES_WORD) as MemoryPieces[]).find((k) => PIECES_WORD[k] === pieces);
  const s = (Object.keys(SECONDS_WORD) as ShowSeconds[]).find((k) => SECONDS_WORD[k] === seconds);
  if (!p || !s) return variant;
  return `${p === "games" ? "Real games" : `${p} pieces`}, ${s} s`;
}

export interface MemoryRound {
  position: MemoryPosition;
  /** The side the board is seen from. */
  side: Color;
  shownAt: number;
  /** When the position hides by itself. */
  hideAt: number;
  hiddenAt: number | null;
  /** The pieces put back so far. */
  placed: Placement;
  checkedAt: number | null;
  score: PlacementScore | null;
}

export type BoardShows = "position" | "placed";

export interface MemorySession {
  drill: "remember-position";
  settings: MemorySettings;
  /** The side (each position's drawn with Random) and the coordinates. */
  vision: VisionSettings;
  /** The session's five positions, made at the start… */
  positions: MemoryPosition[];
  /** …and the side each is seen from (drawn for each with Random). */
  sides: Color[];
  /** One per position shown so far; the last is on screen. */
  rounds: MemoryRound[];
  status: "showing" | "placing" | "checked" | "done";
  /** The palette's piece: what a click on an empty square puts there. */
  selected: PieceCode | null;
  /** After Check: the board shows the real position or what was placed. */
  shows: BoardShows;
  startedAt: number;
  endedAt: number | null;
  stopped: boolean;
}

export interface MemoryStartOptions {
  settings: MemorySettings;
  vision: VisionSettings;
  seed: number;
  now: number;
  /** The World Championship games, for positions from real games. */
  matches?: readonly Match[];
}

function round(position: MemoryPosition, side: Color, now: number, seconds: ShowSeconds): MemoryRound {
  return {
    position,
    side,
    shownAt: now,
    hideAt: now + Number(seconds) * 1000,
    hiddenAt: null,
    placed: {},
    checkedAt: null,
    score: null,
  };
}

export function startMemorySession(options: MemoryStartOptions): MemorySession {
  const { settings, vision, now } = options;
  const rng = new Rng(options.seed);
  const positions: MemoryPosition[] = [];
  const sides: Color[] = [];
  for (let i = 0; i < POSITIONS_PER_SESSION; i++) {
    if (settings.pieces === "games") {
      if (!options.matches) throw new Error("positions from real games need the games");
      positions.push(gamePosition(rng, options.matches));
    } else {
      positions.push(randomPosition(rng, Number(settings.pieces)));
    }
    sides.push(chooseSide(vision.side, sides, rng));
  }
  return {
    drill: "remember-position",
    settings,
    vision,
    positions,
    sides,
    rounds: [round(positions[0] as MemoryPosition, sides[0] as Color, now, settings.seconds)],
    status: "showing",
    selected: null,
    shows: "position",
    startedAt: now,
    endedAt: null,
    stopped: false,
  };
}

/** The position on screen. */
export function currentRound(session: MemorySession): MemoryRound {
  return session.rounds.at(-1) as MemoryRound;
}

function withRound(session: MemorySession, change: Partial<MemoryRound>): MemorySession {
  return { ...session, rounds: [...session.rounds.slice(0, -1), { ...currentRound(session), ...change }] };
}

/** The clock: once the time is up, the position is hidden. */
export function tickMemory(session: MemorySession, now: number): MemorySession {
  const r = currentRound(session);
  if (session.status !== "showing" || now < r.hideAt) return session;
  return { ...withRound(session, { hiddenAt: r.hideAt }), status: "placing" };
}

/** Hidden before the time is up ("I have it"). */
export function hideNow(session: MemorySession, now: number): MemorySession {
  if (session.status !== "showing") return session;
  return {
    ...withRound(session, { hiddenAt: Math.min(now, currentRound(session).hideAt) }),
    status: "placing",
  };
}

/** Picks a piece of the palette (null: none). */
export function selectPiece(session: MemorySession, code: PieceCode | null): MemorySession {
  if (session.status === "done" || code === session.selected) return session;
  return { ...session, selected: code };
}

/** A click on a square while placing: a placed piece is taken off, an empty square gets the palette's piece. */
export function clickSquare(session: MemorySession, square: SquareName): MemorySession {
  if (session.status !== "placing") return session;
  const placed: Partial<Record<SquareName, PieceCode>> = { ...currentRound(session).placed };
  if (placed[square]) delete placed[square];
  else if (session.selected) placed[square] = session.selected;
  else return session;
  return withRound(session, { placed });
}

/** Check: every square judged. */
export function checkPlacement(session: MemorySession, now: number): MemorySession {
  if (session.status !== "placing") return session;
  const r = currentRound(session);
  return {
    ...withRound(session, { checkedAt: now, score: scorePlacement(r.position.placement, r.placed) }),
    status: "checked",
    shows: "position",
  };
}

export function showOnBoard(session: MemorySession, shows: BoardShows): MemorySession {
  return session.status === "checked" ? { ...session, shows } : session;
}

/** After Check: the next position, or the end. */
export function nextPosition(session: MemorySession, now: number): MemorySession {
  if (session.status !== "checked") return session;
  const index = session.rounds.length;
  const position = session.positions[index];
  if (!position) return { ...session, status: "done", endedAt: now };
  return {
    ...session,
    rounds: [
      ...session.rounds,
      round(position, session.sides[index] as Color, now, session.settings.seconds),
    ],
    status: "showing",
    shows: "position",
  };
}

/** Stopped before the end: the positions checked so far count. */
export function stopMemory(session: MemorySession, now: number): MemorySession {
  if (session.status === "done") return session;
  return { ...session, status: "done", stopped: true, endedAt: now };
}

/** The rounds checked (a position stopped before Check does not count). */
export function checkedRounds(session: MemorySession): MemoryRound[] {
  return session.rounds.filter((r) => r.score !== null);
}

/** Time from hiding to Check. */
export function roundMs(r: MemoryRound): number {
  return Math.max(0, Math.round((r.checkedAt ?? 0) - (r.hiddenAt ?? r.checkedAt ?? 0)));
}

export interface MemoryScore {
  /** Positions checked. */
  positions: number;
  /** Positions with every piece right and nothing extra. */
  perfect: number;
  /** Pieces placed right, of the pieces in the positions. */
  right: number;
  total: number;
  /** 0–1 (right of total); null before the first Check. */
  accuracy: number | null;
  /** Median time from hiding to Check. */
  medianMs: number | null;
}

export function memoryScore(session: MemorySession): MemoryScore {
  const rounds = checkedRounds(session);
  const right = rounds.reduce((n, r) => n + (r.score?.right ?? 0), 0);
  const total = rounds.reduce((n, r) => n + (r.score?.total ?? 0), 0);
  return {
    positions: rounds.length,
    perfect: rounds.filter((r) => r.score?.perfect).length,
    right,
    total,
    accuracy: total === 0 ? null : right / total,
    medianMs: median(rounds.map(roundMs)),
  };
}

/**
 * The finished session as the backend saves it: one answer per square judged
 * (target: the square; prompt: the position's number and the piece that
 * stands there, "-" for an empty square; given: the piece placed, "" when
 * missing), so progress counts pieces and the heat map shows the squares
 * forgotten. Null when no position was checked.
 */
export function memoryToSaved(session: MemorySession): VisionSessionInput_Deserialize | null {
  const rounds = checkedRounds(session);
  if (session.status !== "done" || rounds.length === 0) return null;
  return {
    drill: session.drill,
    variant: memoryVariant(session.settings),
    side: session.vision.side,
    coordinates: session.vision.coordinates,
    plannedQuestions: POSITIONS_PER_SESSION,
    sprintSeconds: null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? session.startedAt,
    completed: !session.stopped,
    answers: rounds.flatMap((r) =>
      (r.score as PlacementScore).squares.map((s) => ({
        side: r.side,
        target: s.square,
        prompt: `${session.rounds.indexOf(r) + 1} ${s.expected ?? "-"}`,
        given: s.placed ?? "",
        correct: s.result === "right",
        review: false,
        ms: Math.min(roundMs(r), MAX_SAVED_MS),
      })),
    ),
  };
}
