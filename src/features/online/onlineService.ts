/**
 * What runs in the background while the app is open (started once, with the
 * other game services in the root layout):
 *
 * - **Flag claims** (online-play.md §6): when the estimate of relay time
 *   passes the friend's deadline, send `flagClaim`; again a second later if
 *   it was stamped too early. Its stamp settles the flag (and moves Rust's
 *   horizon past the deadline, which makes it final).
 * - **Saving** (§12): the game goes into Games like a game against a friend on
 *   this computer: a "two_player" row whose setup says
 *   `{"opponent":"online","timeControl":…,"color":"white","protocol":2}`, White
 *   and Black stored as "You" and "Friend", the PGN with TimeControl and the
 *   clocks. No database change. Aborted games are not kept; a game decided by
 *   a flag or an abort is saved finished only once that is final.
 * - At start: the games saved to return to.
 * - Closing the window during an online game: Rust holds it and tells the
 *   window, which asks first (`OnlineCloseConfirm`).
 */
import { describeOutcome, outcomeOf, resultOf } from "@/features/game/game";
import { gameToPgn } from "@/features/game/pgn";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { commands, type GameInput } from "@/lib/bindings";
import { type GameId, online } from "./backend";
import { sideToMove } from "./log";
import { endMessage } from "./messages";
import { deadline } from "./onlineClock";
import { isFinal, type Session, stampedState, useOnlineStore } from "./onlineStore";

/** The protocol version online games are played with (online-play.md §7). */
export const PROTOCOL = 2;

/** How the players are named in Games: you and your friend. */
export const ONLINE_PLAYERS = { you: "You", friend: "Friend" } as const;

/** The Games row for an online game, or null when it is not kept (aborted, or nothing played yet). */
export function onlineGameInput(session: Session): GameInput | null {
  const state = stampedState(session);
  const end = state.end;
  if (end?.kind === "aborted") return null;
  const final = isFinal(session);
  const finished = final && end?.kind === "over";
  if (state.game.moves.length < 2 && !finished) return null;
  // Until a flag is final the game is saved as still going.
  const game = finished ? state.game : { ...state.game, flagged: undefined };
  const outcome = finished ? outcomeOf(game) : null;
  const stopped =
    end?.kind === "illegal" || end?.kind === "mismatch" || (session.ended !== null && !finished);
  const players =
    session.you === "white"
      ? { white: ONLINE_PLAYERS.you, black: ONLINE_PLAYERS.friend }
      : { white: ONLINE_PLAYERS.friend, black: ONLINE_PLAYERS.you };
  const termination = outcome
    ? describeOutcome(outcome)
    : end?.kind === "mismatch"
      ? "Stopped: the two apps' boards did not match"
      : end?.kind === "illegal"
        ? end.by === session.role
          ? "This app sent a move that is not legal"
          : "Your friend's app sent a move that is not legal"
        : session.ended && !finished
          ? endMessage(session.ended, true)
          : null;
  return {
    id: session.savedId,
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
      new Date(session.startedAt),
      { control: session.setup.timeControl, history: state.clock.history },
      stopped,
    ),
    result: resultOf(outcome),
    termination,
    plyCount: game.moves.length,
  };
}

export interface OnlineServiceDeps {
  save?: (input: GameInput) => Promise<string>;
}

/**
 * Starts the flag claims and the saving, for every board (shown or
 * not: a friend's flag on a board not shown is still claimed, its moves still
 * saved); returns how to stop them.
 */
export function startOnlineService(deps: OnlineServiceDeps = {}): () => void {
  const save = deps.save ?? ((input: GameInput) => commands.gamesSave(input));
  const store = useOnlineStore;

  // --- Saving: one at a time per board; what changed meanwhile is saved right after. ---
  const saves = new Map<
    GameId,
    { saving: boolean; again: boolean; last: { game: number; json: string } | null }
  >();
  async function flush(id: GameId): Promise<void> {
    const state = saves.get(id) ?? { saving: false, again: false, last: null };
    saves.set(id, state);
    if (state.saving) {
      state.again = true;
      return;
    }
    const session = store.getState().boards[id]?.session;
    if (!session) return;
    const input = onlineGameInput(session);
    if (!input) return;
    const json = JSON.stringify({ ...input, id: null });
    if (state.last?.game === session.game && state.last.json === json) return;
    state.saving = true;
    try {
      const rowId = await save(input);
      state.last = { game: session.game, json };
      if (session.savedId === null) {
        store.getState().setSavedId(id, session.game, rowId);
        if (session.roomStartedAt !== null) {
          const row = { startedAt: session.roomStartedAt, game: session.game, id: rowId };
          const settings = useSettingsStore.getState();
          // Each game its own row (at most the ten games Rust holds, newest kept).
          // The single `onlineSavedGame` is only read: it names the row of a game
          // moved from 0.7.0, which a new game must never take.
          const rows = Object.entries({ ...settings.settings.onlineSavedGames, [id]: row }).slice(-10);
          void settings.update("onlineSavedGames", Object.fromEntries(rows));
        }
      }
    } catch (err) {
      console.warn("the online game could not be saved:", err);
    } finally {
      state.saving = false;
      if (state.again) {
        state.again = false;
        void flush(id);
      }
    }
  }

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
    // A claim on its way: wait for its stamp.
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
      if (board.session !== before?.session) void flush(id);
      if (board.session !== before?.session || board.connection !== before?.connection) arm(id);
    }
    // Boards gone: nothing of theirs is kept.
    for (const id of Object.keys(previous.boards)) {
      if (state.boards[id]) continue;
      disarm(id);
      flags.delete(id);
      saves.delete(id);
    }
  });
  void store.getState().loadSaved();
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
    for (const id of flags.keys()) disarm(id);
    stopListening?.();
  };
}
