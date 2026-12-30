/**
 * Playing one puzzle on the board, shared by Puzzles → Puzzles,
 * Puzzles → Made by you and Learn → Tactics and mates: your moves checked
 * against the solution (puzzleSession.ts), the opponent's replies after a
 * short pause, the two-step hint (as against the computer: the piece, then
 * the move), the solution, the sounds, and the red tint on a wrong move
 * (wrongMove.ts). Once a puzzle is over, its moves can be gone through one
 * by one (PuzzleSteps): the solution shown starts where it was asked for.
 * The pages around it choose which puzzle comes next and what a finished
 * one counts for.
 */
import { Text } from "@mantine/core";
import { parseSquare } from "chessops/util";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Board, type BoardArrow } from "@/features/board/Board";
import {
  type Color,
  checkedColor,
  currentFen,
  type Game,
  legalDests,
  newGame,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { type HintStep, hintArrows, hintSquares, hintText, nextHintStep } from "@/features/game/hint";
import { MoveList } from "@/features/game/MoveList";
import { PhoneMoveStrip } from "@/features/game/PhoneBoard";
import { StepControls, useStepKeys } from "@/features/learn/LearnShell";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import type { Puzzle } from "@/lib/bindings";
import classes from "./PuzzlePlayer.module.css";
import {
  expectedMove,
  isYourTurn,
  type PuzzleOpening,
  type PuzzleSession,
  playReply,
  playYourMove,
  showSolution,
  startPuzzle,
  takeHint,
} from "./puzzleSession";
import { type WrongMove, wrongMoveMarks } from "./wrongMove";

/** The opponent's reply waits this long after your correct move. */
export const REPLY_DELAY_MS = 500;

export type Feedback = "your-turn" | "correct" | "wrong" | "solved" | "failed" | "solution";

const FEEDBACK_TEXT: Record<Feedback, (color: string) => string> = {
  "your-turn": (c) => `Your turn: find the best move for ${c}.`,
  correct: () => "Correct! Keep going.",
  wrong: () => "That's not the move. Try again.",
  solved: () => "Solved!",
  failed: () => "Done, but with a mistake: it does not count as solved.",
  solution: () => "Here is the solution.",
};

/** Shorter on a phone. The solution needs no words there: its moves are below the board. */
const PHONE_TEXT: typeof FEEDBACK_TEXT = {
  ...FEEDBACK_TEXT,
  "your-turn": (c) => `${c} to move: find the best move`,
  failed: () => "A mistake, so not counted",
};

const FEEDBACK_COLOR: Record<Feedback, string> = {
  "your-turn": "dimmed",
  correct: "teal",
  wrong: "orange",
  solved: "teal",
  failed: "orange",
  solution: "dimmed",
};

export interface PuzzlePlay {
  session: PuzzleSession | null;
  feedback: Feedback;
  /** It is your move in a puzzle still being played. */
  yourTurn: boolean;
  /** Solved, or done with a mistake or the solution shown. */
  finished: boolean;
  /** The hint on the board now: 0 none, 1 the piece to move marked, 2 its move as an arrow too. */
  hintStep: HintStep;
  /**
   * The moves up to the position the board shows: all of them while the
   * puzzle is played; once it is over, the learner steps through them.
   */
  shown: Game;
  /** How many of the puzzle's moves the board shows (`shown.moves.length`). */
  ply: number;
  /** Once the puzzle is over: shows the position after `ply` of its moves (kept within them). */
  showPly(ply: number): void;
  /** Starts `puzzle` (null: none shown); "yours" when it opens with your move (a puzzle you made). */
  start(puzzle: Puzzle | null, opening?: PuzzleOpening): void;
  /** Stops a reply that is waiting and takes the hint away (before the next puzzle loads). */
  pause(): void;
  /** The hint's next step: first the piece to move, then where it goes. */
  showHint(): void;
  revealSolution(): void;
  onMove(from: SquareName, to: SquareName): void;
  /** Counts up when a piece must go back where it was (a wrong or illegal move). */
  sync: number;
  wrongMove: WrongMove | null;
}

/** One puzzle at a time: its state and what your moves do to it. */
export function usePuzzlePlay(): PuzzlePlay {
  const sound = useSettingsStore((s) => s.settings);
  const [session, setSession] = useState<PuzzleSession | null>(null);
  const [feedback, setFeedback] = useState<Feedback>("your-turn");
  const [hintStep, setHintStep] = useState<HintStep>(0);
  /** The move count chosen with the step buttons, once the puzzle is over (null: all of them). */
  const [stepped, setStepped] = useState<number | null>(null);
  const [sync, setSync] = useState(0);
  const [wrongMove, setWrongMove] = useState<WrongMove | null>(null);
  const reply = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pause = useCallback(() => {
    if (reply.current) clearTimeout(reply.current);
    reply.current = null;
    setHintStep(0);
  }, []);

  useEffect(
    () => () => {
      if (reply.current) clearTimeout(reply.current);
    },
    [],
  );

  const start = useCallback(
    (puzzle: Puzzle | null, opening?: PuzzleOpening) => {
      pause();
      setWrongMove(null);
      setStepped(null);
      setSession(puzzle ? startPuzzle(puzzle, opening) : null);
      setFeedback("your-turn");
    },
    [pause],
  );

  const yourTurn = !!session && session.status === "playing" && isYourTurn(session);
  const finished = session?.status === "solved" || session?.status === "failed";
  const total = session?.game.moves.length ?? 0;
  const ply = finished && stepped !== null ? Math.min(stepped, total) : total;
  const shown = useMemo(() => {
    const game = session?.game ?? START;
    return ply >= game.moves.length ? game : { startFen: game.startFen, moves: game.moves.slice(0, ply) };
  }, [session, ply]);
  // The moves as the board shows them: a step forward plays its sound, as on the analysis board.
  useMoveSounds(shown);

  const onMove = (from: SquareName, to: SquareName) => {
    if (!session || !yourTurn) return;
    const uci = moveFor(session, from, to);
    const { session: after, result } = playYourMove(session, uci);
    setHintStep(0);
    setWrongMove(null);
    if (result === "wrong" || result === "illegal") {
      setSession(after);
      if (result === "wrong") {
        setFeedback("wrong");
        setWrongMove({ uci, at: momentOf(after) });
        // Not the solution: the wrong-move sound (the piece goes back, so no move sound plays).
        if (sound.soundEnabled) void playSound("wrongMove", sound.soundVolume);
      }
      setSync((n) => n + 1); // put the piece back
      return;
    }
    setSession(after);
    if (result === "solved") {
      setFeedback(after.status === "solved" ? "solved" : "failed");
      return;
    }
    setFeedback("correct");
    reply.current = setTimeout(() => {
      reply.current = null;
      setSession((s) => (s ? playReply(s) : s));
      setFeedback("your-turn");
    }, REPLY_DELAY_MS);
  };

  return {
    session,
    feedback,
    yourTurn,
    finished,
    hintStep,
    shown,
    ply,
    showPly: (to: number) => {
      if (finished) setStepped(Math.max(0, Math.min(total, to)));
    },
    start,
    pause,
    showHint: () => {
      if (!session || !yourTurn) return;
      setSession(takeHint(session));
      setHintStep(nextHintStep);
    },
    revealSolution: () => {
      if (!session) return;
      pause();
      // The board stays where the solution starts; the learner steps through it.
      setStepped(session.game.moves.length);
      setSession(showSolution(session));
      setFeedback("solution");
    },
    onMove,
    sync,
    wrongMove,
  };
}

/** The moment a wrong move belongs to: its tint shows until the puzzle moves on. */
const momentOf = (s: PuzzleSession) => `${s.puzzle.id}:${s.game.moves.length}:${s.status}`;

/**
 * The puzzle's board: you move when it is your turn; the opponent's last move
 * as an arrow, and the hint. Once the puzzle is over, the position stepped to.
 * Your side is at the bottom unless `orientation` says otherwise.
 */
export function PuzzleBoard({ play, orientation }: { play: PuzzlePlay; orientation?: Color }) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const { session, yourTurn, hintStep, shown } = play;
  const fen = currentFen(shown);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const last = shown.moves.at(-1);
  const hint = session && yourTurn ? expectedMove(session) : null;
  const marked = useMemo(() => hintSquares(hint, hintStep), [hint, hintStep]);
  const arrows = useMemo<BoardArrow[]>(
    () => [
      ...(yourTurn && last ? [{ from: last.from, to: last.to, brush: "lastMove" as const }] : []),
      ...hintArrows(hint, hintStep),
    ],
    [yourTurn, last, hint, hintStep],
  );
  return (
    <Board
      fen={fen}
      orientation={orientation ?? session?.you ?? "white"}
      turnColor={pos.turn}
      dests={yourTurn ? legalDests(pos) : new Map()}
      lastMove={last ? [last.from, last.to] : undefined}
      check={checkedColor(pos)}
      coordinates={coordinates}
      interactive={yourTurn}
      syncToken={play.sync}
      onMove={play.onMove}
      marked={marked}
      arrows={arrows}
      squareSvgs={wrongMoveMarks(play.wrongMove, session ? momentOf(session) : "")}
    />
  );
}

