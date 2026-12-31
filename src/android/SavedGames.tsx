import { ActionIcon, Alert, Button, Group, Loader, Modal, Stack, Text, TextInput } from "@mantine/core";
import { IconDots, IconSearch } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { loadInAnalysis, replaceAnalysis } from "@/features/analysis/openInAnalysis";
import { deleteGame, openSavedGame, readSavedGame, stopOpening } from "@/features/games/deleteGame";
import { shownPages, useAutosaveStore } from "@/features/games/savedGames";
import { ChesscomSyncBar } from "@/features/imports/ChesscomSyncBar";
import { type ChesscomDetails, chesscomDetails, outcomeFor } from "@/features/imports/chesscomGames";
import { timeControlLabel, useChesscomStore } from "@/features/imports/chesscomStore";
import { OutcomeMark } from "@/features/imports/OutcomeMark";
import { useOnlineSaves } from "@/features/online/onlineService";
import { boardsShown, gameOpen, useOnlineStore } from "@/features/online/onlineStore";
import { commands, type GameSummary_Serialize as Summary } from "@/lib/bindings";
import { copyText } from "@/lib/clipboard";
import { allowed, useFamily } from "@/lib/family";
import classes from "./AndroidApp.module.css";

const PAGE_SIZE = 30;
const pageFrom = (offset: number, limit = PAGE_SIZE) => ({ offset, limit });
const opponents = {
  computer: "Computer",
  friend: "Local Friend",
  online: "Online",
  chesscom: "Chess.com",
} as const;
type Filter = keyof typeof opponents;
/** What an empty list says, for each filter (when nothing is searched). */
const empty: Record<Filter, string> = {
  computer: "Your games against the computer will appear here.",
  friend: "Games with a friend on this phone will appear here.",
  online: "Your online games will appear here.",
  chesscom: "Your Chess.com games will appear here.",
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function SavedGames({
  onOpen,
  onSettings,
  start = "computer",
}: {
  onOpen: (analysis?: boolean) => void;
  /** Opens Settings (to connect a Chess.com account). */
  onSettings: () => void;
  /**
   * The filter to start with: Computer, or Chess.com from Settings' "Your Chess.com games". One
   * filter is always on: every game the phone keeps is one of these four kinds.
   */
  start?: Filter;
}) {
  // Games from Chess.com are asked for over the network: for a child, only when a parent allows going online.
  const chesscomAllowed = useFamily(allowed);
  const filters = (Object.keys(opponents) as Filter[]).filter((key) => key !== "chesscom" || chesscomAllowed);
  const [opponent, setOpponent] = useState<Filter>(start);
  // An online game is saved by its own board, also while this list is open: the friend moves or resigns.
  const savingHere = useAutosaveStore((s) => s.saving);
  const savingOnline = useOnlineSaves((s) => s.saving);
  const saving = opponent === "online" ? savingOnline : savingHere;
  // The list is read again after each sync.
  const syncs = useChesscomStore((s) => s.syncs);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Summary | null>(null);
  // As on a computer, but a finished board that Play does not show cannot be left either.
  const boardOpen = useOnlineStore((s) => gameOpen(s, selected?.onlineGameId, true));
  const inPlay = useOnlineStore(boardsShown);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const [rows, setRows] = useState<Summary[]>([]);
  const [more, setMore] = useState(true);
  const [reading, setReading] = useState(true);
  /** What was asked of a game and is not done yet (each its own object). The list can be read meanwhile. */
  const [task, setTask] = useState<object | null>(null);
  const busy = reading || task !== null;
  const [error, setError] = useState(false);
  /** The part of the list to read: at once when it is set, also to the same part. */
  const [page, setPage] = useState(() => pageFrom(0));
  // Games was left while a game is read: the board, and the page shown, stay as they are.
  useEffect(() => stopOpening, []);
  // A sync's new games go at the top, and so does a game just saved: the list is read again from
  // its start (a page added to what it was would list one game twice and leave another out).
  const [listed, setListed] = useState({ syncs, saving });
  if (syncs !== listed.syncs || saving !== listed.saving) {
    setListed({ syncs, saving });
    setPage(pageFrom(0, syncs === listed.syncs ? shownPages(PAGE_SIZE, rows.length) : undefined));
  }
  useEffect(() => {
    // Let the last move or result reach the database before offering Continue or Delete.
    setReading(true);
    if (saving) return;
    let active = true;
    setError(false);
    const timer = setTimeout(
      () =>
        void commands
          .gamesList(page.limit, page.offset, search.trim() || null, opponent)
          .then((games) => {
            if (!active) return;
            setRows((prev) => [...prev.slice(0, page.offset), ...games]);
            setMore(games.length === page.limit);
          })
          .catch(() => {
            if (active) setError(true);
          })
          .finally(() => {
            if (active) setReading(false);
          }),
      search ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [page, search, saving, opponent]);
  function resetList() {
    // The game chosen in the list before this one is not wanted any more.
    stopOpening();
    setTask(null);
    setPage(pageFrom(0));
    setRows([]);
    setNotice("");
  }
  /** Until the function it gives is called, the games cannot be touched. */
  function begin() {
    const mine = {};
    setTask(mine);
    return () => setTask((now) => (now === mine ? null : now));
  }
  async function open(id: string, analyse = false) {
    const done = begin();
    try {
      const row = rows.find((g) => g.id === id);
      // An online game, or one from Chess.com, is analysed here (never continued).
      if (analyse || row?.online || row?.source) {
        const loaded = await readSavedGame(id);
        done();
        if (loaded)
          replaceAnalysis(() => {
            loadInAnalysis(loaded.game, loaded.game.moves.length, loaded.playerColor);
            onOpen(true);
          });
        return;
      }
      if (await openSavedGame(id)) onOpen();
      else done();
    } catch {
      done();
      setError(true);
    }
  }
  async function action(row: Summary, kind: "delete" | "copy" | "export") {
    if (kind === "delete" && boardOpen) return;
    setSelected(null);
    setConfirm(false);
    const done = begin();
    setError(false);
    try {
      if (kind === "delete") {
        await deleteGame(row, true);
        // Its ended board, which Play did not show, would save it again with its next change (#140).
        const { order, boards, leave } = useOnlineStore.getState();
        for (const id of order) if (boards[id]?.session?.onlineGameId === row.onlineGameId) void leave(id);
        setRows((prev) => prev.filter((g) => g.id !== row.id));
      } else {
        const { pgn } = await commands.gamesGet(row.id);
        if (kind === "copy") {
          await copyText(pgn);
          setNotice("PGN copied.");
        } else {
          const { invoke } = await import("@tauri-apps/api/core");
          if (await invoke<boolean>("export_pgn", { text: pgn })) setNotice("PGN saved.");
        }
      }
    } catch {
      setError(true);
    } finally {
      done();
    }
  }
  return (
    <div className={classes.saved} data-games="">
      <header>
        <h2>Your games</h2>
        <fieldset className={classes.gameFilters} aria-label="Filter games">
          {filters.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={opponent === key}
              onClick={() => {
                if (opponent === key) return;
                setOpponent(key);
                resetList();
              }}
            >
              <span>{opponents[key]}</span>
            </button>
          ))}
        </fieldset>
        <TextInput
          type="search"
          aria-label="Search games"
          placeholder="Player, game name or ID"
          leftSection={<IconSearch size={18} />}
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            resetList();
          }}
        />
      </header>
      {opponent === "chesscom" && (
        <div className={classes.syncBar}>
          <ChesscomSyncBar onConnect={onSettings} compact />
        </div>
      )}
      {notice && (
        <Text c="teal" size="sm" role="status">
          {notice}
        </Text>
      )}
      {error && <Alert color="red">Could not complete that action. Please try again.</Alert>}
      {!busy && !error && !rows.length && (
        <Text c="dimmed">{search.trim() ? "No matching games." : empty[opponent]}</Text>
      )}
      {rows.map((g) => {
        const site = g.source === "chesscom" ? chesscomDetails(g.sourceDetailsJson) : null;
        if (site)
          return (
            <ChesscomRow
              key={g.id}
              g={g}
              site={site}
              busy={busy}
              open={open}
              menu={setSelected}
              clear={() => setNotice("")}
            />
          );
        const moves = Math.ceil(g.plyCount / 2);
        return (
          <div className={classes.record} key={g.id}>
            <button type="button" disabled={busy} onClick={() => void open(g.id)}>
              <span>
                {g.name && <strong>{g.name} · </strong>}
                {g.white} vs {g.black}
                <small>
                  {new Date(g.updatedAt).toLocaleString()} · {moves} {moves === 1 ? "move" : "moves"}
                </small>
              </span>
              <strong>{g.online ? "Analyse" : g.status === "in_progress" ? "Continue" : g.result}</strong>
            </button>
            <ActionIcon
              disabled={busy}
              aria-label="Saved game actions"
              size="xl"
              variant="subtle"
              onClick={() => {
                setNotice("");
                setSelected(g);
              }}
            >
              <IconDots />
            </ActionIcon>
          </div>
        );
      })}
      <Modal
        centered
        opened={!!selected}
        onClose={() => {
          setSelected(null);
          setConfirm(false);
        }}
        title={confirm ? "Delete this game?" : "Game actions"}
      >
        {selected &&
          (confirm ? (
            <Stack>
              <Text>
                {selected.white} vs {selected.black} will be deleted permanently.
              </Text>
              <Group justify="flex-end">
                <Button
                  variant="default"
                  onClick={() => {
                    setConfirm(false);
                    setSelected(null);
                  }}
                >
                  Cancel
                </Button>
                <Button color="red" disabled={boardOpen} onClick={() => void action(selected, "delete")}>
                  Delete
                </Button>
              </Group>
            </Stack>
          ) : (
            <Stack gap="xs">
              <Text size="sm" style={{ overflowWrap: "anywhere" }}>
                {selected.white} vs {selected.black} · {selected.onlineGameId ?? selected.id}
              </Text>
              <Button variant="default" onClick={() => void open(selected.id, true)}>
                Analyse
              </Button>
              <Button variant="default" onClick={() => void action(selected, "copy")}>
                Copy PGN
              </Button>
              <Button variant="default" onClick={() => void action(selected, "export")}>
                Save PGN file
              </Button>
              {boardOpen && (
                <Text size="sm" c="dimmed">
                  {selected.status === "in_progress"
                    ? "This online game is still open. Go back to it, finish it and leave its board first."
                    : `The board of this online game is still open. ${inPlay ? "Go to Play and leave it first." : "Tap Online in Play to leave it first."}`}
                </Text>
              )}
              <Button disabled={boardOpen} color="red" variant="light" onClick={() => setConfirm(true)}>
                Delete game
              </Button>
            </Stack>
          ))}
      </Modal>
      {busy ? (
        <Loader size="sm" />
      ) : (
        more &&
        !error && (
          <Button variant="default" onClick={() => setPage(pageFrom(rows.length))}>
            More games
          </Button>
        )
      )}
    </div>
  );
}

