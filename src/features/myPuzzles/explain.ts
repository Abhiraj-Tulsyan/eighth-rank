/**
 * The one sentence that says why a moment of your game mattered.
 *
 * This is the single place where the review asks for an explanation. The
 * coach (src/features/coach/, `explainMove`) says why in chess terms ("Your
 * queen on a7 can be taken for free. Rxa7 wins it."); when it has nothing
 * more exact, a template says which move was better and what it cost.
 * Explanations are stored as a key and its params (and the text as first
 * written), so they can be written again in other words or languages later:
 * the coach's keys as "coach.<key>", its supporting "… wins it." as `takes`.
 */
import type { Score } from "@/engine/uciInfo";
import { lineToSan } from "@/features/analysis/analysis";
import {
  type CoachInput,
  type CoachKey,
  explainMove,
  renderCoach,
  standingChange,
} from "@/features/coach/coach";
import { numberLine } from "@/features/game/game";
import type { PersonalPuzzle_Serialize } from "@/lib/bindings";

export interface Explanation {
  /** Which sentence: "betterMove", "missedMate". */
  key: string;
  /** Its words: moves in notation, percentages… (JSON-safe). */
  params: Record<string, string | number>;
  text: string;
}

export interface ExplainInput {
  /** The position before your move (you to move). */
  fen: string;
  /** Your move and the engine's best move, in notation (SAN). */
  playedSan: string;
  bestSan: string;
  /** The engine's score before your move (its best) and after it, both from your point of view. */
  scoreBefore: Score;
  scoreAfter: Score;
  /** Your winning chances (0–1) before and after the move. */
  chancesBefore: number;
  chancesAfter: number;
  /** The engine's views of the position before and after the move, for the coach (without them, the template). */
  coach?: CoachInput;
}

const COACH = "coach.";

const percent = (chances: number) => Math.round(chances * 100);

/** The sentence for a key and its params (a key this version does not know gets a plain sentence). */
export function explanationText(key: string, params: Readonly<Record<string, unknown>>): string {
  const word = (name: string) => String(params[name] ?? "");
  if (key.startsWith(COACH)) {
    const { takes, ...main } = params as Record<string, string | number>;
    try {
      const text = renderCoach(key.slice(COACH.length) as CoachKey, main);
      return takes === undefined ? text : `${text} ${renderCoach("takesIt", { capture: takes })}`;
    } catch {
      // A sentence this version does not know: the plain one below.
    }
  }
  switch (key) {
    case "missedMate":
      return Number(params.mateIn) === 1
        ? `${word("best")} was checkmate.`
        : `${word("best")} started a forced checkmate in ${word("mateIn")} moves.`;
    case "betterMove":
      return `${word("best")} was better. ${standingChange(Number(params.before), Number(params.after))}`;
    default:
      return params.best ? `${word("best")} was better.` : "There was a better move.";
  }
}

/**
 * The explanation shown once a puzzle is done, after the move you played in
 * the game: "and now you are clearly worse" is about that move, not about the
 * solution you have just found.
 */
export function puzzleExplanation(puzzle: PersonalPuzzle_Serialize): string {
  const why = explanationText(puzzle.explanationKey, JSON.parse(puzzle.explanationParamsJson || "{}"));
  const played = numberLine(puzzle.fen, lineToSan(puzzle.fen, [puzzle.played]));
  return played ? `In the game you played ${played}. ${why}` : why;
}

/** Why your move was a turning point, from the engine's view of it. */
export function explainForPuzzle(input: ExplainInput): Explanation {
  const coached = input.coach ? explainMove(input.coach) : null;
  if (coached) {
    const params: Record<string, string | number> = { ...coached.params };
    if (coached.support) params.takes = coached.support.params.capture as string | number;
    return { key: `${COACH}${coached.key}`, params, text: coached.text };
  }
  const { scoreBefore, scoreAfter } = input;
  const mateLost =
    scoreBefore.kind === "mate" &&
    scoreBefore.value > 0 &&
    !(scoreAfter.kind === "mate" && scoreAfter.value > 0);
  const params: Record<string, string | number> = mateLost
    ? { best: input.bestSan, played: input.playedSan, mateIn: scoreBefore.value }
    : {
        best: input.bestSan,
        played: input.playedSan,
        before: percent(input.chancesBefore),
        after: percent(input.chancesAfter),
      };
  const key = mateLost ? "missedMate" : "betterMove";
  return { key, params, text: explanationText(key, params) };
}
