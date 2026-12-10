/**
 * One Board vision session as pure data: the settings, the question being
 * asked, the answers so far. Every step takes the time (Unix ms) so tests can
 * replay a session exactly; the store (visionStore.ts) only holds it.
 */
import type { Color, SquareName } from "@/features/game/game";
import type { VisionSessionInput_Deserialize } from "@/lib/bindings";
import {
  answerOf,
  type DrillId,
  itemsOf,
  judge,
  makeQuestion,
  type PieceChoice,
  type Question,
  type Verdict,
  type YesNoCount,
} from "./drills";
import { Rng } from "./random";
import { median, type PastAnswer, pickNext } from "./selection";

export type SideSetting = Color | "random";
export type CoordinatesSetting = "edges" | "squares" | "hidden";
export type LengthSetting = "10" | "20" | "sprint";

export interface VisionSettings {
  side: SideSetting;
  coordinates: CoordinatesSetting;
  length: LengthSetting;
}

export const DEFAULT_VISION_SETTINGS: VisionSettings = { side: "random", coordinates: "edges", length: "10" };

/** A sprint lasts this long. */
export const SPRINT_SECONDS = 30;

export interface SessionAnswer {
  target: string;
  code: string;
  given: string;
  correct: boolean;
  review: boolean;
  ms: number;
}

export interface VisionSession {
  drill: DrillId;
  pieces: PieceChoice;
  settings: VisionSettings;
  /** The side the board is seen from (chosen at the start when the setting is Random). */
  side: Color;
  startedAt: number;
  /** A sprint's end; null for a session of so many questions. */
  endsAt: number | null;
  /** The random generator's state (random.ts). */
  rng: number;
  /** Earlier answers in this drill from this side, oldest first, then this session's. */
  history: PastAnswer[];
  status: "asking" | "answered" | "done";
  /** The question on screen (the last one once the session is done). */
  question: Question;
  askedAt: number;
  /** The verdict on the question on screen, once answered. */
  verdict: Verdict | null;
  /** Every-square-it-reaches: the squares clicked so far. */
  picked: SquareName[];
  answers: SessionAnswer[];
  yesNo: YesNoCount;
  /** Stopped before the end. */
  stopped: boolean;
  endedAt: number | null;
}

export interface StartOptions {
  drill: DrillId;
  pieces: PieceChoice;
  settings: VisionSettings;
  /** Earlier answers in this drill from each side, oldest first. */
  history: Record<Color, PastAnswer[]>;
  seed: number;
  now: number;
}

/** Questions in a session; null for a sprint. */
export function plannedQuestions(settings: VisionSettings): number | null {
  return settings.length === "sprint" ? null : Number(settings.length);
}

function ask(session: Omit<VisionSession, "question"> & { question?: Question }, now: number): VisionSession {
  const rng = new Rng(session.rng);
  const pick = pickNext(itemsOf(session.drill), session.history, rng);
  const question = makeQuestion(session.drill, pick, { rng, pieces: session.pieces, yesNo: session.yesNo });
  return {
    ...session,
    rng: rng.state,
    status: "asking",
    question,
    askedAt: now,
    verdict: null,
    picked: [],
  };
}

export function startVisionSession(options: StartOptions): VisionSession {
  const { drill, pieces, settings, seed, now } = options;
  const rng = new Rng(seed);
  const side: Color = settings.side === "random" ? (rng.next() < 0.5 ? "white" : "black") : settings.side;
  return ask(
    {
      drill,
      pieces,
      settings,
      side,
      startedAt: now,
      endsAt: settings.length === "sprint" ? now + SPRINT_SECONDS * 1000 : null,
      rng: rng.state,
      history: [...options.history[side]],
      status: "asking",
      askedAt: now,
      verdict: null,
      picked: [],
      answers: [],
      yesNo: { yes: 0, no: 0 },
      stopped: false,
      endedAt: null,
    },
    now,
  );
}

/**
 * The learner's answer to the question on screen: a square (clicked, or moved
 * to), a choice's value, or for a reach question the squares clicked (by
 * default the ones picked so far). Only the first answer counts.
 */
