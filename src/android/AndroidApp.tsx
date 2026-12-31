import { ActionIcon, Alert, Button, Group, Loader, Modal, Stack, Text } from "@mantine/core";
import {
  IconArrowBackUp,
  IconBulb,
  IconChalkboard,
  IconChartLine,
  IconChess,
  IconCpu,
  IconDots,
  IconEye,
  IconEyeOff,
  IconHistory,
  IconHome,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconSchool,
  IconSettings,
  IconUsers,
  IconWorld,
} from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { RetrySave } from "@/app/AppProviders";
import { useAppStore } from "@/app/appStore";
import logoUrl from "@/assets/logo.svg";
import { useQuestion } from "@/features/analysis/AnalysisPage";
import { hintReady, useAnalysisStore, useEngineHelp } from "@/features/analysis/analysis";
import { EngineLines } from "@/features/analysis/EngineLines";
import { EngineSettingsFields, useMoveFeedback } from "@/features/analysis/EngineSettings";
import { EvalBar, evalBarState } from "@/features/analysis/EvalBar";
import { badgeMoveIndex, judgeGame, positionKey, QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { AnalysisTab, loadInAnalysis, ownMovesInAnalysis } from "@/features/analysis/openInAnalysis";
import { mainLineGame, newTree, playLine, ROOT } from "@/features/analysis/tree";
import { BlindfoldMoves } from "@/features/blindfold/BlindfoldMoves";
import { useBlindfoldStore } from "@/features/blindfold/blindfold";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import { coachForMove, coachMoveIndex } from "@/features/coach/moveCoach";
import { freeMark, safetyView } from "@/features/coach/safetyView";
import { ErrorBoundary } from "@/features/errors/ErrorBoundary";
import { shownPosition } from "@/features/game/boardView";
import { ClockBar } from "@/features/game/ClockBar";
import { useClosedResult } from "@/features/game/closedResult";
import { GameOverCard, gameOverText } from "@/features/game/GameOverCard";
import {
  checkedColor,
  describeOutcome,
  type Game,
  gameOutcome,
  legalDests,
  outcomeOf,
  positionFromFen,
} from "@/features/game/game";
import { isHumanTurn, useGameStore } from "@/features/game/gameStore";
import { hintArrows, hintButtonLabel, hintSquares } from "@/features/game/hint";
import { PhoneBoard } from "@/features/game/PhoneBoard";
import { openSavedGame, stopOpening } from "@/features/games/deleteGame";
import { fromRecord, startAutosave, useAutosaveStore } from "@/features/games/savedGames";
import { useCallStore } from "@/features/online/callStore";
import { PhoneBoards, WaitingBoard } from "@/features/online/OnlineBoards";
import { OnlineDialog } from "@/features/online/OnlineDialog";
import { OnlineGameView, talkState } from "@/features/online/OnlineGame";
import { startOnlineService } from "@/features/online/onlineService";
import {
  boardsShown,
  onlineGameInProgress,
  shownState,
  useOnlineStore,
  yourMoveCount,
} from "@/features/online/onlineStore";
import { ComputerGameDialog } from "@/features/play/ComputerGameDialog";
import { FriendGameDialog } from "@/features/play/FriendGameDialog";
import { maiaName } from "@/features/play/maia";
import { PuzzlesPage } from "@/features/puzzles/PuzzlesPage";
import { useClassroom } from "@/features/sessions/classroom";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useGameEndSound } from "@/features/sound/useGameEndSound";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { commands } from "@/lib/bindings";
import { loadFamily, useFamily } from "@/lib/family";
import classes from "./AndroidApp.module.css";
import { AgeQuestion, useOnlineEntry } from "./FamilyControls";
import { MoveSpeech } from "./MoveSpeech";
import { OnlineAlerts } from "./OnlineAlerts";
import { PhoneAnalysis, usePhoneAnalysis } from "./PhoneAnalysis";
import { PhoneLearn } from "./PhoneLearn";
import { EvaluationSwitches, FeedbackReminder, PhoneSettings, reminderOnLaunch } from "./PhoneSettings";
import { PhoneUpdate, updatePhone } from "./PhoneUpdate";
import { requestUpdate } from "./phoneServices";
import { SavedGames } from "./SavedGames";
import { usePhoneOpponent } from "./usePhoneOpponent";

