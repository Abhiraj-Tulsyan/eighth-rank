/**
 * What runs in the background while the app is open (started once, with the
 * other game services in the root layout):
 *
 * - **Flag claims** (online-play.md §6): when the estimate of relay time
 *   passes the friend's deadline, send `flagClaim`; again a second later if
 *   it was stamped too early. It is never in the log: its stamp moves Rust's
 *   horizon past the deadline, which decides the flag and makes it final.
 * - **Saving** (§12): the game goes into Games like a game against a friend on
 *   this computer: a "two_player" row whose setup says
 *   `{"opponent":"online","timeControl":…,"color":"white","protocol":2}`, White
 *   and Black stored as "You" and the friend's name ("Friend" while their app
 *   sent none), the PGN with TimeControl and the
 *   clocks. Every save names the game by its online game id (from Rust, the
 *   same on both apps), so a game has one row, after a restart too
 *   (docs/database.md, schema 6). Aborted games are not kept; a game decided
 *   by a flag or an abort is saved finished only once that is final.
 * - At start: the games saved to return to.
 * - Closing the window during an online game: Rust holds it and tells the
 *   window, which asks first (`OnlineCloseConfirm`).
 */
import { create } from "zustand";
import { describeOutcome, outcomeOf, resultOf } from "@/features/game/game";
import { gameToPgn } from "@/features/game/pgn";
import { commands, type GameInput } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { type GameId, online } from "./backend";
import { sideToMove } from "./log";
import { endMessage } from "./messages";
import { deadline } from "./onlineClock";
import { inProgress, isFinal, type Session, stampedState, useOnlineStore } from "./onlineStore";

/** The protocol version online games are played with (online-play.md §7). */
export const PROTOCOL = 2;

/** How the players are named in Games: you and your friend (by name when their app sent one). */
export const ONLINE_PLAYERS = { you: "You", friend: "Friend" } as const;

/** The Games row for an online game, or null when it is not kept (aborted, or nothing played yet). */
export function onlineGameInput(session: Session, friendName: string | null = null): GameInput | null {
  const state = stampedState(session);
  const end = state.end;
  if (end?.kind === "aborted") return null;
  const final = isFinal(session);
  const finished = final && end?.kind === "over";
  if (state.game.moves.length < 2 && !finished) return null;
  // Until its end is final the game is saved as still going, in its PGN too.
  const game = state.game;
  const outcome = finished ? outcomeOf(game) : null;
  const stopped =
    end?.kind === "illegal" || end?.kind === "mismatch" || (session.ended !== null && !finished);
  const friend = friendName ?? ONLINE_PLAYERS.friend;
  const players =
    session.you === "white"
      ? { white: ONLINE_PLAYERS.you, black: friend }
      : { white: friend, black: ONLINE_PLAYERS.you };
  const termination = outcome
    ? describeOutcome(outcome)
    : end?.kind === "mismatch"
      ? "Stopped: the two apps' boards did not match"
      : end?.kind === "illegal"
        ? end.by === session.role
          ? "This app sent a move that is not legal"
          : "Your friend's app sent a move that is not legal"
        : session.ended && !finished
          ? endMessage(session.ended, true, friendName)
          : null;
  return {
    // Never a row's id: the row is found by the game's online game id.
    id: null,
    status: outcome ? "finished" : "in_progress",
    mode: "two_player",
    white: players.white,
    black: players.black,
    engineSetupJson: JSON.stringify({
      opponent: "online",
      timeControl: session.setup.timeControl,
      color: session.you,
      protocol: PROTOCOL,
    }),
    startFen: null,
    pgn: gameToPgn(
      game,
      players,
      // The relay's time of the game's first message: a game opened again keeps its day.
      new Date(session.log[0]?.stamp ?? session.startedAt),
      { control: session.setup.timeControl, history: state.clock.history },
      stopped,
      outcome,
    ),
    result: resultOf(outcome),
    termination,
    plyCount: game.moves.length,
  };
}

type Pending = { input: GameInput; name: string; json: string; failed?: true };
type BoardSaves = {
  /** Its waiting states are being saved, one after the other. */
  busy: boolean;
  /** The save on its way, and when it has ended. */
  writing: { onlineGameId: string; ended: Promise<unknown> } | null;
  pending: Map<string, Pending>;
  saved: Map<string, string>;
};
/**
 * What waits to be saved, and what was, by board and online game id (startOnlineService). A board
 * that is gone keeps its place until nothing of it waits.
 */
