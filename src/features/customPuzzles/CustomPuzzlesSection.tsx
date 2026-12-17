/**
 * Puzzles → Made by you, in two views (as Learn goes from a list to a lesson):
 * - the list: "Your puzzles", newest first, each with a menu (Edit, Delete),
 *   and New puzzle, which opens the editor (PuzzleEditor.tsx);
 * - one puzzle to solve: back to the list, its menu, the task, Hint and Show
 *   solution (right or wrong per move, the replies played for you), and
 *   Try again once it is over.
 * The board shows the puzzle open, or in the list the one chosen last (at
 * first the newest); a move on it opens that puzzle.
 */
import { ActionIcon, Alert, Badge, Button, Group, Menu, Paper, Stack, Text, Title } from "@mantine/core";
import {
  IconArrowLeft,
  IconBulb,
  IconChartLine,
  IconDots,
  IconEye,
  IconPencil,
  IconPlus,
  IconRepeat,
  IconTrash,
} from "@tabler/icons-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import type { SquareName } from "@/features/game/game";
import { hintButtonLabel } from "@/features/game/hint";
import learn from "@/features/learn/LearnPage.module.css";
import { longDate } from "@/features/myPuzzles/days";
import {
  PuzzleBoard,
  PuzzleFeedback,
  type PuzzlePlay,
  PuzzleSteps,
  usePuzzlePlay,
} from "@/features/puzzles/PuzzlePlayer";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import type { Puzzle } from "@/lib/bindings";
import own from "./CustomPuzzles.module.css";
import { type CustomPuzzle, useCustomPuzzlesStore } from "./customPuzzlesStore";
import { PuzzleEditor } from "./PuzzleEditor";
import { storedProblem } from "./puzzleFormat";

const store = useCustomPuzzlesStore.getState;

/** The puzzle as the puzzle player plays it (it opens with your move). */
function playable(p: CustomPuzzle): Puzzle {
  return { id: p.id, fen: p.fen, moves: [...p.solution.line], rating: 0, themes: [] };
}

/** "White to play · 2 moves": the side to solve and how many moves of theirs the solution has. */
export function puzzleSummary(p: CustomPuzzle): string {
  const yours = Math.ceil(p.solution.line.length / 2);
  return `${p.side === "white" ? "White" : "Black"} to play · ${yours} ${yours === 1 ? "move" : "moves"}`;
}

type CollectionProps = { tabs: ReactNode; phone?: boolean };
export function CustomPuzzlesSection({ tabs, phone = false }: CollectionProps) {
  const editing = useCustomPuzzlesStore((s) => s.draft !== null);
  return editing ? <PuzzleEditor tabs={tabs} phone={phone} /> : <MadePuzzles tabs={tabs} phone={phone} />;
}

function MadePuzzles({ tabs, phone = false }: CollectionProps) {
  const puzzles = useCustomPuzzlesStore((s) => s.puzzles);
  const loadError = useCustomPuzzlesStore((s) => s.loadError);
  const trying = useCustomPuzzlesStore((s) => s.trying);
  const view = useCustomPuzzlesStore((s) => s.view);
  const play = usePuzzlePlay();

  useEffect(() => {
    void store().load();
  }, []);

  const current = puzzles?.find((p) => p.id === trying) ?? null;
  // Checked by the rules once per puzzle shown, not on every move.
  const problem = useMemo(() => (current ? storedProblem(current) : null), [current]);
  const { start } = play;
  // A new puzzle on the board whenever another one is chosen, or this one was changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the puzzle's id and version decide
  useEffect(() => {
    start(current && !problem ? playable(current) : null, "yours");
  }, [current?.id, current?.updatedAt, problem, start]);

  const solving = view === "solve" && current !== null;
  // In the list, a move on the board opens the puzzle it shows (and counts).
  const board: PuzzlePlay = solving
    ? play
    : {
        ...play,
        onMove: (from: SquareName, to: SquareName) => {
          if (current) store().open(current.id);
          play.onMove(from, to);
        },
      };

  return (
    <div className={classes.page}>
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <PuzzleBoard play={board} />
        </div>
      </div>

      <Paper className={`${classes.panel} ${own.panel}`} withBorder radius={0} data-testid="custom-puzzles">
        {tabs}
        {solving ? (
          <SolveView
            phone={phone}
            puzzle={current}
            problem={problem}
            play={play}
            onBack={() => {
              store().showList();
              // The board shows the puzzle from its start again.
              if (!problem) start(playable(current), "yours");
            }}
          />
        ) : (
          <ListView puzzles={puzzles} loadError={loadError} trying={trying} />
        )}
      </Paper>
    </div>
  );
}

