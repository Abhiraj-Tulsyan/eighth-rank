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
 * - At start: whether a game is saved to return to.
 * - Closing the window during an online game: Rust holds it and tells the
 *   window, which asks first (`OnlineCloseConfirm`).
 */
import { describeOutcome, outcomeOf, resultOf } from "@/features/game/game";
import { gameToPgn } from "@/features/game/pgn";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { commands, type GameInput } from "@/lib/bindings";
import { online } from "./backend";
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

/** Starts the flag claims and the saving; returns how to stop them. */
export function startOnlineService(deps: OnlineServiceDeps = {}): () => void {
  const save = deps.save ?? ((input: GameInput) => commands.gamesSave(input));
  const store = useOnlineStore;

  // --- Saving: one at a time; what changed meanwhile is saved right after. ---
  let saving = false;
  let again = false;
  let lastSaved: { game: number; json: string } | null = null;
  async function flush(): Promise<void> {
    if (saving) {
      again = true;
      return;
    }
    const session = store.getState().session;
    if (!session) return;
    const input = onlineGameInput(session);
    if (!input) return;
    const json = JSON.stringify({ ...input, id: null });
    if (lastSaved?.game === session.game && lastSaved.json === json) return;
    saving = true;
    try {
      const id = await save(input);
      lastSaved = { game: session.game, json };
      if (session.savedId === null) {
        store.getState().setSavedId(session.game, id);
        if (session.roomStartedAt !== null) {
          const row = { startedAt: session.roomStartedAt, game: session.game, id };
          const settings = useSettingsStore.getState();
          // Each game its own row (at most the ten games Rust holds, newest kept).
          // The single `onlineSavedGame` is only read: it names the row of a game
          // moved from 0.7.0, which a new game must never take.
          const gameId = store.getState().gameId;
          if (gameId !== null) {
            const rows = Object.entries({ ...settings.settings.onlineSavedGames, [gameId]: row }).slice(-10);
            void settings.update("onlineSavedGames", Object.fromEntries(rows));
          }
        }
      }
    } catch (err) {
      console.warn("the online game could not be saved:", err);
    } finally {
      saving = false;
      if (again) {
        again = false;
        void flush();
      }
    }
  }

  // --- Flag claims ---
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** When the timer fires (local ms), to keep it while nothing that decides it changed. */
  let armedAt: number | null = null;
  let lastClaim = Number.NEGATIVE_INFINITY;
  const disarm = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    armedAt = null;
  };
  function arm(): void {
    const { session, connection } = store.getState();
    if (!session || session.ended || connection.state !== "connected") {
      disarm();
      return;
    }
    const state = stampedState(session);
    const toMove = sideToMove(state);
    // Only the friend's flag is claimed (their app is the one to move).
    if (toMove === null || toMove === session.you) {
      disarm();
      return;
    }
    const due = deadline(state.clock, toMove);
    if (due === null) {
      disarm();
      return;
    }
    // A claim on its way: wait for its stamp.
    if ([...session.unstamped, ...session.local.map((p) => p.body)].some((b) => b.type === "flagClaim")) {
      disarm();
      return;
    }
    // When the estimate of relay time passes the deadline; again a second after a claim stamped too early.
    const at = Math.max(due - session.offset, lastClaim + 1000);
    if (timer && armedAt === at) return;
    disarm();
    armedAt = at;
    const game = session.game;
    timer = setTimeout(
      () => {
        timer = null;
        armedAt = null;
        const current = store.getState().session;
        if (!current || current.game !== game) return;
        lastClaim = Date.now();
        store.getState().claimFlag();
        arm();
      },
      Math.max(0, at - Date.now()),
    );
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.session !== previous.session) void flush();
    if (state.session !== previous.session || state.connection !== previous.connection) arm();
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
    disarm();
    stopListening?.();
  };
}
