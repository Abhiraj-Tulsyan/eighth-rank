import { Button, Center, Group, Modal, NativeSelect, Stack, Table, Text } from "@mantine/core";
import { IconAlertCircle, IconTrophy } from "@tabler/icons-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { solutionGame } from "@/features/customPuzzles/solution";
import { type Game, positionFromFen } from "@/features/game/game";
import { StepControls } from "@/features/learn/LearnShell";
import { MiniBoard } from "@/features/myPuzzles/MiniBoard";
import { sessionStudentName, useClassroom, usePuzzleRoom } from "./classroom";
import styles from "./PuzzleScoreboard.module.css";
import { puzzleTime, roundScores } from "./puzzleRoom";

function Solution({ game }: { game: Game }) {
  const [ply, setPly] = useState(0);
  const last = game.moves[ply - 1];
  return (
    <Stack gap="xs">
      <Center>
        <MiniBoard
          label="Revealed puzzle solution"
          orientation={positionFromFen(game.startFen).turn}
          fen={last?.fenAfter ?? game.startFen}
          lastMove={last?.uci}
          size={248}
        />
      </Center>
      <StepControls ply={ply} total={game.moves.length} onPly={setPly} />
      <Text size="sm" ta="center">
        {last?.san ?? "Starting position"}
      </Text>
    </Stack>
  );
}

