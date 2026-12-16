import {
  Button,
  Center,
  Group,
  Modal,
  NativeSelect,
  SegmentedControl,
  Stack,
  Table,
  Text,
} from "@mantine/core";
import { IconAlertCircle, IconTrophy } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { solutionGame } from "@/features/customPuzzles/solution";
import { type Game, positionFromFen } from "@/features/game/game";
import { StepControls } from "@/features/learn/LearnShell";
import { MiniBoard } from "@/features/myPuzzles/MiniBoard";
import { sessionStudentName, useClassroom, usePuzzleRoom } from "./classroom";
import styles from "./PuzzleScoreboard.module.css";
import { puzzleDetails, puzzleTime, roundScores } from "./puzzleRoom";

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

type View = "details" | "all";
function ScoreTable({ round, all, select }: { round: number; all: boolean; select(n: number): void }) {
  const { people, me } = useClassroom();
  const rounds = usePuzzleRoom((s) => s.rounds);
  const scores = roundScores(
    rounds,
    round,
    people.filter((p) => p.id > 0).map((p) => p.id),
  );
  scores.sort(([a, , left], [b, , right]) => (right ?? 0) - (left ?? 0) || a - b);
  if (!scores.length)
    return (
      <Text size="sm" c="dimmed">
        No students to score.
      </Text>
    );
  const numbers = Object.keys(rounds).map(Number);
  const selected = rounds[round]?.scores;
  return (
    <div className={styles.scroll} data-testid="score-scroll">
      <Table
        className={styles.table}
        data-testid="round-results"
        aria-label="Puzzle results"
        fz="sm"
        horizontalSpacing={10}
        verticalSpacing={9}
      >
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Rank</Table.Th>
            <Table.Th>Student</Table.Th>
            {all ? (
              numbers.map((n) => (
                <Table.Th key={n} ta="right">
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    onClick={() => select(n)}
                    color={rounds[n]?.published ? "teal" : "orange"}
                    title={rounds[n]?.published ? "Published" : "Results not published"}
                    rightSection={!rounds[n]?.published && <IconAlertCircle size={14} />}
                  >
                    Puzzle {n}
                  </Button>
                </Table.Th>
              ))
            ) : (
              <>
                <Table.Th>Result</Table.Th>
                {["Attempts", "Mistakes", "Hints", "Time", `Puzzle ${round}`].map((label) => (
                  <Table.Th key={label} ta="right">
                    {label}
                  </Table.Th>
                ))}
              </>
            )}
            <Table.Th ta="right">Session total</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {scores.map(([id, points, total]) => {
            const name = sessionStudentName(people, id);
            const rank = total === null ? "—" : scores.findIndex((row) => row[2] === total) + 1;
            const row = selected?.find((r) => r[0] === id);
            const info = row && puzzleDetails(row);
            return (
              <Table.Tr key={id} data-testid={`round-score-${id}`} data-me={me === id || undefined}>
                <Table.Td>{rank}</Table.Td>
                <Table.Td>
                  <Text size="sm" dir="auto" truncate maw={160} title={name}>
                    {name}
                  </Text>
                </Table.Td>
                {all ? (
                  numbers.map((n) => {
                    const results = rounds[n]?.scores;
                    const result = results?.find((r) => r[0] === id);
                    return (
                      <Table.Td key={n} ta="right" title={results && !result ? "Joined later" : undefined}>
                        {result ? puzzleDetails(result).points : results ? 0 : "—"}
                      </Table.Td>
                    );
                  })
                ) : (
                  <>
                    <Table.Td c={info && info.elapsed !== null ? "teal.8" : undefined}>
                      {info?.result ?? (selected ? "Joined later" : "—")}
                    </Table.Td>
                    <Table.Td ta="right">{info?.attempts ?? "—"}</Table.Td>
                    <Table.Td ta="right">{info?.mistakes ?? "—"}</Table.Td>
                    <Table.Td ta="right">{info?.hints ?? "—"}</Table.Td>
                    <Table.Td ta="right">
                      {info && info.elapsed !== null ? puzzleTime(info.elapsed) : "—"}
                    </Table.Td>
                    <Table.Td ta="right">{points ?? "—"}</Table.Td>
                  </>
                )}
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
  const [view, setView] = useState<View>("details");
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
    setView("details");
  };
  const all = view === "all";
  return (
    <Stack gap="sm">
      <Group justify="space-between" gap="xs">
        <SegmentedControl
          aria-label="Scoreboard view"
          value={view}
          onChange={(v) => {
            setReview(false);
            setView(v as View);
          }}
          data={[
            { label: "Puzzle details", value: "details" },
            { label: "All puzzles", value: "all" },
          ]}
        />
        {!all && (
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
        )}
      </Group>
      {!all && (
        <Group gap="xs">
          {!entry.published && (
            <Group gap={5} c="orange.8" role="status">
              <IconAlertCircle size={16} />
              <Text size="sm">Results not published</Text>
            </Group>
          )}
          {teacher && !entry.published && (
            <Button size="xs" data-testid="publish-selected" onClick={() => share(round)}>
              Publish results for puzzle {round}
            </Button>
          )}
          <Group gap="xs" ml="auto">
            {!entry.revealed && (
              <Text size="sm" c="dimmed">
                Solution not revealed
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
                Reveal to students
              </Button>
            )}
          </Group>
        </Group>
      )}
      {game ? (
        <Solution key={round} game={game} />
      ) : (
        <>
          <ScoreTable round={round} all={all} select={select} />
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
        size="min(1080px, calc(100vw - 40px))"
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
