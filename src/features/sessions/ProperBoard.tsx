import { ActionIcon, Group, Stack, Text, Tooltip } from "@mantine/core";
import { IconChartBar, IconListNumbers, IconRestore, IconStar } from "@tabler/icons-react";
import { roleToChar } from "chessops/util";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { formatScore } from "@/engine/uciInfo";
import { lineToSan, positionEval, useAnalysisStore, useEngineHelp } from "@/features/analysis/analysis";
import { EvalBar, type EvalBarProps } from "@/features/analysis/EvalBar";
import {
  JUDGE_DEPTH,
  moveKey,
  newJudgements,
  positionKey,
  QUALITY_LABEL,
} from "@/features/analysis/moveQuality";
import { ReadOnlyMoves, TreeMoves } from "@/features/analysis/TreeMoves";
import { continuation, node, pathTo, ROOT } from "@/features/analysis/tree";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  checkedColor,
  currentFen,
  describeOutcome,
  type GameOutcome,
  legalDests,
  needsPromotion,
  newGame,
  outcomeOf,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { StepControls, useStepKeys } from "@/features/learn/LearnShell";
import { PieceIcon } from "@/features/learn/vision/PositionMemoryPlay";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { soundForMove } from "@/features/sound/sounds";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { proposeMove, useClassroom } from "./classroom";
import styles from "./ProperBoard.module.css";
import { assignedColours, useSessionStore } from "./sessionStore";

/** Ignore a search for a previous position or a different analysis page. */
function useSessionAnalysis(fen: string) {
  const analysis = useAnalysisStore();
  const current =
    analysis.fen === fen && analysis.status === "running" && analysis.board?.depth === JUDGE_DEPTH;
  return {
    lines: current ? analysis.lines : [],
    finished: current && analysis.finished,
    reached: current && analysis.reached,
    timeUp: current && analysis.timeUp !== null,
    error: analysis.status === "error" ? analysis.error : null,
  };
}

/** Only mounted for the teacher. While Free is live, shared feedback
 * follows the Proper game without showing engine lines on Free. */
function TeacherAnalysis() {
  const { tab, proper, showTopMoves, properEvals: evals } = useSessionStore();
  const { game, outcome } = proper;
  const fen = currentFen(game);
  const last = game.moves.at(-1);
  const before = game.moves.at(-2)?.fenAfter ?? game.startFen;
  // Keep only finished evaluations from this board. Another game's
  // judgements and a prior single-line search must not override Top 3.
  // Positions whose search ended with no line (an engine that gives none, or the time
  // limit before its first): each is searched once in this game, never in turns.
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(() => new Set());
  // A new game (Reset board, a new session) starts with no evaluations: its positions are tried
  // again, but not the starting position if the board shows it at the reset: that search stands
  // (the same search, not started again), and the effect below marks it unavailable again.
  useEffect(() => {
    if (Object.keys(evals).length === 0) setUnavailable((s) => (s.size > 0 ? new Set() : s));
  }, [evals]);
  // A quick move or a jump to a different line may skip the position
  // before the move. Finish it once, then search the current position.
  const needBefore = !!last && !evals[positionKey(before)] && !unavailable.has(before);
  const target = needBefore ? before : fen;
  const moves = game.moves.map((m) => m.uci);
  useEngineHelp(
    true,
    game.startFen,
    needBefore ? moves.slice(0, -1) : moves,
    target,
    showTopMoves && !needBefore ? 3 : 1,
    JUDGE_DEPTH,
  );
  const { lines, finished, reached, error } = useSessionAnalysis(target);
  const first = finished ? lines[0] : undefined;
  useEffect(() => {
    if (!finished) return;
    const entry = first && positionEval(positionFromFen(target).turn, first);
    if (!entry) {
      setUnavailable((s) => (s.has(target) ? s : new Set(s).add(target)));
      return;
    }
    const state = useSessionStore.getState();
    if (state.proper.game !== game || state.teacherTab) return;
    const key = positionKey(target);
    // Final only if the search reached its depth. A position whose search
    // the time limit cut short is kept non-final (below the judging depth)
    // and is not searched again, so that move stays unmarked: no mark rather
    // than a wrong one. It never replaces an evaluation that is final.
    if (!reached && state.properEvals[key]?.final) return;
    useSessionStore.setState({
      properEvals: { ...state.properEvals, [key]: reached ? { ...entry, final: true } : entry },
    });
  }, [game, target, finished, reached, first]);
  useEffect(() => {
    if (needBefore) return;
    const state = useSessionStore.getState();
    if (state.proper.game !== game || state.teacherTab) return;
    const score = outcome ? null : evals[positionKey(fen)]?.score;
    if (!score && !outcome) return;
    const old = state.proper;
    const quality =
      old.quality ?? (last ? (newJudgements(game, evals, {})[moveKey(before, last.uci)] ?? null) : null);
    if (old.quality === quality && old.score?.kind === score?.kind && old.score?.value === score?.value)
      return;
    useSessionStore.setState({ proper: { ...old, score: score ?? null, quality } });
  }, [game, fen, outcome, before, last, needBefore, evals]);
  if (tab !== "proper" || outcome) return null;
  if (error)
    return (
      <Text size="xs" c="red" p="sm" role="alert">
        {error}
      </Text>
    );
  return null;
}

