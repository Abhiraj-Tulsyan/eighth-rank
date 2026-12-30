import {
  ActionIcon,
  Alert,
  Button,
  CloseButton,
  Divider,
  Group,
  Loader,
  Menu,
  Paper,
  Popover,
  Stack,
  Switch,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowBackUp,
  IconArrowsUpDown,
  IconBulb,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconCpu,
  IconEyeOff,
  IconFlag,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconUsers,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { RetrySave } from "@/app/AppProviders";
import { useAppStore } from "@/app/appStore";
import { engineDisplayName, useEngineStore } from "@/engine/engineStore";
import { addAnalysisViewer, hintReady, useAnalysisStore } from "@/features/analysis/analysis";
import { EngineLines } from "@/features/analysis/EngineLines";
import {
  EngineSettingsFields,
  MoveFeedbackSwitch,
  useMoveFeedback,
} from "@/features/analysis/EngineSettings";
import { EvalBar } from "@/features/analysis/EvalBar";
import { badgeMoveIndex, judgeGame, QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { BlindfoldMoves } from "@/features/blindfold/BlindfoldMoves";
import { BlindfoldPanel } from "@/features/blindfold/BlindfoldPanel";
import { useBlindfoldStore } from "@/features/blindfold/blindfold";
import type { SpokenMoveInfo, VoiceCommand } from "@/features/blindfold/spokenMoves";
import { Board, type BoardArrow, type BoardBadge, type SquareSvg } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import { coachForMove, coachMoveIndex } from "@/features/coach/moveCoach";
import { SafetySwitch } from "@/features/coach/SafetySwitch";
import { freeMark, safetyView } from "@/features/coach/safetyView";
import { useAutosaveStore } from "@/features/games/savedGames";
import { GameReview } from "@/features/myPuzzles/GameReview";
import { useMyPuzzlesStore } from "@/features/myPuzzles/myPuzzlesStore";
import { useReviewStore } from "@/features/myPuzzles/reviewStore";
import { OnlineButton, ReturnToOnlineGame } from "@/features/online/OnlineStart";
import { ComputerGameDialog } from "@/features/play/ComputerGameDialog";
import { FriendGameDialog } from "@/features/play/FriendGameDialog";
import { computerLevel } from "@/features/play/levels";
import { maiaName } from "@/features/play/maia";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useGameEndSound } from "@/features/sound/useGameEndSound";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import {
  keyIsForOthers,
  type Step,
  shownPosition,
  stepOfKey,
  stepsAvailable,
  stepView,
  useBoardView,
} from "./boardView";
import { ClockBar } from "./ClockBar";
import { timeControlName } from "./clock";
import { useClosedResult } from "./closedResult";
import { GameOverCard, gameOverText } from "./GameOverCard";
import {
  type Color,
  checkedColor,
  currentFen,
  describeOutcome,
  gameOutcome,
  legalDests,
  outcomeOf,
  positionFromFen,
  type Role,
  resultOf,
  type SquareName,
} from "./game";
import { isHumanTurn, useGameStore } from "./gameStore";
import { hintArrows, hintButtonLabel, hintSquares, hintText } from "./hint";
import { MoveList } from "./MoveList";
import classes from "./PlayPage.module.css";

const NO_DESTS = new Map<SquareName, SquareName[]>();
const NO_ARROWS: BoardArrow[] = [];
const NO_SQUARES: SquareName[] = [];
const NO_BADGES: BoardBadge[] = [];
const NO_SVGS: SquareSvg[] = [];
/** What a blindfolded player sees: the squares, no pieces. */
const EMPTY_BOARD = "8/8/8/8/8/8/8/8 w - - 0 1";
const PROMOTION_ROLE: Record<"q" | "r" | "b" | "n", Role> = {
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
};

/** Eval bar, engine lines and how many: display only, changeable at any time. */
function ViewSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  return (
    <Popover position="bottom-end" shadow="md" withArrow>
      <Popover.Target>
        <ActionIcon variant="subtle" color="gray" aria-label="View settings">
          <IconSettings size={18} />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm" w={220}>
          <Switch
            label="Eval bar"
            checked={settings.showEvalBar}
            onChange={(e) => void update("showEvalBar", e.currentTarget.checked)}
          />
          <Tooltip
            label="Marks your moves by what they cost you: best ★ (the engine's move), excellent ! and good ✓ (almost nothing), inaccuracy ?! (5%+ of your winning chances, or 0.8+ pawns), mistake ? (10%+, or 1.5+ pawns: giving material away is never good, even when winning), blunder ?? (15%+, or 3+ pawns: hanging a piece is a blunder even when winning), miss ✕ (the computer's mistake went unpunished)"
            position="left"
            multiline
            w={220}
            withArrow
          >
            <div>
              <MoveFeedbackSwitch />
            </div>
          </Tooltip>
          <Divider />
          <Switch
            label="Engine lines"
            checked={settings.showEngineLines}
            onChange={(e) => void update("showEngineLines", e.currentTarget.checked)}
          />
          <EngineSettingsFields linesDisabled={!settings.showEngineLines} />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function Side({ color, children }: { color: Color; children: ReactNode }) {
  return (
    <span className={classes.side}>
      <span
        className={classes.dot}
        data-color={color}
        role="img"
        aria-label={color === "white" ? "White" : "Black"}
      />
      {children}
    </span>
  );
}

export function PlayPage() {
  const store = useGameStore();
  const {
    game,
    mode,
    playerColor,
    level,
    maia,
    orientation,
    pendingPromotion,
    boardSync,
    thinking,
    engineError,
  } = store;
  const showMoveFeedback = useMoveFeedback();
  const settings = useSettingsStore((s) => s.settings);
  const status = useEngineStore((s) => s.status);
  const registered = useAppStore((s) => s.engines.find((e) => e.isBundled)?.name ?? s.engines[0]?.name);
  // The opponent: Stockfish's name, or Maia and its rating.
  const engineName = maia === null ? engineDisplayName(status, registered) : maiaName(maia);
  const saveError = useAutosaveStore((s) => s.error);
  const analysis = useAnalysisStore();
  const view = useBoardView();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [friendDialogOpen, setFriendDialogOpen] = useState(false);
  const blindfold = useBlindfoldStore();
  // Blindfold is for playing a game (against the computer; later, a person):
  // not offered on the free board. Switched on, it stays the choice for the
  // next game.
  const blindfoldOn = blindfold.on && mode === "vs_engine";
  // Blindfold: the board is drawn without pieces (and without anything that gives them away).
  const piecesHidden = blindfoldOn && !blindfold.revealed;
  // The game-over card can be closed to look at the final position.
  const [resultClosed, closeResult] = useClosedResult(game);
  useMoveSounds(game);
  useEffect(addAnalysisViewer, []);

  // Any change to the game returns the board to the live position.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the game changes
  useEffect(() => useBoardView.getState().reset(), [game]);

  const live = useMemo(() => {
    const pos = positionFromFen(currentFen(game));
    return {
      fen: currentFen(game),
      turn: pos.turn,
      dests: legalDests(pos),
      outcome: outcomeOf(game),
      positionOutcome: gameOutcome(pos),
    };
  }, [game]);
  useGameEndSound(game, live.outcome, store.gameSerial);
  const shown = useMemo(() => shownPosition(game, view), [game, view]);
  const shownPos = useMemo(() => positionFromFen(shown.fen), [shown.fen]);
  const steps = stepsAvailable(game, view);

  // Arrow keys step through the game (or the open engine line); Escape closes the line.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keyIsForOthers(e)) return;
      if (e.key === "Escape" && useBoardView.getState().line) {
        useBoardView.getState().closeLine();
        return;
      }
      const step = stepOfKey(e.key);
      if (!step) return;
      e.preventDefault();
      stepView(useGameStore.getState().game, step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const vsComputer = mode === "vs_engine";
  // Two people on this computer: a clock, no help from the engine, no take-backs.
  const vsFriend = mode === "vs_friend";
  const humanTurn = isHumanTurn(store) && !thinking;
  const canTakeBack =
    game.moves.length > 0 && !(vsComputer && game.moves.length === 1 && playerColor === "black");

  // Analysis of the live position (never a stale one).
  const best = analysis.fen === live.fen ? analysis.lines[0] : undefined;
  // A hint has two steps: first the piece to move (marked green), then where it goes (an arrow).
  const hintStep = vsComputer && humanTurn ? analysis.hintStep : 0;
  const hintMove = hintStep > 0 && hintReady(best, analysis.finished) ? best.pv[0] : undefined;
  const marked = useMemo<SquareName[]>(
    () => (shown.live ? hintSquares(hintMove, hintStep) : []),
    [hintMove, hintStep, shown.live],
  );
  const arrows = useMemo<BoardArrow[]>(
    () => (shown.live ? hintArrows(hintMove, hintStep) : []),
    [hintMove, hintStep, shown.live],
  );
  const hintWords = hintMove
    ? hintText(live.fen, hintMove, hintStep)
    : analysis.status === "error"
      ? analysis.error // no engine, no hint: a game against Maia goes on without it
      : analysis.fen === live.fen && analysis.timeUp
        ? "Time's up: no move found."
        : "Looking for a good move…";

  // Eval bar, engine lines and hints belong to games; the free board stays a plain board.
  const evalBar =
    vsComputer && settings.showEvalBar ? (
      <EvalBar
        score={best?.score ?? null}
        turn={live.turn}
        orientation={orientation}
        outcome={live.positionOutcome}
      />
    ) : undefined;

  // How good your moves were (needs the analysis; only against the computer).
  const qualities = useMemo(
    () => (vsComputer && showMoveFeedback ? judgeGame(game, analysis.judgements, playerColor) : undefined),
    [vsComputer, showMoveFeedback, game, analysis.judgements, playerColor],
  );
  // The badge sits on the square your judged move landed on, until the
  // computer replies (or on the move being looked at, when stepping back).
  const badges = useMemo<BoardBadge[]>(() => {
    if (!qualities || view.line) return [];
    const index = badgeMoveIndex(qualities, shown.ply, shown.live);
    const move = game.moves[index];
    const quality = qualities[index];
    if (!move || !quality) return [];
    const label = QUALITY_LABEL[quality];
    return [{ square: move.to, text: label.symbol, color: label.color, name: quality }];
  }, [qualities, view.line, shown.live, shown.ply, game.moves]);

  // The coach's reason for your latest move (or the one looked at), under its row in the list.
  const coach = useMemo(() => {
    if (!qualities || view.line) return undefined;
    const index = coachMoveIndex(qualities, shown.ply, shown.live);
    const move = game.moves[index];
    if (!move) return undefined;
    const fenBefore = index === 0 ? game.startFen : (game.moves[index - 1]?.fenAfter ?? game.startFen);
    const reason = coachForMove(analysis.evals, fenBefore, move.uci, move.fenAfter, qualities[index]);
    return reason ? { ply: index, text: reason.text, key: reason.key } : undefined;
  }, [qualities, view.line, shown.ply, shown.live, game, analysis.evals]);

  // Safety view (against the computer, when switched on): your pieces that can be taken
  // for free, and the computer's threats as red arrows, in the position shown.
  const safety = useMemo(
    () =>
      vsComputer && settings.showSafetyView && !piecesHidden ? safetyView(shown.fen, playerColor) : null,
    [vsComputer, settings.showSafetyView, piecesHidden, shown.fen, playerColor],
  );
  const shownArrows = useMemo<BoardArrow[]>(
    () =>
      safety
        ? [...arrows, ...safety.threats.map((t) => ({ from: t.from, to: t.to, brush: "red" as const }))]
        : arrows,
    [arrows, safety],
  );
  const safetyMarks = useMemo<SquareSvg[]>(() => (safety ? safety.free.map(freeMark) : NO_SVGS), [safety]);

  // The finished game on the analysis board, at its last move, seen from the same side.
  const openInAnalysis = useOpenInAnalysis();
  const analyse = () => openInAnalysis(game, game.moves.length, orientation);

  // The review: only a game against the computer in which you made a move.
  const yourMoves = game.moves.filter(
    (_, i) => (i % 2 === 0) === (positionFromFen(game.startFen).turn === playerColor),
  ).length;
  const canReview = vsComputer && yourMoves > 0;
  const computerName = maia === null ? `${engineName} · Level ${level}` : engineName;
  const review = () =>
    useReviewStore.getState().open(game, playerColor, {
      gameId: store.savedId,
      startedAt: store.startedAt,
      opponent: computerName,
    });
  // It opens by itself when a game against the computer ends (if the setting says so),
  // never for a game that was already over when it was loaded or shown.
  const ending = useRef<{ serial: number; over: boolean } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the end of the game opens it
  useEffect(() => {
    const before = ending.current;
    const over = live.outcome !== null;
    ending.current = { serial: store.gameSerial, over };
    if (!before || before.serial !== store.gameSerial || before.over || !over) return;
    if (canReview && useSettingsStore.getState().settings.reviewOfferAfterGame) review();
  }, [live.outcome, store.gameSerial]);
  // Leaving the Play page closes the review (and stops its engine).
  useEffect(() => () => useReviewStore.getState().close(), []);
  const navigate = useNavigate();
  const openMyPuzzles = () => {
    useMyPuzzlesStore.getState().setTab("mine");
    void navigate({ to: "/puzzles" });
  };

  const gameOver =
    live.outcome && shown.live && !view.line && !resultClosed ? (
      <GameOverCard
        text={gameOverText(live.outcome, vsComputer, playerColor, engineName)}
        onNewGame={store.newBoard}
        onPlayAgain={vsComputer || vsFriend ? () => store.playAgain() : undefined}
        onAnalyse={analyse}
        onReview={canReview ? review : undefined}
        onClose={() => closeResult(true)}
      />
    ) : undefined;

  const playedBy = (color: Color) =>
    vsComputer ? (color === playerColor ? "You" : engineName) : color === "white" ? "White" : "Black";
  const playSpokenMove = (move: SpokenMoveInfo) => {
    if (store.tryMove(move.from, move.to) === "promotion")
      store.promote(PROMOTION_ROLE[move.promotion ?? "q"]);
  };
  const runCommand = (command: Exclude<VoiceCommand, "reveal" | "hide" | "repeat">): string => {
    if (command === "take-back") {
      if (!canTakeBack) return "There is nothing to take back.";
      store.takeBack();
      return "Taken back.";
    }
    if (command === "resign") {
      if (!vsComputer || live.outcome) return "There is no game to resign.";
      store.resign();
      return "You resigned.";
    }
    if (vsComputer) {
      setDialogOpen(true);
      return "Choose the new game's settings.";
    }
    store.newBoard();
    return "The board is reset.";
  };

  const levelName = computerLevel(level);
  const computer = computerName;
  const header = vsComputer ? (
    <div
      className={classes.players}
      data-testid="players"
      title={maia === null ? `${levelName.name} (${levelName.rating})` : undefined}
    >
      <Side color={playerColor}>You</Side>
      <span className={classes.vs}>vs</span>
      <Side color={playerColor === "white" ? "black" : "white"}>{computer}</Side>
    </div>
  ) : vsFriend ? (
    <div className={classes.players} data-testid="players">
      <Side color="white">White</Side>
      <span className={classes.vs}>vs</span>
      <Side color="black">Black</Side>
      <span className={classes.timeControl} data-testid="time-control">
        {timeControlName(store.friend.timeControl)}
      </span>
    </div>
  ) : (
    <Text fw={700}>Free board</Text>
  );

  // The players' clocks, above and under the board: each side's next to its own side of the board.
  const clock = store.clock;
  const clockBar = (color: Color) =>
    clock && (
      <ClockBar
        color={color}
        clock={clock}
        toMove={!live.outcome && live.turn === color}
        onFlag={store.checkFlag}
      />
    );
  const otherSide = (color: Color): Color => (color === "white" ? "black" : "white");

  const statusText = live.outcome ? null : thinking ? (
    <Group gap={8}>
      <Loader size="xs" />
      <Text size="sm">{engineName} is thinking…</Text>
    </Group>
  ) : (
    <Text size="sm" c="dimmed">
      {vsComputer
        ? live.turn === playerColor
          ? "Your move"
          : `${engineName} to move`
        : `${live.turn === "white" ? "White" : "Black"} to move`}
      {checkedColor(positionFromFen(live.fen)) ? " — check!" : ""}
    </Text>
  );

  const stepButton = (step: Step, label: string, icon: ReactNode) => (
    <Tooltip label={label} openDelay={400}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label={label}
        disabled={!steps[step]}
        onClick={() => stepView(game, step)}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  return (
    <div className={classes.page}>
      <div className={classes.boardArea} data-preview={view.line ? "" : undefined}>
        {view.line && (
          <div className={classes.lineBanner} data-testid="line-banner">
            <Text size="sm" fw={600} className={classes.lineTitle}>
              Engine line {view.line.multipv}
            </Text>
            <div className={classes.lineMoves}>
              {view.line.sans.map((san, i) => (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: a line's moves never reorder
                  key={i}
                  type="button"
                  className={classes.lineMove}
                  data-current={i + 1 === view.line?.step || undefined}
                  onClick={() => view.line && useBoardView.setState({ line: { ...view.line, step: i + 1 } })}
                >
                  {san}
                </button>
              ))}
            </div>
            <CloseButton size="sm" aria-label="Back to the game" onClick={view.closeLine} />
          </div>
        )}
        <div className={classes.boardFrame}>
          <Board
            fen={piecesHidden ? EMPTY_BOARD : shown.fen}
            orientation={orientation}
            turnColor={shownPos.turn}
            dests={shown.live ? live.dests : NO_DESTS}
            lastMove={piecesHidden ? undefined : shown.lastMove}
            check={piecesHidden ? false : checkedColor(shownPos)}
            coordinates={settings.boardCoordinates}
            interactive={humanTurn && shown.live && !piecesHidden}
            syncToken={boardSync}
            onMove={store.tryMove}
            arrows={piecesHidden ? NO_ARROWS : shownArrows}
            marked={piecesHidden ? NO_SQUARES : marked}
            badges={piecesHidden ? NO_BADGES : badges}
            squareSvgs={safetyMarks}
            aside={evalBar}
            above={vsFriend ? clockBar(otherSide(orientation)) : undefined}
            below={vsFriend ? clockBar(orientation) : undefined}
            overlay={
              piecesHidden ? (
                <>
                  <BlindfoldMoves
                    key={store.gameSerial}
                    game={game}
                    live={shown.live && !view.line}
                    finished={!!live.outcome}
                  />
                  {gameOver}
                </>
              ) : (
                gameOver
              )
            }
            footer={
              <div className={classes.controls}>
                <Group gap={6} wrap="nowrap" className={classes.steps}>
                  {stepButton("first", "First move", <IconChevronsLeft size={18} />)}
                  {stepButton("back", "Back", <IconChevronLeft size={18} />)}
                  {stepButton("forward", "Forward", <IconChevronRight size={18} />)}
                  {stepButton("last", "Last move", <IconChevronsRight size={18} />)}
                  <Tooltip label="Flip board" openDelay={400}>
                    <ActionIcon
                      variant="default"
                      size="lg"
                      aria-label="Flip board"
                      onClick={store.flip}
                      ml="sm"
                    >
                      <IconArrowsUpDown size={18} />
                    </ActionIcon>
                  </Tooltip>
                </Group>
                {mode === "vs_engine" && (
                  <Group gap={6} wrap="nowrap" className={classes.corner}>
                    <SafetySwitch />
                    <Tooltip
                      label={
                        blindfoldOn ? "Blindfold off" : "Blindfold: hide the pieces, type or say your moves"
                      }
                      openDelay={400}
                    >
                      <ActionIcon
                        variant={blindfoldOn ? "filled" : "default"}
                        size="lg"
                        aria-label="Blindfold"
                        aria-pressed={blindfoldOn}
                        onClick={() => blindfold.setOn(!blindfold.on)}
                      >
                        <IconEyeOff size={18} />
                      </ActionIcon>
                    </Tooltip>
                  </Group>
                )}
              </div>
            }
          />
        </div>
      </div>

      <Paper className={classes.panel} withBorder radius={0} data-testid="play-panel">
        <Stack gap={0} h="100%">
          <Group justify="space-between" wrap="nowrap" className={classes.header}>
            {header}
            {vsComputer && <ViewSettings />}
          </Group>

          {mode === "two_player" && (
            <Stack gap="xs" className={classes.start}>
              <Button fullWidth leftSection={<IconCpu size={18} />} onClick={() => setDialogOpen(true)}>
                Play the computer
              </Button>
              <Button
                fullWidth
                variant="default"
                leftSection={<IconUsers size={18} />}
                onClick={() => setFriendDialogOpen(true)}
              >
                Play a friend here
              </Button>
              <OnlineButton />
            </Stack>
          )}
          <ReturnToOnlineGame />

          <div className={classes.status} data-testid="game-status">
            <Group justify="space-between" wrap="nowrap" gap="xs">
              {live.outcome ? (
                <Text size="sm" fw={600} c={live.outcome.kind === "checkmate" ? "teal" : undefined}>
                  {describeOutcome(live.outcome)} ({resultOf(live.outcome)})
                </Text>
              ) : (
                statusText
              )}
              {vsComputer && !live.outcome && hintStep < 2 && (
                <Button
                  size="compact-xs"
                  variant="light"
                  leftSection={<IconBulb size={14} />}
                  disabled={!humanTurn || (hintStep === 1 && !hintMove)}
                  onClick={analysis.requestHint}
                >
                  {hintButtonLabel(hintStep)}
                </Button>
              )}
              {(vsComputer || vsFriend) && live.outcome && (
                // Never squeezed by a long result: the result's words wrap instead.
                <Button size="compact-xs" variant="light" flex="none" onClick={() => store.playAgain()}>
                  Play again
                </Button>
              )}
            </Group>
            {vsFriend && clock && !clock.running && !live.outcome && game.moves.length === 0 && (
              <Text size="xs" c="dimmed" mt={2}>
                The clocks start after {live.turn === "white" ? "White" : "Black"}'s first move.
              </Text>
            )}
            {vsFriend && store.drawOffer && !live.outcome && (
              <div className={classes.offer} data-testid="draw-offer">
                <Text size="sm" fw={600}>
                  {store.drawOffer === "white" ? "White" : "Black"} offers a draw.
                </Text>
                <Group gap={6} wrap="nowrap">
                  <Button size="compact-sm" onClick={() => store.answerDraw(true)}>
                    Accept draw
                  </Button>
                  <Button size="compact-sm" variant="default" onClick={() => store.answerDraw(false)}>
                    Decline
                  </Button>
                </Group>
              </div>
            )}
            {hintStep > 0 && (
              <Text size="sm" className={classes.hint} data-testid="hint">
                {hintWords}
              </Text>
            )}
            {engineError && (
              <Alert color="red" variant="light" mt="xs" py="xs" title="The computer could not move">
                {engineError}
              </Alert>
            )}
            {saveError && (
              <Alert color="orange" variant="light" mt="xs" py="xs">
                {saveError}
                <RetrySave />
              </Alert>
            )}
          </div>

          {blindfoldOn && (
            <BlindfoldPanel
              game={game}
              playedBy={playedBy}
              speakMove={(color) => !vsComputer || color !== playerColor}
              canMove={humanTurn && !live.outcome}
              notYourTurn={live.outcome ? "The game is over." : `Wait for ${engineName}'s move.`}
              onMove={playSpokenMove}
              onCommand={runCommand}
            />
          )}

          {vsComputer && settings.showEngineLines && (
            <EngineLines
              fen={live.fen}
              selected={view.line?.multipv ?? null}
              onSelect={(line) => view.openLine(live.fen, line.pv, line.multipv)}
            />
          )}

          <MoveList
            game={game}
            shownPly={shown.ply - 1}
            onSelect={(i) => view.showPly(i + 1)}
            qualities={qualities}
            coach={coach}
          />

          {(vsComputer || vsFriend || game.moves.length > 0) && (
            // Wraps rather than cutting a button off when the text is large.
            <Group gap="xs" p="sm" justify="space-between" className={classes.actions}>
              <Group gap="xs" wrap="nowrap">
                {vsComputer && (
                  <>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconArrowBackUp size={14} />}
                      disabled={!canTakeBack}
                      onClick={store.takeBack}
                    >
                      Take back
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconFlag size={14} />}
                      disabled={live.outcome !== null || game.moves.length === 0}
                      onClick={() => store.resign()}
                    >
                      Resign
                    </Button>
                  </>
                )}
                {vsFriend && (
                  <>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={live.outcome !== null || game.moves.length === 0 || store.drawOffer !== null}
                      onClick={store.offerDraw}
                    >
                      Offer draw
                    </Button>
                    <Menu position="top-start" shadow="md" withArrow>
                      <Menu.Target>
                        <Button
                          size="xs"
                          variant="default"
                          leftSection={<IconFlag size={14} />}
                          disabled={live.outcome !== null || game.moves.length === 0}
                        >
                          Resign
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Label>Who resigns?</Menu.Label>
                        <Menu.Item onClick={() => store.resign("white")}>White resigns</Menu.Item>
                        <Menu.Item onClick={() => store.resign("black")}>Black resigns</Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </>
                )}
              </Group>
              {vsComputer || vsFriend ? (
                <Button size="xs" leftSection={<IconPlus size={14} />} onClick={store.newBoard}>
                  New game
                </Button>
              ) : (
                // No game is being played on the free board: this only puts the pieces back.
                <Tooltip label="Put the pieces back where they start" openDelay={400}>
                  <Button size="xs" leftSection={<IconRefresh size={14} />} onClick={store.newBoard}>
                    Reset board
                  </Button>
                </Tooltip>
              )}
            </Group>
          )}
        </Stack>
      </Paper>

      <PromotionDialog
        opened={pendingPromotion !== null}
        color={live.turn}
        onChoose={(role) => store.promote(role)}
        onCancel={store.cancelPromotion}
      />
      <GameReview onOpenMyPuzzles={openMyPuzzles} />
      <ComputerGameDialog
        opened={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onStart={(choices) => {
          setDialogOpen(false);
          store.startGame(choices);
        }}
      />
      <FriendGameDialog
        opened={friendDialogOpen}
        onClose={() => setFriendDialogOpen(false)}
        onStart={(choices) => {
          setFriendDialogOpen(false);
          store.startFriendGame(choices);
        }}
      />
    </div>
  );
}
