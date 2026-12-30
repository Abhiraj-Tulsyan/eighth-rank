/**
 * The panel of Board vision's "Checks and captures": the moves found so far,
 * what the last move tried counted for, Done; then both lists, found and
 * missed. The board and the session live in VisionPlay.tsx and visionSession.ts.
 */
import { Button, Text } from "@mantine/core";
import { IconCheck, IconInfoCircle, IconX } from "@tabler/icons-react";
import { useMemo } from "react";
import classes from "./BoardVision.module.css";
import { decodeHunt, type HuntMove, type HuntPhase, hasPromotion, huntResult } from "./checksCaptures";
import type { Question } from "./drills";
import type { VisionSession } from "./visionSession";
import { useVisionStore } from "./visionStore";

type HuntQuestion = Extract<Question, { kind: "checks-captures" }>;

const vision = useVisionStore.getState;

const sideName = (q: HuntQuestion) => (q.position.side === "white" ? "White" : "Black");

/** The question in big letters, and in words; after Done with the captures, the result. */
export function huntPrompt(q: HuntQuestion, phase: HuntPhase | "result"): { big: string; words: string } {
  if (phase === "result") {
    return {
      big: "Result",
      words: `${sideName(q)} to move: every check and every capture, found or missed.`,
    };
  }
  return phase === "checks"
    ? {
        big: "Every check",
        words: `${sideName(q)} to move. Step 1 of 2: play every move that gives check, then Done.`,
      }
    : {
        big: "Every capture",
        words: `${sideName(q)} to move. Step 2 of 2: play every capture, then Done.`,
      };
}

const PHASE_WORD: Record<HuntPhase, string> = { checks: "checks", captures: "captures" };

/** While looking: what was found, the last try, and Done (Enter). */
export function HuntPanel({ session, touch = false }: { session: VisionSession; touch?: boolean }) {
  const q = session.question as HuntQuestion;
  const hunt = session.hunt;
  const promotion = useMemo(() => hasPromotion(q.position.fen, q), [q]);
  if (!hunt) return null;
  const list = hunt.phase === "checks" ? q.checks : q.captures;
  const found = list.filter((m) => hunt.found[hunt.phase].includes(m.key));
  const last = hunt.tries.at(-1);
  const shown = last && last.phase === hunt.phase ? last : null;
  return (
    <>
      <Text size="sm" c="dimmed">
        {touch
          ? "Tap or drag. Pieces return after each try."
          : "Move a piece by dragging or clicking it; it goes back after each try."}
        {promotion && " A pawn reaching the last rank is one move, whatever it would become."}
      </Text>
      <div data-testid="hunt-found">
        <span className={classes.fieldLabel}>
          {hunt.phase === "checks" ? "Checks found" : "Captures found"} ({found.length})
        </span>
        {(!touch || found.length > 0) && (
          <Text size="sm">{found.length === 0 ? "None yet." : found.map((m) => m.san).join(", ")}</Text>
        )}
      </div>
      <div
        role="status"
        aria-live="polite"
        data-reason=""
        data-testid="hunt-status"
        data-tries={hunt.tries.length}
      >
        {shown && (
          <div className={classes.huntTry} data-testid="hunt-try" data-verdict={shown.verdict}>
            {shown.verdict === "found" ? (
              <IconCheck size={18} stroke={3} color="var(--mantine-color-teal-7)" aria-hidden />
            ) : shown.verdict === "wrong" ? (
              <IconX size={18} stroke={3} color="var(--mantine-color-red-7)" aria-hidden />
            ) : (
              <IconInfoCircle size={18} aria-hidden />
            )}
            <span>{shown.text}</span>
          </div>
        )}
      </div>
      <Button
        // The second click of a double click would end the next step too, unseen.
        onClick={(e) => e.detail < 2 && vision().huntDone()}
        aria-keyshortcuts="Enter"
        rightSection={<Kbd />}
      >
        {`Done: no more ${PHASE_WORD[hunt.phase]}`}
      </Button>
    </>
  );
}

function Kbd() {
  return (
    <span className={classes.key} aria-hidden>
      Enter
    </span>
  );
}

function MoveList({ title, found, missed }: { title: string; found: HuntMove[]; missed: HuntMove[] }) {
  const all = found.length + missed.length;
  return (
    <div>
      <span className={classes.fieldLabel}>
        {title}: {found.length} of {all} found
      </span>
      <ul className={classes.huntList} aria-label={title}>
        {found.map((m) => (
          <li key={m.key} data-found="true">
            <IconCheck size={16} stroke={3} color="var(--mantine-color-teal-7)" aria-hidden />
            <span>{m.san}</span>
          </li>
        ))}
        {missed.map((m) => (
          <li key={m.key} data-found="false">
            <IconX size={16} stroke={3} color="var(--mantine-color-red-7)" aria-hidden />
            <span>You missed {m.san}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The verdict in words: everything found (and no wrong try), or not. */
export function huntVerdict(session: VisionSession): string {
  const q = session.question as HuntQuestion;
  const r = huntResult(q, decodeHunt(session.answers.at(-1)?.given ?? ""));
  if (r.perfect) return "All found";
  return r.missed.checks.length + r.missed.captures.length > 0
    ? "Not all found"
    : "All found, with wrong tries";
}

/** After Done with the captures: both lists, found and missed, and the wrong tries. */
export function HuntResultLists({ session }: { session: VisionSession }) {
  const q = session.question as HuntQuestion;
  const given = session.answers.at(-1)?.given ?? "";
  const r = huntResult(q, decodeHunt(given));
  const wrong = session.hunt?.tries.filter((t) => t.verdict === "wrong") ?? [];
  return (
    <div className={classes.huntResult} data-testid="hunt-result">
      <MoveList title="Checks" found={r.found.checks} missed={r.missed.checks} />
      <MoveList title="Captures" found={r.found.captures} missed={r.missed.captures} />
      {wrong.length > 0 && (
        <div>
          <span className={classes.fieldLabel}>Wrong tries ({wrong.length})</span>
          <Text size="sm" data-testid="hunt-wrong">
            {wrong.map((t) => t.text).join(" ")}
          </Text>
        </div>
      )}
    </div>
  );
}