/** Your puzzles, newest first: one click opens a puzzle; New puzzle opens the editor. */
function ListView({
  puzzles,
  loadError,
  trying,
}: {
  puzzles: CustomPuzzle[] | null;
  loadError: string | null;
  trying: string | null;
}) {
  const empty = puzzles?.length === 0;
  return (
    <>
      <div className={learn.header} data-testid="custom-puzzles-header">
        <Text className={learn.headerTitle} size="sm" fw={600} data-testid="custom-puzzles-title">
          {puzzles?.length ? `Your puzzles (${puzzles.length})` : "Your puzzles"}
        </Text>
        {!empty && (
          <Button
            size="compact-sm"
            variant="light"
            leftSection={<IconPlus size={14} />}
            onClick={() => store().startNew()}
            data-testid="new-puzzle"
          >
            New puzzle
          </Button>
        )}
      </div>
      <div className={own.content}>
        {loadError && (
          <Alert color="red" variant="light" py="xs" m="sm">
            {loadError}
          </Alert>
        )}
        {puzzles === null && (
          <Text size="sm" c="dimmed" p="sm">
            Loading your puzzles…
          </Text>
        )}
        {empty && !loadError && (
          <Stack gap="sm" p="md" align="flex-start" data-testid="custom-puzzles-empty">
            <Text size="sm">
              No puzzles yet. Set up a position, play its solution and give it a name: it stays here to solve
              again.
            </Text>
            <Button
              size="xs"
              leftSection={<IconPlus size={14} />}
              onClick={() => store().startNew()}
              data-testid="new-puzzle"
            >
              New puzzle
            </Button>
          </Stack>
        )}
        {puzzles && puzzles.length > 0 && (
          <ul aria-label="Puzzles you made" className={own.list}>
            {puzzles.map((p) => (
              <li
                key={p.id}
                className={own.row}
                data-current={trying === p.id || undefined}
                data-testid="custom-puzzle-row"
              >
                <button
                  type="button"
                  className={own.rowOpen}
                  aria-label={p.name}
                  onClick={() => store().open(p.id)}
                >
                  <span className={own.rowMain}>
                    <Text component="span" size="sm" fw={500} truncate display="block">
                      {p.name}
                    </Text>
                    <Text component="span" size="xs" c="dimmed" truncate display="block">
                      {puzzleSummary(p)}
                    </Text>
                  </span>
                  <Text component="span" size="xs" c="dimmed" className={own.date}>
                    {longDate(p.createdAt)}
                  </Text>
                </button>
                <PuzzleMenu puzzle={p} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/** One puzzle to solve: back to the list, its menu, the task, the hint and the solution. */
function SolveView({
  phone,
  puzzle,
  problem,
  play,
  onBack,
}: {
  phone: boolean;
  puzzle: CustomPuzzle;
  problem: string | null;
  play: PuzzlePlay;
  onBack(): void;
}) {
  const saved = useCustomPuzzlesStore((s) => s.saved === puzzle.id);
  const openInAnalysis = useOpenInAnalysis();
  const { session, finished, yourTurn } = play;
  return (
    <>
      <div className={learn.header}>
        <Button
          size="compact-sm"
          variant="subtle"
          color="gray"
          leftSection={<IconArrowLeft size={16} />}
          onClick={onBack}
          className={own.back}
        >
          Your puzzles
        </Button>
        <span className={learn.headerTitle} />
        <PuzzleMenu puzzle={puzzle} />
      </div>
      <div className={own.content}>
        <Stack gap="sm" p="sm" data-testid="custom-puzzle">
          <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
            <Title order={4} className={own.name} data-testid="custom-puzzle-name">
              {puzzle.name}
            </Title>
            <Badge variant="light" color="gray" style={{ flexShrink: 0 }} mt={3}>
              {puzzle.side === "white" ? "White to play" : "Black to play"}
            </Badge>
          </Group>
          {saved && (
            <Text size="sm" c="teal" fw={600} data-testid="custom-puzzle-saved">
              Saved. Try it now.
            </Text>
          )}
          {problem ? (
            <Alert color="orange" variant="light" py="xs" data-testid="custom-puzzle-problem">
              This puzzle cannot be opened. {problem}
            </Alert>
          ) : (
            session && (
              <Stack gap={4}>
                <PuzzleFeedback play={play} compact={phone} />
              </Stack>
            )
          )}
          {session && finished && <PuzzleSteps game={session.game} ply={play.ply} onPly={play.showPly} />}
          {session && (
            <Group gap="xs">
              {finished ? (
                <>
                  <Button
                    size="xs"
                    leftSection={<IconRepeat size={14} />}
                    onClick={() => play.start(playable(puzzle), "yours")}
                  >
                    Try again
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconChartLine size={14} />}
                    onClick={() => openInAnalysis(session.game, session.game.moves.length, session.you)}
                  >
                    Analyse
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconBulb size={14} />}
                    disabled={!yourTurn || play.hintStep === 2}
                    onClick={play.showHint}
                  >
                    {hintButtonLabel(play.hintStep)}
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconEye size={14} />}
                    onClick={play.revealSolution}
                  >
                    Solution
                  </Button>
                </>
              )}
            </Group>
          )}
          {puzzle.note && (
            <Text size="sm" className={own.note} data-testid="custom-puzzle-note">
              {puzzle.note}
            </Text>
          )}
        </Stack>
      </div>
    </>
  );
}

/**
 * A puzzle's "⋯" menu: Edit (not for a puzzle this version cannot open) and
 * Delete, which asks first, in the menu itself.
 */
function PuzzleMenu({ puzzle }: { puzzle: CustomPuzzle }) {
  const [opened, setOpened] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const close = () => {
    setOpened(false);
    setConfirming(false);
  };
  return (
    <Menu
      position="bottom-end"
      shadow="md"
      withArrow
      opened={opened}
      onChange={(open) => (open ? setOpened(true) : close())}
    >
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label="Puzzle menu" className={own.menuButton}>
          <IconDots size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {confirming ? (
          <Stack gap={8} p={8} data-testid="delete-confirm">
            <Text size="sm" fw={600}>
              Are you sure?
            </Text>
            {/* Keep on the left, under where Delete was clicked: a double click never deletes. */}
            <Group gap="xs" wrap="nowrap">
              <Button size="xs" variant="default" onClick={close}>
                Keep
              </Button>
              <Button
                size="xs"
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={() => {
                  close();
                  void store().remove(puzzle.id);
                }}
              >
                Delete
              </Button>
            </Group>
          </Stack>
        ) : (
          <MenuItems puzzle={puzzle} onDelete={() => setConfirming(true)} />
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Edit and Delete; the puzzle is checked by the rules only when its menu opens. */
function MenuItems({ puzzle, onDelete }: { puzzle: CustomPuzzle; onDelete(): void }) {
  const canEdit = useMemo(() => storedProblem(puzzle) === null, [puzzle]);
  return (
    <>
      {canEdit && (
        <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => store().edit(puzzle)}>
          Edit
        </Menu.Item>
      )}
      <Menu.Item
        color="red"
        leftSection={<IconTrash size={14} />}
        closeMenuOnClick={false}
        onClick={onDelete}
      >
        Delete
      </Menu.Item>
    </>
  );
}
