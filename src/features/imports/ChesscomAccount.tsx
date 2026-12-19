import {
  Alert,
  Avatar,
  Badge,
  Button,
  Checkbox,
  Flex,
  Group,
  Loader,
  Modal,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconSearch } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import {
  type ChesscomLookup_Serialize as ChesscomLookup,
  commands,
  type GameAccount_Serialize as GameAccount,
} from "@/lib/bindings";
import { chesscomDetails, outcomeFor, toImportedGame } from "./chesscomGames";
import { timeControlLabel, useChesscomStore } from "./chesscomStore";
import { OutcomeMark } from "./OutcomeMark";

const message = (err: unknown) =>
  typeof err === "object" && err && "message" in err ? String(err.message) : String(err);

const monthYear = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "short", year: "numeric" });
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
const moment = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "IN" → "India" (a code the browser does not know stays as it is). */
/**
 * Chess.com's own country codes for places without an ISO code (as its API names them:
 * https://api.chess.com/pub/country/XE and so on, checked 19 Dec 2026).
 */
const CHESSCOM_REGIONS: Record<string, string> = {
  XA: "Canary Islands",
  XB: "Basque Country",
  XC: "Catalonia",
  XE: "England",
  XG: "Galicia",
  XK: "Kosovo",
  XS: "Scotland",
  XW: "Wales",
  XX: "International",
};

