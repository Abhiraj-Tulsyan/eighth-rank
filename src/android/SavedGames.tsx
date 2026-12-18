import { ActionIcon, Alert, Button, Group, Loader, Modal, Stack, Text, TextInput } from "@mantine/core";
import { IconDots, IconSearch } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { loadInAnalysis } from "@/features/analysis/openInAnalysis";
import { useGameStore } from "@/features/game/gameStore";
import { fromRecord, useAutosaveStore } from "@/features/games/savedGames";
import { boardsShown, useOnlineStore } from "@/features/online/onlineStore";
import { commands, type GameOpponent, type GameSummary_Serialize as Summary } from "@/lib/bindings";
import { copyText } from "@/lib/clipboard";
import classes from "./AndroidApp.module.css";

const PAGE_SIZE = 30;
const opponents = { computer: "Computer", friend: "Local Friend", online: "Online" } as const;
export function SavedGames({ onOpen }: { onOpen: (analysis?: boolean) => void }) {
  const saving = useAutosaveStore((s) => s.saving);
  const [opponent, setOpponent] = useState<GameOpponent | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Summary | null>(null);
  const inRoom = useOnlineStore(
    (s) =>
      !!selected?.onlineGameId &&
      Object.values(s.boards).some(
        (b) => b.session?.onlineGameId === selected.onlineGameId && !b.session?.ended,
      ),
  );
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const [rows, setRows] = useState<Summary[]>([]);
  const [more, setMore] = useState(true);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    // Let the last move or result reach the database before offering Continue or Delete.
    setBusy(true);
    if (saving) return;
    let active = true;
    setError(false);
    const timer = setTimeout(
      () =>
        void commands
          .gamesList(PAGE_SIZE, offset, search.trim() || null, opponent)
          .then((games) => {
            if (!active) return;
            setRows((prev) => (offset ? [...prev, ...games] : games));
            setMore(games.length === PAGE_SIZE);
          })
          .catch(() => {
            if (active) setError(true);
          })
          .finally(() => {
            if (active) setBusy(false);
          }),
      search ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [offset, search, saving, opponent]);
  function resetList() {
    setOffset(0);
    setRows([]);
    setNotice("");
  }
  async function open(id: string, analyse = false) {
    setBusy(true);
    try {
      const loaded = fromRecord(await commands.gamesGet(id));
      if (analyse || rows.find((row) => row.id === id)?.online) {
        loadInAnalysis(loaded.game, loaded.game.moves.length, loaded.playerColor);
        onOpen(true);
        return;
      }
      if (boardsShown(useOnlineStore.getState())) useOnlineStore.setState({ hidden: true });
      useGameStore.getState().loadGame(loaded);
      onOpen();
    } catch {
      setBusy(false);
      setError(true);
    }
  }
  async function action(row: Summary, kind: "delete" | "copy" | "export") {
    if (kind === "delete" && inRoom) return;
    setSelected(null);
    setConfirm(false);
    setBusy(true);
    setError(false);
    try {
      if (kind === "delete") {
        await commands.gamesDelete(row.id);
        const current = useGameStore.getState();
        if (current.savedId === row.id) {
          current.newBoard();
        }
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
      setBusy(false);
    }
  }
  return (
    <div className={classes.saved} data-games="">
      <header>
        <h2>Your games</h2>
        <fieldset className={classes.gameFilters} aria-label="Filter games">
          {(Object.keys(opponents) as GameOpponent[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={opponent === key}
              onClick={() => {
                setOpponent(opponent === key ? null : key);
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
      {notice && (
        <Text c="teal" size="sm" role="status">
          {notice}
        </Text>
      )}
      {error && <Alert color="red">Could not complete that action. Please try again.</Alert>}
      {!busy && !error && !rows.length && (
        <Text c="dimmed">
          {search.trim() || opponent
            ? "No matching games."
            : "Your first game will appear here after you make a move."}
        </Text>
      )}
      {rows.map((g) => (
        <div className={classes.record} key={g.id}>
          <button type="button" disabled={busy} onClick={() => void open(g.id)}>
            <span>
              {g.name && <strong>{g.name} · </strong>}
              {g.white} vs {g.black}
              <small>
                {new Date(g.updatedAt).toLocaleString()} · {g.plyCount} {g.plyCount === 1 ? "move" : "moves"}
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
      ))}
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
                <Button color="red" disabled={inRoom} onClick={() => void action(selected, "delete")}>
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
              {inRoom && (
                <Text size="sm" c="dimmed">
                  Leave this online room before deleting the game.
                </Text>
              )}
              <Button disabled={inRoom} color="red" variant="light" onClick={() => setConfirm(true)}>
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
          <Button variant="default" onClick={() => setOffset(rows.length)}>
            More games
          </Button>
        )
      )}
    </div>
  );
}