const onlineEnabled = !import.meta.env.TEST || import.meta.env.VITE_ANDROID_LOCAL === "1";
const pages = [
  ["Play", IconChess],
  ["Analysis", IconChartLine],
  ["Puzzles", IconPuzzle],
  ["Learn", IconSchool],
  ["Games", IconHistory],
  ["Settings", IconSettings],
] as const;
type Page = (typeof pages)[number][0];

function OnlineChoice({ enter }: { enter: (go: () => void) => void }) {
  // A result may still be waiting for relay confirmation. Keep that game
  // attached, but only count boards on which play is still possible.
  const callId = useCallStore((s) =>
    Object.keys(s.calls).find((id) => talkState(s.calls[id]?.view) !== "idle"),
  );
  const playing = useOnlineStore(
    (s) =>
      s.order.filter((id) => {
        const session = s.boards[id]?.session;
        return session && !session.ended && !shownState(session).end;
      }).length,
  );
  const error = useOnlineStore((s) => s.error);
  const [restore, setRestore] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="online-open"
        aria-label={playing ? `Online, ${playing} active ${playing === 1 ? "game" : "games"}` : undefined}
        onClick={() =>
          enter(() => {
            const store = useOnlineStore.getState();
            if (callId && store.order.includes(callId)) {
              store.show(callId);
              void store.returnToGame();
            } else if (onlineGameInProgress(store)) void store.returnToGame();
            else if (store.kept.some((k) => !k.running)) setRestore(true);
            else {
              // A hidden board may have ended while the player was elsewhere.
              for (const id of store.order) void store.leave(id);
              store.openDialog();
            }
          })
        }
      >
        <IconWorld />
        {callId && !playing ? "Call" : "Online"}
        {playing > 0 && (
          <span className={classes.count} data-testid="online-count" aria-hidden>
            {playing}
          </span>
        )}
      </button>
      <Modal centered title="Saved online game" opened={restore} onClose={() => setRestore(false)}>
        <Text size="sm">Try to reconnect or leave the saved room.</Text>
        <Group mt="md">
          <Button
            variant="default"
            onClick={() => {
              setRestore(false);
              void useOnlineStore.getState().leaveSaved();
            }}
          >
            Leave room
          </Button>
          <Button
            onClick={() => {
              setRestore(false);
              void useOnlineStore.getState().returnToGame();
            }}
          >
            Reconnect
          </Button>
        </Group>
      </Modal>
      {error && <Alert color="red">{error}</Alert>}
    </>
  );
}