/** "IN" → "India"; a code neither Chess.com's list nor the browser knows is not shown. */
export function country(code: string): string | null {
  if (Object.hasOwn(CHESSCOM_REGIONS, code)) return CHESSCOM_REGIONS[code] ?? null;
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

/** A closed account, in words ("closed:fair_play_violations" is Chess.com's own status). */
function closedNote(status: string | null): string | null {
  if (status === "closed:fair_play_violations")
    return "Chess.com closed this account for breaking its fair-play rules.";
  if (status?.startsWith("closed")) return "This account is closed on Chess.com.";
  return null;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Is this you?": the player found, their ratings and their latest game, before anything is saved. */
function IsThisYou({
  found,
  connected,
  busy,
  onYes,
  onNo,
}: {
  found: ChesscomLookup;
  /** The account connected now, if any. */
  connected: GameAccount | null;
  busy: boolean;
  onYes(): void;
  onNo(): void;
}) {
  const { player, latest } = found;
  const ratings = (
    [
      ["Rapid", player.ratings.rapid],
      ["Blitz", player.ratings.blitz],
      ["Bullet", player.ratings.bullet],
      ["Daily", player.ratings.daily],
    ] as const
  ).filter(([, rating]) => rating !== null);
  const kept = latest && toImportedGame(latest, player.username);
  // The recent games 8th Rank keeps (standard chess): they come in when connected.
  const coming = found.recent.filter((g) => toImportedGame(g, player.username)).length;
  return (
    <Paper withBorder p="md" data-testid="chesscom-found">
      <Title order={5} mb="sm">
        Is this you?
      </Title>
      <Group align="flex-start" wrap="nowrap" gap="sm">
        <Avatar src={player.avatar} alt="" size={48} radius="sm">
          {player.username.charAt(0).toUpperCase()}
        </Avatar>
        <Stack gap={2}>
          <Group gap={6}>
            {player.title && (
              <Badge color="orange" size="sm" variant="filled">
                {player.title}
              </Badge>
            )}
            <Text fw={700} data-testid="chesscom-found-name">
              {player.username}
            </Text>
          </Group>
          {closedNote(player.status) && (
            <Text size="sm" c="orange.8" data-testid="chesscom-found-closed">
              {closedNote(player.status)}
            </Text>
          )}
          <Text size="xs" c="dimmed">
            {[
              player.name,
              player.country && country(player.country),
              player.joined && `joined ${monthYear(player.joined)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          {ratings.length > 0 && (
            <Text size="sm" data-testid="chesscom-found-ratings">
              {ratings.map(([kind, rating]) => `${kind} ${rating}`).join(" · ")}
            </Text>
          )}
        </Stack>
      </Group>
      {latest ? (
        <Text size="sm" mt="sm" data-testid="chesscom-found-latest">
          <b>Latest:</b>{" "}
          {kept && (
            <>
              <OutcomeMark
                outcome={outcomeFor(
                  kept.input.result,
                  chesscomDetails(kept.input.engineSetupJson)?.playerColor ?? null,
                )}
              />{" "}
            </>
          )}
          {latest.white.username} vs {latest.black.username}
          {kept
            ? ` · ${kept.input.termination}`
            : latest.rules !== "chess"
              ? ` · ${capital(latest.rules)}`
              : ""}{" "}
          · {capital(latest.timeClass)} {timeControlLabel(latest.timeControl)} · {day(latest.endTime)}
        </Text>
      ) : (
        <Text size="sm" c="dimmed" mt="sm" data-testid="chesscom-found-latest">
          No finished games on Chess.com yet.
        </Text>
      )}
      <Text size="xs" c="dimmed" mt={4} data-testid="chesscom-found-next">
        {connected?.accountId === player.accountId
          ? `Already connected as ${connected.username}: your games stay, and Sync goes on from where it was.`
          : coming > 1
            ? `Your last ${coming} games come in now. New ones come with Sync as you play.`
            : coming === 1
              ? "Your last game comes in now. New ones come with Sync as you play."
              : latest
                ? "No standard chess game this month (variants do not come in). New ones come with Sync."
                : "Your games come with Sync from now on."}
        {connected && connected.accountId !== player.accountId
          ? ` It replaces ${connected.username}; their games stay.`
          : ""}
      </Text>
      <Group mt="sm" gap="sm">
        <Button color="green" onClick={onYes} loading={busy} data-testid="chesscom-yes">
          Yes, that's me
        </Button>
        <Button variant="default" onClick={onNo} disabled={busy}>
          No, change it
        </Button>
      </Group>
    </Paper>
  );
}

/**
 * Settings → Accounts (on Android, Settings): connect your Chess.com account, see it, change its
 * name, disconnect it. `onShowGames` opens the list of its games.
 */
export function ChesscomAccount({ onShowGames }: { onShowGames(): void }) {
  const { account, loaded, syncing, load, connect, disconnect } = useChesscomStore();
  const [username, setUsername] = useState("");
  const [looking, setLooking] = useState(false);
  const [found, setFound] = useState<ChesscomLookup | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [removeGames, setRemoveGames] = useState(false);
  // Connected, and looking up a new name (the account was renamed on Chess.com).
  const [changing, setChanging] = useState(false);
  // The removal is ticked on purpose each time, never left from before.
  const closeAsk = () => {
    setAsking(false);
    setRemoveGames(false);
  };

  useEffect(() => {
    load().catch((err: unknown) => setError(`Your Chess.com account could not be read: ${message(err)}`));
  }, [load]);

  // Only the newest lookup may show its card: editing the name, "No, change it" or Cancel make
  // any lookup still on its way out of date, so a slow answer never brings an old card back.
  const lookupId = useRef(0);
  const forget = () => {
    lookupId.current += 1;
    setFound(null);
    setLooking(false);
  };
  const lookUp = async () => {
    const name = username.trim();
    if (!name) return;
    const id = ++lookupId.current;
    // On a phone the keyboard would cover the card: it closes when the lookup starts.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setLooking(true);
    setError(null);
    setNotice(null);
    setFound(null);
    try {
      const answer = await commands.chesscomLookup(name);
      if (id === lookupId.current) setFound(answer);
    } catch (err) {
      if (id === lookupId.current) setError(message(err));
    } finally {
      if (id === lookupId.current) setLooking(false);
    }
  };

  const yes = async () => {
    if (!found) return;
    setConnecting(true);
    setError(null);
    try {
      const result = await connect(found);
      // Said at the top right too: how many came in, and that new ones come with Sync.
      if (!result.sameAccount)
        notifications.show({
          id: "chesscom-connected",
          message:
            result.added > 0
              ? `${result.added === 1 ? "Your last game is" : `Your last ${result.added} games are`} in Games. New games come with Sync as you play.`
              : "Connected. New games come with Sync as you play.",
          autoClose: 8_000,
          position: "top-right",
          style: { width: 300, marginLeft: "auto" },
        });
      setFound(null);
      setUsername("");
      setChanging(false);
      setNotice(
        result.sameAccount
          ? result.renamedTo
            ? `Your Chess.com account is now called ${result.renamedTo}. Your games stay, and Sync goes on from where it was.`
            : "That is the account connected already: nothing changed."
          : result.added > 1
            ? `Connected. Your last ${result.added} games are in Games, under Chess.com.`
            : result.added === 1
              ? "Connected. Your last game is in Games, under Chess.com."
              : "Connected. New games come with Sync in Games.",
      );
    } catch (err) {
      setError(`Your Chess.com account could not be connected: ${message(err)}`);
    } finally {
      setConnecting(false);
    }
  };

  const confirmDisconnect = async () => {
    setAsking(false);
    setError(null);
    setChanging(false);
    try {
      const removed = await disconnect(removeGames);
      setNotice(
        removeGames
          ? `Disconnected. ${removed === 1 ? "1 game" : `${removed.toLocaleString()} games`} from Chess.com removed.`
          : "Disconnected. The games brought in from Chess.com stay in Games.",
      );
    } catch (err) {
      setError(`Your Chess.com account could not be disconnected: ${message(err)}`);
    }
    setRemoveGames(false);
  };

  return (
    <Paper withBorder p="md" id="chesscom">
      <Title order={4} mb={4}>
        Chess.com
      </Title>
      {!found && (
        <Text size="sm" c="dimmed" mb="sm" data-testid="chesscom-intro">
          Analyse your Chess.com games here. No password: only your public games are read.
        </Text>
      )}
      {error && (
        <Alert
          color="red"
          mb="sm"
          withCloseButton
          onClose={() => setError(null)}
          data-testid="chesscom-error"
        >
          {error}
        </Alert>
      )}
      {notice && (
        <Alert
          color="teal"
          mb="sm"
          withCloseButton
          onClose={() => setNotice(null)}
          data-testid="chesscom-notice"
        >
          {notice}
        </Alert>
      )}
      {syncing && (
        <Text size="sm" c="dimmed" mb="sm" data-testid="chesscom-syncing">
          A sync is running. You can change the account when it has finished.
        </Text>
      )}
      {!loaded ? (
        <Loader size="sm" />
      ) : account && !changing ? (
        <Stack gap="sm" data-testid="chesscom-connected">
          <Text size="sm">
            Connected as <b>{account.username}</b>, since {day(account.connectedAt)}.
            {account.syncedAt !== null && ` Last synced ${moment(account.syncedAt)}.`}
          </Text>
          <Text size="sm" c="dimmed" data-testid="chesscom-from">
            {account.lastEndTime !== null
              ? `Sync brings games after your game of ${moment(account.lastEndTime)} (the last two months at most).`
              : "Sync brings the games you finish from now on (the last two months at most)."}
          </Text>
          <Group gap="sm">
            <Button variant="light" onClick={onShowGames}>
              Your Chess.com games
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setNotice(null);
                setChanging(true);
              }}
              disabled={syncing}
            >
              Change username
            </Button>
            <Button variant="default" color="red" onClick={() => setAsking(true)} disabled={syncing}>
              Disconnect
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {changing && (
            <Text size="sm" data-testid="chesscom-changing">
              Renamed on Chess.com? Look up your new name: your games stay.
            </Text>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void lookUp();
            }}
          >
            <Flex
              gap={{ base: 4, xs: "sm" }}
              direction={{ base: "column", xs: "row" }}
              align={{ base: "stretch", xs: "flex-end" }}
            >
              <TextInput
                label="Your Chess.com username"
                value={username}
                onChange={(e) => {
                  // The card is for the name looked up: a different name needs a new lookup.
                  forget();
                  setUsername(e.currentTarget.value);
                }}
                maxLength={25}
                w={{ base: "100%", xs: 260 }}
                mb={0}
                data-testid="chesscom-username"
                autoComplete="off"
                spellCheck={false}
              />
              <Button
                type="submit"
                leftSection={<IconSearch size={16} />}
                loading={looking}
                disabled={!username.trim() || connecting || syncing}
              >
                Find
              </Button>
              {changing && (
                <Button
                  variant="subtle"
                  onClick={() => {
                    setChanging(false);
                    forget();
                    setUsername("");
                  }}
                  disabled={connecting}
                >
                  Cancel
                </Button>
              )}
            </Flex>
          </form>
          {found && (
            <IsThisYou
              found={found}
              connected={account}
              busy={connecting || syncing}
              onYes={() => void yes()}
              onNo={() => {
                forget();
                setUsername("");
              }}
            />
          )}
        </Stack>
      )}

      <Modal opened={asking} onClose={closeAsk} title="Disconnect Chess.com?" centered>
        <Text size="sm" mb="md">
          Sync stops bringing in {account?.username}'s games. You can connect again at any time.
        </Text>
        <Checkbox
          label="Also remove the games brought in from Chess.com"
          description="Games you played in 8th Rank are never touched."
          checked={removeGames}
          onChange={(e) => setRemoveGames(e.currentTarget.checked)}
          mb="md"
          data-testid="chesscom-remove-games"
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={closeAsk}>
            Keep it
          </Button>
          <Button color="red" onClick={() => void confirmDisconnect()} data-testid="chesscom-disconnect">
            Disconnect
          </Button>
        </Group>
      </Modal>
    </Paper>
  );
}
