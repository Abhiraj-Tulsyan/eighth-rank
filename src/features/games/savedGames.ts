/**
 * Converting between the game being played and its database record, and
 * saving it automatically after every move.
 */
import { create } from "zustand";
import { parseTimeControl, timeLeft } from "@/features/game/clock";
import { describeOutcome, INITIAL_FEN, outcomeOf, resultOf } from "@/features/game/game";
import { type GameMode, type LoadedGame, useGameStore } from "@/features/game/gameStore";
import { clocksFromPgn, gameFromPgn, gameToPgn, type PgnPlayers } from "@/features/game/pgn";
import { computerLevel, DEFAULT_LEVEL } from "@/features/play/levels";
import { DEFAULT_MAIA_RATING, isMaiaRating, maiaName } from "@/features/play/maia";
import { commands, type GameInput, type GameRecord } from "@/lib/bindings";

type Store = ReturnType<typeof useGameStore.getState>;
type PlaySession = Pick<Store, "game" | "mode" | "playerColor" | "level" | "savedId" | "startedAt"> &
  Partial<Pick<Store, "friend" | "clock" | "maia">>;

export function playerNames(
  mode: GameMode,
  playerColor: "white" | "black",
  level: number,
  engineName: string,
  maia: number | null = null,
): PgnPlayers {
  if (mode !== "vs_engine") return { white: "White", black: "Black" };
  const computer = maia === null ? `${engineName} · Level ${level}` : maiaName(maia);
  return playerColor === "white" ? { white: "You", black: computer } : { white: computer, black: "You" };
}

/**
 * The game's database record. A game between two people is stored as a
 * "two_player" game (the database's name for it) whose setup says so:
 * `{"opponent":"friend","timeControl":{"minutes":5,"increment":3}|null,"turnBoard":false}`
 * (no migration needed); its PGN has the TimeControl tag and the clock after each move.
 */
export function toGameInput(s: PlaySession, engineName: string): GameInput {
  const outcome = outcomeOf(s.game);
  const players = playerNames(s.mode, s.playerColor, s.level, engineName, s.maia);
  const friend = s.mode === "vs_friend" ? (s.friend ?? { timeControl: null, turnBoard: false }) : null;
  return {
    id: s.savedId,
    status: outcome ? "finished" : "in_progress",
    mode: s.mode === "vs_friend" ? "two_player" : s.mode,
    white: players.white,
    black: players.black,
    engineSetupJson:
      s.mode === "vs_engine"
        ? JSON.stringify(
            s.maia
              ? { engine: "Maia-3 5M", maia: s.maia, playerColor: s.playerColor }
              : { engine: engineName, level: s.level, playerColor: s.playerColor },
          )
        : friend
          ? JSON.stringify({
              opponent: "friend",
              timeControl: friend.timeControl,
              turnBoard: friend.turnBoard,
            })
          : null,
    startFen: s.game.startFen === INITIAL_FEN ? null : s.game.startFen,
    pgn: gameToPgn(
      s.game,
      players,
      new Date(s.startedAt),
      friend ? { control: friend.timeControl, history: s.clock?.history } : undefined,
    ),
    result: resultOf(outcome),
    termination: outcome ? describeOutcome(outcome) : null,
    plyCount: s.game.moves.length,
  };
}

/** Rebuilds a playable game from its record. Throws if the PGN cannot be read. */
export function fromRecord(record: GameRecord): LoadedGame {
  let setup: {
    level?: unknown;
    maia?: unknown;
    playerColor?: unknown;
    opponent?: unknown;
    timeControl?: unknown;
    turnBoard?: unknown;
  } = {};
  try {
    const parsed: unknown = record.engineSetupJson ? JSON.parse(record.engineSetupJson) : {};
    setup = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    setup = {};
  }
  const level =
    typeof setup.level === "number" && Number.isInteger(setup.level) && setup.level >= 1 && setup.level <= 8
      ? computerLevel(setup.level).level
      : DEFAULT_LEVEL;
  const friendGame = record.mode === "two_player" && setup.opponent === "friend";
  // An online game (`{"opponent":"online",…}`) opens as its moves, like an older version opens it.
  return {
    id: record.id,
    game: gameFromPgn(record.pgn),
    mode: record.mode === "vs_engine" ? "vs_engine" : friendGame ? "vs_friend" : "two_player",
    playerColor: setup.playerColor === "black" ? "black" : "white",
    level,
    // A game against Maia never goes on with Stockfish, whatever its rating says.
    maia: setup.maia === undefined ? null : isMaiaRating(setup.maia) ? setup.maia : DEFAULT_MAIA_RATING,
    startedAt: record.createdAt,
    ...(friendGame && {
      friend: {
        timeControl: parseTimeControl(setup.timeControl) ?? null,
        turnBoard: setup.turnBoard === true,
        clocks: clocksFromPgn(record.pgn),
      },
    }),
  };
}

