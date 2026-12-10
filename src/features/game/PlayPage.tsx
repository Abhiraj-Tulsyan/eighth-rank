import {
  ActionIcon,
  Alert,
  Button,
  CloseButton,
  Divider,
  Group,
  Loader,
  Paper,
  Popover,
  SegmentedControl,
  Slider,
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
  IconFlag,
  IconPlus,
  IconSettings,
} from "@tabler/icons-react";
import { parseSquare } from "chessops";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { engineDisplayName, useEngineStore } from "@/engine/engineStore";
import { addAnalysisViewer, HINT_MIN_DEPTH, lineToSan, useAnalysisStore } from "@/features/analysis/analysis";
import { EngineLines } from "@/features/analysis/EngineLines";
import { EvalBar } from "@/features/analysis/EvalBar";
import { badgeMoveIndex, judgeGame, QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { Board, type BoardArrow, type BoardBadge } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import { useAutosaveStore } from "@/features/games/savedGames";
import { ComputerGameDialog } from "@/features/play/ComputerGameDialog";
import { computerLevel } from "@/features/play/levels";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { type Step, shownPosition, stepsAvailable, stepView, useBoardView } from "./boardView";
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
  resultOf,
  type SquareName,
} from "./game";
import { isHumanTurn, useGameStore } from "./gameStore";
import { MoveList } from "./MoveList";
import classes from "./PlayPage.module.css";

const asSquare = (uci: string) => uci as SquareName;

/** "knight", "pawn"…: the piece standing on the move's start square. */
function pieceName(fen: string, uci: string): string {
  const from = parseSquare(uci.slice(0, 2));
  const piece = from === undefined ? undefined : positionFromFen(fen).board.get(from);
  return piece?.role ?? "piece";
}
const NO_DESTS = new Map<SquareName, SquareName[]>();

