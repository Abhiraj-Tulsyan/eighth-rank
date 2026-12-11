/**
 * One Board vision session as pure data: the settings, the question being
 * asked, the answers so far. Every step takes the time (Unix ms) so tests can
 * replay a session exactly; the store (visionStore.ts) only holds it.
 */
import { opposite } from "chessops/util";
import type { Color, SquareName } from "@/features/game/game";
import type { VisionSessionInput_Deserialize } from "@/lib/bindings";
import { encodeHunt, type HuntPhase, type HuntTry, judgeTry } from "./checksCaptures";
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
export type LengthSetting = "5" | "10" | "20" | "sprint";

export interface VisionSettings {
  side: SideSetting;
  coordinates: CoordinatesSetting;
  length: LengthSetting;
}

export const DEFAULT_VISION_SETTINGS: VisionSettings = { side: "random", coordinates: "edges", length: "10" };

/** The lengths a drill offers: a checks-and-captures position takes a while, so five or ten, and no sprint. */
export function lengthsOf(drill: DrillId): readonly LengthSetting[] {
  return drill === "checks-captures" ? ["5", "10"] : ["10", "20", "sprint"];
}

/** The length setting as it applies to a drill: the one chosen if the drill offers it, else its first. */
export function lengthFor(drill: DrillId, length: LengthSetting): LengthSetting {
  const offered = lengthsOf(drill);
  return offered.includes(length) ? length : (offered[0] as LengthSetting);
}

/** An answer's time is kept up to an hour (longer is the app left open, not thinking). */
export const MAX_ANSWER_MS = 60 * 60 * 1000;

/** A sprint lasts this long. */
export const SPRINT_SECONDS = 30;

/**
 * When the side changes (and at the start), "Seen from White" or "Seen from
 * Black" is shown on the board this long. The question can be answered at
 * once, but its time starts when the label has gone: reading the side is not
 * part of the answer's time (an answer given while it shows counts as 0 s).
 */
export const SIDE_FLASH_MS = 1000;

/** With Random, the same side never comes more than this many times in a row. */
export const MAX_SAME_SIDE = 3;

export interface SessionAnswer {
  /** The side the board was seen from for this question. */
  side: Color;
  target: string;
  code: string;
  given: string;
  correct: boolean;
  review: boolean;
  ms: number;
}

/** Checks and captures: the position on screen being worked through. */
export interface Hunt {
  /** First every check, then every capture. */
  phase: HuntPhase;
  /** The moves found in each phase (their keys, "f1b5"), in the order found. */
  found: { checks: string[]; captures: string[] };
  /** Every move tried, the last one last. */
  tries: HuntTry[];
}