function TopMoves({ fen }: { fen: string }) {
  const { lines, timeUp } = useSessionAnalysis(fen);
  const turn = positionFromFen(fen).turn;
  const used = new Set<string>();
  return (
    <section className={styles.candidates} data-testid="session-top-moves" aria-label="Top 3 moves">
      {lines.length === 0 && (
        <Text size="xs" c="dimmed">
          {timeUp ? "Time's up: no move found." : "Thinking…"}
        </Text>
      )}
      {lines.slice(0, 3).map((line) => {
        const san = lineToSan(fen, line.pv, 1)[0];
        if (!san || used.has(san)) return null;
        used.add(san);
        return (
          <div key={san} className={styles.candidate} data-testid="session-candidate">
            <Text size="sm" lh={1.2} fw={600}>
              {san}
            </Text>
            <Text size="xs" lh={1.2} c="dimmed">
              {formatScore(line.score, turn)}
            </Text>
          </div>
        );
      })}
    </section>
  );
}

function StudentAccess() {
  const me = useClassroom((s) => s.me);
  const control = useSessionStore((s) => s.studentProper?.control);
  const colours = assignedColours(me, control);
  return (
    <Group h="100%" justify="center" data-testid="session-access">
      {colours ? (
        <Group
          gap={5}
          wrap="nowrap"
          className={styles.access}
          bg="var(--mantine-color-teal-light)"
          px="sm"
          py={5}
          bdrs="sm"
        >
          {control?.white === me && <PieceIcon code="P" />}
          {control?.black === me && <PieceIcon code="p" />}
          <Text size="sm" fw={600}>
            You play {colours}
          </Text>
        </Group>
      ) : (
        <Text size="sm" c="dimmed">
          View only
        </Text>
      )}
    </Group>
  );
}

function ProperTools() {
  const { resetProper, shareEval, shareMarks, showTopMoves } = useSessionStore();
  const tool = (name: string, icon: ReactNode, onClick: () => void, pressed?: boolean) => (
    <Tooltip label={name} openDelay={300} position="bottom">
      <ActionIcon
        size="lg"
        aria-label={name}
        aria-pressed={pressed}
        variant={pressed ? "filled" : pressed === undefined ? "default" : "light"}
        color={pressed ? "teal" : "gray"}
        onClick={onClick}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );
  return (
    <>
      {tool("Reset board", <IconRestore size={18} />, resetProper)}
      {tool(
        "Top 3 moves",
        <IconListNumbers size={18} />,
        () => useSessionStore.setState({ showTopMoves: !showTopMoves }),
        showTopMoves,
      )}
      {tool(
        "Share evaluation bar",
        <IconChartBar size={18} />,
        () => useSessionStore.setState({ shareEval: !shareEval }),
        shareEval,
      )}
      {tool(
        "Share move feedback",
        <IconStar size={18} />,
        () => useSessionStore.setState({ shareMarks: !shareMarks }),
        shareMarks,
      )}
    </>
  );
}