function ScoreTable({
  round,
  details,
  select,
}: {
  round: number;
  details: boolean;
  select(n: number): void;
}) {
  const { people, me } = useClassroom();
  const { rounds, former } = usePuzzleRoom();
  const scroller = useRef<HTMLDivElement>(null);
  // Reveal the selected puzzle between the sticky name and total, without
  // moving the page or snapping back while someone browses earlier scores.
  useLayoutEffect(() => {
    const el = scroller.current;
    const selected = el?.querySelector<HTMLElement>(`th[data-round="${round}"]`);
    if (!el || !selected) return;
    const cells = selected.closest("tr")?.cells;
    const name = cells?.[1];
    const total = cells?.[cells.length - 1];
    if (!name || !total) return;
    const left = selected.offsetLeft - name.offsetWidth;
    const right = selected.offsetLeft + selected.offsetWidth + total.offsetWidth - el.clientWidth;
    if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left);
    else if (right > el.scrollLeft) el.scrollLeft = right;
  }, [round]);
  // A live seat can have no scores yet. A scored seat can have left.
  // Never depend on the current roster to reconstruct a completed round.
  const students = new Map(people.filter((p) => p.id > 0).map((p) => [p.id, p]));
  const numbers = Object.keys(rounds).map(Number);
  const columns = numbers.map((n) => {
    const scores = rounds[n]?.scores;
    for (const [id] of scores ?? []) {
      if (!students.has(id)) students.set(id, { id, name: former[id] ?? null });
    }
    return { n, points: scores ? new Map(scores) : null };
  });
  const names = [...students.values()];
  const scores = roundScores(rounds, round, [...students.keys()]);
  scores.sort(([a, , left], [b, , right]) => (right ?? 0) - (left ?? 0) || a - b);
  if (!scores.length)
    return (
      <Text size="sm" c="dimmed">
        No students to score.
      </Text>
    );
  return (
    <div ref={scroller} className={styles.scroll} data-testid="score-scroll">
      <Table
        className={styles.table}
        data-testid="round-results"
        aria-label="Puzzle results"
        data-student={me !== 0 || undefined}
        fz="sm"
        horizontalSpacing={10}
        verticalSpacing={9}
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Rank</Table.Th>
            <Table.Th>Student</Table.Th>
            {details && (
              <>
                <Table.Th>Result</Table.Th>
                {["Attempts", "Mistakes", "Hints", "Time"].map((label) => (
                  <Table.Th key={label} ta="right">
                    {label}
                  </Table.Th>
                ))}
              </>
            )}
            {numbers.map((n) => (
              <Table.Th key={n} ta="right" data-round={n} data-selected={n === round || undefined}>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  onClick={() => select(n)}
                  aria-pressed={n === round}
                  color={rounds[n]?.published ? "teal" : "orange"}
                  title={rounds[n]?.published ? "Published" : "Results not published"}
                  rightSection={!rounds[n]?.published && <IconAlertCircle size={14} />}
                >
                  Puzzle {n}
                </Button>
              </Table.Th>
            ))}
            <Table.Th ta="right">Session total</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {scores.map(([id, , total]) => {
            const name = sessionStudentName(names, id);
            const rank = total === null ? "—" : scores.findIndex((row) => row[2] === total) + 1;
            const info = rounds[round]?.details?.[id];
            const first = columns.find(({ points }) => points?.has(id))?.n ?? Infinity;
            const absent = (n: number) => (n < first ? "Joined later" : "Left");
            return (
              <Table.Tr key={id} data-testid={`round-score-${id}`} data-me={me === id || undefined}>
                <Table.Td>{rank}</Table.Td>
                <Table.Td>
                  <Text size="sm" dir="auto" truncate maw={160} title={name}>
                    {name}
                  </Text>
                </Table.Td>
                {details && (
                  <>
                    <Table.Td c={info && info.elapsed !== null ? "teal.8" : undefined}>
                      {info?.result ?? absent(round)}
                    </Table.Td>
                    <Table.Td ta="right">{info?.attempts ?? "—"}</Table.Td>
                    <Table.Td ta="right">{info?.mistakes ?? "—"}</Table.Td>
                    <Table.Td ta="right">{info?.hints ?? "—"}</Table.Td>
                    <Table.Td ta="right">
                      {info && info.elapsed !== null ? puzzleTime(info.elapsed) : "—"}
                    </Table.Td>
                  </>
                )}
                {columns.map(({ n, points }) => (
                  <Table.Td key={n} ta="right" title={points && !points.has(id) ? absent(n) : undefined}>
                    {points ? (points.get(id) ?? 0) : "—"}
                  </Table.Td>
                ))}
                <Table.Td ta="right" fw={700}>
                  {total ?? "—"}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function ScoreboardContent({ round }: { round: number }) {
  const teacher = useClassroom((s) => s.me === 0);
  const { rounds, share, shareSolution } = usePuzzleRoom();
  const [details, setDetails] = useState(false);
  const [review, setReview] = useState(false);
  const entry = rounds[round];
  const solution = entry?.solution;
  const game = useMemo(
    () => (review && solution ? solutionGame(solution.fen, solution.line.split(" ")) : null),
    [solution, review],
  );
  if (!entry) return null;
  const select = (n: number) => {
    usePuzzleRoom.setState({ activeResults: n });
    setReview(false);
  };
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <NativeSelect
          aria-label="Puzzle round"
          value={String(round)}
          onChange={(e) => select(Number(e.currentTarget.value))}
          data={Object.keys(rounds)
            .map(Number)
            .reverse()
            .map((n) => ({
              value: String(n),
              label: `Puzzle ${n} · ${rounds[n]?.published ? "Published" : "! Not published"}`,
            }))}
        />
        {teacher && !review && (
          <Button
            size="xs"
            variant="default"
            data-testid="score-details"
            aria-pressed={details}
            onClick={() => setDetails(!details)}
          >
            {details ? "Hide details" : "Show details"}
          </Button>
        )}
        {!entry.published && (
          <Group gap={5} c="orange.8" role="status">
            <IconAlertCircle size={16} />
            <Text size="sm">Results not published</Text>
          </Group>
        )}
        {teacher && !entry.published && (
          <Button size="xs" data-testid="publish-selected" onClick={() => share(round)}>
            Publish scores
          </Button>
        )}
        <Group gap="xs" ml="auto">
          {!entry.revealed && (
            <Text size="sm" c="dimmed">
              Solution not shared
            </Text>
          )}
          {solution && (
            <Button variant="default" size="xs" onClick={() => setReview(!review)}>
              {review ? "Back to scores" : "View solution"}
            </Button>
          )}
          {teacher && !entry.revealed && solution && (
            <Button
              size="xs"
              variant="light"
              data-testid="share-solution"
              onClick={() => shareSolution(round)}
            >
              Share solution
            </Button>
          )}
        </Group>
      </Group>
      {game ? (
        <Solution key={round} game={game} />
      ) : (
        <>
          <ScoreTable round={round} details={teacher && details} select={select} />
          {Object.values(rounds).some((r) => !r.published) && (
            <Text size="xs" c="dimmed">
              {teacher
                ? "Your totals include unpublished puzzles."
                : "Only published puzzles count towards these totals."}
            </Text>
          )}
        </>
      )}
    </Stack>
  );
}

/** The footer stays available between puzzles, while solving and on both other boards. */
export function PuzzleScoreboard() {
  const { rounds, activeResults } = usePuzzleRoom();
  const teacher = useClassroom((s) => s.me === 0);
  const numbers = Object.keys(rounds);
  const latest = Number(numbers.at(-1));
  if (!latest) return null;
  const published = Object.values(rounds).filter((r) => r.published).length;
  return (
    <>
      <Button
        size="compact-sm"
        variant="subtle"
        mr="auto"
        data-testid="session-scoreboard"
        leftSection={<IconTrophy size={16} />}
        onClick={() => usePuzzleRoom.setState({ activeResults: latest })}
      >
        Puzzle scoreboard
      </Button>
      <Modal
        centered
        opened={activeResults !== null}
        onClose={() => usePuzzleRoom.setState({ activeResults: null })}
        size={teacher ? "min(1080px, calc(100vw - 40px))" : "min(760px, 100vw)"}
        className={teacher ? undefined : styles.studentModal}
        overlayProps={{ backgroundOpacity: 0.25 }}
        title={
          <Group component="span" gap="sm">
            <Text component="span" fw={650} size="lg">
              Puzzle results
            </Text>
            <Text component="span" size="sm" c="dimmed" data-testid="published-count">
              {published}/{numbers.length} published
            </Text>
          </Group>
        }
        closeButtonProps={{ "aria-label": "Close results" }}
      >
        {activeResults !== null && <ScoreboardContent round={activeResults} />}
      </Modal>
    </>
  );
}