const saves = new Map<GameId, BoardSaves>();
/** Games being deleted (`holdOnlineSaves`). */
const held = new Set<string>();

/**
 * Online games that could not be saved and that no next move will save, counted until they are:
 * shown with Retry save. And whether a save is running now.
 */
export const useOnlineSaves = create<{ unsaved: number; saving: boolean; retry(): void }>()(() => ({
  unsaved: 0,
  saving: false,
  retry() {},
}));
function countUnsaved(): void {
  let unsaved = 0;
  let saving = false;
  for (const [id, { pending, writing }] of saves) {
    // What waits for its game's deletion is not saved yet either: the deletion can fail.
    saving ||= !!writing || [...pending.keys()].some((game) => held.has(game));
    const session = useOnlineStore.getState().boards[id]?.session;
    const going = session && inProgress(session) ? session.onlineGameId : null;
    for (const [onlineGameId, { failed }] of pending) if (failed && onlineGameId !== going) unsaved++;
  }
  useOnlineSaves.setState({ unsaved, saving });
}
/** The online games of the last start are back on their boards, or could not be read (startOnlineService). */
let restored: Promise<void> = Promise.resolve();
export const onlineRestored = () => restored;
onTestReset(() => {
  saves.clear();
  held.clear();
  restored = Promise.resolve();
  useOnlineSaves.setState(useOnlineSaves.getInitialState());
});
/** Holds the saves of one online game while it is being deleted (`HoldSaves`, savedGames.ts). */
export async function holdOnlineSaves(onlineGameId?: string | null): Promise<(deleted: boolean) => void> {
  if (!onlineGameId) return () => {};
  held.add(onlineGameId);
  for (const { writing } of saves.values()) if (writing?.onlineGameId === onlineGameId) await writing.ended;
  return (deleted) => {
    held.delete(onlineGameId);
    if (deleted) for (const { pending } of saves.values()) pending.delete(onlineGameId);
    else useOnlineSaves.getState().retry();
    countUnsaved();
  };
}

export interface OnlineServiceDeps {
  /** Saves a game under its online game id, with its board and the board's name (shown in Games). */
  save?: (input: GameInput, onlineGameId: string, board: GameId, name: string) => Promise<string>;
}

/**
 * Starts the flag claims and the saving, for every board (shown or
 * not: a friend's flag on a board not shown is still claimed, its moves still
 * saved); returns how to stop them.
 */