function useProperPosition() {
  const { proper, studentProper } = useSessionStore();
  const fen = studentProper?.fen ?? currentFen(proper.game);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const outcome: GameOutcome | null = studentProper
    ? studentProper.fivefold
      ? { kind: "fivefoldRepetition" }
      : outcomeOf(newGame(fen), "fide")
    : proper.outcome;
  return { fen, pos, outcome };
}

export function ProperInfo({ teacher, background = false }: { teacher: boolean; background?: boolean }) {
  const { proper, selectProper, tab, shareEval, shareMarks, studentMoves } = useSessionStore();
  const { tree, current } = proper;
  const { pos, outcome } = useProperPosition();
  if (background || tab === "free") return teacher && (shareEval || shareMarks) ? <TeacherAnalysis /> : null;
  const status = outcome
    ? describeOutcome(outcome)
    : `${pos.turn === "white" ? "White" : "Black"} to move${pos.isCheck() ? " · Check" : ""}`;
  const hasMoves = teacher ? node(tree, ROOT).children.length > 0 : studentMoves.length > 0;
  return (
    <>
      <Group className={classes.header} justify="space-between" wrap="nowrap">
        <Text size="sm" fw={600} role="status" data-testid="session-status">
          {status}
        </Text>
      </Group>
      {teacher && <TeacherAnalysis />}
      {hasMoves && (
        <Stack gap={0} mah={140} style={{ borderBottom: "1px solid var(--mantine-color-default-border)" }}>
          {teacher ? (
            <TreeMoves tree={tree} current={current} onSelect={selectProper} />
          ) : (
            <ReadOnlyMoves moves={studentMoves} />
          )}
        </Stack>
      )}
    </>
  );
}

/** Late joins and jumps through a variation arrive as snapshots. Sound only
 * a move which actually takes the previous position to the new one. */
function useStudentSound(fen: string, last: string) {
  const previous = useRef(fen);
  useEffect(() => {
    const before = previous.current;
    previous.current = fen;
    const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
    if (!soundEnabled || before === fen || !last) return;
    const move = playUci(newGame(before), last, "fide")?.moves[0];
    if (move?.fenAfter === fen) void playSound(soundForMove(move.san), soundVolume);
  }, [fen, last]);
}

/** A new position arrives before its evaluation. Hold the last finished
 * score with its original turn, so changing side never reverses its sign.
 * This stays on screen only. Hiding the bar drops the remembered value. */
function ProperEvalBar({ atStart, ...props }: EvalBarProps & { atStart: boolean }) {
  const { score, turn, outcome } = props;
  const [last, setLast] = useState<Pick<EvalBarProps, "score" | "turn"> | null>(null);
  useEffect(() => {
    if (outcome || (atStart && !score)) setLast(null);
    else if (score) setLast({ score, turn });
  }, [score, turn, atStart, outcome]);
  const waiting = !score && !atStart && !outcome && last !== null;
  return <EvalBar {...props} {...(waiting ? last : null)} previous={waiting} />;
}