/** Eval bar, engine lines and how many: display only, changeable at any time. */
function ViewSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  // The slider moves freely; the analysis restarts only when it is let go.
  const [depth, setDepth] = useState(settings.analysisDepth);
  useEffect(() => setDepth(settings.analysisDepth), [settings.analysisDepth]);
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
            label="Marks your moves by how much they change your winning chances: best ★ (the engine's move), excellent ! (under 2%), good ✓ (under 5%), inaccuracy ?! (5%+), mistake ? (10%+), blunder ?? (20%+)"
            position="left"
            multiline
            w={220}
            withArrow
          >
            <div>
              <Switch
                label="Move feedback"
                checked={settings.showMoveFeedback}
                onChange={(e) => void update("showMoveFeedback", e.currentTarget.checked)}
              />
            </div>
          </Tooltip>
          <Divider />
          <Switch
            label="Engine lines"
            checked={settings.showEngineLines}
            onChange={(e) => void update("showEngineLines", e.currentTarget.checked)}
          />
          <div>
            <Group justify="space-between" mb={4}>
              <Text size="xs" c="dimmed" id="depth-label">
                Depth
              </Text>
              <Text size="xs" fw={600} data-testid="depth-value">
                {depth}
              </Text>
            </Group>
            <Slider
              aria-labelledby="depth-label"
              min={5}
              max={40}
              step={1}
              value={depth}
              onChange={setDepth}
              onChangeEnd={(v) => void update("analysisDepth", v)}
              marks={[{ value: 10 }, { value: 20 }, { value: 30 }]}
              label={null}
            />
          </div>
          <div>
            <Text size="xs" c="dimmed" mb={4} id="line-count-label">
              Number of lines
            </Text>
            <SegmentedControl
              fullWidth
              size="xs"
              aria-labelledby="line-count-label"
              disabled={!settings.showEngineLines}
              value={String(settings.engineLineCount)}
              onChange={(v) => void update("engineLineCount", Number(v))}
              data={["1", "2", "3", "4", "5"]}
            />
          </div>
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
  const { game, mode, playerColor, level, orientation, pendingPromotion, boardSync, thinking, engineError } =
    store;
  const settings = useSettingsStore((s) => s.settings);
  const status = useEngineStore((s) => s.status);
  const registered = useAppStore((s) => s.engines.find((e) => e.isBundled)?.name ?? s.engines[0]?.name);
  const engineName = engineDisplayName(status, registered);
  const saveError = useAutosaveStore((s) => s.error);
  const analysis = useAnalysisStore();
  const view = useBoardView();
  const [dialogOpen, setDialogOpen] = useState(false);
  // The game-over card can be closed to look at the final position.
  const [closedCardFor, setClosedCardFor] = useState<typeof game | null>(null);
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
  const shown = useMemo(() => shownPosition(game, view), [game, view]);
  const shownPos = useMemo(() => positionFromFen(shown.fen), [shown.fen]);
  const steps = stepsAvailable(game, view);

  // Arrow keys step through the game (or the open engine line); Escape closes the line.
  useEffect(() => {
    const keys: Record<string, Step> = {
      ArrowLeft: "back",
      ArrowRight: "forward",
      Home: "first",
      End: "last",
    };
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [role=slider], [role=dialog]")) return;
      if (e.key === "Escape" && useBoardView.getState().line) {
        useBoardView.getState().closeLine();
        return;
      }
      const step = keys[e.key];
      if (!step) return;
      e.preventDefault();
      stepView(useGameStore.getState().game, step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const vsComputer = mode === "vs_engine";
  const humanTurn = isHumanTurn(store) && !thinking;
  const canTakeBack =
    game.moves.length > 0 && !(vsComputer && game.moves.length === 1 && playerColor === "black");

  // Analysis of the live position (never a stale one).
  const best = analysis.fen === live.fen ? analysis.lines[0] : undefined;
  const hintReady = best !== undefined && (best.depth >= HINT_MIN_DEPTH || analysis.finished);
  // A hint has two steps: first the piece to move (marked green), then where it goes (an arrow).
  const hintStep = vsComputer && humanTurn ? analysis.hintStep : 0;
  const hintMove = hintStep > 0 && hintReady ? best?.pv[0] : undefined;
  const hintFrom = hintMove ? asSquare(hintMove.slice(0, 2)) : undefined;
  const marked = useMemo<SquareName[]>(
    () => (hintFrom && shown.live ? [hintFrom] : []),
    [hintFrom, shown.live],
  );
  const arrows = useMemo<BoardArrow[]>(
    () =>
      hintMove && hintStep === 2 && shown.live
        ? [{ from: asSquare(hintMove.slice(0, 2)), to: asSquare(hintMove.slice(2, 4)), brush: "green" }]
        : [],
    [hintMove, hintStep, shown.live],
  );
  const hintText = !hintMove
    ? "Looking for a good move…"
    : hintStep === 1
      ? `Hint: move your ${pieceName(live.fen, hintMove)}`
      : `Hint: ${lineToSan(live.fen, [hintMove])[0] ?? hintMove}`;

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
    () =>
      vsComputer && settings.showMoveFeedback ? judgeGame(game, analysis.judgements, playerColor) : undefined,
    [vsComputer, settings.showMoveFeedback, game, analysis.judgements, playerColor],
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

  const gameOver =
    live.outcome && shown.live && !view.line && closedCardFor !== game ? (
      <GameOverCard
        text={gameOverText(live.outcome, vsComputer, playerColor, engineName)}
        onNewGame={store.newBoard}
        onPlayAgain={vsComputer ? () => setDialogOpen(true) : undefined}
        onClose={() => setClosedCardFor(game)}
      />
    ) : undefined;

  const levelName = computerLevel(level);
  const computer = `${engineName} · Level ${level}`;
  const header = vsComputer ? (
    <div className={classes.players} data-testid="players" title={`${levelName.name} (${levelName.rating})`}>
      <Side color={playerColor}>You</Side>
      <span className={classes.vs}>vs</span>
      <Side color={playerColor === "white" ? "black" : "white"}>{computer}</Side>
    </div>
  ) : (
    <Text fw={700}>Free board</Text>
  );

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
            fen={shown.fen}
            orientation={orientation}
            turnColor={shownPos.turn}
            dests={shown.live ? live.dests : NO_DESTS}
            lastMove={shown.lastMove}
            check={checkedColor(shownPos)}
            coordinates={settings.boardCoordinates}
            interactive={humanTurn && shown.live}
            syncToken={boardSync}
            onMove={store.tryMove}
            arrows={arrows}
            marked={marked}
            badges={badges}
            aside={evalBar}
            overlay={gameOver}
          />
        </div>
        <Group gap={6} justify="center" className={classes.controls}>
          {stepButton("first", "First move", <IconChevronsLeft size={18} />)}
          {stepButton("back", "Back", <IconChevronLeft size={18} />)}
          {stepButton("forward", "Forward", <IconChevronRight size={18} />)}
          {stepButton("last", "Last move", <IconChevronsRight size={18} />)}
          <Tooltip label="Flip board" openDelay={400}>
            <ActionIcon variant="default" size="lg" aria-label="Flip board" onClick={store.flip} ml="sm">
              <IconArrowsUpDown size={18} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </div>

      <Paper className={classes.panel} withBorder radius={0}>
        <Stack gap={0} h="100%">
          <Group justify="space-between" wrap="nowrap" className={classes.header}>
            {header}
            {vsComputer && <ViewSettings />}
          </Group>

          {!vsComputer && (
            <div className={classes.start}>
              <Button fullWidth leftSection={<IconCpu size={18} />} onClick={() => setDialogOpen(true)}>
                Play the computer
              </Button>
            </div>
          )}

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
                  {hintStep === 0 ? "Hint" : "Show where"}
                </Button>
              )}
              {vsComputer && live.outcome && (
                <Button size="compact-xs" variant="light" onClick={() => setDialogOpen(true)}>
                  Play again
                </Button>
              )}
            </Group>
            {hintStep > 0 && (
              <Text size="sm" className={classes.hint} data-testid="hint">
                {hintText}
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
              </Alert>
            )}
          </div>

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
          />

          {(vsComputer || game.moves.length > 0) && (
            <Group gap="xs" p="sm" justify="space-between" wrap="nowrap" className={classes.actions}>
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
                      onClick={store.resign}
                    >
                      Resign
                    </Button>
                  </>
                )}
              </Group>
              <Button size="xs" leftSection={<IconPlus size={14} />} onClick={store.newBoard}>
                New game
              </Button>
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
      <ComputerGameDialog
        opened={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onStart={(choices) => {
          setDialogOpen(false);
          store.startGame(choices);
        }}
      />
    </div>
  );
}
