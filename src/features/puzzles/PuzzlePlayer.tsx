/**
 * Playing one lichess puzzle on the board, shared by Puzzles → Lichess
 * puzzles and Learn → Tactics and mates: your moves checked against the
 * solution (puzzleSession.ts), the opponent's replies after a short pause,
 * the hint, the solution, the sounds, and the red tint on a wrong move
 * (wrongMove.ts). The pages around it choose which puzzle comes next and
 * what a finished one counts for.
 */
import { Text } from "@mantine/core";
import { parseSquare } from "chessops/util";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Board, type BoardArrow } from "@/features/board/Board";
import {
  checkedColor,
  currentFen,
  legalDests,
  newGame,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import type { Puzzle } from "@/lib/bindings";
import {
  expectedMove,
  hintSquare,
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
  /** The hint is on the board now. */
  hint: boolean;
  /** Starts `puzzle` (null: none shown); "yours" when it opens with your move (a puzzle you made). */
  start(puzzle: Puzzle | null, opening?: PuzzleOpening): void;
  /** Stops a reply that is waiting and takes the hint away (before the next puzzle loads). */
  pause(): void;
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
  const [hint, setHint] = useState(false);
  const [sync, setSync] = useState(0);
  const [wrongMove, setWrongMove] = useState<WrongMove | null>(null);
  const reply = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pause = useCallback(() => {
    if (reply.current) clearTimeout(reply.current);
    reply.current = null;
    setHint(false);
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
      setSession(puzzle ? startPuzzle(puzzle, opening) : null);
      setFeedback("your-turn");
    },
    [pause],
  );

  useMoveSounds(session?.game ?? START);

  const yourTurn = !!session && session.status === "playing" && isYourTurn(session);
  const finished = session?.status === "solved" || session?.status === "failed";

  const onMove = (from: SquareName, to: SquareName) => {
    if (!session || !yourTurn) return;
    const uci = moveFor(session, from, to);
    const { session: after, result } = playYourMove(session, uci);
    setHint(false);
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
    hint,
    start,
    pause,
    showHint: () => {
      if (!session || !yourTurn) return;
      setSession(takeHint(session));
      setHint(true);
    },
    revealSolution: () => {
      if (!session) return;
      pause();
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

/** The puzzle's board: you move when it is your turn; the opponent's last move as an arrow. */
export function PuzzleBoard({ play }: { play: PuzzlePlay }) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const { session, yourTurn, hint } = play;
  const fen = currentFen(session?.game ?? START);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const last = session?.game.moves.at(-1);
  const arrows = useMemo<BoardArrow[]>(
    () => (yourTurn && last ? [{ from: last.from, to: last.to, brush: "lastMove" }] : []),
    [yourTurn, last],
  );
  return (
    <Board
      fen={fen}
      orientation={session?.you ?? "white"}
      turnColor={pos.turn}
      dests={yourTurn ? legalDests(pos) : new Map()}
      lastMove={last ? [last.from, last.to] : undefined}
      check={checkedColor(pos)}
      coordinates={coordinates}
      interactive={yourTurn}
      syncToken={play.sync}
      onMove={play.onMove}
      marked={hint && session ? ([hintSquare(session)].filter(Boolean) as SquareName[]) : []}
      arrows={arrows}
      squareSvgs={wrongMoveMarks(play.wrongMove, session ? momentOf(session) : "")}
    />
  );
}

/** "Black played 24… Bxg3" in large type, then how your move went. */
export function PuzzleFeedback({ play }: { play: PuzzlePlay }) {
  const { session, feedback } = play;
  if (!session) return null;
  // The opponent's last move, in words.
  const theirs = lastMoveBy(session, session.you === "white" ? "black" : "white");
  return (
    <>
      {theirs && (
        <Text size="lg" fw={700} data-testid="puzzle-last-move">
          {theirs}
        </Text>
      )}
      <Text
        size="sm"
        fw={600}
        c={FEEDBACK_COLOR[feedback]}
        data-testid="puzzle-feedback"
        data-feedback={feedback}
      >
        {FEEDBACK_TEXT[feedback](session.you === "black" ? "Black" : "White")}
      </Text>
    </>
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
