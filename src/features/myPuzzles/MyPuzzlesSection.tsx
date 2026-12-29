/**
 * Puzzles → My puzzles: the positions where your games turned, to solve
 * again until they are learned. The puzzles due today come one after
 * another; any other can be practised from the list (that try changes
 * nothing). The hint has two steps (the piece, then the move), as in the
 * other puzzles. After each one: its moves to go through (the solution shown
 * starts where it was asked for), why it mattered, when it comes back, and
 * the game it came from.
 */
import { Alert, Badge, Button, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { IconBulb, IconChartLine, IconEye, IconPlayerTrackNext, IconTrash } from "@tabler/icons-react";
import { parseSquare } from "chessops/util";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Score } from "@/engine/uciInfo";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { Board, type BoardArrow } from "@/features/board/Board";
import {
  checkedColor,
  currentFen,
  type Game,
  INITIAL_FEN,
  legalDests,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import {
  type HintStep,
  hintArrows,
  hintButtonLabel,
  hintSquares,
  hintText,
  nextHintStep,
} from "@/features/game/hint";
import { fromRecord } from "@/features/games/savedGames";
import { PuzzleSteps } from "@/features/puzzles/PuzzlePlayer";
import { REPLY_DELAY_MS } from "@/features/puzzles/PuzzlesPage";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import { type WrongMove, wrongMoveMarks } from "@/features/puzzles/wrongMove";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { commands, type PersonalPuzzle_Serialize as PersonalPuzzle } from "@/lib/bindings";
import { useStillHere } from "@/lib/useStillHere";
import { type Analyser, createAnalyser } from "./analyser";
import { daysBetween, dueText, localDay, longDate } from "./days";
import { explanationText } from "./explain";
import own from "./MyPuzzles.module.css";
import { useMyPuzzlesStore } from "./myPuzzlesStore";
import { checkSafeMove } from "./puzzleBuilder";
import {
  hintMove,
  isYourTurn,
  type MySession,
  markWrong,
  playReply,
  playRight,
  puzzleTitle,
  resultOf,
  showSolution,
  startCheck,
  startSession,
  takeHint,
  verdict,
} from "./session";

type Feedback = "your-turn" | "correct" | "wrong" | "played" | "checking" | "done";

const NO_DESTS = new Map<SquareName, SquareName[]>();

function message(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

/** The moment a wrong move belongs to: its tint shows until the puzzle moves on. */
const momentOf = (s: MySession) => `${s.puzzle.id}:${s.game.moves.length}:${s.status}`;

export function isDue(p: PersonalPuzzle, today: string): boolean {
  return !p.learned && !!p.dueOn && daysBetween(today, p.dueOn) <= 0;
}

/** "From your game of 10 Dec 2026 against Stockfish 19 · Level 3, move 3." */
export function sourceText(p: PersonalPuzzle): string {
  const game = p.gameStartedAt ? `your game of ${longDate(p.gameStartedAt)}` : "your game";
  return `From ${game} against ${p.opponent}, move ${positionFromFen(p.fen).fullmoves}.`;
}

/** "Black played 2… Nc6": the opponent's move just before the puzzle, or null. */
export function lastMoveText(p: PersonalPuzzle): string | null {
  if (!p.lastMoveSan) return null;
  const pos = positionFromFen(p.fen);
  return pos.turn === "white"
    ? `Black played ${pos.fullmoves - 1}… ${p.lastMoveSan}`
    : `White played ${pos.fullmoves}. ${p.lastMoveSan}`;
}

/** The best move's score (your view), as stored with the puzzle. */
function bestScore(p: PersonalPuzzle): Score {
  try {
    const best = JSON.parse(p.evalsJson)?.best;
    if (best && (best.kind === "cp" || best.kind === "mate") && typeof best.value === "number") return best;
  } catch {
    // stored by an older version: level
  }
  return { kind: "cp", value: 0 };
}

/** from→to as UCI: a promotion takes the solution's piece when the squares match, otherwise a queen. */
function moveFor(s: MySession, from: SquareName, to: SquareName): string {
  const expected = s.puzzle.solution[s.step];
  if (expected?.startsWith(`${from}${to}`)) return expected;
  const piece = positionFromFen(currentFen(s.game)).board.get(parseSquare(from) ?? -1);
  return piece?.role === "pawn" && (to[1] === "8" || to[1] === "1") ? `${from}${to}q` : `${from}${to}`;
}

function doneText(s: MySession): string {
  if (s.shown) return "Here is the solution.";
  switch (resultOf(s)) {
    case "first_try":
      return "Solved at the first try!";
    case "with_hint":
      return "Solved, with a hint.";
    default:
      return "Solved, after a wrong move.";
  }
}

export function MyPuzzlesSection({ tabs, phone = false }: { tabs: ReactNode; phone?: boolean }) {
  const settings = useSettingsStore((s) => s.settings);
  const [puzzles, setPuzzles] = useState<PersonalPuzzle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<MySession | null>(null);
  /** It was not due when it was opened, so this try changes nothing: not even once midnight passes. */
  const [practice, setPractice] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>("your-turn");
  /** The puzzle as it was recorded after this try (with its next day), or that it could not be. */
  const [recorded, setRecorded] = useState<PersonalPuzzle | "failed" | null>(null);
  const [hintStep, setHintStep] = useState<HintStep>(0);
  /** The move count chosen with the step buttons once the puzzle is done (null: all of them). */
  const [stepped, setStepped] = useState<number | null>(null);
  const [sync, setSync] = useState(0);
  const [wrongMove, setWrongMove] = useState<WrongMove | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [today, setToday] = useState(localDay);
  const startedAt = useRef(0);
  const reply = useRef<ReturnType<typeof setTimeout> | null>(null);
  const engine = useRef<Analyser | null>(null);
  const current = useRef<MySession | null>(null);
  current.current = session;
  const openInAnalysis = useOpenInAnalysis();

  function open(p: PersonalPuzzle) {
    if (reply.current) clearTimeout(reply.current);
    const day = localDay(); // the page may have been open since yesterday
    setSession(startSession(p));
    setPractice(!isDue(p, day));
    setToday(day);
    setFeedback("your-turn");
    setRecorded(null);
    setHintStep(0);
    setStepped(null);
    setConfirmRemove(false);
    startedAt.current = Date.now();
    setSync((n) => n + 1);
  }

  async function load(): Promise<PersonalPuzzle[]> {
    const day = localDay();
    setToday(day);
    void useMyPuzzlesStore.getState().refresh();
    try {
      const list = await commands.myPuzzlesList();
      setPuzzles(list);
      return list;
    } catch (err) {
      setError(`Your puzzles could not be loaded: ${message(err)}`);
      setPuzzles([]);
      return [];
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the tab opens
  useEffect(() => {
    void load().then((list) => {
      const due = list.find((p) => isDue(p, localDay()));
      if (due) open(due);
    });
    return () => {
      if (reply.current) clearTimeout(reply.current);
      void engine.current?.close();
      engine.current = null;
    };
  }, []);

  function wrong(s: MySession, uci: string, played: boolean) {
    const after = markWrong(s);
    setSession(after);
    setWrongMove({ uci, at: momentOf(after) });
    setFeedback(played ? "played" : "wrong");
    if (settings.soundEnabled) void playSound("wrongMove", settings.soundVolume);
    setSync((n) => n + 1); // the piece goes back
  }

  function finish(s: MySession) {
    setFeedback("done");
    if (practice) return; // nothing changes
    const ms = Math.max(0, Math.min(Date.now() - startedAt.current, 86_400_000));
    // Another puzzle may be open by the time the answer comes.
    const show = (saved: PersonalPuzzle | "failed") => {
      if (current.current?.puzzle.id === s.puzzle.id) setRecorded(saved);
    };
    commands
      .myPuzzlesRecord(s.puzzle.id, resultOf(s), ms, localDay())
      .then((updated) => {
        show(updated);
        void load(); // the list in its new order (and the count in the menu)
      })
      .catch((err) => {
        show("failed");
        setError(`This try could not be saved: ${message(err)}`);
      });
  }

  async function check(s: MySession, uci: string) {
    setSession(startCheck(s, uci));
    setFeedback("checking");
    let safe: boolean | null = null;
    try {
      engine.current ??= createAnalyser();
      safe = await checkSafeMove(s.puzzle.fen, uci, bestScore(s.puzzle), engine.current);
    } catch (err) {
      setError(`The engine could not check this move: ${message(err)}`);
    }
    const now = current.current;
    if (!now || now.puzzle.id !== s.puzzle.id || now.status !== "checking") return; // moved on meanwhile
    if (safe === null) {
      // Nothing is known about the move: the piece goes back and the try goes on.
      setSession(s);
      setFeedback("your-turn");
      setSync((n) => n + 1);
    } else if (safe) {
      const done = playRight(now, uci);
      setSession(done);
      finish(done);
    } else {
      wrong(now, uci, false);
    }
  }

  const onMove = (from: SquareName, to: SquareName) => {
    if (!session) return;
    const uci = moveFor(session, from, to);
    setHintStep(0);
    setWrongMove(null);
    switch (verdict(session, uci)) {
      case "illegal":
        setSync((n) => n + 1);
        return;
      case "wrong":
        wrong(session, uci, uci === session.puzzle.played && session.step === 0);
        return;
      case "check":
        void check(session, uci);
        return;
      case "right": {
        const next = playRight(session, uci);
        setSession(next);
        if (next.status === "done") {
          finish(next);
          return;
        }
        setFeedback("correct");
        reply.current = setTimeout(() => {
          setSession((s) => (s ? playReply(s) : s));
          setFeedback("your-turn");
        }, REPLY_DELAY_MS);
      }
    }
  };

  const stillHere = useStillHere();
  async function seeGame(p: PersonalPuzzle, you: "white" | "black") {
    if (!p.gameId) return;
    try {
      const { game } = fromRecord(await commands.gamesGet(p.gameId));
      if (!stillHere()) return;
      openInAnalysis(game, Math.min(p.ply + 1, game.moves.length), you);
    } catch (err) {
      setError(`The game could not be opened: ${message(err)}`);
    }
  }

  async function remove(p: PersonalPuzzle) {
    try {
      await commands.myPuzzlesDelete(p.id);
      setSession(null);
      setRecorded(null);
      setConfirmRemove(false);
      await load();
    } catch (err) {
      setError(`The puzzle could not be removed: ${message(err)}`);
    }
  }

  const done = session?.status === "done";
  const total = session?.game.moves.length ?? 0;
  const ply = done && stepped !== null ? Math.min(stepped, total) : total;
  const shown = useMemo<Game>(() => {
    const game = session?.game ?? START;
    return ply >= game.moves.length ? game : { startFen: game.startFen, moves: game.moves.slice(0, ply) };
  }, [session, ply]);
  const showPly = (to: number) => setStepped(Math.max(0, Math.min(total, to)));
  const fen = session ? currentFen(shown) : INITIAL_FEN;
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  // The moves as the board shows them: a step forward plays its sound.
  useMoveSounds(shown);
  const yourTurn = !!session && isYourTurn(session);
  const lastPlayed = shown.moves.at(-1);
  const lastMove: [SquareName, SquareName] | undefined = lastPlayed
    ? [lastPlayed.from, lastPlayed.to]
    : session?.puzzle.lastMove
      ? [session.puzzle.lastMove.slice(0, 2) as SquareName, session.puzzle.lastMove.slice(2, 4) as SquareName]
      : undefined;
  // The hint: the solution's next move, while it is yours to find.
  const hint = session ? hintMove(session) : null;
  const marked = useMemo(() => hintSquares(hint, hintStep), [hint, hintStep]);
  const arrows = useMemo<BoardArrow[]>(
    () => [
      ...(yourTurn && lastMove && session?.step === 0
        ? [{ from: lastMove[0], to: lastMove[1], brush: "lastMove" as const }]
        : []),
      ...hintArrows(hint, hintStep),
    ],
    [yourTurn, lastMove, session?.step, hint, hintStep],
  );

  const due = (puzzles ?? []).filter((p) => isDue(p, today));
  const learned = (puzzles ?? []).filter((p) => p.learned).length;
  const nextDue = due.find((p) => p.id !== session?.puzzle.id);
  const soonest = (puzzles ?? []).find((p) => !p.learned && p.dueOn && !isDue(p, today));
  const color = session?.you === "black" ? "Black" : "White";
  const title = session ? puzzleTitle(session.puzzle.kind, session.puzzle.theme) : "";

  const feedbackText: Record<Feedback, string> = {
    "your-turn": `Your turn: ${title.toLowerCase()} for ${color}.`,
    correct: "Correct! Keep going.",
    wrong: "That's not it. Try again.",
    played: "That is the move you played in the game. Try another one.",
    checking: "Checking your move…",
    done: session ? doneText(session) : "",
  };
  const feedbackColor =
    feedback === "wrong" || feedback === "played"
      ? "orange"
      : feedback === "correct" || (feedback === "done" && session && resultOf(session) !== "missed")
        ? "teal"
        : "dimmed";

  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <Board
            fen={fen}
            orientation={session?.you ?? "white"}
            turnColor={pos.turn}
            dests={yourTurn ? legalDests(pos) : NO_DESTS}
            lastMove={lastMove}
            check={checkedColor(pos)}
            coordinates={settings.boardCoordinates}
            interactive={yourTurn}
            syncToken={sync}
            onMove={onMove}
            marked={marked}
            arrows={arrows}
            squareSvgs={session ? wrongMoveMarks(wrongMove, momentOf(session)) : []}
          />
        </div>
      </div>

      <Paper className={`${classes.panel} ${own.panel}`} withBorder radius={0} data-testid="my-puzzles">
        {tabs}
        <div className={own.content}>
          <Stack gap="sm" p="sm">
            {error && (
              <Alert color="red" variant="light" py="xs" withCloseButton onClose={() => setError(null)}>
                {error}
              </Alert>
            )}
            {puzzles === null && (
              <Text size="sm" c="dimmed">
                Loading your puzzles…
              </Text>
            )}
            {puzzles?.length === 0 && !error && (
              <Text size="sm" data-testid="my-puzzles-empty">
                No puzzles yet. After a game against the computer, choose <b>Review this game</b>: the moves
                that cost you most can become puzzles here, and they come back until you have learned them.
              </Text>
            )}

            {session && (
              <Stack gap={6} data-testid="my-puzzle">
                <Group justify="space-between" wrap="nowrap">
                  <Title order={4}>{title}</Title>
                  {practice ? (
                    <Badge variant="light" color="gray">
                      Practice
                    </Badge>
                  ) : (
                    !done && <Badge variant="light">Due today</Badge>
                  )}
                </Group>
                <Text size="xs" c="dimmed" data-testid="my-puzzle-source">
                  {sourceText(session.puzzle)}
                </Text>
                {!phone && lastMoveText(session.puzzle) && (
                  <Text size="lg" fw={700}>
                    {lastMoveText(session.puzzle)}
                  </Text>
                )}
                {(!phone || feedback !== "your-turn") && (
                  <Text
                    size="sm"
                    fw={600}
                    c={feedbackColor}
                    data-testid="my-puzzle-feedback"
                    data-feedback={feedback}
                  >
                    {feedbackText[feedback]}
                  </Text>
                )}
                {hint && hintStep > 0 && (
                  <Text size="sm" data-testid="my-puzzle-hint">
                    {hintText(currentFen(session.game), hint, hintStep)}
                  </Text>
                )}
                {done && <PuzzleSteps game={session.game} ply={ply} onPly={showPly} />}

                {done && (
                  <>
                    <Text size="sm" className={own.explanation} data-testid="my-puzzle-explanation">
                      {explanationText(
                        session.puzzle.explanationKey,
                        JSON.parse(session.puzzle.explanationParamsJson || "{}"),
                      )}
                    </Text>
                    <Text size="sm" data-testid="my-puzzle-next">
                      {practice
                        ? session.puzzle.learned
                          ? "Practice: you have learned this one."
                          : `Practice: it comes back ${dueText(session.puzzle.dueOn, today)} all the same.`
                        : recorded === "failed"
                          ? "This try was not saved."
                          : recorded
                            ? recorded.learned
                              ? "Learned! It will not come back."
                              : `It comes back ${dueText(recorded.dueOn, today)}.`
                            : "Saving…"}
                    </Text>
                  </>
                )}

                <Group gap="xs">
                  {!done && (
                    <>
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={<IconBulb size={14} />}
                        disabled={!yourTurn || hintStep === 2}
                        onClick={() => {
                          setSession(takeHint(session));
                          setHintStep(nextHintStep);
                        }}
                      >
                        {hintButtonLabel(hintStep)}
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        leftSection={<IconEye size={14} />}
                        disabled={session.status === "checking"}
                        onClick={() => {
                          if (reply.current) clearTimeout(reply.current);
                          // The board stays where the solution starts; the learner steps through it.
                          setStepped(session.game.moves.length);
                          const solved = showSolution(session);
                          setSession(solved);
                          setHintStep(0);
                          finish(solved);
                        }}
                      >
                        Solution
                      </Button>
                    </>
                  )}
                  {done && nextDue && (
                    <Button
                      size="xs"
                      leftSection={<IconPlayerTrackNext size={14} />}
                      onClick={() => open(nextDue)}
                    >
                      Next puzzle
                    </Button>
                  )}
                  {done && session.puzzle.gameExists && session.puzzle.gameId && (
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconChartLine size={14} />}
                      onClick={() => void seeGame(session.puzzle, session.you)}
                    >
                      See the game
                    </Button>
                  )}
                </Group>
                {done && !session.puzzle.gameExists && (
                  <Text size="xs" c="dimmed">
                    Its game was deleted; the puzzle keeps its position.
                  </Text>
                )}
                {done &&
                  (confirmRemove ? (
                    <Group gap="xs">
                      <Text size="xs">Remove this puzzle for good?</Text>
                      <Button size="compact-xs" color="red" onClick={() => void remove(session.puzzle)}>
                        Remove
                      </Button>
                      <Button size="compact-xs" variant="default" onClick={() => setConfirmRemove(false)}>
                        Keep it
                      </Button>
                    </Group>
                  ) : (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<IconTrash size={12} />}
                      onClick={() => setConfirmRemove(true)}
                      w="fit-content"
                    >
                      Remove this puzzle
                    </Button>
                  ))}
              </Stack>
            )}

            {puzzles && puzzles.length > 0 && (
              <Text size="sm" c="dimmed" data-testid="my-puzzles-summary">
                {due.length > 0 ? `${due.length} due today` : "Nothing due today"} ·{" "}
                {puzzles.length - learned} to learn · {learned} learned
                {due.length === 0 && soonest
                  ? `. The next one comes back ${dueText(soonest.dueOn, today)}.`
                  : ""}
              </Text>
            )}
          </Stack>

          {puzzles && puzzles.length > 0 && (
            <nav aria-label="Your puzzles" className={own.list}>
              {puzzles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={own.row}
                  data-current={session?.puzzle.id === p.id || undefined}
                  onClick={() => open(p)}
                >
                  <div className={own.rowMain}>
                    <Text size="sm" fw={500} truncate>
                      Move {positionFromFen(p.fen).fullmoves} · {puzzleTitle(p.kind, p.theme)}
                    </Text>
                    <Text size="xs" c="dimmed" truncate>
                      {p.opponent}
                      {p.gameStartedAt ? ` · ${longDate(p.gameStartedAt)}` : ""}
                    </Text>
                  </div>
                  <Text size="xs" c={isDue(p, today) ? "teal" : "dimmed"} fw={isDue(p, today) ? 600 : 400}>
                    {p.learned ? "learned" : isDue(p, today) ? "due today" : dueText(p.dueOn, today)}
                  </Text>
                </button>
              ))}
            </nav>
          )}
        </div>
      </Paper>
    </div>
  );
}

const START = { startFen: INITIAL_FEN, moves: [] };