/**
 * "Black played 24… Bxg3" in large type, then how your move went, and the
 * hint in words. Once the puzzle is over, its move list says where the board is.
 */
export function PuzzleFeedback({ play, compact = false }: { play: PuzzlePlay; compact?: boolean }) {
  const { session, feedback, hintStep, yourTurn, finished } = play;
  if (!session) return null;
  // The opponent's last move, in words.
  const theirs =
    finished || compact ? null : lastMoveBy(session, session.you === "white" ? "black" : "white");
  const hint = yourTurn && hintStep > 0 ? expectedMove(session) : null;
  return (
    <>
      {theirs && (
        <Text size="lg" fw={700} data-testid="puzzle-last-move">
          {theirs}
        </Text>
      )}
      {(!compact || feedback !== "solution") && (
        <Text
          size="sm"
          fw={600}
          c={FEEDBACK_COLOR[feedback]}
          data-testid="puzzle-feedback"
          data-feedback={feedback}
        >
          {(compact ? PHONE_TEXT : FEEDBACK_TEXT)[feedback](session.you === "black" ? "Black" : "White")}
        </Text>
      )}
      {hint && (
        <Text size="sm" data-testid="puzzle-hint">
          {hintText(currentFen(session.game), hint, hintStep)}
        </Text>
      )}
    </>
  );
}

