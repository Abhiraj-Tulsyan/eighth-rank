/**
 * Pieces shared by the Learn sections: the page layout (board on the left, panel
 * on the right), a board that replays a game, step buttons and keys, and
 * opening a line on the analysis board (the shared useOpenInAnalysis).
 */
import { ActionIcon, Button, Group, Loader, Paper, Tooltip } from "@mantine/core";
import {
  IconArrowLeft,
  IconArrowsUpDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconRotate,
} from "@tabler/icons-react";
import { opposite } from "chessops/util";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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

export const TouchLessons = createContext(false);

/** Keep the recovery action next to a failed step on small screens. */
export function RestartStep({ onClick }: { onClick(): void }) {
  return (
    <Button
      ml="auto"
      variant="subtle"
      size="compact-sm"
      aria-label="Start the step again"
      leftSection={<IconRotate size={16} />}
      onClick={onClick}
    >
      Restart
    </Button>
  );
}

/**
 * For a panel's ScrollArea (`viewportRef`): a new `answer` brings its reason
 * (`data-reason`, the first to the last) into view, clear of the button that
 * goes on (`data-go-on`, which stays at the bottom of the panel). A reason too
 * long for the panel shows its beginning. Nothing moves when it is in view
 * already. Only the panel scrolls, never the board, and at once: there is no
 * movement to leave out for reduced motion.
 */
export function useAnswerInView(answer: string | null): RefObject<HTMLDivElement | null> {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = panel.current;
    const reasons = [...(view?.querySelectorAll("[data-reason]") ?? [])]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.height > 0); // without a reason yet, it is an empty place for one
    const [first, last] = [reasons[0], reasons.at(-1)];
    if (answer === null || !view || !first || !last) return;
    const button = view.querySelector("[data-go-on]")?.getBoundingClientRect().height;
    const room = view.getBoundingClientRect();
    const above = first.top - room.top;
    const below = last.bottom - room.bottom + (button ? button + 8 : 0);
    if (above < 0) view.scrollTop += above;
    else if (below > 0) view.scrollTop += Math.min(above, below);
  }, [answer]);
  return panel;
}

export function LearnShell({
  board,
  heading,
  controls,
  preview = false,
  children,
}: {
  board?: ReactNode;
  heading?: ReactNode;
  preview?: boolean;
  controls?: ReactNode;
  children: ReactNode;
}) {
  const touch = useContext(TouchLessons);
  const showBoard = !touch || (!!board && !preview);
  const phoneBoard = touch && showBoard;
  return (
    <div className={classes.page} data-board-page={showBoard ? "lesson" : "list"}>
      {phoneBoard && (
        <div data-board-top="">
          {heading}
          {controls}
        </div>
      )}
      {showBoard && (
        <div className={classes.boardArea} data-board-area="">
          <div className={classes.boardFrame}>
            {board ?? <ReplayBoard game={START} ply={0} orientation="white" />}
          </div>
          {!touch && controls}
        </div>
      )}
      <Paper
        className={classes.panel}
        data-board-panel=""
        withBorder
        radius={0}
        data-testid="learn-panel"
        // An answer can bring the button that goes on, or another choice, right under the finger:
        // the second tap of a double tap would press it, unseen.
        onClickCapture={(e) => {
          const second = e.detail > 1 && (e.target as Element).closest("[data-go-on], [data-basics-choice]");
          if (second) e.stopPropagation();
        }}
      >
        {!phoneBoard && heading}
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
      <ActionIcon data-back variant="subtle" color="gray" aria-label={backLabel} onClick={onBack}>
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

/**
 * The side at the bottom of a lesson's board: the learner's own, or the other
 * one once they flip it. The next `exercise` starts from their own side again.
 */
export function useBoardSide(own: Color, exercise: string): { side: Color; flip(): void } {
  const [flipped, setFlipped] = useState<string | null>(null);
  const turned = flipped === exercise;
  return {
    side: turned ? opposite(own) : own,
    flip: () => setFlipped(turned ? null : exercise),
  };
}

/** Turns the board round: with the step buttons, or alone under a board that has none. */
export function FlipButton({
  onFlip,
  disabled = false,
  tooltipPosition,
  ml,
}: {
  onFlip(): void;
  disabled?: boolean;
  tooltipPosition?: "top" | "bottom";
  ml?: "sm";
}) {
  const touch = useContext(TouchLessons);
  return (
    <Tooltip label="Flip board" disabled={touch} openDelay={400} position={tooltipPosition}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label="Flip board"
        disabled={disabled}
        // Clicked, it does not take the focus: Enter still goes on to the next step.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onFlip}
        ml={ml}
        style={{ alignSelf: "center", flexShrink: 0 }}
      >
        <IconArrowsUpDown size={18} />
      </ActionIcon>
    </Tooltip>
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

/** First / back / forward / last, and flip. `short`: a few moves only, so without first and last. */
export function StepControls({
  ply,
  total,
  onPly,
  onFlip,
  short = false,
  tooltipPosition,
  children,
}: {
  ply: number;
  total: number;
  onPly(ply: number): void;
  onFlip?: () => void;
  short?: boolean;
  tooltipPosition?: "top" | "bottom";
  children?: ReactNode;
}) {
  const touch = useContext(TouchLessons);
  const step = (label: string, icon: ReactNode, target: number, disabled: boolean) => (
    <Tooltip label={label} disabled={touch} openDelay={400} position={tooltipPosition}>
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
    <Group gap={children ? 4 : 6} justify="center">
      {!short && step("First move", <IconChevronsLeft size={18} />, 0, ply <= 0)}
      {step("Back", <IconChevronLeft size={18} />, ply - 1, ply <= 0)}
      {step("Forward", <IconChevronRight size={18} />, ply + 1, ply >= total)}
      {!short && step("Last move", <IconChevronsRight size={18} />, total, ply >= total)}
      {onFlip && <FlipButton onFlip={onFlip} tooltipPosition={tooltipPosition} ml="sm" />}
      {children}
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

/** Opens a game on the analysis board ("Analyse"), shared with Play and Puzzles. */
export { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";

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