/**
 * How many games a list that shows `shown` of them reads after a save, which puts its game at the
 * top: all its pages again, as one (games.rs gives at most 500 at once).
 */
export const shownPages = (page: number, shown: number) =>
  Math.min(500, Math.max(1, Math.ceil(shown / page)) * page);

/** Keep the active board's save state separate from earlier games awaiting recovery. */
export const useAutosaveStore = create<{
  error: string | null;
  saving: boolean;
  unsavedPrevious: number;
  /** Saves again every game whose last save failed, the one on the board too. */
  retryPrevious(): void;
  discardCurrent(): void;
  hold: HoldSaves;
  /** Saves what waits of this game, also one whose last save failed. False when it could not be saved. */
  settle(id: string): Promise<boolean>;
}>()(() => ({
  error: null,
  saving: false,
  unsavedPrevious: 0,
  retryPrevious() {},
  discardCurrent() {},
  hold: async () => () => {},
  settle: async () => true,
}));

/**
 * Holds the saves of one game while it is being deleted: resolves once none of it is running. The
 * answer releases them, told whether the game was deleted (what waits is then dropped, or saved).
 */
export type HoldSaves = (id: string) => Promise<(deleted: boolean) => void>;

/** The game with this row's id, for `deleteGame`: once deleted, it leaves the board too. */
export const holdLocalSaves: HoldSaves = async (id) => {
  const release = await useAutosaveStore.getState().hold(id);
  return (deleted) => {
    release(deleted);
    const board = useGameStore.getState();
    if (deleted && board.savedId === id) board.newBoard();
  };
};

export interface AutosaveDeps {
  save?: (input: GameInput) => Promise<string>;
  engineName: () => string;
}

/**
 * Saves the game whenever it changes (a move, take-back, resignation or the
 * end). Saves run one at a time; changes made during a save are saved right
 * after it. A game with no moves is not saved until its first move, nor a game
 * taken back after its end until it goes on; moves on the free board are not
 * saved at all.
 */