/**
 * A game from Chess.com as one compact row: when it ended | the other player (rating), the kind
 * of game, your colour and its moves | a tick (won), cross (lost) or equals sign (drawn) | its actions.
 */
function ChesscomRow({
  g,
  site,
  busy,
  open,
  menu,
  clear,
}: {
  g: Summary;
  site: ChesscomDetails;
  busy: boolean;
  open: (id: string) => Promise<void>;
  menu: (g: Summary) => void;
  clear: () => void;
}) {
  const ended = new Date(g.updatedAt);
  const mine = site.playerColor;
  const other = mine === "white" ? g.black : mine === "black" ? g.white : null;
  const otherRating = mine === "white" ? site.blackRating : mine === "black" ? site.whiteRating : null;
  const moves = Math.ceil(g.plyCount / 2);
  const outcome = outcomeFor(g.result, mine);
  return (
    <div className={classes.chesscomRow}>
      <button
        type="button"
        disabled={busy}
        onClick={() => void open(g.id)}
        aria-label={`${g.white} vs ${g.black}, ${outcome ?? g.result}`}
      >
        <span className={classes.when}>
          {ended.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          <br />
          {ended.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
        </span>
        <span className={classes.who}>
          <b>
            {other ? `vs ${other}` : `${g.white} vs ${g.black}`}
            {otherRating != null && <i> ({otherRating})</i>}
          </b>
          <small>
            {capital(site.timeClass)} {timeControlLabel(site.timeControl)}
            {mine && ` · ${capital(mine)}`} · {moves} {moves === 1 ? "move" : "moves"}
          </small>
        </span>
        <OutcomeMark outcome={outcome} iconOnly />
      </button>
      <ActionIcon
        disabled={busy}
        aria-label="Saved game actions"
        size="lg"
        variant="subtle"
        onClick={() => {
          clear();
          menu(g);
        }}
      >
        <IconDots size={18} />
      </ActionIcon>
    </div>
  );
}