export interface VisionSession {
  drill: DrillId;
  pieces: PieceChoice;
  settings: VisionSettings;
  /** The side the board is seen from for the question on screen (drawn for each question with Random). */
  side: Color;
  /** The side of every question asked so far, the one on screen last. */
  sides: Color[];
  /** The question on screen came with the side shown large on the board (at the start, or a new side). */
  flash: boolean;
  /** When the question appeared (its time to answer starts at `askedAt`, after the side's flash). */
  shownAt: number;
  startedAt: number;
  /** A sprint's end; null for a session of so many questions. */
  endsAt: number | null;
  /** The random generator's state (random.ts). */
  rng: number;
  /** Earlier answers in this drill from each side, oldest first, then this session's. */
  history: Record<Color, PastAnswer[]>;
  status: "asking" | "answered" | "done";
  /** The question on screen (the last one once the session is done). */
  question: Question;
  /** When the time to answer starts: when the question appeared, or when its side's flash ended. */
  askedAt: number;
  /** The verdict on the question on screen, once answered. */
  verdict: Verdict | null;
  /** Every-square-it-reaches: the squares clicked so far. */
  picked: SquareName[];
  /** Checks and captures: the work on the position on screen (null in the other drills). */
  hunt: Hunt | null;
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

/**
 * The side for the next question: the setting's own, or with Random either
 * side, each as likely, except after `MAX_SAME_SIDE` of one side in a row.
 */
export function chooseSide(setting: SideSetting, earlier: readonly Color[], rng: Rng): Color {
  if (setting !== "random") return setting;
  const run = earlier.slice(-MAX_SAME_SIDE);
  if (run.length === MAX_SAME_SIDE && run.every((s) => s === run[0])) return opposite(run[0] as Color);
  return rng.next() < 0.5 ? "white" : "black";
}

function ask(session: Omit<VisionSession, "question"> & { question?: Question }, now: number): VisionSession {
  const rng = new Rng(session.rng);
  const side = chooseSide(session.settings.side, session.sides, rng);
  const flash = session.sides.at(-1) !== side; // the first question, or a new side
  const lately = session.answers.map((a) => a.target);
  const pick = pickNext(itemsOf(session.drill, side), session.history[side], rng, lately);
  const question = makeQuestion(session.drill, pick, { rng, pieces: session.pieces, yesNo: session.yesNo });
  return {
    ...session,
    rng: rng.state,
    side,
    sides: [...session.sides, side],
    flash,
    status: "asking",
    question,
    shownAt: now,
    askedAt: flash ? now + SIDE_FLASH_MS : now,
    verdict: null,
    picked: [],
    hunt:
      question.kind === "checks-captures"
        ? { phase: "checks", found: { checks: [], captures: [] }, tries: [] }
        : null,
  };
}

export function startVisionSession(options: StartOptions): VisionSession {
  const { drill, pieces, settings, seed, now } = options;
  return ask(
    {
      drill,
      pieces,
      settings,
      side: settings.side === "black" ? "black" : "white", // replaced by the first question's
      sides: [],
      flash: false,
      shownAt: now,
      startedAt: now,
      endsAt: settings.length === "sprint" ? now + SPRINT_SECONDS * 1000 : null,
      rng: new Rng(seed).state,
      history: { white: [...options.history.white], black: [...options.history.black] },
      status: "asking",
      askedAt: now,
      verdict: null,
      picked: [],
      hunt: null,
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
  const ms = Math.min(MAX_ANSWER_MS, Math.max(0, Math.round(now - session.askedAt)));
  const record: SessionAnswer = {
    side: session.side,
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
    history: {
      ...session.history,
      [session.side]: [
        ...session.history[session.side],
        { target: q.target, correct: verdict.correct, ms, review: q.review },
      ],
    },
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

/**
 * Checks and captures: a move tried on the board. A check (in the first
 * phase) or a capture (in the second) is counted once; anything else is a
 * wrong try. The piece always goes back.
 */
export function huntTry(session: VisionSession, from: SquareName, to: SquareName): VisionSession {
  const q = session.question;
  const hunt = session.hunt;
  if (session.status !== "asking" || q.kind !== "checks-captures" || !hunt) return session;
  const tried = judgeTry(q.position.fen, q, hunt.phase, hunt.found[hunt.phase], from, to);
  const found =
    tried.verdict === "found" && tried.key
      ? { ...hunt.found, [hunt.phase]: [...hunt.found[hunt.phase], tried.key] }
      : hunt.found;
  return { ...session, hunt: { ...hunt, found, tries: [...hunt.tries, tried] } };
}

/** Checks and captures: "Done". After the checks come the captures; after the captures, the answer. */
export function huntDone(session: VisionSession, now: number): VisionSession {
  const hunt = session.hunt;
  if (session.status !== "asking" || !hunt) return session;
  if (hunt.phase === "checks") return { ...session, hunt: { ...hunt, phase: "captures" } };
  const wrong = hunt.tries.filter((t) => t.verdict === "wrong").length;
  return answer(session, encodeHunt({ ...hunt.found, wrong }), now);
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
    side: session.settings.side,
    coordinates: session.settings.coordinates,
    plannedQuestions: plannedQuestions(session.settings),
    sprintSeconds: session.settings.length === "sprint" ? SPRINT_SECONDS : null,
    startedAt: session.startedAt,
    endedAt: session.endedAt ?? session.startedAt,
    completed: !session.stopped,
    answers: session.answers.map((a) => ({
      side: a.side,
      target: a.target,
      prompt: a.code,
      given: a.given,
      correct: a.correct,
      review: a.review,
      ms: a.ms,
    })),
  };
}
