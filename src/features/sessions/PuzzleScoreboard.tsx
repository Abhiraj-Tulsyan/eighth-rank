import { Button, Center, Drawer, Group, NativeSelect, Stack, Table, Text } from "@mantine/core";
import { IconAlertCircle, IconTrophy } from "@tabler/icons-react";
import { useState } from "react";
import { type Game, positionFromFen } from "@/features/game/game";
import { StepControls } from "@/features/learn/LearnShell";
import { MiniBoard } from "@/features/myPuzzles/MiniBoard";
import { sessionStudentName, useClassroom, usePuzzleRoom } from "./classroom";
import { roundScores } from "./puzzleRoom";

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

function ScoreTable({ round, latest }: { round: number; latest: boolean }) {
  const { people, me } = useClassroom();
  const rounds = usePuzzleRoom((s) => s.rounds);
  const scores = roundScores(
    rounds,
    round,
    people.filter((p) => p.id > 0).map((p) => p.id),
  );
  scores.sort(([a, , left], [b, , right]) => {
    if (left === right) return a - b;
    if (left === null) return 1;
    if (right === null) return -1;
    return right - left;
  });
  if (!scores.length)
    return (
      <Text size="sm" c="dimmed">
        No students to score.
      </Text>
    );
  return (
    <Table
      data-testid="round-results"
      aria-label="Puzzle results"
      layout="fixed"
      fz="sm"
      horizontalSpacing={6}
      verticalSpacing={6}
    >
      <Table.Thead>
        <Table.Tr>
          <Table.Th w={48}>Rank</Table.Th>
          <Table.Th>Student</Table.Th>
          <Table.Th ta="right" w={94}>
            {latest ? "Last puzzle" : `Puzzle ${round}`}
          </Table.Th>
          <Table.Th ta="right" w={112}>
            Session total
          </Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {scores.map(([id, points, total]) => {
          const name = sessionStudentName(people, id);
          // Equal totals share the first position in their group (1, 1, 3).
          const rank = total === null ? "—" : scores.findIndex((row) => row[2] === total) + 1;
          return (
            <Table.Tr
              key={id}
              data-testid={`round-score-${id}`}
              bg={me === id ? "var(--mantine-color-yellow-light)" : undefined}
            >
              <Table.Td>{rank}</Table.Td>
              <Table.Td>
                <Text size="sm" dir="auto" truncate title={name}>
                  {name}
                </Text>
              </Table.Td>
              <Table.Td ta="right">{points ?? "—"}</Table.Td>
              <Table.Td ta="right" fw={600}>
                {total ?? "—"}
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function RoundDetails({ round, latest }: { round: number; latest: boolean }) {
  const teacher = useClassroom((s) => s.me === 0);
  const { rounds, share } = usePuzzleRoom();
  const [review, setReview] = useState(false);
  const entry = rounds[round];
  if (!entry) return null;
  const hasPrivate = Object.values(rounds).some((r) => !r.published);
  return (
    <>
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
      {entry.solution && (
        <Button variant="default" size="xs" onClick={() => setReview(!review)}>
          {review ? "Back to scores" : "View solution"}
        </Button>
      )}
      {review && entry.solution ? (
        <Solution game={entry.solution} />
      ) : (
        <>
          {hasPrivate && (
            <Text size="xs" c="dimmed">
              {teacher
                ? "Your totals include unpublished puzzles."
                : "Only published puzzles count towards these totals."}
            </Text>
          )}
          <ScoreTable round={round} latest={latest} />
        </>
      )}
    </>
  );
}

/** The footer stays available between puzzles, while solving and on both other boards. */
export function PuzzleScoreboard() {
  const { rounds, activeResults } = usePuzzleRoom();
  const numbers = Object.keys(rounds).map(Number).reverse();
  const latest = numbers[0];
  if (!latest) return null;
  const select = (round: number | null) => usePuzzleRoom.setState({ activeResults: round });
  return (
    <>
      <Button
        size="compact-sm"
        variant="subtle"
        mr="auto"
        data-testid="session-scoreboard"
        leftSection={<IconTrophy size={16} />}
        onClick={() => select(latest)}
      >
        Puzzle scoreboard
      </Button>
      <Drawer
        opened={activeResults !== null}
        onClose={() => select(null)}
        position="right"
        size="380px"
        padding="sm"
        overlayProps={{ backgroundOpacity: 0.08 }}
        title="Puzzle results"
        closeButtonProps={{ "aria-label": "Close results" }}
      >
        {activeResults !== null && (
          <Stack gap="sm">
            <NativeSelect
              aria-label="Puzzle round"
              value={String(activeResults)}
              onChange={(e) => select(Number(e.currentTarget.value))}
              data={numbers.map((n) => ({
                value: String(n),
                label: `Puzzle ${n} · ${rounds[n]?.published ? "Published" : "! Not published"}`,
              }))}
            />
            <RoundDetails key={activeResults} round={activeResults} latest={activeResults === latest} />
          </Stack>
        )}
      </Drawer>
    </>
  );
}
