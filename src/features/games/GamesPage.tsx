import {
  Alert,
  Badge,
  Button,
  CloseButton,
  Group,
  Modal,
  ScrollArea,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue, useMediaQuery } from "@mantine/hooks";
import { IconChartLine, IconCopy, IconPlayerPlay, IconSearch, IconTrash } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useGameStore } from "@/features/game/gameStore";
import { commands, type GameSummary } from "@/lib/bindings";
import { copyText } from "@/lib/clipboard";
import { fromRecord } from "./savedGames";

export const PAGE_SIZE = 50;

const message = (err: unknown) =>
  typeof err === "object" && err && "message" in err ? String(err.message) : String(err);

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** How an id is shown: its last 8 characters (a game id starts with the time, the same for games
 * saved in the same minute; its end is random). */
export const shortId = (id: string): string => `…${id.slice(-8)}`;

/** One of a game's ids, short ("online …c55ad015"): the whole id on hover; a click copies it. */
function IdLine({
  id,
  label,
  what,
  testId,
  onCopied,
}: {
  id: string;
  label: string;
  what: string;
  testId: string;
  onCopied(ok: boolean): void;
}) {
  return (
    <Tooltip label={id} withArrow openDelay={300} ff="monospace">
      <UnstyledButton
        onClick={() =>
          copyText(id).then(
            () => onCopied(true),
            () => onCopied(false),
          )
        }
        aria-label={`Copy the ${what} ${id}`}
        data-testid={testId}
      >
        <Text size="xs" c="dimmed">
          {label}{" "}
          <Text span inherit ff="monospace">
            {shortId(id)}
          </Text>
        </Text>
      </UnstyledButton>
    </Tooltip>
  );
}

/** Saved games, newest first: continue, open, copy as PGN or delete; search by name or id. */
export function GamesPage() {
  const navigate = useNavigate();
  const [games, setGames] = useState<GameSummary[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<GameSummary | null>(null);
  const [search, setSearch] = useState("");
  // Whether there is no game at all (known from a list without a search): only then no search box,
  // so the box never disappears while a search finds nothing or is being cleared.
  const [noGames, setNoGames] = useState<boolean | null>(null);
  // Looked for a moment after typing stops; blank is every game.
  const [query] = useDebouncedValue(search.trim(), 250);
  // Only the answer to the latest request is shown (an older search can answer last).
  const latest = useRef(0);
  // The buttons of a row stay on one line, unless the window is small.
  const wide = useMediaQuery("(min-width: 1200px)");

  const load = useCallback(async (offset: number, wanted: string) => {
    const asked = ++latest.current;
    try {
      const page = await commands.gamesList(PAGE_SIZE, offset, wanted || null, null);
      if (asked !== latest.current) return;
      if (offset === 0 && !wanted) setNoGames(page.length === 0);
      setGames((prev) => (offset === 0 ? page : [...prev, ...page]));
      setMore(page.length === PAGE_SIZE);
      setError(null);
    } catch (err) {
      if (asked !== latest.current) return;
      setError(`Your games could not be loaded: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void load(0, query);
  }, [load, query]);

  const copied = (what: string) => (ok: boolean) => {
    if (ok) setNotice(`${what} copied.`);
    else setError(`The ${what.charAt(0).toLowerCase()}${what.slice(1)} could not be copied.`);
  };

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
      <Stack p="lg" gap="md" maw={1280}>
        <Title order={2}>Games</Title>
        {noGames === false && (
          <TextInput
            placeholder="Search by name or id"
            aria-label="Search your games"
            leftSection={<IconSearch size={16} />}
            rightSection={
              search !== "" && (
                <CloseButton size="sm" aria-label="Clear the search" onClick={() => setSearch("")} />
              )
            }
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            maxLength={100}
            maw={380}
            data-testid="games-search"
          />
        )}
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
          <Text c="dimmed" data-testid="games-none">
            {query
              ? `No games match “${query}”.`
              : "No games yet. Games are saved automatically as you play."}
          </Text>
        ) : (
          // Nothing is cut: the players' names and the buttons may wrap; in the smallest window the
          // table scrolls sideways.
          <Table.ScrollContainer minWidth={760}>
            <Table
              striped
              highlightOnHover
              aria-label="Saved games"
              styles={{ td: { whiteSpace: "nowrap" } }}
            >
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Played</Table.Th>
                  <Table.Th>White</Table.Th>
                  <Table.Th>Black</Table.Th>
                  <Table.Th>Result</Table.Th>
                  <Table.Th>Moves</Table.Th>
                  <Table.Th>Name and IDs</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {games.map((g) => {
                  // Rust says so: the game has an online game id (schema 6).
                  const onlineGame = g.online;
                  return (
                    <Table.Tr key={g.id} data-online={onlineGame || undefined}>
                      <Table.Td style={{ whiteSpace: "normal" }}>
                        <span style={{ whiteSpace: "nowrap" }}>{when(g.updatedAt)}</span>
                        {onlineGame && (
                          <Badge size="xs" variant="light" color="blue" ml={6} data-testid="games-online">
                            Online
                          </Badge>
                        )}
                      </Table.Td>
                      <Table.Td style={{ whiteSpace: "normal" }}>{g.white}</Table.Td>
                      <Table.Td style={{ whiteSpace: "normal" }}>{g.black}</Table.Td>
                      <Table.Td title={g.termination ?? undefined}>
                        {g.status === "in_progress" ? (
                          // An online game that stopped before its end can no longer be continued here.
                          <Badge
                            variant="light"
                            color={onlineGame && g.termination ? "gray" : undefined}
                            miw="max-content"
                          >
                            {onlineGame && g.termination ? "Unfinished" : "In progress"}
                          </Badge>
                        ) : (
                          <Text size="sm">{g.result}</Text>
                        )}
                      </Table.Td>
                      <Table.Td>{Math.ceil(g.plyCount / 2)}</Table.Td>
                      <Table.Td>
                        <Stack gap={0} align="flex-start">
                          {g.name && (
                            <Text size="sm" truncate maw={170} title={g.name} data-testid="games-name">
                              {g.name}
                            </Text>
                          )}
                          <IdLine
                            id={g.id}
                            label="game"
                            what="game ID"
                            testId="games-id"
                            onCopied={copied("Game ID")}
                          />
                          {g.onlineGameId && (
                            <IdLine
                              id={g.onlineGameId}
                              label="online"
                              what="online game ID"
                              testId="games-online-id"
                              onCopied={copied("Online game ID")}
                            />
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td>
                        <Group gap={6} justify="flex-end" wrap={wide ? "nowrap" : "wrap"}>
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
          </Table.ScrollContainer>
        )}
        {more && (
          <Button
            variant="default"
            onClick={() => void load(games.length, query)}
            style={{ alignSelf: "center" }}
          >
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