export function startAutosave(deps: AutosaveDeps): () => void {
  const save = deps.save ?? ((input: GameInput) => commands.gamesSave(input));
  // Coalesce changes within a game, never across games. A rematch may
  // start while the first insert of the previous game is still in flight.
  type Job = { state: PlaySession; engine: string };
  const pending = new Map<number, Job>();
  // Never put failures back into a running flush: Map iteration would retry forever.
  const failed = new Map<number, Job>();
  let saving = false;
  /** The save on its way: its game's row, and when it has ended. */
  let writing: { id: string | null; ended: Promise<unknown> } | null = null;
  /** Games being deleted (`hold`). */
  const held = new Set<string>();
  let active = true;
  /** The last game that changed in a way to save. */
  let begun: number | null = null;

  function previousCount() {
    return failed.size - Number(failed.has(useGameStore.getState().gameSerial));
  }

  useAutosaveStore.setState({
    retryPrevious() {
      if (!active || saving) return;
      // What waits while its game is being deleted is newer than its failed copy.
      for (const [serial, job] of failed) if (!pending.has(serial)) pending.set(serial, job);
      if (pending.size) void flush();
    },
    discardCurrent() {
      failed.delete(useGameStore.getState().gameSerial);
    },
    async hold(id) {
      held.add(id);
      // A first save has no row's id yet: it can be this game's.
      if (writing && (writing.id ?? id) === id) await writing.ended;
      return (deleted) => {
        held.delete(id);
        if (!active) return;
        if (!deleted) return void flush();
        for (const jobs of [pending, failed])
          for (const [serial, job] of jobs) if (job.state.savedId === id) jobs.delete(serial);
        useAutosaveStore.setState({ saving: saving || pending.size > 0, unsavedPrevious: previousCount() });
      };
    },
    async settle(id) {
      for (const [serial, job] of failed)
        if (job.state.savedId === id && !pending.has(serial)) pending.set(serial, job);
      void flush();
      await new Promise<void>((done) => {
        const look = () => {
          if (useAutosaveStore.getState().saving) return;
          stop();
          done();
        };
        const stop = useAutosaveStore.subscribe(look);
        look();
      });
      return ![...failed.values()].some(({ state }) => state.savedId === id);
    },
  });

  async function flush(): Promise<void> {
    if (saving) return;
    saving = true;
    if (active) useAutosaveStore.setState({ saving: true });
    try {
      for (const [serial, job] of pending) {
        if (job.state.savedId !== null && held.has(job.state.savedId)) continue;
        pending.delete(serial);
        failed.delete(serial);
        // Undoing the first move needs an update only if the insert succeeded.
        if (!job.state.game.moves.length && job.state.savedId === null) {
          if (active && useGameStore.getState().gameSerial === serial)
            useAutosaveStore.setState({ error: null });
          continue;
        }
        try {
          const saved = save(toGameInput(job.state, job.engine));
          writing = { id: job.state.savedId, ended: saved.catch(() => {}) };
          const id = await saved;
          // Only a successful save can supersede an earlier copy of the same game (one that failed,
          // or was passed over). The reopened position may itself fail and be discarded.
          for (const jobs of [pending, failed])
            for (const [other, previous] of jobs)
              if (other < serial && previous.state.savedId === id) jobs.delete(other);
          // The queued position may predate the ID assigned by this insert.
          const next = pending.get(serial);
          if (next) next.state = { ...next.state, savedId: id };
          const now = useGameStore.getState();
          if (active && now.gameSerial === serial) {
            if (now.savedId === null) now.setSavedId(id);
            useAutosaveStore.setState({ error: null });
          }
        } catch (err) {
          if (!active || pending.has(serial)) continue;
          failed.set(serial, job);
          const message =
            typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
          if (useGameStore.getState().gameSerial === serial)
            useAutosaveStore.setState({ error: `The game could not be saved: ${message}` });
        }
      }
    } finally {
      saving = false;
      writing = null;
      // One whose deletion failed while another game was being saved: it was passed over.
      const more = [...pending.values()].some(({ state }) => !held.has(state.savedId ?? ""));
      // What waits for its game's deletion is not saved yet either: the deletion can fail.
      if (active) useAutosaveStore.setState({ saving: pending.size > 0, unsavedPrevious: previousCount() });
      if (more) void flush();
    }
  }

  /** A clock that runs out ends its game whatever page is open, so the result is saved too. */
  let flag: ReturnType<typeof setTimeout> | undefined;
  const watchClock = () => {
    clearTimeout(flag);
    const { clock } = useGameStore.getState();
    const left = clock?.running ? timeLeft(clock, clock.running.color, Date.now()) : 0;
    if (left > 0) flag = setTimeout(lookAtClock, left + 1);
  };
  const lookAtClock = () => {
    useGameStore.getState().checkFlag();
    watchClock();
  };
  // Timers stand still while a phone sleeps, the clock does not.
  document.addEventListener("visibilitychange", lookAtClock);
  watchClock();

  const unsubscribe = useGameStore.subscribe((state, previous) => {
    if (state.clock !== previous.clock) watchClock();
    if (state.gameSerial !== previous.gameSerial) {
      useAutosaveStore.setState({ error: null, unsavedPrevious: previousCount() });
      return;
    }
    if (state.game === previous.game) return;
    if (state.mode === "two_player" && state.savedId === null) return;
    // Taking back more moves of a finished game only looks at it: nothing new to save yet.
    const shorter = state.game.moves.length < previous.game.moves.length;
    if (shorter && state.savedId === null && begun !== state.gameSerial) return;
    begun = state.gameSerial;
    pending.set(state.gameSerial, { state, engine: deps.engineName() });
    void flush();
  });
  return () => {
    active = false;
    unsubscribe();
    clearTimeout(flag);
    document.removeEventListener("visibilitychange", lookAtClock);
    useAutosaveStore.setState(useAutosaveStore.getInitialState());
  };
}
