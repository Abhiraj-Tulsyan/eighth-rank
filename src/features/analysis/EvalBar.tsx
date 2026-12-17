import type { Color } from "chessops";
import { formatScore, type Score, whiteWinningChances } from "@/engine/uciInfo";
import type { GameOutcome } from "@/features/game/game";
import classes from "./EvalBar.module.css";

export interface EvalBarProps {
  /** The best line's score (from the side to move), or null while there is none yet. */
  score: Score | null;
  turn: Color;
  orientation: Color;
  /** Once the game is over the bar shows the result instead. */
  outcome: GameOutcome | null;
}

/** White's share of the bar (0–100) and the label to show. */
export function evalBarState(props: Omit<EvalBarProps, "orientation">): { white: number; label: string } {
  const { outcome, score, turn } = props;
  if (outcome) {
    const winner = "winner" in outcome ? outcome.winner : null;
    if (winner === "white") return { white: 100, label: "1-0" };
    if (winner === "black") return { white: 0, label: "0-1" };
    return { white: 50, label: "½-½" };
  }
  if (!score) return { white: 50, label: "…" };
  return { white: 50 + 50 * whiteWinningChances(score, turn), label: formatScore(score, turn) };
}

/** A vertical bar: White's share from White's side of the board. */
export function EvalBar(props: EvalBarProps & { previous?: boolean }) {
  const { white, label } = evalBarState(props);
  const whiteAtBottom = props.orientation === "white";
  const whiteAhead = white >= 50;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a native <meter> cannot be drawn as this two-colour vertical bar
    <div
      className={classes.bar}
      data-testid="eval-bar"
      role="meter"
      aria-label="Evaluation"
      title={props.previous ? "Last completed evaluation" : undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(white)}
      aria-valuetext={label}
    >
      <div className={classes.white} style={{ height: `${white}%`, [whiteAtBottom ? "bottom" : "top"]: 0 }} />
      <span
        className={classes.label}
        data-side={whiteAhead ? "white" : "black"}
        style={{ [whiteAhead === whiteAtBottom ? "bottom" : "top"]: 4 }}
      >
        {label}
      </span>
    </div>
  );
}
