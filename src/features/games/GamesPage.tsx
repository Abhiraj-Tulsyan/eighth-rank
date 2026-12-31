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
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { useDebouncedValue, useMediaQuery } from "@mantine/hooks";
import { IconChartLine, IconCopy, IconPlayerPlay, IconSearch, IconTrash } from "@tabler/icons-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { replaceAnalysis } from "@/features/analysis/openInAnalysis";
import { ChesscomSyncBar } from "@/features/imports/ChesscomSyncBar";
import { chesscomDetails, outcomeFor } from "@/features/imports/chesscomGames";
import { timeControlLabel, useChesscomStore } from "@/features/imports/chesscomStore";
import { OutcomeMark } from "@/features/imports/OutcomeMark";
import { useOnlineSaves } from "@/features/online/onlineService";
import { gameOpen, useOnlineStore } from "@/features/online/onlineStore";
import { commands, type GameOpponent, type GameSummary } from "@/lib/bindings";
import { copyText } from "@/lib/clipboard";
import { deleteGame, openSavedGame, stopOpening } from "./deleteGame";
import classes from "./GamesPage.module.css";
import { shownPages, useAutosaveStore } from "./savedGames";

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

/** The two lists: games played here, and games brought in from Chess.com (each with its own address). */
export const GAMES_TABS = ["here", "chesscom"] as const;
export type GamesTab = (typeof GAMES_TABS)[number];
export const gamesTabFromHash = (hash: string): GamesTab => (hash === "chesscom" ? "chesscom" : "here");

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Games played in 8th Rank, and those brought in from Chess.com, each in its own tab. */
export function GamesPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const tab = gamesTabFromHash(hash);
  return (
    <ScrollArea h="100%">
      <Stack p="lg" gap="md" maw={1280}>
        <Title order={2}>Games</Title>
        <Tabs
          value={tab}
          onChange={(value) =>
            value && void navigate({ to: "/games", hash: value === "here" ? "" : value, replace: true })
          }
          keepMounted={false}
        >
          <Tabs.List>
            <Tabs.Tab value="here">Played in 8th Rank</Tabs.Tab>
            <Tabs.Tab value="chesscom">Chess.com</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="here" pt="md">
            <GamesList filter="here" />
          </Tabs.Panel>
          <Tabs.Panel value="chesscom" pt="md">
            <ChesscomGames />
          </Tabs.Panel>
        </Tabs>
      </Stack>
    </ScrollArea>
  );
}

/** The Chess.com tab: connect first (in Settings); then Sync and the games brought in. */
function ChesscomGames() {
  const navigate = useNavigate();
  const { account, syncs } = useChesscomStore();
  return (
    <Stack gap="md">
      <ChesscomSyncBar onConnect={() => void navigate({ to: "/settings", hash: "accounts" })} />
      {/* Without an account: games kept from one disconnected earlier, if any. */}
      <GamesList filter="chesscom" version={syncs} whenNone={account ? undefined : null} />
    </Stack>
  );
}

const STILL_OPEN = "This online game is still open. Go back to it, finish it and leave its board first.";