export function startOnlineService(deps: OnlineServiceDeps = {}): () => void {
  const save =
    deps.save ??
    ((input: GameInput, onlineGameId: string, board: GameId, name: string) =>
      commands.gamesSaveOnline(input, onlineGameId, board, name));
  const store = useOnlineStore;

  // --- Saving: one at a time per board. Each change notes its game's newest state at once, by
  // its online game id, so a game's end is still saved when a rematch starts on the board while
  // the save before it is still on its way (the board then holds the new game). A state is kept
  // until it is saved: one that failed is tried again with the board's next change, a rematch's
  // too, once more when the board is left, and with Retry save. ---
  function note(id: GameId): void {
    const board = store.getState().boards[id];
    const session = board?.session;
    if (!board || !session) return;
    // A rename is for each of the board's games, also one that still waits.
    for (const waiting of saves.get(id)?.pending.values() ?? []) waiting.name = board.name;
    // The friend's name when their app sent one (a name that comes later saves the row again).
    const input = onlineGameInput(session, board.friendName);
    if (!input) {
      void flush(id);
      return;
    }
    const state = saves.get(id) ?? { busy: false, writing: null, pending: new Map(), saved: new Map() };
    saves.set(id, state);
    // Its board's name is saved with it: a rename saves it again.
    const json = JSON.stringify({ input, name: board.name });
    if (state.saved.get(session.onlineGameId) === json) {
      // Also when its last change could not be saved, and has now been taken back.
      if (state.pending.delete(session.onlineGameId)) countUnsaved();
      return;
    }
    // One that could not be saved stays counted until it is, also when its state changes meanwhile.
    state.pending.set(session.onlineGameId, {
      ...state.pending.get(session.onlineGameId),
      input,
      name: board.name,
      json,
    });
    void flush(id);
  }
  async function flush(id: GameId): Promise<void> {
    const state = saves.get(id);
    if (!state || state.busy) return;
    state.busy = true;
    // Each state once a run: a game that cannot be saved does not hold up the other.
    const tried = new Set<Pending>();
    // Oldest game first; each game's newest state (a later change replaces it while it waits).
    const waiting = () => [...state.pending].find(([game, p]) => !tried.has(p) && !held.has(game));
    for (let next = waiting(); next; next = waiting()) {
      const [onlineGameId, pending] = next;
      tried.add(pending);
      const before = state.saved.get(onlineGameId);
      try {
        // Noted again while the same state was being saved: nothing new.
        if (before !== pending.json) {
          // Not known until this save has ended: going back to `before` meanwhile is a change too.
          state.saved.delete(onlineGameId);
          const saved = save(pending.input, onlineGameId, id, pending.name);
          state.writing = { onlineGameId, ended: saved.catch(() => {}) };
          countUnsaved();
          await saved;
          state.saved.set(onlineGameId, pending.json);
        }
        if (state.pending.get(onlineGameId) === pending) state.pending.delete(onlineGameId);
      } catch (err) {
        pending.failed = true;
        if (before !== undefined) state.saved.set(onlineGameId, before);
        console.warn("the online game could not be saved:", err);
      }
    }
    state.writing = null;
    state.busy = false;
    if (!state.pending.size && !store.getState().boards[id]) saves.delete(id);
    countUnsaved();
  }
  useOnlineSaves.setState({
    retry() {
      for (const id of saves.keys()) void flush(id);
    },
  });

  // --- Flag claims, per board ---
  const flags = new Map<
    GameId,
    { timer: ReturnType<typeof setTimeout> | null; armedAt: number | null; lastClaim: number }
  >();
  const disarm = (id: GameId) => {
    const f = flags.get(id);
    if (f?.timer) clearTimeout(f.timer);
    if (f) Object.assign(f, { timer: null, armedAt: null });
  };
  function arm(id: GameId): void {
    const board = store.getState().boards[id];
    const session = board?.session;
    if (!session || session.ended || board.connection.state !== "connected") {
      disarm(id);
      return;
    }
    const state = stampedState(session);
    const toMove = sideToMove(state);
    // Only the friend's flag is claimed (their app is the one to move).
    if (toMove === null || toMove === session.you) {
      disarm(id);
      return;
    }
    const due = deadline(state.clock, toMove);
    if (due === null) {
      disarm(id);
      return;
    }
    // A claim on its way: wait for the horizon it moves (the store then drops it).
    if ([...session.unstamped, ...session.local.map((p) => p.body)].some((b) => b.type === "flagClaim")) {
      disarm(id);
      return;
    }
    const f = flags.get(id) ?? { timer: null, armedAt: null, lastClaim: Number.NEGATIVE_INFINITY };
    flags.set(id, f);
    // When the estimate of relay time passes the deadline; again a second after a claim stamped too early.
    const at = Math.max(due - session.offset, f.lastClaim + 1000);
    if (f.timer && f.armedAt === at) return;
    disarm(id);
    f.armedAt = at;
    const game = session.game;
    f.timer = setTimeout(
      () => {
        f.timer = null;
        f.armedAt = null;
        if (store.getState().boards[id]?.session?.game !== game) return;
        f.lastClaim = Date.now();
        store.getState().claimFlag(id);
        arm(id);
      },
      Math.max(0, at - Date.now()),
    );
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.boards === previous.boards) return;
    for (const [id, board] of Object.entries(state.boards)) {
      const before = previous.boards[id];
      if (
        board.session !== before?.session ||
        board.name !== before?.name ||
        board.friendName !== before?.friendName
      )
        note(id);
      if (board.session !== before?.session || board.connection !== before?.connection) arm(id);
    }
    // Boards gone: nothing of theirs is kept, once what waits to be saved is.
    for (const id of Object.keys(previous.boards)) {
      if (state.boards[id]) continue;
      disarm(id);
      flags.delete(id);
      void flush(id);
    }
  });
  restored = store.getState().loadSaved();
  // Closing the window during an online game: Rust holds it, and the window asks first.
  let stopListening: (() => void) | null = null;
  let stopped = false;
  online()
    .onCloseRequested(() => store.getState().askClose())
    .then(
      (stop) => {
        if (stopped) stop();
        else stopListening = stop;
      },
      (err: unknown) => console.warn("could not listen for the window closing:", err),
    );
  return () => {
    stopped = true;
    unsubscribe();
    saves.clear();
    useOnlineSaves.setState(useOnlineSaves.getInitialState());
    for (const id of flags.keys()) disarm(id);
    stopListening?.();
  };
}
