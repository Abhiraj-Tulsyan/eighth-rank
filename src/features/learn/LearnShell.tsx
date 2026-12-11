/**
 * Pieces shared by the Learn tabs: the page layout (board on the left, panel
 * on the right), a board that replays a game, step buttons and keys, and
 * opening a line on the analysis board.
 */
import { ActionIcon, Group, Loader, Paper, Tooltip } from "@mantine/core";
import {
  IconArrowLeft,
  IconArrowsUpDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { treeFromGame } from "@/features/analysis/tree";
import { Board } from "@/features/board/Board";
import {
  type Color,
  checkedColor,
  type Game,
  INITIAL_FEN,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import classes from "./LearnPage.module.css";
import type { DataLoader } from "./loadOnce";

/** The starting position, shown while nothing is picked. */
export const START: Game = { startFen: INITIAL_FEN, moves: [] };

export function LearnShell({
  tabs,
  board,
  controls,
  children,
}: {
  tabs: ReactNode;
  board: ReactNode;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>{board}</div>
        {controls}
      </div>
      <Paper className={classes.panel} withBorder radius={0} data-testid="learn-panel">
        <div className={classes.tabs}>{tabs}</div>
        {children}
      </Paper>
    </div>
  );
}

/** A panel header with a back button. */
export function PanelHeader({
  title,
  backLabel,
  onBack,
  right,
}: {
  title: ReactNode;
  backLabel: string;
  onBack(): void;
  right?: ReactNode;
}) {
  return (
    <div className={classes.header}>
      <ActionIcon variant="subtle" color="gray" aria-label={backLabel} onClick={onBack}>
        <IconArrowLeft size={18} />
      </ActionIcon>
      <div className={classes.headerTitle}>{title}</div>
      {right}
    </div>
  );
}

export function Loading() {
  return (
    <div className={classes.loading}>
      <Loader size="sm" />
    </div>
  );
}

const NO_DESTS = new Map<SquareName, SquareName[]>();

/** The position after the first `ply` moves of `game`, shown on a board nobody can move on. */
export function ReplayBoard({ game, ply, orientation }: { game: Game; ply: number; orientation: Color }) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const move = game.moves[ply - 1];
  const fen = move?.fenAfter ?? game.startFen;
  const pos = positionFromFen(fen);
  // Stepping forward plays the move's sound, as on the analysis board.
  const shown = useMemo(() => ({ startFen: game.startFen, moves: game.moves.slice(0, ply) }), [game, ply]);
  useMoveSounds(shown);
  return (
    <Board
      fen={fen}
      orientation={orientation}
      turnColor={pos.turn}
      dests={NO_DESTS}
      lastMove={move ? [move.from, move.to] : undefined}
      check={checkedColor(pos)}
      coordinates={coordinates}
      interactive={false}
      syncToken={0}
      onMove={() => undefined}
    />
  );
}

/** First / back / forward / last, and flip. */
export function StepControls({
  ply,
  total,
  onPly,
  onFlip,
}: {
  ply: number;
  total: number;
  onPly(ply: number): void;
  onFlip?: () => void;
}) {
  const step = (label: string, icon: ReactNode, target: number, disabled: boolean) => (
    <Tooltip label={label} openDelay={400}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label={label}
        disabled={disabled}
        onClick={() => onPly(target)}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );
  return (
    <Group gap={6} justify="center">
      {step("First move", <IconChevronsLeft size={18} />, 0, ply <= 0)}
      {step("Back", <IconChevronLeft size={18} />, ply - 1, ply <= 0)}
      {step("Forward", <IconChevronRight size={18} />, ply + 1, ply >= total)}
      {step("Last move", <IconChevronsRight size={18} />, total, ply >= total)}
      {onFlip && (
        <Tooltip label="Flip board" openDelay={400}>
          <ActionIcon variant="default" size="lg" aria-label="Flip board" onClick={onFlip} ml="sm">
            <IconArrowsUpDown size={18} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/**
 * Arrow keys step through the moves (Home and End jump to the ends) while
 * `enabled`; keys typed into a field or a dialog are left alone.
 */
export function useStepKeys(
  enabled: boolean,
  ply: number,
  total: number,
  onPly: (ply: number) => void,
): void {
  const latest = useRef({ ply, total, onPly });
  latest.current = { ply, total, onPly };
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [role=slider], [role=dialog]")) return;
      const { ply, total, onPly } = latest.current;
      const to = { ArrowLeft: ply - 1, ArrowRight: ply + 1, Home: 0, End: total }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      onPly(Math.max(0, Math.min(total, to)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/** Opens `game` on the analysis board at the position after `ply` moves, and goes there. */
export function useOpenInAnalysis(): (game: Game, ply: number, orientation: Color) => void {
  const navigate = useNavigate();
  return useCallback(
    (game, ply, orientation) => {
      const current = game.moves
        .slice(0, ply)
        .map((m) => m.uci)
        .join(" ");
      useAnalysisBoard.getState().load(treeFromGame(game), orientation, current);
      void navigate({ to: "/analysis" });
    },
    [navigate],
  );
}

/** The loader's data: at once if it was loaded before, else once it has loaded. */
export function useLoaded<T>(load: DataLoader<T>): { data: T | null; error: string | null } {
  const [state, setState] = useState<{ data: T | null; error: string | null }>(() => ({
    data: load.current(),
    error: null,
  }));
  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => !cancelled && setState({ data, error: null }),
      (err: unknown) => !cancelled && setState({ data: null, error: (err as Error).message ?? String(err) }),
    );
    return () => {
      cancelled = true;
    };
  }, [load]);
  return state;
}