/**
 * A finished puzzle's moves, to go through as in Learn's replays: the move
 * list (click a move), first / back / forward / last, and the arrow keys
 * (Home and End too). The board shows the position stepped to.
 */
export function PuzzleSteps({
  game,
  ply,
  onPly,
  phone = false,
}: {
  game: Game;
  ply: number;
  onPly(ply: number): void;
  phone?: boolean;
}) {
  const total = game.moves.length;
  useStepKeys(true, ply, total, onPly);
  return (
    <div className={classes.steps} data-testid="puzzle-steps">
      {phone ? (
        <PhoneMoveStrip game={game} ply={ply} onSelect={onPly} />
      ) : (
        <div className={classes.moves}>
          <MoveList game={game} shownPly={ply - 1} onSelect={(i) => onPly(i + 1)} />
        </div>
      )}
      <StepControls ply={ply} total={total} onPly={onPly} />
    </div>
  );
}

/** "Black played 24… Bxg3": the last move `side` made in the puzzle, or null. */
export function lastMoveBy(session: PuzzleSession, side: "white" | "black"): string | null {
  const { moves, startFen } = session.game;
  const start = positionFromFen(startFen);
  for (let i = moves.length - 1; i >= 0; i--) {
    const mover = (i % 2 === 0) === (start.turn === "white") ? "white" : "black";
    if (mover !== side) continue;
    const number = start.fullmoves + Math.floor((i + (start.turn === "black" ? 1 : 0)) / 2);
    const move = moves[i];
    if (!move) return null;
    return `${side === "white" ? "White" : "Black"} played ${number}${side === "white" ? "." : "…"} ${move.san}`;
  }
  return null;
}

/** Shown while the first puzzle loads. */
const START = newGame();

/**
 * The move from→to as UCI. A promotion takes the solution's piece when the
 * squares match (so under-promotion puzzles work), otherwise a queen.
 */
function moveFor(session: PuzzleSession, from: SquareName, to: SquareName): string {
  const expected = expectedMove(session);
  if (expected?.startsWith(`${from}${to}`)) return expected;
  const piece = positionFromFen(currentFen(session.game)).board.get(parseSquare(from) ?? -1);
  return piece?.role === "pawn" && (to[1] === "8" || to[1] === "1") ? `${from}${to}q` : `${from}${to}`;
}
