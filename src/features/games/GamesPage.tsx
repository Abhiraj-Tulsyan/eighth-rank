import { Alert, Badge, Button, Group, Modal, ScrollArea, Stack, Table, Text, Title } from "@mantine/core";
import { IconChartLine, IconCopy, IconPlayerPlay, IconTrash } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useGameStore } from "@/features/game/gameStore";
import { commands, type GameSummary } from "@/lib/bindings";
import { fromRecord } from "./savedGames";

export const PAGE_SIZE = 50;

const message = (err: unknown) =>
  typeof err === "object" && err && "message" in err ? String(err.message) : String(err);

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Saved games, newest first: continue, open, copy as PGN or delete. */
export function GamesPage() {
  const navigate = useNavigate();
  const [games, setGames] = useState<GameSummary[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<GameSummary | null>(null);

  const load = useCallback(async (offset: number) => {
    try {
      const page = await commands.gamesList(PAGE_SIZE, offset);
      setGames((prev) => (offset === 0 ? page : [...prev, ...page]));
      setMore(page.length === PAGE_SIZE);
      setError(null);
    } catch (err) {
      setError(`Your games could not be loaded: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void load(0);
  }, [load]);

  const open = async (summary: GameSummary) => {
    try {
      useGameStore.getState().loadGame(fromRecord(await commands.gamesGet(summary.id)));
      await navigate({ to: "/" });
    } catch (err) {
      setError(`That game could not be opened: ${message(err)}`);
    }
  };

  const copyPgn = async (summary: GameSummary) => {
    try {
      const record = await commands.gamesGet(summary.id);
      await navigator.clipboard.writeText(record.pgn);
      setNotice("PGN copied to the clipboard.");
    } catch (err) {
      setError(`The PGN could not be copied: ${message(err)}`);
    }
  };

  const confirmDelete = async () => {
    const target = toDelete;
    setToDelete(null);
    if (!target) return;
    try {
      await commands.gamesDelete(target.id);
      setGames((prev) => prev.filter((g) => g.id !== target.id));
    } catch (err) {
      setError(`The game could not be deleted: ${message(err)}`);
    }
  };

  return (
    <ScrollArea h="100%">
      <Stack p="lg" gap="md" maw={1000}>
        <Title order={2}>Games</Title>
        {error && (
          <Alert color="red" withCloseButton onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert color="teal" withCloseButton onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {games.length === 0 && !error ? (
          <Text c="dimmed">No games yet. Games are saved automatically as you play.</Text>
        ) : (
          <Table striped highlightOnHover aria-label="Saved games">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Played</Table.Th>
                <Table.Th>White</Table.Th>
                <Table.Th>Black</Table.Th>
                <Table.Th>Result</Table.Th>
                <Table.Th>Moves</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {games.map((g) => {
                // Rust says so: the game has an online game id (schema 6).
                const onlineGame = g.online;
                return (
                  <Table.Tr key={g.id} data-online={onlineGame || undefined}>
                    <Table.Td>
                      {when(g.updatedAt)}
                      {onlineGame && (
                        <Badge size="xs" variant="light" color="blue" ml={6} data-testid="games-online">
                          Online
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>{g.white}</Table.Td>
                    <Table.Td>{g.black}</Table.Td>
                    <Table.Td title={g.termination ?? undefined}>
                      {g.status === "in_progress" ? (
                        // An online game that stopped before its end can no longer be continued here.
                        <Badge variant="light" color={onlineGame && g.termination ? "gray" : undefined}>
                          {onlineGame && g.termination ? "Unfinished" : "In progress"}
                        </Badge>
                      ) : (
                        <Text size="sm">{g.result}</Text>
                      )}
                    </Table.Td>
                    <Table.Td>{Math.ceil(g.plyCount / 2)}</Table.Td>
                    <Table.Td>
                      <Group gap={6} justify="flex-end" wrap="nowrap">
                        {/* An online game is played from Play (Return to your online game); here it can be analysed. */}
                        {!onlineGame && (
                          <Button
                            size="compact-xs"
                            variant="light"
                            leftSection={<IconPlayerPlay size={12} />}
                            onClick={() => void open(g)}
                          >
                            {g.status === "in_progress" ? "Continue" : "Open"}
                          </Button>
                        )}
                        <Button
                          size="compact-xs"
                          variant="default"
                          leftSection={<IconChartLine size={12} />}
                          onClick={() => void navigate({ to: "/analysis", search: { game: g.id } })}
                          aria-label={`Analyse the game ${g.white} vs ${g.black}`}
                        >
                          Analyse
                        </Button>
                        <Button
                          size="compact-xs"
                          variant="default"
                          leftSection={<IconCopy size={12} />}
                          onClick={() => void copyPgn(g)}
                          aria-label={`Copy PGN of the game ${g.white} vs ${g.black}`}
                        >
                          PGN
                        </Button>
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          color="red"
                          onClick={() => setToDelete(g)}
                          aria-label={`Delete the game ${g.white} vs ${g.black}`}
                        >
                          <IconTrash size={14} />
                        </Button>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        )}
        {more && (
          <Button variant="default" onClick={() => void load(games.length)} style={{ alignSelf: "center" }}>
            Show older games
          </Button>
        )}
      </Stack>

      <Modal opened={toDelete !== null} onClose={() => setToDelete(null)} title="Delete this game?" centered>
        <Text size="sm" mb="md">
          {toDelete?.white} vs {toDelete?.black} will be deleted. This cannot be undone.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setToDelete(null)}>
            Keep it
          </Button>
          <Button color="red" onClick={() => void confirmDelete()}>
            Delete
          </Button>
        </Group>
      </Modal>
    </ScrollArea>
  );
}