export function ProperBoard({ teacher }: { teacher: boolean }) {
  const me = useClassroom((s) => s.me);
  const {
    proper,
    control,
    studentProper,
    pendingMove,
    showTopMoves,
    orientation,
    shapes,
    setShapes,
    flip,
    playProper,
    selectProper,
  } = useSessionStore();
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const engineFailed = useAnalysisStore((s) => s.status === "error");
  const { tree, current, game } = proper;
  const { fen, pos, outcome } = useProperPosition();
  const last = pendingMove?.uci ?? studentProper?.last ?? game.moves.at(-1)?.uci ?? "";
  const lastMove = useMemo<[SquareName, SquareName] | undefined>(
    () => (last ? [last.slice(0, 2) as SquareName, last.slice(2, 4) as SquareName] : undefined),
    [last],
  );
  const revision = teacher ? control.revision : studentProper?.control?.revision;
  const canPlay = !outcome && (teacher || (!!me && studentProper?.control?.[pos.turn] === me));
  const interactive = canPlay && !pendingMove;
  const quality = teacher ? proper.quality : pendingMove ? null : studentProper?.quality;
  const badges = useMemo(() => {
    if (!quality || !lastMove) return [];
    const label = QUALITY_LABEL[quality];
    return [{ square: lastMove[1], text: label.symbol, color: label.color, name: quality }];
  }, [quality, lastMove]);
  const dests = useMemo(
    () => (interactive ? legalDests(pos) : new Map<SquareName, SquareName[]>()),
    [interactive, pos],
  );
  // Teacher input survives a seat change. Student input belongs to the
  // assigned turn, even when the same pieces reappear after a history jump.
  const turn = teacher ? game : revision;
  const [pending, setPromotion] = useState<{ uci: string; turn: typeof turn } | null>(null);
  const promotion = pending?.turn === turn ? pending?.uci : undefined;
  const [sync, setSync] = useState(0);
  const restore = () => setSync((n) => n + 1);
  const play = (uci: string) => {
    if (teacher && playProper(uci)) return;
    // Chessground has already moved the piece and cleared its legal
    // destinations. Restoring the old FEN here replays the move on receipt.
    if (!teacher && interactive && studentProper && proposeMove(uci, studentProper)) return;
    restore();
  };
  const onMove = (from: SquareName, to: SquareName) => {
    if (needsPromotion(pos, from, to)) setPromotion({ uci: from + to, turn });
    else play(from + to);
  };

  useMoveSounds(game);
  useStudentSound(fen, studentProper?.last ?? "");
  const line = useMemo(
    () => [ROOT, ...pathTo(tree, current), ...continuation(tree, current)],
    [tree, current],
  );
  const steps = {
    ply: game.moves.length,
    total: line.length - 1,
    onPly: (ply: number) => {
      const id = line[ply];
      if (id !== undefined) selectProper(id);
    },
  };
  useStepKeys(teacher && !promotion, steps.ply, steps.total, steps.onPly);
  return (
    <div
      style={{ height: "100%" }}
      data-testid={teacher ? "session-proper" : "session-follow"}
      data-fen={fen.split(" ")[0]}
      data-can-move={interactive}
      data-revision={revision}
      // Chessground prevents the default mouse focus change. After a
      // board press the arrow keys should step moves, not switch modes.
      tabIndex={teacher ? -1 : undefined}
      onPointerDownCapture={teacher ? (e) => e.currentTarget.focus({ preventScroll: true }) : undefined}
    >
      <Board
        fen={pendingMove?.fenAfter ?? fen}
        orientation={orientation}
        turnColor={pos.turn}
        dests={dests}
        lastMove={lastMove}
        check={pendingMove ? false : checkedColor(pos)}
        coordinates={coordinates}
        interactive={interactive}
        viewOnly={!teacher && !canPlay}
        allowDrawing={teacher}
        onMove={onMove}
        syncToken={sync}
        clearSelectionOn={turn}
        badges={badges}
        aside={
          (teacher || studentProper?.bar) && (
            <ProperEvalBar
              atStart={teacher ? current === ROOT : !studentProper?.line}
              score={teacher ? proper.score : (studentProper?.score ?? null)}
              turn={pos.turn}
              orientation={orientation}
              outcome={outcome}
            />
          )
        }
        annotations={shapes}
        onAnnotations={teacher ? setShapes : undefined}
        below={
          teacher ? showTopMoves && !outcome && !engineFailed && <TopMoves fen={fen} /> : <StudentAccess />
        }
        footer={
          teacher && (
            <div className={styles.toolbar}>
              <StepControls {...steps} onFlip={flip} tooltipPosition="bottom">
                <ProperTools />
              </StepControls>
            </div>
          )
        }
      />
      {interactive && (
        <PromotionDialog
          opened={!!promotion}
          color={pos.turn}
          onChoose={(role) => {
            if (promotion) play(promotion + roleToChar(role));
            setPromotion(null);
          }}
          onCancel={() => {
            setPromotion(null);
            restore();
          }}
        />
      )}
    </div>
  );
}