/** Saved games, newest first: continue, open, copy as PGN or delete; search by name or id. */
function GamesList({
  filter,
  version = 0,
  whenNone,
}: {
  filter: GameOpponent;
  /** Bumped to read the list again (after a sync). */
  version?: number;
  /** What to say when there is no game (null: nothing at all). */
  whenNone?: string | null;
}) {
  const navigate = useNavigate();
  const [games, setGames] = useState<GameSummary[]>([]);
  const [more, setMore] = useState(false);
  /** Why the list could not be read. `error`: why an action did not work, said until it is closed. */
  const [listError, setListError] = useState<string | null>(null);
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
  const reading = useRef(false);
  // The buttons of a row stay on one line, unless the window is small.
  const wide = useMediaQuery("(min-width: 1200px)");

  const load = useCallback(
    async (offset: number, wanted: string, limit = PAGE_SIZE) => {
      const asked = ++latest.current;
      reading.current = true;
      try {
        const page = await commands.gamesList(limit, offset, wanted || null, filter);
        if (asked !== latest.current) return;
        if (offset === 0 && !wanted) setNoGames(page.length === 0);
        setGames((prev) => (offset === 0 ? page : [...prev, ...page]));
        setMore(page.length === limit);
        setListError(null);
      } catch (err) {
        if (asked !== latest.current) return;
        setListError(`Your games could not be loaded: ${message(err)}`);
      } finally {
        if (asked === latest.current) reading.current = false;
      }
    },
    [filter],
  );

  // Read again after a sync (`version`), and once a save has ended: a clock can run out, or a friend
  // move or resign, while the list is open.
  const savingHere = useAutosaveStore((s) => s.saving);
  const savingOnline = useOnlineSaves((s) => s.saving);
  const saving = savingHere || savingOnline;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version and saving only trigger a reload
  useEffect(() => {
    void load(0, query, shownPages(PAGE_SIZE, games.length));
  }, [load, query, version, saving]);

  // Not while the list is being read again: a save puts its game at the top, so the next page would
  // begin with a game already listed, and the new list would be lost.
  const older = () => {
    if (!reading.current) void load(games.length, query);
  };

  const copied = (what: string) => (ok: boolean) => {
    if (ok) setNotice(`${what} copied.`);
    else setError(`The ${what.charAt(0).toLowerCase()}${what.slice(1)} could not be copied.`);
  };

  // Games was left while Continue reads the game: the board, and the page shown, stay as they are.
  useEffect(() => stopOpening, []);

  // Another search changes the list under the game chosen in it: that one is not wanted any more.
  const find = (text: string) => {
    stopOpening();
    setSearch(text);
  };

  const open = async (summary: GameSummary) => {
    try {
      if (await openSavedGame(summary.id)) await navigate({ to: "/" });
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
      await deleteGame(target);
      setGames((prev) => prev.filter((g) => g.id !== target.id));
    } catch (err) {
      setError(`The game could not be deleted: ${message(err)}`);
    }
  };

  // An online game is saved again whenever its board changes (a move, a new name): while it is open
  // it cannot be deleted.
  const online = useOnlineStore(
    useShallow(({ boards, kept, order, hidden }) => ({ boards, kept, order, hidden })),
  );
  const boardOpen = (g: GameSummary) => gameOpen(online, g.onlineGameId);

  const chesscom = filter === "chesscom";
  return (
    <>
      <Stack gap="md">
        {noGames === false && (
          <TextInput
            placeholder="Search by name or id"
            aria-label="Search your games"
            leftSection={<IconSearch size={16} />}
            rightSection={
              search !== "" && (
                <CloseButton size="sm" aria-label="Clear the search" onClick={() => find("")} />
              )
            }
            value={search}
            onChange={(e) => find(e.currentTarget.value)}
            maxLength={100}
            maw={380}
            data-testid="games-search"
          />
        )}
        {(error ?? listError) && (
          <Alert color="red" withCloseButton onClose={() => (error ? setError : setListError)(null)}>
            {error ?? listError}
          </Alert>
        )}
        {notice && (
          <Alert color="teal" withCloseButton onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {games.length === 0 && !listError ? (
          (query || whenNone !== null) && (
            <Text c="dimmed" data-testid="games-none">
              {query
                ? `No games match “${query}”.`
                : (whenNone ??
                  (chesscom
                    ? "No Chess.com games here yet. Sync brings in the games you finish after connecting."
                    : "No games yet. Games are saved automatically as you play."))}
            </Text>
          )
        ) : (
          // The players' names and the buttons may wrap. A list that is still too wide scrolls sideways
          // under its buttons, which stay in view (#167); an id reached with the keyboard is scrolled
          // clear of them (`scrollPaddingRight`: the buttons on one line).
          <Table.ScrollContainer
            minWidth={0}
            scrollAreaProps={{ viewportProps: { style: { scrollPaddingRight: "21rem" } } }}
          >
            <Table
              className={classes.list}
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
                  <Table.Th>{chesscom ? "Opening and ID" : "Name and IDs"}</Table.Th>
                  <Table.Th className={classes.buttons} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {games.map((g) => {
                  // Rust says so: the game has an online game id (schema 6).
                  const onlineGame = g.online;
                  // A game brought in from Chess.com (schema 7): what Chess.com says about it.
                  const site = g.source === "chesscom" ? chesscomDetails(g.sourceDetailsJson) : null;
                  const player = (
                    name: string,
                    rating: number | null | undefined,
                    color: "white" | "black",
                  ) => (
                    <Table.Td style={{ whiteSpace: "normal" }}>
                      <Text span size="sm" fw={site?.playerColor === color ? 700 : undefined}>
                        {name}
                      </Text>
                      {rating != null && (
                        <Text span size="xs" c="dimmed">
                          {" "}
                          ({rating})
                        </Text>
                      )}
                    </Table.Td>
                  );
                  return (
                    <Table.Tr key={g.id} data-online={onlineGame || undefined}>
                      <Table.Td style={{ whiteSpace: "normal" }}>
                        <span style={{ whiteSpace: "nowrap" }}>{when(g.updatedAt)}</span>
                        {onlineGame && (
                          <Badge size="xs" variant="light" color="blue" ml={6} data-testid="games-online">
                            Online
                          </Badge>
                        )}
                        {site && (
                          <Badge
                            size="xs"
                            variant="light"
                            color="gray"
                            ml={6}
                            data-testid="games-chesscom-kind"
                          >
                            {capital(site.timeClass)} {timeControlLabel(site.timeControl)}
                            {site.rated ? "" : " · casual"}
                          </Badge>
                        )}
                      </Table.Td>
                      {player(g.white, site?.whiteRating, "white")}
                      {player(g.black, site?.blackRating, "black")}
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
                          <Group gap={6} wrap="nowrap">
                            <Text size="sm">{g.result}</Text>
                            {site && <OutcomeMark outcome={outcomeFor(g.result, site.playerColor)} />}
                          </Group>
                        )}
                        {site?.accuracies?.white != null && site.accuracies.black != null && (
                          <Text size="xs" c="dimmed" data-testid="games-accuracy">
                            Accuracy {site.accuracies.white.toFixed(1)} · {site.accuracies.black.toFixed(1)}
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>{Math.ceil(g.plyCount / 2)}</Table.Td>
                      <Table.Td>
                        <Stack gap={0} align="flex-start">
                          {site?.opening && (
                            <Text
                              size="sm"
                              truncate
                              maw={220}
                              title={site.opening}
                              data-testid="games-opening"
                            >
                              {site.opening}
                            </Text>
                          )}
                          {g.name && (
                            <Text size="sm" truncate maw={170} title={g.name} data-testid="games-name">
                              {g.name}
                            </Text>
                          )}
                          {g.sourceId ? (
                            <IdLine
                              id={g.sourceId}
                              label="chess.com"
                              what="Chess.com game ID"
                              testId="games-chesscom-id"
                              onCopied={copied("Chess.com game ID")}
                            />
                          ) : (
                            <IdLine
                              id={g.id}
                              label="game"
                              what="game ID"
                              testId="games-id"
                              onCopied={copied("Game ID")}
                            />
                          )}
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
                      <Table.Td className={classes.buttons}>
                        <Group gap={6} justify="flex-end" wrap={wide ? "nowrap" : "wrap"}>
                          {/* An online game is played from Play (Return to your online game), a game from
                              Chess.com was played there; here they can be analysed. */}
                          {!onlineGame && !g.source && (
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
                            onClick={() => {
                              // The question keeps Games open: a game that Continue still reads stays away.
                              stopOpening();
                              replaceAnalysis(
                                () => void navigate({ to: "/analysis", search: { game: g.id } }),
                              );
                            }}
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
                            disabled={boardOpen(g)}
                            title={boardOpen(g) ? STILL_OPEN : undefined}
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
          <Button variant="default" onClick={older} style={{ alignSelf: "center" }}>
            Show older games
          </Button>
        )}
      </Stack>

      <Modal opened={toDelete !== null} onClose={() => setToDelete(null)} title="Delete this game?" centered>
        <Text size="sm" mb="md">
          {toDelete?.white} vs {toDelete?.black} will be deleted. This cannot be undone.
          {toDelete?.source && " Sync does not bring it back."}
        </Text>
        {/* Its board can come back while this question is open (the app was still starting). */}
        {toDelete && boardOpen(toDelete) && (
          <Text size="sm" mb="md">
            {STILL_OPEN}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setToDelete(null)}>
            Keep it
          </Button>
          <Button
            color="red"
            disabled={!!toDelete && boardOpen(toDelete)}
            onClick={() => void confirmDelete()}
          >
            Delete
          </Button>
        </Group>
      </Modal>
    </>
  );
}
