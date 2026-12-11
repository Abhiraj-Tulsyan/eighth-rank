/**
 * One "Moves in your head" session as pure data: ten questions, each after a
 * few opening moves from the starting position. The level is how many moves
 * are played before the question, each side's move counting as one (a ply):
 * it starts at 2 (1. e4 e5), goes up one after two right answers in a row and
 * down one after a miss, between 2 and 10. A new session starts at the level
 * the last one reached.
 */
import type { Color } from "@/features/game/game";
import type { VisionSessionInput_Deserialize } from "@/lib/bindings";
import type { Opening } from "../openings";
import { MAX_SAVED_MS } from "./memorySession";
import {
  judgeMoves,
  MOVES_KINDS,
  type MovesKind,
  type MovesQuestion,
  type MovesVerdict,
  makeMovesQuestion,
  pickLine,
} from "./movesInHead";
import { Rng } from "./random";
import { median } from "./selection";
import { chooseSide, type VisionSettings } from "./visionSession";

export const MIN_LEVEL = 2;
export const MAX_LEVEL = 10;
export const MOVES_QUESTIONS = 10;
/** Right answers in a row that take the level up one. */
export const RIGHT_TO_LEVEL_UP = 2;

/** The level after an answer: up one after two right in a row, down one after a miss. */
export function nextLevel(
  level: number,
  streak: number,
  correct: boolean,
): { level: number; streak: number } {
  if (!correct) return { level: Math.max(MIN_LEVEL, level - 1), streak: 0 };
  if (streak + 1 >= RIGHT_TO_LEVEL_UP) return { level: Math.min(MAX_LEVEL, level + 1), streak: 0 };
  return { level, streak: streak + 1 };
}

/** The level a saved answer was asked at (its prompt starts with it: "5 piece"). */
export function levelOfPrompt(prompt: string): number | null {
  const level = Number(prompt.split(" ")[0]);
  return Number.isInteger(level) && level >= MIN_LEVEL && level <= MAX_LEVEL ? level : null;
}

/**
 * Where a new session starts: the level the last session reached (its first
 * answer's level, then the rule over its answers), else 2.
 */
export function resumeLevel(
  answers: readonly { sessionId: string; prompt: string; correct: boolean }[],
): number {
  const lastId = answers.at(-1)?.sessionId;
  const last = answers.filter((a) => a.sessionId === lastId);
  let level = levelOfPrompt(last[0]?.prompt ?? "") ?? MIN_LEVEL;
  let streak = 0;
  for (const a of last) ({ level, streak } = nextLevel(level, streak, a.correct));
  return level;
}

export interface MovesAnswer {
  side: Color;
  target: string;
  code: string;
  given: string;
  correct: boolean;
  ms: number;
  /** The level it was asked at. */
  level: number;
}

export interface MovesSession {
  drill: "moves-in-head";
  /** The side (the revealed board is seen from it) and the coordinates. */
  vision: VisionSettings;
  /** Moves played before the question on screen (or the next one, once answered). */
  level: number;
  /** Right answers in a row at this level. */
  streak: number;
  /** The level the session started at. */
  startLevel: number;
  side: Color;
  sides: Color[];
  /** The kinds of question in turn, shuffled at the start, so each comes up as often. */
  kinds: MovesKind[];
  status: "asking" | "answered" | "done";
  question: MovesQuestion;
  verdict: MovesVerdict | null;
  answers: MovesAnswer[];
  rng: number;
  shownAt: number;
  startedAt: number;
  endedAt: number | null;
  stopped: boolean;
}

export interface MovesStartOptions {
  vision: VisionSettings;
  level: number;
  openings: readonly Opening[];
  seed: number;
  now: number;
}

function ask(
  session: Omit<MovesSession, "question"> & { question?: MovesQuestion },
  openings: readonly Opening[],
  now: number,
): MovesSession {
  const rng = new Rng(session.rng);
  const side = chooseSide(session.vision.side, session.sides, rng);
  const line = pickLine(rng, openings, session.level);
  const turn = session.answers.length % session.kinds.length;
  const kinds = [...session.kinds.slice(turn), ...session.kinds.slice(0, turn)];
  return {
    ...session,
    rng: rng.state,
    side,
    sides: [...session.sides, side],
    status: "asking",
    question: makeMovesQuestion(rng, line, kinds),
    verdict: null,
    shownAt: now,
  };
}

export function startMovesSession(options: MovesStartOptions): MovesSession {
  const { vision, openings, now } = options;
  const level = Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, options.level));
  const rng = new Rng(options.seed);
  const kinds = rng.shuffle(MOVES_KINDS);
  return ask(
    {
      drill: "moves-in-head",
      vision,
      level,
      streak: 0,
      startLevel: level,
      side: vision.side === "black" ? "black" : "white", // replaced by the first question's
      sides: [],
      kinds,
      status: "asking",
      verdict: null,
      answers: [],
      rng: rng.state,
      shownAt: now,
      startedAt: now,
      endedAt: null,
      stopped: false,
    },
    openings,
    now,
  );
}

/** The answer to the question on screen (a choice's value); only the first counts. */
export function answerMoves(session: MovesSession, given: string, now: number): MovesSession {
  if (session.status !== "asking") return session;
  const q = session.question;
  const verdict = judgeMoves(q, given);
  const { level, streak } = nextLevel(session.level, session.streak, verdict.correct);
  return {
    ...session,
    status: "answered",
    verdict,
    level,
    streak,
    answers: [
      ...session.answers,
      {
        side: session.side,
        target: q.target,
        code: q.code,
        given,
        correct: verdict.correct,
        ms: Math.max(0, Math.round(now - session.shownAt)),
        level: q.line.moves.length,
      },
    ],
  };
}

/** After an answer: the next question (at the new level), or the end. */
export function nextMoves(session: MovesSession, openings: readonly Opening[], now: number): MovesSession {
  if (session.status !== "answered") return session;
  if (session.answers.length >= MOVES_QUESTIONS) return { ...session, status: "done", endedAt: now };
  return ask(session, openings, now);
}

export function stopMoves(session: MovesSession, now: number): MovesSession {
  if (session.status === "done") return session;
  return { ...session, status: "done", stopped: true, endedAt: now };
}

export interface MovesScore {
  answered: number;
  correct: number;
  accuracy: number | null;
  medianMs: number | null;
  /** The highest level asked. */
  highest: number;
}

export function movesScore(session: MovesSession): MovesScore {
  const answered = session.answers.length;
  const correct = session.answers.filter((a) => a.correct).length;
  return {
    answered,
    correct,
    accuracy: answered === 0 ? null : correct / answered,
    medianMs: median(session.answers.map((a) => a.ms)),
    highest: Math.max(session.startLevel, ...session.answers.map((a) => a.level)),
  };
}

/** The finished session as the backend saves it (target: the square asked about); null without answers. */
export function movesToSaved(session: MovesSession): VisionSessionInput_Deserialize | null {
  if (session.status !== "done" || session.answers.length === 0) return null;
  return {
    drill: session.drill,
    variant: "",
    side: session.vision.side,
    coordinates: session.vision.coordinates,
    plannedQuestions: MOVES_QUESTIONS,
    sprintSeconds: null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? session.startedAt,
    completed: !session.stopped,
    answers: session.answers.map((a) => ({
      side: a.side,
      target: a.target,
      prompt: a.code,
      given: a.given,
      correct: a.correct,
      review: false,
      ms: Math.min(a.ms, MAX_SAVED_MS),
    })),
  };
}
