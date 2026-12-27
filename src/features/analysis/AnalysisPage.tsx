import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Modal,
  Paper,
  Popover,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowsUpDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconFileImport,
  IconPlus,
  IconSettings,
  IconStar,
  IconTrash,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { Board, type BoardArrow, type BoardBadge, type SquareSvg } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import { coachForMove } from "@/features/coach/moveCoach";
import { SafetySwitch } from "@/features/coach/SafetySwitch";
import { freeMark, safetyView } from "@/features/coach/safetyView";
import {
  checkedColor,
  gameOutcome,
  legalDests,
  needsPromotion,
  positionFromFen,
  type Role,
  type SquareName,
} from "@/features/game/game";
import { fromRecord } from "@/features/games/savedGames";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { commands } from "@/lib/bindings";
import classes from "./AnalysisPage.module.css";
import { analysisEngine, useAnalysisStore, useEngineHelp } from "./analysis";
import { useAnalysisBoard } from "./analysisBoard";
import { EngineLines } from "./EngineLines";
import { EngineSettingsFields, MoveFeedbackSwitch, useMoveFeedback } from "./EngineSettings";
import { EvalBar } from "./EvalBar";
import { HumanMoves } from "./HumanMoves";
import { type MoveQuality, moveKey, QUALITY_LABEL } from "./moveQuality";
import { parsePosition } from "./parsePosition";
import { TreeMoves } from "./TreeMoves";
import { continuation, gameAt, movesTo, newTree, node, ROOT, treeFromGame } from "./tree";

const ROLE_LETTER: Record<Role, string> = {
  queen: "q",
  rook: "r",
  bishop: "b",
  knight: "n",
  king: "",
  pawn: "",
};

/** Keyed by position so a confirmation can never delete a newly selected move. */
function DeleteMove({ san, remove }: { san: string; remove(): void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ActionIcon
        aria-label="Delete move"
        variant="subtle"
        color="gray"
        size={44}
        onClick={() => setOpen(true)}
      >
        <IconTrash size={17} />
      </ActionIcon>
      <Modal opened={open} onClose={() => setOpen(false)} title={`Delete ${san}?`} centered size="xs">
        <Text size="sm">This removes {san} and all its continuations from this analysis.</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" data-autofocus onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button color="red" onClick={remove}>
            Delete
          </Button>
        </Group>
      </Modal>
    </>
  );
}