function Play({ analyse }: { analyse: () => void }) {
  const board = useOnlineStore((s) => (onlineEnabled && boardsShown(s) && s.main ? s.boards[s.main] : null));
  const [joining, setJoining] = useState(false);
  const phase = useClassroom((s) => s.phase);
  // An invitation can return to a hidden game from the idle join form.
  useEffect(() => {
    if (board) setJoining(false);
  }, [board]);
  if (onlineEnabled && ((joining && !board) || phase !== "idle"))
    return (
      <div className={classes.online}>
        <SessionsPage studentOnly onBack={() => setJoining(false)} onUpdate={updatePhone} />
      </div>
    );
  if (!board) return <LocalBoard join={() => setJoining(true)} analyse={analyse} />;
  return (
    <div className={classes.online}>
      {board.session ? (
        <OnlineGameView
          phoneHeader={(center) => <PhoneBoards>{center}</PhoneBoards>}
          key={board.id}
          id={board.id}
          tile={false}
          openInAnalysis={(...args) => {
            loadInAnalysis(...args);
            analyse();
          }}
        />
      ) : (
        <WaitingBoard board={board} header={<PhoneBoards />} />
      )}
    </div>
  );
}
function ResumeMatch({ opponent, onResume }: { opponent: "computer" | "friend"; onResume: () => void }) {
  const [match, setMatch] = useState<{ id: string; moves: number; updatedAt: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void commands
      .gamesLatestUnfinished(opponent)
      .then((record) => {
        if (!active || !record) return;
        const game = fromRecord(record);
        if (game.mode === (opponent === "computer" ? "vs_engine" : "vs_friend") && !outcomeOf(game.game))
          setMatch({ id: record.id, moves: game.game.moves.length, updatedAt: record.updatedAt });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [opponent]);
  // Cancelled, or another choice opened, while Continue reads the game: the board stays as it is.
  useEffect(() => stopOpening, []);
  if (failed)
    return (
      <Text size="sm" c="red">
        Could not load the last game. Check Games.
      </Text>
    );
  if (!match) return null;
  const count = Math.ceil(match.moves / 2);
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs">
      <div>
        <Text size="sm" fw={600}>
          Unfinished game
        </Text>
        <Text size="xs" c="dimmed">
          {new Date(match.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} ·{" "}
          {count} {count === 1 ? "move" : "moves"}
        </Text>
      </div>
      <Button
        variant="light"
        // Read again: its last change can have been saved, or have failed to, since it was found.
        onClick={() =>
          openSavedGame(match.id).then(
            (opened) => opened && onResume(),
            () => setFailed(true),
          )
        }
      >
        Continue
      </Button>
    </Group>
  );
}

function LocalBoard({ analyse, join }: { analyse: () => void; join: () => void }) {
  const { enter, prompt } = useOnlineEntry();
  const store = useGameStore();
  const { game, pendingPromotion } = store;
  const [ply, setPly] = useState<number | null>(null);
  const [setup, setSetup] = useState<"computer" | "friend" | null>(null);
  const [confirmHome, setConfirmHome] = useState(false);
  const [options, setOptions] = useState(false);
  const [resigning, setResigning] = useState<"white" | "black" | null>(null);
  const [viewSettings, setViewSettings] = useState(false);
  const [preview, setPreview] = useState<{ source: Game; game: Game; step: number; rank: number } | null>(
    null,
  );
  const [resultClosed, closeResult] = useClosedResult(game);
  const question = useQuestion();
  const computer = store.mode === "vs_engine";
  const friend = store.mode === "vs_friend";
  const practice = !computer && !friend;
  const saving = useAutosaveStore((s) => s.saving);
  const blindfold = useBlindfoldStore();
  const hidden = computer && blindfold.on;
  const saveError = useAutosaveStore((s) => s.error);
  const {
    boardCoordinates: coordinates,
    computerVoice,
    showSafetyView,
    showEvalBar,
    showEngineLines,
    engineLineCount,
  } = useSettingsStore((s) => s.settings);
  const showMoveFeedback = useMoveFeedback();
  const visibleComputer = computer && !hidden;
  const linesOn = computer && showEngineLines;
  const base = shownPosition(game, { ply, line: null });
  // A tap on a suggestion explores a copy. The real game and the position
  // being analysed stay put, even at the last move of a preview.
  const branch = linesOn && preview?.source === game ? preview : null;
  useEffect(() => {
    if (!linesOn || preview?.source !== game) setPreview(null);
  }, [linesOn, game, preview?.source]);
  const shown = branch
    ? { ...shownPosition(branch.game, { ply: branch.step, line: null }), live: false }
    : base;
  const pos = positionFromFen(shown.fen);
  const outcome = outcomeOf(game);
  const total = game.moves.length;
  const select = (n: number) => {
    if (branch && n > base.ply) setPreview({ ...branch, step: n });
    else {
      setPreview(null);
      setPly(n === total ? null : n);
    }
  };
  useMoveSounds(game);
  useGameEndSound(game, outcome, store.gameSerial);
  usePhoneOpponent(computer && !outcome);
  const analysis = useAnalysisStore();
  const analysePosition =
    computer && (showEvalBar || linesOn || (!hidden && (showMoveFeedback || analysis.hintStep > 0)));
  const failed = usePhoneAnalysis(analysePosition);
  // A hint is for the position it was asked in. The analysis takes it back on a move, but it is not
  // there to see another saved game being opened, nor when Stockfish could not start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `game` is what the hint belongs to
  useEffect(() => () => useAnalysisStore.setState({ hintStep: 0 }), [game]);
  // Follow the displayed position, including when stepping through the game.
  const line = useMemo(() => game.moves.slice(0, base.ply).map((move) => move.uci), [game.moves, base.ply]);
  useEngineHelp(analysePosition, game.startFen, line, base.fen, linesOn ? engineLineCount : 1);
  // Move grading keeps its first completed score. The meter follows the
  // current search, including a change of depth or number of engine lines.
  const bestLine = analysis.fen === base.fen ? analysis.lines.find((l) => l.multipv === 1) : undefined;
  const evaluation = bestLine ?? analysis.evals[positionKey(base.fen)];
  const evalPosition = branch ? positionFromFen(base.fen) : pos;
  const meter =
    computer && showEvalBar && !failed
      ? {
          score: evaluation?.score ?? null,
          turn: evalPosition.turn,
          outcome: gameOutcome(evalPosition),
        }
      : null;
  const judgements = analysis.judgements;
  const qualities = useMemo(
    () => (visibleComputer && showMoveFeedback ? judgeGame(game, judgements, store.playerColor) : undefined),
    [visibleComputer, showMoveFeedback, game, judgements, store.playerColor],
  );
  const coach = useMemo(() => {
    if (!qualities || branch) return null;
    const i = coachMoveIndex(qualities, shown.ply, shown.live);
    const move = game.moves[i];
    return move
      ? coachForMove(
          analysis.evals,
          game.moves[i - 1]?.fenAfter ?? game.startFen,
          move.uci,
          move.fenAfter,
          qualities[i],
        )?.text
      : null;
  }, [qualities, branch, shown.ply, shown.live, game, analysis.evals]);
  const badges = useMemo(() => {
    if (!qualities) return [];
    const index = badgeMoveIndex(qualities, shown.ply, shown.live);
    const move = game.moves[index];
    const quality = qualities[index];
    if (!move || !quality) return [];
    const label = QUALITY_LABEL[quality];
    return [{ square: move.to, name: quality, text: label.symbol, color: label.color }];
  }, [qualities, game, shown.ply, shown.live]);
  const canMove = shown.live && !pendingPromotion && isHumanTurn(store);
  function openAnalysis() {
    const played = branch?.game ?? game;
    // Nothing to analyse on an empty board: Analysis opens as you left it.
    if (!played.moves.length) return analyse();
    const act = () => {
      loadInAnalysis(played, shown.ply, store.orientation);
      analyse();
    };
    if (!ownMovesInAnalysis()) return act();
    const text = "This removes all the moves on the Analysis board.";
    question.ask({ title: "Replace your analysis?", text, yes: "Replace", act });
  }
  const canHint = visibleComputer && canMove && !store.thinking && !outcome;
  const step = canHint ? analysis.hintStep : 0;
  const best = analysis.fen === shown.fen ? analysis.lines[0] : undefined;
  const hintMove = hintReady(best, analysis.finished) ? best.pv[0] : undefined;
  // No hint to give: Stockfish is not running (a game against Maia goes on without it), or the time
  // limit ended this position's search before its first line.
  const noHint =
    step === 0 || hintMove
      ? null
      : analysis.status === "error" || failed
        ? "No hint: Stockfish is not running."
        : analysis.fen === shown.fen && analysis.timeUp !== null
          ? "Time's up: no move found."
          : null;
  const safety = useMemo(
    () => (visibleComputer && showSafetyView ? safetyView(shown.fen, store.playerColor) : null),
    [visibleComputer, showSafetyView, shown.fen, store.playerColor],
  );
  // History and engine suggestions are views, never targets for game actions.
  // No take back once a game is over: Analyse opens its moves.
  const liveGame = !practice && shown.live && !outcome && total > 0;
  const canUndo = computer && liveGame && !(total === 1 && store.playerColor === "black");
  useEffect(() => {
    if (!liveGame) {
      setResigning(null);
      if (!computer) setOptions(false);
    }
  }, [liveGame, computer]);
  function home() {
    setConfirmHome(false);
    blindfold.setOn(false);
    setPly(null);
    setPreview(null);
    setOptions(false);
    setResigning(null);
    store.newBoard();
  }
  const reset = practice && !store.savedId;
  const homeLabel = reset ? "Reset board" : "Home";
  // Leaving from history still pauses the real game at its latest move.
  const unfinished = !practice && !outcome;
  useEffect(() => {
    if (!unfinished && !saveError) setConfirmHome(false);
  }, [unfinished, saveError]);
  const requestHome = () => (saveError || unfinished ? setConfirmHome(true) : home());
  const resume = practice && setup && (
    <ResumeMatch
      key={setup}
      opponent={setup}
      onResume={() => {
        setPly(null);
        setSetup(null);
      }}
    />
  );
  const homeButton = (
    <button
      type="button"
      aria-label={homeLabel}
      title={homeLabel}
      disabled={saving && !unfinished}
      onClick={requestHome}
    >
      {reset ? <IconRefresh /> : <IconHome />}
    </button>
  );
  const clock = (color: "white" | "black") =>
    store.clock && (
      <ClockBar
        color={color}
        clock={store.clock}
        toMove={!outcome && positionFromFen(game.moves.at(-1)?.fenAfter ?? game.startFen).turn === color}
        onFlag={store.checkFlag}
      />
    );
  return (
    <>
      {hidden && computerVoice && shown.live && !branch && <MoveSpeech key={store.gameSerial} game={game} />}
      <PhoneBoard
        lineCount={linesOn ? engineLineCount : undefined}
        blind={hidden}
        game={branch?.game ?? game}
        ply={shown.ply}
        onSelect={select}
        onFlip={store.flip}
        header={
          <>
            {!store.clock && !linesOn && !saveError && !store.engineError && !failed && (
              <div className={classes.playLogo} data-testid="play-brand">
                <img src={logoUrl} width="28" height="28" alt="" />
                <span>8th Rank</span>
              </div>
            )}
            <fieldset className={classes.choices} aria-label="Play against">
              <button type="button" aria-pressed={computer} onClick={() => setSetup("computer")}>
                <IconCpu />
                Computer
              </button>
              <button type="button" aria-pressed={friend} onClick={() => setSetup("friend")}>
                <IconUsers />
                Friend
              </button>
              {onlineEnabled && (
                <>
                  {prompt}
                  <OnlineChoice enter={enter} />
                  <button type="button" onClick={() => enter(join)}>
                    <IconChalkboard />
                    Sessions
                  </button>
                </>
              )}
            </fieldset>
          </>
        }
        below={store.clock && <div className={classes.clock}>{clock(store.orientation)}</div>}
        above={
          store.clock ? (
            <div className={classes.clock}>{clock(store.orientation === "white" ? "black" : "white")}</div>
          ) : (
            (saveError || store.engineError || failed || linesOn) && (
              <>
                {linesOn && !failed && (
                  <EngineLines
                    fen={base.fen}
                    selected={branch?.rank ?? null}
                    onSelect={({ pv, multipv }) => {
                      const tree = playLine(newTree(base.fen), ROOT, pv);
                      if (!tree.ids.length) return;
                      const moves = [...game.moves.slice(0, base.ply), ...mainLineGame(tree.tree).moves];
                      setPreview({
                        source: game,
                        game: { startFen: game.startFen, moves },
                        step: base.ply + 1,
                        rank: multipv,
                      });
                    }}
                  />
                )}
                {saveError && <Alert color="red">{saveError}</Alert>}
                {store.engineError && (
                  <Alert color="red" title="The computer could not move">
                    {store.engineError}
                  </Alert>
                )}
                {failed && <Alert color="red">Stockfish analysis could not start.</Alert>}
              </>
            )
          )
        }
        status={
          <>
            {store.clock && saveError ? (
              <Text size="sm" role="alert" c="red">
                {saveError}
              </Text>
            ) : branch ? (
              <Button size="compact-sm" variant="light" onClick={() => setPreview(null)}>
                Close line {branch.rank}
              </Button>
            ) : (
              <strong>
                {!shown.live
                  ? null
                  : outcome
                    ? describeOutcome(outcome)
                    : store.thinking
                      ? "Thinking…"
                      : (noHint ?? (pos.turn === "white" ? "White to move" : "Black to move"))}
              </strong>
            )}
            {computer && !(outcome && shown.live) ? (
              <Group gap={6} wrap="nowrap">
                {canHint && step < 2 && !noHint && (
                  <Button
                    className={classes.hint}
                    data-where={step === 1 || undefined}
                    size="compact-xs"
                    variant="light"
                    disabled={step === 1 && !hintMove}
                    onClick={analysis.requestHint}
                  >
                    {hintButtonLabel(step)}
                  </Button>
                )}
                {meter && (
                  <span className={classes.score} data-testid="play-score">
                    {evalBarState(meter).label}
                  </span>
                )}
                <span className={classes.mode} data-maia={store.maia !== null || undefined}>
                  {store.maia === null ? (
                    <>
                      <span className={classes.engineLabel}>Stockfish 19 · </span>L{store.level}
                    </>
                  ) : (
                    <>
                      <span className={classes.maiaLabel}>Maia </span>
                      {store.maia}
                    </>
                  )}
                </span>
                <ActionIcon
                  className={classes.gameSettings}
                  variant="subtle"
                  aria-label="Computer settings"
                  onClick={() => setViewSettings(true)}
                >
                  <IconSettings size={19} />
                </ActionIcon>
              </Group>
            ) : null}
          </>
        }
        actions={
          computer ? (
            <>
              <button
                type="button"
                aria-label="Blindfold"
                title="Blindfold"
                aria-pressed={blindfold.on}
                onClick={() => blindfold.setOn(!blindfold.on)}
              >
                {blindfold.on ? <IconEye /> : <IconEyeOff />}
              </button>
              <button
                type="button"
                aria-label="Take back"
                title="Take back"
                disabled={!canUndo}
                onClick={() => {
                  setPly(null);
                  store.takeBack();
                }}
              >
                <IconArrowBackUp />
              </button>
              <button
                type="button"
                aria-label="Analyse position"
                title="Analyse position"
                disabled={hidden}
                onClick={openAnalysis}
              >
                <IconChartLine />
              </button>
              {coach && (
                <button
                  type="button"
                  aria-label="Coach explanation"
                  title="Coach explanation"
                  onClick={() => setOptions(true)}
                >
                  <IconBulb />
                </button>
              )}
              {!outcome && homeButton}
            </>
          ) : (
            <>
              <button
                type="button"
                aria-label="Analyse this position"
                title="Analyse this position"
                onClick={openAnalysis}
              >
                <IconChartLine />
              </button>
              {friend && liveGame && (
                <button
                  type="button"
                  onClick={() => setOptions(true)}
                  aria-label="Game options"
                  title="Game options"
                >
                  <IconDots />
                </button>
              )}
              {friend && (
                <button
                  type="button"
                  aria-label="New game"
                  title="New game"
                  onClick={() => setSetup("friend")}
                >
                  <IconPlus />
                </button>
              )}
              {homeButton}
            </>
          )
        }
        footer={
          computer && (
            <Group gap="xs" grow wrap="nowrap">
              <Button onClick={() => setSetup("computer")}>New game</Button>
              {outcome ? (
                <Button variant="light" disabled={saving} onClick={requestHome}>
                  Home
                </Button>
              ) : (
                <Button
                  color="red"
                  variant="light"
                  disabled={!liveGame}
                  onClick={() => setResigning(store.playerColor)}
                >
                  Resign
                </Button>
              )}
            </Group>
          )
        }
      >
        <Board
          fen={shown.fen}
          aside={meter ? <EvalBar {...meter} orientation={store.orientation} /> : undefined}
          badges={branch ? [] : badges}
          marked={hintSquares(hintMove, step)}
          arrows={[
            ...hintArrows(hintMove, step),
            ...(safety?.threats.map((t) => ({ from: t.from, to: t.to, brush: "red" as const })) ?? []),
          ]}
          squareSvgs={safety?.free.map(freeMark)}
          turnColor={pos.turn}
          orientation={store.orientation}
          dests={canMove ? legalDests(pos) : new Map()}
          check={hidden ? false : checkedColor(pos)}
          lastMove={hidden ? undefined : shown.lastMove}
          clearSelectionOn={hidden ? 1 : 0}
          showDests={!hidden}
          coordinates={hidden || coordinates}
          interactive={canMove}
          allowDrawing={false}
          syncToken={store.boardSync}
          onMove={store.tryMove}
          overlay={
            <>
              {hidden && (
                <BlindfoldMoves
                  key={store.gameSerial}
                  game={game}
                  live={shown.live && !branch}
                  finished={!!outcome}
                />
              )}
              {outcome && shown.live && !resultClosed ? (
                <GameOverCard
                  text={gameOverText(
                    outcome,
                    computer,
                    store.playerColor,
                    store.maia === null ? "Stockfish" : maiaName(store.maia),
                  )}
                  onClose={() => closeResult(true)}
                  onAnalyse={openAnalysis}
                  playAgainLabel="Rematch"
                  onNewGame={practice ? home : undefined}
                  onPlayAgain={practice ? undefined : () => store.playAgain()}
                />
              ) : undefined}
            </>
          }
        />
      </PhoneBoard>
      {question.dialog}
      <Modal
        opened={confirmHome}
        onClose={() => setConfirmHome(false)}
        centered
        title={saveError ? "Game not saved" : "Return to Home?"}
      >
        {saveError ? (
          <Stack>
            <Text size="sm">Going Home will lose your unsaved changes.</Text>
            <RetrySave />
            <Button onClick={() => setConfirmHome(false)}>Stay</Button>
            <Button
              variant="light"
              color="red"
              disabled={saving}
              onClick={() => {
                useAutosaveStore.getState().discardCurrent();
                home();
              }}
            >
              Leave without saving
            </Button>
          </Stack>
        ) : (
          <Stack>
            <Text size="sm">
              {saving
                ? "Saving your game…"
                : total === 0
                  ? "No moves yet. This game won’t be saved."
                  : `Your game is saved. Continue later from ${computer ? "Computer" : "Friend"} or Games.`}
            </Text>
            <Group grow wrap="nowrap">
              <Button variant="default" onClick={() => setConfirmHome(false)}>
                Cancel
              </Button>
              <Button disabled={saving} onClick={home}>
                Go Home
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <Modal opened={viewSettings} onClose={() => setViewSettings(false)} title="Computer settings" centered>
        <Stack>
          <EvaluationSwitches />
          {showEngineLines && <EngineSettingsFields phone />}
          <Button onClick={() => setViewSettings(false)}>Done</Button>
        </Stack>
      </Modal>
      <ComputerGameDialog
        opened={setup === "computer"}
        resume={setup === "computer" ? resume : null}
        onClose={() => setSetup(null)}
        onStart={(settings) => {
          store.startGame(settings);
          setPly(null);
          setSetup(null);
        }}
      />
      <PromotionDialog
        opened={!!pendingPromotion}
        color={pos.turn}
        onChoose={store.promote}
        onCancel={store.cancelPromotion}
      />
      <FriendGameDialog
        opened={setup === "friend"}
        resume={setup === "friend" ? resume : null}
        onClose={() => setSetup(null)}
        onStart={(config) => {
          blindfold.setOn(false);
          store.startFriendGame(config);
          setPly(null);
          setSetup(null);
        }}
      />
      <Modal
        opened={options}
        onClose={() => setOptions(false)}
        title={computer ? "Coach" : "Game options"}
        centered
      >
        <Stack gap="sm">
          {computer ? (
            <Text size="sm">{coach}</Text>
          ) : (
            friend &&
            liveGame && (
              <>
                <Button
                  variant="default"
                  onClick={() => {
                    setOptions(false);
                    store.offerDraw();
                  }}
                >
                  Offer draw
                </Button>
                {(["white", "black"] as const).map((color) => (
                  <Button
                    key={color}
                    color="red"
                    variant="light"
                    onClick={() => {
                      setOptions(false);
                      setResigning(color);
                    }}
                  >
                    {color === "white" ? "White resigns" : "Black resigns"}
                  </Button>
                ))}
              </>
            )
          )}
        </Stack>
      </Modal>
      <Modal
        opened={!!resigning && liveGame}
        onClose={() => setResigning(null)}
        title="Resign this game?"
        centered
      >
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setResigning(null)}>
            Cancel
          </Button>
          <Button
            color="red"
            onClick={() => {
              if (resigning && liveGame) store.resign(resigning);
              setPly(null);
              setResigning(null);
            }}
          >
            Confirm resignation
          </Button>
        </Group>
      </Modal>
      <Modal
        opened={!!store.drawOffer}
        onClose={() => store.answerDraw(false)}
        title={store.drawOffer === "white" ? "White offers a draw" : "Black offers a draw"}
        centered
      >
        <Group justify="flex-end">
          <Button variant="default" onClick={() => store.answerDraw(false)}>
            Decline
          </Button>
          <Button
            onClick={() => {
              store.answerDraw(true);
              setPly(null);
            }}
          >
            Accept draw
          </Button>
        </Group>
      </Modal>
    </>
  );
}

export function AndroidApp() {
  const ask = useFamily((s) => s.age === null);
  const [page, setPage] = useState<Page>("Play");
  // Settings' "Your Chess.com games" opens Games on the Chess.com games.
  const [gamesStart, setGamesStart] = useState<"computer" | "chesscom">("computer");
  const [reminder, setReminder] = useState<Awaited<ReturnType<typeof reminderOnLaunch>>>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [status, setStatus] = useState<"opening" | "ready" | "error">("opening");
  const yourTurn = useOnlineStore((s) => yourMoveCount(s) > 0);
  useEffect(() => {
    if (status === "ready") {
      const stopSave = startAutosave({ engineName: () => "Stockfish 19" });
      if (onlineEnabled) useOnlineStore.setState({ chatInSheet: true });
      const stopOnline = onlineEnabled ? startOnlineService() : undefined;
      return () => {
        stopOnline?.();
        if (onlineEnabled) useOnlineStore.setState({ chatInSheet: false });
        stopSave();
      };
    }
    if (status !== "opening") return;
    let active = true;
    async function restore() {
      // Coach also needs the engine list on a cold start,
      // even when Play has all forms of assistance switched off.
      const [engines] = await Promise.all([
        commands.enginesList().catch(() => []),
        useSettingsStore.getState().load("android"),
        loadFamily(),
      ]);
      if (!active) return;
      useAppStore.setState({ engines });
      if (useSettingsStore.getState().settings.updatesCheckOnStart && !import.meta.env.TEST) {
        void requestUpdate(false, () => false)
          .then((result) => setUpdateAvailable(result === "available"))
          .catch(() => {});
      }
      // Only Games → Continue resumes saved local games. Online restores separately.
      useGameStore.getState().newBoard();
      const prompt = await reminderOnLaunch(false, onlineEnabled);
      if (!active) return;
      setReminder(prompt);
      setStatus("ready");
    }
    void restore().catch(() => {
      if (active) setStatus("error");
    });
    return () => {
      active = false;
    };
  }, [status]);
  return (
    <div className={classes.app}>
      {status !== "ready" ? (
        <div className={classes.loading}>
          {status === "opening" ? (
            <Loader aria-label="Opening games" />
          ) : (
            <>
              <Text>Could not load your settings.</Text>
              <Button onClick={() => setStatus("opening")}>Try again</Button>
            </>
          )}
        </div>
      ) : (
        <>
          {ask && <AgeQuestion />}
          {!ask && reminder && <FeedbackReminder reminder={reminder} close={() => setReminder(null)} />}
          {onlineEnabled && <OnlineAlerts playing={page === "Play"} openPlay={() => setPage("Play")} />}
          {onlineEnabled && <OnlineDialog phone onUpdate={updatePhone} />}
          <PhoneUpdate />
          <main data-android-page={page.toLowerCase()}>
            <ErrorBoundary resetKey={page}>
              {page === "Play" && <Play analyse={() => setPage("Analysis")} />}
              {page === "Analysis" && <PhoneAnalysis />}
              {page === "Settings" && (
                <PhoneSettings
                  available={updateAvailable}
                  showChesscomGames={() => {
                    setGamesStart("chesscom");
                    setPage("Games");
                  }}
                />
              )}
              {page === "Learn" && (
                <AnalysisTab.Provider value={() => setPage("Analysis")}>
                  <PhoneLearn />
                </AnalysisTab.Provider>
              )}
              {page === "Puzzles" && (
                <AnalysisTab.Provider value={() => setPage("Analysis")}>
                  <PuzzlesPage phone />
                </AnalysisTab.Provider>
              )}
              {page === "Games" && (
                <SavedGames
                  onOpen={(analysis) => setPage(analysis ? "Analysis" : "Play")}
                  onSettings={() => setPage("Settings")}
                  start={gamesStart}
                />
              )}
            </ErrorBoundary>
          </main>
          <nav aria-label="Main">
            {pages.map(([name, Icon]) => (
              <button
                type="button"
                key={name}
                aria-current={name === page ? "page" : undefined}
                aria-description={name === "Play" && yourTurn ? "Your move" : undefined}
                data-back={(name === "Play" && page !== "Play") || undefined}
                onClick={() => {
                  setGamesStart("computer");
                  setPage(name);
                }}
              >
                <Icon aria-hidden size={23} stroke={1.8} />
                {name === "Play" && yourTurn && <span className={classes.turn} />}
                {name === "Settings" && updateAvailable && (
                  <span role="img" className={classes.update} aria-label="Update available" />
                )}
                {name}
              </button>
            ))}
          </nav>
        </>
      )}
    </div>
  );
}