export function answer(
  session: VisionSession,
  given: string | readonly SquareName[],
  now: number,
): VisionSession {
  if (session.status !== "asking") return session;
  const q = session.question;
  const verdict = judge(q, given, session.side);
  const ms = Math.max(0, Math.round(now - session.askedAt));
  const record: SessionAnswer = {
    target: q.target,
    code: q.code,
    given: verdict.given,
    correct: verdict.correct,
    review: q.review,
    ms,
  };
  const yesNo =
    q.kind === "same-diagonal"
      ? answerOf(q) === "yes"
        ? { ...session.yesNo, yes: session.yesNo.yes + 1 }
        : { ...session.yesNo, no: session.yesNo.no + 1 }
      : session.yesNo;
  return {
    ...session,
    status: "answered",
    verdict,
    answers: [...session.answers, record],
    history: [...session.history, { target: q.target, correct: verdict.correct, ms, review: q.review }],
    yesNo,
  };
}

/** Every-square-it-reaches: clicks a square on or off (not the piece's own square). */
export function togglePick(session: VisionSession, square: SquareName): VisionSession {
  const q = session.question;
  if (session.status !== "asking" || q.kind !== "reach" || square === q.from) return session;
  const picked = session.picked.includes(square)
    ? session.picked.filter((sq) => sq !== square)
    : [...session.picked, square];
  return { ...session, picked };
}

function finish(session: VisionSession, now: number, stopped: boolean): VisionSession {
  return { ...session, status: "done", stopped, endedAt: now };
}

/** True once the session has asked all it will (all questions answered, or the sprint's time is up). */
export function isOver(session: VisionSession, now: number): boolean {
  const planned = plannedQuestions(session.settings);
  if (planned !== null) return session.answers.length >= planned;
  return session.endsAt !== null && now >= session.endsAt;
}

/** After an answer: the next question, or the end. */
export function next(session: VisionSession, now: number): VisionSession {
  if (session.status !== "answered") return session;
  return isOver(session, now) ? finish(session, now, false) : ask(session, now);
}

/** A sprint's time is up: it ends at once; a question not yet answered is dropped. */
export function timeUp(session: VisionSession, now: number): VisionSession {
  if (session.status === "done" || session.endsAt === null || now < session.endsAt) return session;
  return finish(session, Math.min(now, session.endsAt), false);
}

/** Stopped before the end. */
export function stop(session: VisionSession, now: number): VisionSession {
  if (session.status === "done") return session;
  return finish(session, now, true);
}

export interface SessionScore {
  answered: number;
  correct: number;
  /** 0–1; null with no answers. */
  accuracy: number | null;
  medianMs: number | null;
  /** Targets answered wrongly, in the order asked, each once. */
  missed: string[];
}

export function score(session: VisionSession): SessionScore {
  const answered = session.answers.length;
  const correct = session.answers.filter((a) => a.correct).length;
  return {
    answered,
    correct,
    accuracy: answered === 0 ? null : correct / answered,
    medianMs: median(session.answers.map((a) => a.ms)),
    missed: [...new Set(session.answers.filter((a) => !a.correct).map((a) => a.target))],
  };
}

/** The finished session as the backend saves it; null when there is nothing to save (no answers). */
export function toSaved(session: VisionSession): VisionSessionInput_Deserialize | null {
  if (session.status !== "done" || session.answers.length === 0) return null;
  return {
    drill: session.drill,
    variant:
      session.drill === "piece-move" || session.drill === "piece-reach" || session.drill === "distance"
        ? session.pieces
        : "",
    side: session.side,
    coordinates: session.settings.coordinates,
    plannedQuestions: plannedQuestions(session.settings),
    sprintSeconds: session.settings.length === "sprint" ? SPRINT_SECONDS : null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? session.startedAt,
    completed: !session.stopped,
    answers: session.answers.map((a) => ({
      target: a.target,
      prompt: a.code,
      given: a.given,
      correct: a.correct,
      review: a.review,
      ms: a.ms,
    })),
  };
}