function AnalysisSettings({ phone }: { phone: boolean }) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const engines = useAppStore((s) => s.engines);
  const chosen = analysisEngine(engines, settings.analysisEngineId);
  return (
    <Popover position="bottom-end" shadow="md" withArrow>
      <Popover.Target>
        <ActionIcon variant="subtle" color="gray" aria-label="Analysis settings">
          <IconSettings size={18} />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm" w={220}>
          {engines.length > 1 && (
            <Select
              label="Engine"
              size="xs"
              data={engines.map((e) => ({ value: String(e.id), label: e.name }))}
              value={chosen ? String(chosen.id) : null}
              onChange={(v) => v && void update("analysisEngineId", Number(v))}
              allowDeselect={false}
              comboboxProps={{ withinPortal: false }}
            />
          )}
          <Switch
            label="Eval bar"
            checked={settings.showEvalBar}
            onChange={(e) => void update("showEvalBar", e.currentTarget.checked)}
          />
          <MoveFeedbackSwitch />
          <EngineSettingsFields phone={phone} />
          <Switch
            label="What players play"
            description="Maia's estimate for a rating"
            checked={settings.showHumanMoves}
            onChange={(e) => void update("showHumanMoves", e.currentTarget.checked)}
          />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

function LoadDialog({ opened, onClose, phone }: { opened: boolean; onClose(): void; phone: boolean }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (opened) setError(null);
  }, [opened]);
  const load = () => {
    try {
      const tree = parsePosition(text);
      const turn = positionFromFen(node(tree, ROOT).fen).turn;
      useAnalysisBoard.getState().load(tree, turn);
      setText("");
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Modal opened={opened} onClose={onClose} title="Load a position or game" centered size="lg">
      <Stack>
        {phone && (
          <Button
            variant="light"
            onClick={async () => {
              try {
                const { invoke } = await import("@tauri-apps/api/core");
                const pgn = await invoke<string>("import_pgn");
                if (pgn) {
                  setText(pgn);
                  setError(null);
                }
              } catch {
                setError("Unable to open the file. Choose a UTF-8 PGN under 1 MB.");
              }
            }}
          >
            Open PGN file
          </Button>
        )}
        <Textarea
          label="FEN or PGN"
          placeholder={
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1\n\nor a game: 1. e4 e5 2. Nf3 Nc6 …"
          }
          autosize
          minRows={4}
          maxRows={12}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          data-autofocus={phone ? undefined : true}
        />
        {error && (
          <Alert color="red" variant="light" py="xs">
            {error}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={load}>Load</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export function AnalysisPage({ gameId }: { gameId?: string }) {
  const navigate = useNavigate();
  const clearGame = useCallback(
    () => void navigate({ to: "/analysis", search: {}, replace: true }),
    [navigate],
  );
  return <AnalysisBoardPage gameId={gameId} clearGame={clearGame} />;
}

/** Also used directly on Android, where there is no desktop address bar. */
export function AnalysisBoardPage({
  gameId,
  clearGame,
  phone = false,
}: {
  phone?: boolean;
  gameId?: string;
  clearGame?: () => void;
}) {
  const board = useAnalysisBoard();
  const { tree, current, orientation } = board;
  const showMoveFeedback = useMoveFeedback();
  const settings = useSettingsStore((s) => s.settings);
  const analysis = useAnalysisStore();
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sync, setSync] = useState(0);

  const here = node(tree, current);
  const pos = useMemo(() => positionFromFen(here.fen), [here.fen]);
  const ended = gameOutcome(pos);

  // Every move of the line on the board gets its mark, even ones stepped past quickly (#92).
  const shown = movesTo(tree, current);
  const judgeLine = [...shown, ...continuation(tree, current).map((id) => node(tree, id).move?.uci ?? "")];
  useEngineHelp(true, node(tree, ROOT).fen, shown, here.fen, undefined, undefined, judgeLine);

  // "Analyse" from the Games page: open that game, then drop it from the address.
  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = fromRecord(await commands.gamesGet(gameId));
        if (cancelled) return;
        board.load(treeFromGame(loaded.game), loaded.playerColor);
        setLoadError(null);
      } catch (err) {
        if (!cancelled)
          setLoadError(`That game could not be opened: ${(err as Error).message ?? String(err)}`);
      } finally {
        if (!cancelled) clearGame?.();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gameId, clearGame, board.load]);

  // Sounds for moves on the analysis board (the line being looked at).
  const shownGame = useMemo(() => gameAt(tree, current), [tree, current]);
  useMoveSounds(shownGame);

  // Arrow keys step through the moves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      // A list's box ("Players rated") is read-only: these keys do nothing in it.
      if (target?.closest("input:not([readonly]), textarea, [role=slider], [role=dialog]")) return;
      const s = useAnalysisBoard.getState();
      const action = { ArrowLeft: s.back, ArrowRight: s.forward, Home: s.toStart, End: s.toEnd }[e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const best = analysis.fen === here.fen ? analysis.lines[0] : undefined;

  // How good each move of the tree was, for both sides, once judged (Settings: Move feedback).
  const qualityOf = useCallback(
    (id: string): MoveQuality | null => {
      const n = node(tree, id);
      if (!showMoveFeedback || !n.move || n.parent === null) return null;
      return analysis.judgements[moveKey(node(tree, n.parent).fen, n.move.uci)] ?? null;
    },
    [tree, analysis.judgements, showMoveFeedback],
  );
  // The badge sits on the square the move being looked at landed on.
  const badges = useMemo<BoardBadge[]>(() => {
    const quality = qualityOf(current);
    if (!quality || !here.move) return [];
    const label = QUALITY_LABEL[quality];
    return [{ square: here.move.to, text: label.symbol, color: label.color, name: quality }];
  }, [qualityOf, current, here.move]);
  // The coach's reason for the move looked at, right after it in the list (with move feedback).
  const coach = useMemo(() => {
    const quality = qualityOf(current);
    if (!quality || !here.move || here.parent === null) return undefined;
    const reason = coachForMove(
      analysis.evals,
      node(tree, here.parent).fen,
      here.move.uci,
      here.fen,
      quality,
    );
    return reason ? { id: current, text: reason.text, key: reason.key } : undefined;
  }, [qualityOf, current, here, tree, analysis.evals]);

  // Safety view, for the side at the bottom of the board.
  const safety = useMemo(
    () => (settings.showSafetyView ? safetyView(here.fen, orientation) : null),
    [settings.showSafetyView, here.fen, orientation],
  );
  const arrows = useMemo<BoardArrow[]>(
    () => safety?.threats.map((t) => ({ from: t.from, to: t.to, brush: "red" as const })) ?? [],
    [safety],
  );
  const marks = useMemo<SquareSvg[]>(() => safety?.free.map(freeMark) ?? [], [safety]);

  const onMove = (from: SquareName, to: SquareName) => {
    if (needsPromotion(pos, from, to)) {
      setPromotion({ from, to });
      return;
    }
    if (!board.play(`${from}${to}`)) setSync((n) => n + 1);
  };

  const inSideLine = useMemo(() => {
    for (let n = here; n.parent !== null; n = node(tree, n.parent)) {
      if (node(tree, n.parent).children[0] !== n.id) return true;
    }
    return false;
  }, [tree, here]);

  const step = (label: string, icon: ReactNode, onClick: () => void, disabled: boolean) => (
    <Tooltip label={label} openDelay={400} disabled={phone}>
      <ActionIcon variant="default" size="lg" aria-label={label} disabled={disabled} onClick={onClick}>
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  const reset = (
    <Button
      size={phone ? "compact-sm" : "xs"}
      variant={phone ? "subtle" : "filled"}
      leftSection={phone ? undefined : <IconPlus size={14} />}
      onClick={() => board.load(newTree())}
    >
      New board
    </Button>
  );
  const humans = settings.showHumanMoves && (
    <HumanMoves
      game={shownGame}
      next={here.children[0] && node(tree, here.children[0]).move?.uci}
      onPlay={board.play}
      phone={phone}
    />
  );
  const heading = (
    <>
      {" "}
      <Group justify="space-between" wrap="nowrap" className={classes.header}>
        <Title order={4}>Analysis</Title>
        <Group gap={4} wrap="nowrap">
          {phone && reset}
          <Button
            size="compact-sm"
            variant="subtle"
            leftSection={phone ? undefined : <IconFileImport size={16} />}
            onClick={() => setLoading(true)}
          >
            Load
          </Button>
          <AnalysisSettings phone={phone} />
        </Group>
      </Group>
      {loadError && (
        <Alert color="red" variant="light" m="xs" py="xs">
          {loadError}
        </Alert>
      )}
      {ended && (
        <Text size="sm" className={classes.status} data-testid="analysis-status">
          {ended.kind === "checkmate" ? "Checkmate" : ended.kind === "stalemate" ? "Stalemate" : "Draw"}: no
          moves to analyse.
        </Text>
      )}
      <EngineLines fen={here.fen} selected={null} onSelect={(line) => board.playLine(line.pv)} />
      {!phone && humans}
    </>
  );
  const navigation = (
    <Group gap={6} justify="center" data-steps="">
      {step("First move", <IconChevronsLeft size={18} />, board.toStart, current === ROOT)}
      {step("Back", <IconChevronLeft size={18} />, board.back, current === ROOT)}
      {step("Forward", <IconChevronRight size={18} />, board.forward, here.children.length === 0)}
      {step("Last move", <IconChevronsRight size={18} />, board.toEnd, here.children.length === 0)}
      <Tooltip label="Flip board" openDelay={400} disabled={phone}>
        <ActionIcon
          variant="default"
          size="lg"
          aria-label="Flip board"
          onClick={board.flip}
          ml={phone ? 0 : "sm"}
        >
          <IconArrowsUpDown size={18} />
        </ActionIcon>
      </Tooltip>
      <SafetySwitch />
    </Group>
  );
  return (
    <div className={classes.page} data-board-page="analysis">
      {phone && <div data-board-top="">{heading}</div>}
      <div className={classes.boardArea} data-board-area="">
        <div className={classes.boardFrame}>
          <Board
            fen={here.fen}
            orientation={orientation}
            turnColor={pos.turn}
            dests={ended ? new Map() : legalDests(pos)}
            lastMove={here.move ? [here.move.from, here.move.to] : undefined}
            check={checkedColor(pos)}
            coordinates={settings.boardCoordinates}
            interactive={!ended}
            syncToken={sync}
            onMove={onMove}
            badges={badges}
            arrows={arrows}
            squareSvgs={marks}
            aside={
              settings.showEvalBar ? (
                <EvalBar
                  score={best?.score ?? null}
                  turn={pos.turn}
                  orientation={orientation}
                  outcome={ended}
                />
              ) : undefined
            }
          />
        </div>
        {!phone && navigation}
      </div>

      <Paper className={classes.panel} data-board-panel="" withBorder radius={0}>
        <Stack gap={0} h="100%">
          {phone ? navigation : heading}
          <TreeMoves
            phone={phone}
            phoneAction={
              phone && here.move && <DeleteMove key={current} san={here.move.san} remove={board.removeHere} />
            }
            tree={tree}
            current={current}
            onSelect={board.select}
            qualityOf={qualityOf}
            coach={coach}
          />
          {phone && humans}
          {!phone && (
            <Group
              data-analysis-actions=""
              gap="xs"
              p="sm"
              justify="space-between"
              wrap="nowrap"
              className={classes.actions}
            >
              <Group gap="xs" wrap="nowrap">
                <Tooltip label="Make this side line the main line" openDelay={400}>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconStar size={14} />}
                    disabled={!inSideLine}
                    onClick={board.promote}
                  >
                    Main line
                  </Button>
                </Tooltip>
                <Tooltip label="Delete this move and everything after it" openDelay={400}>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconTrash size={14} />}
                    disabled={current === ROOT}
                    onClick={board.removeHere}
                  >
                    Delete
                  </Button>
                </Tooltip>
              </Group>
              {reset}
            </Group>
          )}
        </Stack>
      </Paper>

      <PromotionDialog
        opened={promotion !== null}
        color={pos.turn}
        onChoose={(role) => {
          if (promotion) board.play(`${promotion.from}${promotion.to}${ROLE_LETTER[role]}`);
          setPromotion(null);
        }}
        onCancel={() => {
          setPromotion(null);
          setSync((n) => n + 1);
        }}
      />
      <LoadDialog phone={phone} opened={loading} onClose={() => setLoading(false)} />
    </div>
  );
}
