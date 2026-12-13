/**
 * Online play in the window (docs/online-play.md, docs/online-bindings.md):
 * the "Play a friend online" dialog (the version gate, making a code, joining
 * with one) and the game being played.
 *
 * The game itself is never kept here as a board: the session holds the log
 * Rust sends (the whole ordered log, again each time it changes), and the
 * game, the clocks, the offers and the result are worked out from it
 * (`log.ts`), so this app and the friend's always show the same game. Your
 * own messages show at once, before the relay has stamped them.
 *
 * Chat (`chat.ts`) comes in the same log and is kept apart from the game:
 * the room's conversation lives here, in memory only, across rematches, and
 * is gone when the room is left. Chat asks first: Rust's chat machine says
 * whether it is open (`chat` events, `chatConsent` here), and only then can a
 * message be sent; the friend's messages that come while it is not open never
 * reach the window (Rust drops their words).
 */
import { opposite } from "chessops/util";
import { create } from "zustand";
import { type Clock, timeLeft } from "@/features/game/clock";
import {
  type Color,
  currentPosition,
  needsPromotion,
  playMove,
  type Role,
  type SquareName,
} from "@/features/game/game";
import type { MoveAttempt } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { onTestReset } from "@/lib/resettable";
import {
  type ChatAction,
  type ChatView,
  type ConnectionState,
  errorOf,
  type GameEvent,
  type GameId,
  type OnlineEnd,
  type OnlineEvent,
  type OnlineGate,
  type OnlineLogEntry,
  type OnlineMessage,
  type OnlineSetup,
  online,
  type RoomSetup,
  type SavedOnline,
  type WaitingReason,
} from "./backend";
import { boardOfFen, moveMismatch, syncMismatch } from "./board";
import { useCallDevicesStore } from "./callDevicesStore";
import { useCallStore } from "./callStore";
import { CHAT_GAP_MS, CHAT_KEEP, chatToSend } from "./chat";
import { readCode } from "./code";
import {
  canAbort,
  type EventBody,
  type Evidence,
  endIsFinal,
  type GameSetup,
  type LogEvent,
  type OnlineGameState,
  otherSeat,
  replay,
  type Seat,
  sideToMove,
  withHorizon,
  withPending,
} from "./log";
import { codeHint } from "./messages";
import { chargedTime, displayClock } from "./onlineClock";

/** The version gate (§11), asked each time the dialog opens. */
export type GateState =
  | { kind: "checking" }
  | { kind: "open" }
  | { kind: "refused"; gate: OnlineGate }
  | { kind: "error"; message: string };

export type CreateStep =
  | { step: "form" }
  | { step: "creating" }
  /** The code is shown; `friendJoining`: someone is entering it right now. */
  | { step: "waiting"; code: string; expiresAt: number; reason: WaitingReason; friendJoining: boolean }
  | { step: "ended"; end: OnlineEnd }
  | { step: "failed"; message: string };

export type JoinStep =
  /** `error`: what is wrong with the code typed (a typing mistake Rust caught). */
  | { step: "form"; error: string | null }
  | { step: "connecting"; code: string }
  /** The creator's setup: "5+3, you play Black", then Join. */
  | { step: "invitation"; code: string; setup: GameSetup; you: Color }
  | { step: "starting"; code: string; setup: GameSetup; you: Color }
  | { step: "ended"; code: string; end: OnlineEnd }
  | { step: "failed"; code: string; message: string };

export interface Connection {
  state: ConnectionState;
  /** Computer ms of the next try, while not connected. */
  retryAt: number | null;
  /** The round trip while connected. */
  latencyMs: number | null;
}

/** A message sent and not yet in Rust's log; `seq` once `online_send` answered. */
export interface Pending {
  body: EventBody;
  seq: number | null;
}

/** One chat message as the panel shows it. */
export interface ChatLine {
  /** `game:you:seq` or `game:friend:seq`; `local:n` while `online_send` has not answered. */
  id: string;
  game: number;
  mine: boolean;
  text: string;
  /** Yours: not stamped by the relay yet, stamped, or held by the friend's app. The friend's: delivered. */
  state: "sending" | "sent" | "delivered";
}

/** The room's chat (in memory only; it goes with the room). */
export interface ChatState {
  /** Shown, oldest first: the room's games in turn, each in the log's order. */
  lines: ChatLine[];
  /** Sent, not in the log yet. */
  pending: { key: number; game: number; text: string; seq: number | null }[];
  /** The panel is unfolded (not folded away). */
  expanded: boolean;
  /** The friend's messages that came while the panel was not in view. */
  unread: number;
  /** Why the last message did not go (and its words, to put back in the box). */
  error: string | null;
  unsent: string | null;
  /** When the last message went (monotonic ms): the next may go a second later. */
  lastSentAt: number | null;
}

export const newChat = (): ChatState => ({
  lines: [],
  pending: [],
  expanded: true,
  unread: 0,
  error: null,
  unsent: null,
  lastSentAt: null,
});

export interface Session {
  /** The game's number in the room (1, then 2 after a rematch…). */
  game: number;
  role: Seat;
  you: Color;
  /** This game's setup (the creator's colour in this game). */
  setup: GameSetup;
  /** When the room's first game started (relay ms), from the saved session: names the Games row. */
  roomStartedAt: number | null;
  /** When this game began on this computer (ms), for the date in Games. */
  startedAt: number;
  /** The log's stamped messages. */
  log: LogEvent[];
  /** Our own messages in the log not stamped yet. */
  unstamped: EventBody[];
  /** Our own messages sent, not yet in the log. */
  local: Pending[];
  /** Every stamp is final. */
  settled: boolean;
  /** Every message of the friend stamped up to here is in the log; null: nothing promised yet. */
  horizon: number | null;
  /** The friend's app is connected; if not, since when (computer ms). */
  friendHere: boolean;
  friendSince: number | null;
  /** The relay says the friend is here, but nothing came from them for 45 s: since their last message. */
  friendLostSince: number | null;
  /** Relay time minus local time (ms), Rust's estimate. */
  offset: number;
  /** The round trip to the relay now (ms), Rust's estimate; null until known. */
  rtt: number | null;
  /** How long a message takes to reach the relay now (ms), Rust's estimate; null until known. */
  up: number | null;
  /**
   * Your latest move and how far it got: not stamped yet ("sending", since when on
   * this computer), stamped by the relay ("sent"), or held by the friend's app.
   */
  lastMove: { ply: number; state: "sending" | "sent" | "delivered"; since: number } | null;
  /** When it became your turn on this computer: what your clock shows (`Date.now()`)… */
  turnSince: number;
  /** …and the same moment on the monotonic clock, for the think time sent with your move. */
  turnSinceMono: number;
  /** The turn `turnSince` belongs to ("plies:side"), to notice a new one. */
  turnKey: string;
  /** A pawn move waiting for the player to choose a piece. */
  promotion: { from: SquareName; to: SquareName } | null;
  /** The last message could not be sent. */
  sendError: string | null;
  /** The Games row, once saved. */
  savedId: string | null;
  /** Bumped when the board must be redrawn though the position did not change. */
  boardSync: number;
  /** Online play in the room is over (nothing more comes): why. */
  ended: OnlineEnd | null;
  /** Left the view mid-game: the game goes on (Return to your online game). */
  hidden: boolean;
  /** A flag that was waiting for confirmation was cancelled: a move had come in time. */
  flagCancelled: boolean;
  /** How many of the friend's messages the log held last time (chat too): something new means they are there. */
  friendFrames: number;
  /** The room's chat. */
  chat: ChatState;
  /** The friend's position in its latest sync of this game (the board check, `board.ts`). */
  friendBoard: { plies: number; board: string } | null;
  /** The game's end as it was when it became final (`endKey`); null before. */
  finalEnd: string | null;
}

interface OnlineStore {
  dialogOpen: boolean;
  tab: "create" | "join";
  gate: GateState;
  create: CreateStep;
  join: JoinStep;
  connection: Connection;
  session: Session | null;
  /** A session saved on this computer that is not open: "Return to your online game". */
  saved: SavedOnline | null;
  /** That saved game's id, and whether Rust runs it (it reconnected by itself at start). */
  savedGame: GameId | null;
  savedRunning: boolean;
  /**
   * The game this window follows (Rust may run several: the window shows one),
   * and the life of its task it has heard from (a higher life: Rust restarted
   * it from its file). Events of any other game, or of an older life, are dropped.
   */
  gameId: GameId | null;
  life: number;
  /** Events dropped: of a channel given up, another game, or an older life (tests). */
  dropped: number;
  /** Returning to, or leaving, the saved game did not work. */
  error: string | null;
  /** Leaving mid-game was asked for: "Leave the game? Your clock keeps running." */
  confirmLeave: boolean;
  /** The window was closed during an online game: Rust holds it until the person answers. */
  confirmClose: boolean;
  /** The last game made, to try again when the relay could not be reached. */
  lastCreate: OnlineSetup | null;
  /** Bumped whenever a create, join or return starts or is given up: older events are not ours. */
  flow: number;
  /** Chat's consent, as Rust's chat machine last said (null before it said anything in this room). */
  chatConsent: ChatView | null;
  /** A press on the chat's header is on its way to Rust. */
  chatBusy: boolean;
  /** A press Rust refused, in its words. */
  chatPressError: string | null;

  openDialog(): void;
  closeDialog(): void;
  setTab(tab: "create" | "join"): void;
  /** Asks Rust's version gate (§11): only `ok` opens Create and Join. */
  checkGate(): Promise<void>;
  createGame(setup: OnlineSetup): Promise<void>;
  /** After a code ended or failed: back to the choices. */
  createAgain(): void;
  /** Create again with the same choices (after the relay could not be reached). */
  retryCreate(): Promise<void>;
  joinGame(input: string): Promise<void>;
  /** Join pressed after seeing the setup. */
  acceptJoin(): Promise<void>;
  /** Back from the invitation (declined) or from a failure to the code box. */
  joinAgain(): void;
  /** Join again with the same code (after the relay could not be reached). */
  retryJoin(): Promise<void>;
  /** Whether a session is saved on this computer (at start). */
  loadSaved(): Promise<void>;
  returnToGame(): Promise<void>;
  /** Gives up the saved game for good (the start screen's "Leave it"). */
  leaveSaved(): Promise<void>;
  /** Everything Rust says on the channel of a create, join or resume, for this window's game. */
  handle(event: OnlineEvent, flow: number): void;
  /** An event as it comes on a channel: applied only if it is about this window's game. */
  take(event: GameEvent, flow: number): void;

  tryMove(from: SquareName, to: SquareName): MoveAttempt;
  promote(role: Role): boolean;
  cancelPromotion(): void;
  offerDraw(): void;
  answerDraw(accept: boolean): void;
  resign(): void;
  abort(): void;
  claimFlag(): void;
  offerRematch(): void;
  answerRematch(accept: boolean): void;
  /** Leave: mid-game asks first, then only the view closes; after the game, the room is left. */
  askLeave(): void;
  cancelLeave(): void;
  leave(): Promise<void>;
  dismissFlagCancelled(): void;
  /** Sends a chat message (trimmed); false when nothing went (empty, chat not open, or within a second of the last). */
  sendChat(text: string): boolean;
  /** A press on the chat's header: Invite to chat, Accept, Decline, Cancel, End chat, or closing the notice. */
  pressChat(action: ChatAction): Promise<void>;
  /** Folds the chat away or unfolds it. */
  setChatExpanded(expanded: boolean): void;
  /** The words of a message that did not go are back in the box. */
  takeUnsentChat(): void;
  /** Rust held the window's closing during an online game: ask first. */
  askClose(): void;
  cancelClose(): void;
  /** The person agreed: the window closes, the session stays saved and the friend sees you away. */
  closeWindow(): Promise<void>;
  setSavedId(game: number, id: string): void;
}

/** The monotonic clock think time is measured with (swappable in tests). */
let monotonic: () => number = () => performance.now();
onTestReset(() => {
  monotonic = () => performance.now();
});
export function setMonotonicClock(next: (() => number) | undefined): void {
  monotonic = next ?? (() => performance.now());
}

// The game a log describes, worked out once per log (logs are never changed, only replaced).
let replays = new WeakMap<LogEvent[], OnlineGameState>();
onTestReset(() => {
  replays = new WeakMap();
});

/** The setup of game `game` of a room: colours swap in each rematch. */
export function gameSetup(room: RoomSetup, game: number): GameSetup {
  return {
    timeControl: room.timeControl,
    creatorColor: game % 2 === 1 ? room.creatorColor : opposite(room.creatorColor),
  };
}

/** What decides the game in a session: its log, its setup, and what Rust promises about the log. */
export type GameFacts = Pick<Session, "log" | "setup" | "horizon" | "settled" | "role">;

/** The game as stamped so far, with a flag the horizon has decided. */
export function stampedState(session: Pick<GameFacts, "log" | "setup" | "horizon">): OnlineGameState {
  let state = replays.get(session.log);
  if (!state) {
    state = replay(session.setup, session.log);
    replays.set(session.log, state);
  }
  return withHorizon(state, session.setup, session.horizon);
}

/** What Rust promises about the log (for `endIsFinal`). */
export const evidenceOf = (session: Pick<GameFacts, "role" | "settled" | "horizon">): Evidence => ({
  me: session.role,
  settled: session.settled,
  horizon: session.horizon,
});

/** The game as shown: the stamped game with our own messages not stamped yet on top. */
export function shownState(session: Session): OnlineGameState {
  const pending = [...session.unstamped, ...session.local.map((p) => p.body)];
  const state = stampedState(session);
  return pending.length === 0 ? state : withPending(state, session.setup, session.role, pending);
}

/**
 * The clocks as shown (a `clock.ts` clock for the clock bars). Your own move
 * not stamped yet already stops your clock and starts your friend's, as its
 * stamp will: it reaches the relay about one way after you made it, so your
 * friend's clock starts then, and your clock is charged what the relay will
 * charge for it (§6: your think time, or more on a link slower than the
 * allowance). The stamp, when it comes, sets both exactly.
 */
export function clockShown(session: Session): Clock {
  const stamped = stampedState(session);
  const plies = stamped.game.moves.length;
  const yours = [...session.unstamped, ...session.local.map((p) => p.body)].find(
    (b): b is Extract<EventBody, { type: "move" }> => b.type === "move" && b.ply === plies,
  );
  const clock = stamped.clock;
  if (!yours || stamped.end || sideToMove(stamped) !== session.you) {
    return displayClock(
      clock,
      sideToMove(stamped),
      session.you,
      session.turnSince,
      session.offset,
      oneWay(session),
    );
  }
  const increment = clock.control.increment * 1000;
  const arrives = session.turnSince + yours.thinkMs + oneWay(session);
  const spent =
    clock.since === null ? 0 : chargedTime(arrives - (clock.since - session.offset), yours.thinkMs);
  return {
    control: clock.control,
    left: { ...clock.left, [session.you]: Math.max(0, clock.left[session.you] - spent) + increment },
    running: { color: opposite(session.you), since: arrives },
    history: [...clock.history],
  };
}

/** The estimated time a message takes to reach the relay now (Rust's, or half the round trip). */
const oneWay = (session: Session): number => session.up ?? (session.rtt ?? 0) / 2;

/** Your time left as your clock shows it at `now` (local ms); null while your clock does not run. */
export function yourTimeLeft(session: Session, now: number): number | null {
  const clock = clockShown(session);
  return clock.running?.color === session.you ? timeLeft(clock, session.you, now) : null;
}

/** A game's end as it stands: the moves played, the end and the clocks. */
export const endKey = (state: OnlineGameState): string =>
  JSON.stringify({ plies: state.game.moves.length, end: state.end, clock: state.clock });

/**
 * The game is over for good (not waiting for a confirmation). Once its end was
 * final it stays final while it stays the same (`finalEnd`): a message sent
 * after the game (a rematch offer, chat) leaves the log unsettled until its
 * receipt comes, but nothing sent after a final end can come before it.
 */
export function isFinal(session: GameFacts & { finalEnd?: string | null }): boolean {
  const state = stampedState(session);
  if (endIsFinal(state, evidenceOf(session))) return true;
  return state.end !== null && session.finalEnd != null && session.finalEnd === endKey(state);
}

/** The end to remember as final: the first one that was (`finalEnd`), else this log's if it is final now. */
export function confirmedEnd(session: GameFacts, before: string | null): string | null {
  if (before !== null) return before;
  const state = stampedState(session);
  return endIsFinal(state, evidenceOf(session)) ? endKey(state) : null;
}

/** An online game is being played (not over, the room open): updates wait for it. */
export function onlineGameInProgress(
  s: Pick<OnlineStore, "session"> & Partial<Pick<OnlineStore, "saved" | "savedRunning">>,
): boolean {
  const session = s.session;
  if (session !== null) return session.ended === null && !isFinal(session);
  // A game Rust runs that this window does not show yet (it reconnected by itself at start).
  return s.saved != null && s.savedRunning === true;
}

/** The turn a game is at: its ply count and the side to move. */
const turnKeyOf = (state: OnlineGameState) => `${state.game.moves.length}:${sideToMove(state) ?? "-"}`;

/** The session with `turnSince` at now when it has just become your turn: your think time counts from here. */
function markTurn(session: Session): Session {
  const shown = shownState(session);
  const key = turnKeyOf(shown);
  if (key === session.turnKey) return session;
  return sideToMove(shown) === session.you
    ? { ...session, turnKey: key, turnSince: Date.now(), turnSinceMono: monotonic() }
    : { ...session, turnKey: key };
}

function newSession(game: number, role: Seat, you: Color, room: RoomSetup): Session {
  const setup = gameSetup(room, game);
  const session: Session = {
    game,
    role,
    you,
    setup,
    roomStartedAt: null,
    startedAt: Date.now(),
    log: [],
    unstamped: [],
    local: [],
    settled: true,
    horizon: null,
    friendHere: true,
    friendSince: null,
    friendLostSince: null,
    offset: 0,
    rtt: null,
    up: null,
    lastMove: null,
    turnSince: Date.now(),
    turnSinceMono: monotonic(),
    turnKey: "",
    promotion: null,
    sendError: null,
    savedId: null,
    boardSync: 0,
    ended: null,
    hidden: false,
    flagCancelled: false,
    friendFrames: 0,
    chat: newChat(),
    friendBoard: null,
    finalEnd: null,
  };
  return markTurn(session);
}

/** Whether the chat panel is in view: unfolded, and the game shown. */
const chatInView = (session: Session) => session.chat.expanded && !session.hidden;

/** Whether chat is open (both agreed, or the friend's app is older): messages can be sent. */
export const chatIsOpen = (consent: ChatView | null): boolean => consent?.phase === "open";

/**
 * The chat of game `game` from its log: your messages and the friend's, in
 * the log's order, then what you sent that is not in the log yet. A message
 * of the friend's seen for the first time is counted as unread when the
 * panel is not in view. A message with no words is not shown: one restored
 * from the session file, or one of the friend's that came while chat was not
 * open (Rust dropped its words).
 */
export function chatWithLog(
  chat: ChatState,
  game: number,
  entries: readonly OnlineLogEntry[],
  inView: boolean,
): ChatState {
  const known = new Set(chat.lines.map((l) => l.id));
  let unread = chat.unread;
  const lines: ChatLine[] = [];
  const mineSeqs = new Set<number>();
  for (const e of entries) {
    if (e.message.type !== "chat") continue;
    if (e.mine) mineSeqs.add(e.seq);
    if (e.message.text === "") continue;
    const id = `${game}:${e.mine ? "you" : "friend"}:${e.seq}`;
    if (!e.mine && !known.has(id) && !inView) unread += 1;
    lines.push({
      id,
      game,
      mine: e.mine,
      text: e.message.text,
      state: !e.mine ? "delivered" : e.stamp === null ? "sending" : e.delivered ? "delivered" : "sent",
    });
  }
  // Rust sends the whole log each time; a line once shown stays (a log never loses a message).
  const fresh = new Set(lines.map((l) => l.id));
  const all = [
    ...chat.lines.filter((l) => l.game < game || (l.game === game && !fresh.has(l.id))),
    ...lines,
    ...chat.lines.filter((l) => l.game > game),
  ];
  return {
    ...chat,
    lines: all.slice(-CHAT_KEEP),
    unread,
    pending: chat.pending.filter((p) => !(p.game === game && p.seq !== null && mineSeqs.has(p.seq))),
  };
}

/** The lines to show: the log's, then your messages not in it yet. */
export function chatShown(chat: ChatState): ChatLine[] {
  return [
    ...chat.lines,
    ...chat.pending.map(
      (p): ChatLine => ({ id: `local:${p.key}`, game: p.game, mine: true, text: p.text, state: "sending" }),
    ),
  ];
}

/** Your latest move and how far it got (see `Session.lastMove`). */
function lastMoveOf(
  session: Session,
  entries: readonly OnlineLogEntry[],
  local: readonly Pending[],
): Session["lastMove"] {
  let latest: { ply: number; state: "sending" | "sent" | "delivered" } | null = null;
  for (const e of entries) {
    if (!e.mine || e.message.type !== "move") continue;
    if (latest && e.message.ply < latest.ply) continue;
    const state = e.stamp === null ? "sending" : e.delivered ? "delivered" : "sent";
    latest = { ply: e.message.ply, state };
  }
  for (const p of local) {
    if (p.body.type === "move" && (!latest || p.body.ply >= latest.ply))
      latest = { ply: p.body.ply, state: "sending" };
  }
  if (!latest) return null;
  const same = session.lastMove?.ply === latest.ply && session.lastMove.state === latest.state;
  return { ...latest, since: same && session.lastMove ? session.lastMove.since : Date.now() };
}

/**
 * A game's log as Rust sent it, read as `log.ts` reads it: the stamped
 * messages of both seats, and our own not stamped yet. Chat is not part of
 * the game (log.ts): the chat panel has it.
 */
export function readLog(
  entries: readonly OnlineLogEntry[],
  role: Seat,
): { log: LogEvent[]; unstamped: EventBody[] } {
  const friend = otherSeat(role);
  const log: LogEvent[] = [];
  const unstamped: EventBody[] = [];
  for (const entry of entries) {
    if (entry.message.type === "chat") continue;
    if (entry.stamp === null || entry.stamp === undefined) {
      if (entry.mine) unstamped.push(entry.message);
    } else {
      log.push({
        sender: entry.mine ? role : friend,
        seq: entry.seq,
        stamp: entry.stamp,
        body: entry.message,
      });
    }
  }
  return { log, unstamped };
}

/** The log Rust sent, read into the session. */
function withLog(
  session: Session,
  entries: readonly OnlineLogEntry[],
  settled: boolean,
  horizon: number | null,
): Session {
  const { log, unstamped } = readLog(entries, session.role);
  // What we sent is in the log now: by its number, or (a move) by its ply.
  const mine = entries.filter((e) => e.mine);
  const local = session.local.filter(
    (p) =>
      !mine.some(
        (e) =>
          (p.seq !== null && e.seq === p.seq) ||
          (p.body.type === "move" && e.message.type === "move" && e.message.ply === p.body.ply),
      ),
  );
  const before = stampedState(session);
  // Something new from the friend (a chat message too): their connection is not lost after all.
  const friendFrames = entries.filter((e) => !e.mine).length;
  const heard = friendFrames > session.friendFrames;
  const read = { ...session, log, settled, horizon };
  const next = markTurn({
    ...read,
    unstamped,
    local,
    lastMove: lastMoveOf(session, entries, local),
    friendLostSince: heard ? null : session.friendLostSince,
    friendFrames,
    chat: chatWithLog(session.chat, session.game, entries, chatInView(session)),
    finalEnd: confirmedEnd(read, session.finalEnd),
  });
  // A flag that waited for confirmation, gone: a move had reached the relay in time.
  const cancelled = before.end !== null && before.proof !== null && stampedState(next).end === null;
  return cancelled ? { ...next, flagCancelled: true } : next;
}

const message = (err: unknown) => errorOf(err).message;

/** Numbers chat messages sent until `online_send` answers. */
let chatKeys = 0;
onTestReset(() => {
  chatKeys = 0;
});

export const useOnlineStore = create<OnlineStore>()((set, get) => {
  /** Changes the session if it is still game `game` of the game `id` (the one followed when it was asked). */
  const updateSession = (game: number, change: (s: Session) => Session, id: GameId | null = get().gameId) => {
    const s = get().session;
    if (s && s.game === game && get().gameId === id) set({ session: change(s) });
  };
  /** The game this window follows (the call bar and diagnostics take it when drawn). */
  const follow = (id: GameId | null, life = 0) => set({ gameId: id, life });

  /** Sends one message of the game shown, showing it at once. */
  const send = (body: OnlineMessage) => {
    const s = get().session;
    const id = get().gameId;
    if (!s || s.ended || id === null) return;
    const entry: Pending = { body, seq: null };
    const lastMove =
      body.type === "move" ? { ply: body.ply, state: "sending" as const, since: Date.now() } : s.lastMove;
    set({ session: markTurn({ ...s, local: [...s.local, entry], sendError: null, lastMove }) });
    online()
      .send(id, body)
      .then(
        ({ seq }) =>
          updateSession(
            s.game,
            (now) => {
              // Already in the log (it came before this answer): nothing is waiting any more.
              const logged =
                now.log.some((e) => e.sender === now.role && e.seq === seq) ||
                (body.type === "move" && now.unstamped.some((u) => u.type === "move" && u.ply === body.ply));
              const local = logged
                ? now.local.filter((p) => p !== entry)
                : now.local.map((p) => (p === entry ? { ...p, seq } : p));
              return markTurn({ ...now, local });
            },
            id,
          ),
        (err: unknown) =>
          updateSession(
            s.game,
            (now) =>
              markTurn({
                ...now,
                local: now.local.filter((p) => p !== entry),
                sendError: `That could not be sent: ${message(err)}`,
                boardSync: now.boardSync + 1,
              }),
            id,
          ),
      );
  };

  /** The game as shown, for the player's own actions. */
  const shown = () => {
    const s = get().session;
    return s && !s.ended ? { session: s, state: shownState(s) } : null;
  };

  const startFlow = () => {
    const flow = get().flow + 1;
    set({ flow });
    return flow;
  };
  const listener = (flow: number) => (event: GameEvent) => get().take(event, flow);
  /** Follows the saved game: its state now, then its events (hidden until Return). */
  const attach = async (hidden: boolean) => {
    const { saved, savedGame } = get();
    if (!saved || savedGame === null) return;
    const flow = startFlow();
    follow(savedGame);
    const resumed = newSession(saved.game, saved.role, saved.you, saved.setup);
    // A game returned to after a restart keeps its Games row (one from 0.7.0: the single one kept then).
    const settings = useSettingsStore.getState().settings;
    const single = settings.onlineSavedGame;
    const row =
      settings.onlineSavedGames[savedGame] ??
      (single && single.startedAt === saved.startedAt && single.game === saved.game ? single : null);
    set({
      session: { ...resumed, roomStartedAt: saved.startedAt, savedId: row?.id ?? null, hidden },
      error: null,
      connection: { state: "connecting", retryAt: null, latencyMs: null },
    });
    try {
      await online().resume(savedGame, listener(flow));
    } catch (err) {
      if (get().flow !== flow) return;
      follow(null);
      set({ session: null, error: `Your online game could not be opened: ${message(err)}` });
    }
  };
  /** Leaves a game this window no longer follows (its create or join was given up). */
  const giveUp = (id: GameId, what: string) => {
    online()
      .leave(id)
      .catch((err: unknown) => console.warn(`could not give up ${what}:`, message(err)));
  };

  /** Plays a move from the game shown (the think time measured since your turn began). */
  const sendMove = (
    session: Session,
    state: OnlineGameState,
    from: SquareName,
    to: SquareName,
    role?: Role,
  ) => {
    const next = playMove(state.game, from, to, role);
    const played = next?.moves.at(-1);
    if (!next || !played) return false;
    send({
      type: "move",
      ply: state.game.moves.length,
      uci: played.uci,
      thinkMs: Math.max(0, Math.round(monotonic() - session.turnSinceMono)),
      // The board after it, as this window has it: the friend's window compares (board.ts).
      board: boardOfFen(played.fenAfter),
    });
    return true;
  };

  /**
   * The board check (protocol 2, `board.ts`): the log's moves, and the
   * friend's latest sync, against this window's own board. The first
   * difference stops the game on both sides: this app says so to the friend
   * (once), and its window shows it at once. Never mended silently.
   */
  const checkBoards = () => {
    const s = get().session;
    if (!s || s.ended) return;
    const said = (b: EventBody) => b.type === "boardMismatch";
    if (s.log.some((e) => said(e.body)) || s.unstamped.some(said) || s.local.some((p) => said(p.body)))
      return;
    const game = stampedState(s).game;
    const found = moveMismatch(game, s.log) ?? syncMismatch(game, s.friendBoard);
    if (found) send({ type: "boardMismatch", ply: found.ply, on: found.on });
  };

  /**
   * Both pressed Rematch at the same moment (docs/online-play.md §9): the two
   * offers crossed, so the log says the rematch is agreed, but Rust starts the
   * next game only on an accept (an old, declined offer must never count as a
   * yes). This app then sends one `rematchAccept`: once per game (none while an
   * accept of either side is in the log or on its way), only once the game is
   * final, and never after either player left.
   */
  const acceptCrossedRematch = () => {
    const s = get().session;
    if (!s || s.ended || !isFinal(s) || !stampedState(s).rematch.agreed) return;
    const said = [...s.log.map((e) => e.body), ...s.unstamped, ...s.local.map((p) => p.body)];
    if (said.some((b) => b.type === "rematchAccept" || b.type === "leave")) return;
    send({ type: "rematchAccept" });
  };

  return {
    dialogOpen: false,
    tab: "create",
    gate: { kind: "checking" },
    create: { step: "form" },
    join: { step: "form", error: null },
    connection: { state: "connecting", retryAt: null, latencyMs: null },
    session: null,
    saved: null,
    savedGame: null,
    savedRunning: false,
    gameId: null,
    life: 0,
    dropped: 0,
    error: null,
    confirmLeave: false,
    confirmClose: false,
    lastCreate: null,
    flow: 0,
    chatConsent: null,
    chatBusy: false,
    chatPressError: null,

    openDialog() {
      set({ dialogOpen: true, create: { step: "form" }, join: { step: "form", error: null }, error: null });
      void get().checkGate();
    },

    closeDialog() {
      const { create, join } = get();
      // Closing gives up a code that is waiting, or an invitation not yet taken.
      const waiting = create.step === "creating" || create.step === "waiting";
      const joining = join.step === "connecting" || join.step === "invitation";
      const id = get().gameId;
      startFlow();
      set({ dialogOpen: false, create: { step: "form" }, join: { step: "form", error: null } });
      // A game whose id is not known yet is given up when its id comes (createGame, joinGame).
      if ((waiting || joining) && id !== null && !get().session) {
        follow(null);
        giveUp(id, "the code");
      }
    },

    setTab(tab) {
      set({ tab });
    },

    async checkGate() {
      set({ gate: { kind: "checking" } });
      try {
        const gate = await online().gate();
        set({ gate: gate.kind === "ok" ? { kind: "open" } : { kind: "refused", gate } });
      } catch (err) {
        set({ gate: { kind: "error", message: message(err) } });
      }
    },

    async createGame(setup) {
      const flow = startFlow();
      follow(null);
      set({
        lastCreate: setup,
        create: { step: "creating" },
        connection: { state: "connecting", retryAt: null, latencyMs: null },
      });
      const settings = useSettingsStore.getState();
      void settings.update("onlineTimeControl", setup.timeControl);
      void settings.update("onlineColor", setup.color);
      try {
        const id = await online().create(setup, listener(flow));
        // Given up while Rust made it (the dialog closed): leave it.
        if (get().flow !== flow) giveUp(id, "the code");
        else if (get().gameId === null) follow(id, get().life);
      } catch (err) {
        if (get().flow !== flow) return;
        set({ create: { step: "failed", message: message(err) } });
      }
    },

    createAgain() {
      startFlow();
      set({ create: { step: "form" } });
    },

    async retryCreate() {
      const setup = get().lastCreate;
      if (setup) await get().createGame(setup);
    },

    async joinGame(input) {
      const reading = readCode(input);
      if (reading.kind !== "ok") return;
      const flow = startFlow();
      follow(null);
      set({
        join: { step: "connecting", code: reading.code },
        connection: { state: "connecting", retryAt: null, latencyMs: null },
      });
      try {
        const id = await online().join(reading.code, listener(flow));
        if (get().flow !== flow) giveUp(id, "the invitation");
        else if (get().gameId === null) follow(id, get().life);
      } catch (err) {
        if (get().flow !== flow) return;
        const { kind, message: text } = errorOf(err);
        // A typing mistake Rust caught (the box catches them first, with the same rule).
        if (kind === "invalidInput") set({ join: { step: "form", error: codeHint({ kind: "typo" }) } });
        else set({ join: { step: "failed", code: reading.code, message: text } });
      }
    },

    async acceptJoin() {
      const join = get().join;
      if (join.step !== "invitation") return;
      const flow = get().flow;
      const id = get().gameId;
      set({ join: { ...join, step: "starting" } });
      try {
        if (id === null) throw new Error("No online game is running.");
        await online().accept(id);
      } catch (err) {
        if (get().flow !== flow || get().session) return;
        set({ join: { step: "failed", code: join.code, message: message(err) } });
      }
    },

    async retryJoin() {
      const join = get().join;
      if (join.step === "ended" || join.step === "failed") await get().joinGame(join.code);
    },

    joinAgain() {
      const join = get().join;
      const id = get().gameId;
      startFlow();
      set({ join: { step: "form", error: null } });
      if ((join.step === "invitation" || join.step === "connecting") && id !== null && !get().session) {
        follow(null);
        giveUp(id, "the invitation");
      }
    },

    async loadSaved() {
      try {
        // This window shows one game: the first one Rust holds that was played (a
        // code still waiting for its friend has nothing to return to).
        const found = (await online().games()).find((g) => g.saved !== null);
        if (get().session) return;
        set({
          saved: found?.saved ?? null,
          savedGame: found?.id ?? null,
          savedRunning: found?.running ?? false,
        });
        // Rust reconnected it at start (or it ended since): followed at once,
        // hidden until Return, so nothing plays unseen (its moves are saved to
        // Games, a flag is claimed, an update waits).
        if (found && (found.running || found.over)) await attach(true);
      } catch (err) {
        console.warn("could not read the saved online game:", message(err));
      }
    },

    async returnToGame() {
      const { session, saved } = get();
      if (session?.hidden) {
        const unread = session.chat.expanded ? 0 : session.chat.unread;
        set({
          session: { ...session, hidden: false, chat: { ...session.chat, unread } },
          saved: null,
          savedGame: null,
          savedRunning: false,
        });
        return;
      }
      if (!saved || session) return;
      await attach(false);
    },

    async leaveSaved() {
      const { saved, session, savedGame } = get();
      if (!saved || savedGame === null || (session && !session.hidden)) return;
      startFlow();
      try {
        await online().leave(savedGame);
        follow(null);
        set({ session: null, saved: null, savedGame: null, savedRunning: false, error: null });
      } catch (err) {
        set({ error: `The online game could not be left: ${message(err)}` });
      }
    },

    take({ game, life, event }, flow) {
      // A channel of a create, join or return this window gave up.
      if (flow !== get().flow) {
        set({ dropped: get().dropped + 1 });
        return;
      }
      const following = get().gameId;
      // Another game's event (a late one of a game this window no longer
      // follows), or one from before its task was restarted: not ours.
      if ((following !== null && game !== following) || life < get().life) {
        set({ dropped: get().dropped + 1 });
        return;
      }
      if (following === null) follow(game, life);
      else if (life > get().life) set({ life });
      get().handle(event, flow);
    },

    handle(event, flow) {
      if (flow !== get().flow) return;
      const { create, join, session } = get();
      switch (event.type) {
        case "waiting":
          set({
            create: {
              step: "waiting",
              code: event.code,
              expiresAt: event.expiresAt,
              reason: event.reason,
              friendJoining: false,
            },
          });
          return;
        case "joining":
          if (create.step === "waiting") set({ create: { ...create, friendJoining: true } });
          return;
        case "invitation":
          if (join.step === "connecting") {
            set({
              join: { step: "invitation", code: join.code, setup: gameSetup(event.setup, 1), you: event.you },
            });
          }
          return;
        case "started": {
          if (session?.game === event.game && session.role === event.role) return;
          // A new room: the last room's call and chat are not shown (a rematch keeps both).
          if (!session) {
            useCallStore.getState().reset();
            useCallDevicesStore.getState().dismiss();
            set({ chatConsent: null, chatBusy: false, chatPressError: null });
          }
          // The room's start (the same on both apps) names its Games row, so a game returned to
          // after a restart keeps it.
          const next = {
            ...newSession(event.game, event.role, event.you, event.setup),
            roomStartedAt: event.startedAt,
          };
          set({
            session: session
              ? // A rematch: the same room, its connection, friend and clock.
                {
                  ...next,
                  offset: session.offset,
                  rtt: session.rtt,
                  up: session.up,
                  friendHere: session.friendHere,
                  friendSince: session.friendSince,
                  friendLostSince: session.friendLostSince,
                  // The conversation goes on in the rematch (in memory, as before).
                  chat: session.chat,
                }
              : next,
            saved: null,
            savedGame: null,
            savedRunning: false,
            dialogOpen: false,
            create: { step: "form" },
            join: { step: "form", error: null },
            confirmLeave: false,
          });
          return;
        }
        case "log":
          if (session && event.game === session.game) {
            set({
              session: {
                ...withLog(session, event.entries, event.settled, event.horizon),
                friendBoard: event.friendBoard,
              },
            });
            checkBoards();
            acceptCrossedRematch();
          } else if (session && event.game < session.game) {
            // The last game's late messages (a chat sent as the rematch began): chat only.
            set({
              session: {
                ...session,
                chat: chatWithLog(session.chat, event.game, event.entries, chatInView(session)),
              },
            });
          }
          return;
        case "connection":
          set({
            connection: { state: event.state, retryAt: event.retryAt, latencyMs: event.latencyMs ?? null },
          });
          return;
        case "friend":
          if (session) {
            set({
              session: {
                ...session,
                friendHere: event.here,
                friendSince: event.here ? null : event.since,
                friendLostSince: event.here && event.lost ? event.since : null,
              },
            });
          }
          return;
        case "clock":
          if (session)
            set({ session: { ...session, offset: event.offsetMs, rtt: event.rttMs, up: event.upMs } });
          return;
        case "call":
          useCallStore.getState().take(event.call);
          return;
        case "chat": {
          const opened = chatIsOpen(event.chat) && !chatIsOpen(get().chatConsent);
          set({ chatConsent: event.chat, chatPressError: null });
          // Chat has just opened (both agreed): unfold it, so the box is there to type in.
          if (opened && session && !session.chat.expanded) {
            set({ session: { ...session, chat: { ...session.chat, expanded: true, unread: 0 } } });
          }
          return;
        }
        case "callLevel":
          useCallStore.getState().level(event.me, event.level, event.speaking);
          return;
        case "callDevice":
          useCallDevicesStore.getState().takeNotice(event.notice);
          return;
        case "ended":
          if (session) {
            // After a problem at the relay the game stays saved: it can be returned to later.
            set({ session: { ...session, ended: event.reason, promotion: null } });
          } else if (create.step === "creating" || create.step === "waiting") {
            set({ create: { step: "ended", end: event.reason } });
          } else if (join.step === "connecting" || join.step === "invitation" || join.step === "starting") {
            set({ join: { step: "ended", code: join.code, end: event.reason } });
          }
          return;
      }
    },

    tryMove(from, to) {
      const now = shown();
      if (!now) return "illegal";
      const { session, state } = now;
      const redraw = () => {
        set({ session: { ...session, boardSync: session.boardSync + 1 } });
        return "illegal" as const;
      };
      if (session.promotion || sideToMove(state) !== session.you) return redraw();
      // Your own clock has run out: a move now would not count.
      if ((yourTimeLeft(session, Date.now()) ?? 1) <= 0) return redraw();
      if (needsPromotion(currentPosition(state.game), from, to)) {
        set({ session: { ...session, promotion: { from, to } } });
        return "promotion";
      }
      return sendMove(session, state, from, to) ? "played" : redraw();
    },

    promote(role) {
      const now = shown();
      const promotion = now?.session.promotion;
      if (!now || !promotion) return false;
      const { session, state } = now;
      set({ session: { ...session, promotion: null, boardSync: session.boardSync + 1 } });
      if (sideToMove(state) !== session.you) return false;
      return sendMove(session, state, promotion.from, promotion.to, role);
    },

    cancelPromotion() {
      const s = get().session;
      if (s) set({ session: { ...s, promotion: null, boardSync: s.boardSync + 1 } });
    },

    offerDraw() {
      const now = shown();
      if (!now || now.state.end) return;
      const { session, state } = now;
      const offer = state.drawOffer;
      // The friend's offer is open: offering back accepts it.
      if (offer && offer.by !== session.role) send({ type: "drawAccept", offerSeq: offer.seq });
      else if (!offer && !state.drawBlocked[session.role]) {
        send({ type: "drawOffer", ply: state.game.moves.length });
      }
    },

    answerDraw(accept) {
      const now = shown();
      const offer = now?.state.drawOffer;
      if (!now || now.state.end || !offer || offer.by === now.session.role) return;
      send(
        accept ? { type: "drawAccept", offerSeq: offer.seq } : { type: "drawDecline", offerSeq: offer.seq },
      );
    },

    resign() {
      const now = shown();
      if (now && !now.state.end) send({ type: "resign" });
    },

    abort() {
      const now = shown();
      if (now && canAbort(now.state)) send({ type: "abort" });
    },

    claimFlag() {
      const now = shown();
      if (now && !now.state.end) send({ type: "flagClaim" });
    },

    offerRematch() {
      const now = shown();
      const end = now?.state.end;
      if (!now || !end || end.kind === "illegal" || end.kind === "mismatch" || !isFinal(now.session)) return;
      const { session, state } = now;
      const r = state.rematch;
      if (r.left || r.mismatch || r.agreed) return;
      if (r.offer && r.offer.by !== session.role) send({ type: "rematchAccept" });
      else if (!r.offer) send({ type: "rematchOffer" });
    },

    answerRematch(accept) {
      const now = shown();
      const offer = now?.state.rematch.offer;
      if (!now?.state.end || !offer || offer.by === now.session.role) return;
      send(accept ? { type: "rematchAccept" } : { type: "rematchDecline" });
    },

    askLeave() {
      if (!get().session) return;
      if (onlineGameInProgress(get())) set({ confirmLeave: true });
      else void get().leave();
    },

    cancelLeave() {
      set({ confirmLeave: false });
    },

    async leave() {
      const s = get().session;
      if (!s) return;
      // Mid-game only the view closes: the game goes on and your clock keeps running.
      if (onlineGameInProgress(get())) {
        set({ session: { ...s, hidden: true, promotion: null }, confirmLeave: false });
        return;
      }
      startFlow();
      const id = get().gameId;
      follow(null);
      // After a problem at the relay (or in 8th Rank) the game stays saved, to return to later.
      const keep = s.ended?.kind === "relayError" || s.ended?.kind === "stopped";
      set({
        session: null,
        confirmLeave: false,
        saved: keep
          ? { role: s.role, game: s.game, setup: roomOf(s), you: s.you, startedAt: s.roomStartedAt ?? 0 }
          : null,
        savedGame: keep ? id : null,
        savedRunning: false,
      });
      if (s.ended || id === null) return; // nothing more to tell Rust: the room is over
      await online()
        .leave(id)
        .catch((err: unknown) => console.warn("could not leave the online game:", message(err)));
    },

    askClose() {
      set({ confirmClose: true });
    },

    cancelClose() {
      set({ confirmClose: false });
    },

    async closeWindow() {
      set({ confirmClose: false });
      await online()
        .closeWindow()
        .catch((err: unknown) => console.warn("could not close the window:", message(err)));
    },

    dismissFlagCancelled() {
      const s = get().session;
      if (s) set({ session: { ...s, flagCancelled: false } });
    },

    sendChat(typed) {
      const s = get().session;
      if (!s || s.ended || !chatIsOpen(get().chatConsent)) return false;
      const text = chatToSend(typed);
      if (text === null) return false;
      const last = s.chat.lastSentAt;
      if (last !== null && monotonic() - last < CHAT_GAP_MS) {
        set({ session: { ...s, chat: { ...s.chat, error: "Wait a second between chat messages." } } });
        return false;
      }
      chatKeys += 1;
      const key = chatKeys;
      const game = s.game;
      /** Changes the chat of the room still open (whatever game it is at now). */
      const update = (change: (c: ChatState) => ChatState) => {
        const now = get().session;
        if (now && now.role === s.role && now.roomStartedAt === s.roomStartedAt) {
          set({ session: { ...now, chat: change(now.chat) } });
        }
      };
      set({
        session: {
          ...s,
          chat: {
            ...s.chat,
            pending: [...s.chat.pending, { key, game, text, seq: null }],
            error: null,
            unsent: null,
            lastSentAt: monotonic(),
          },
        },
      });
      const id = get().gameId;
      if (id === null) return false;
      online()
        .send(id, { type: "chat", text })
        .then(
          ({ seq }) =>
            update((c) => {
              // Already in the log (it came before this answer): nothing is waiting any more.
              const logged = c.lines.some((l) => l.id === `${game}:you:${seq}`);
              return {
                ...c,
                pending: logged
                  ? c.pending.filter((p) => p.key !== key)
                  : c.pending.map((p) => (p.key === key ? { ...p, seq } : p)),
                // A second from when Rust took it: the next one is never refused for coming early.
                lastSentAt: monotonic(),
              };
            }),
          (err: unknown) =>
            update((c) => ({
              ...c,
              pending: c.pending.filter((p) => p.key !== key),
              error: `Not sent: ${message(err)}`,
              unsent: text,
            })),
        );
      return true;
    },

    async pressChat(action) {
      set({ chatBusy: true, chatPressError: null });
      try {
        const id = get().gameId;
        if (id === null) throw new Error("No online game is running.");
        await online().chat(id, action);
        set({ chatBusy: false });
      } catch (err) {
        set({ chatBusy: false, chatPressError: message(err) });
      }
    },

    setChatExpanded(expanded) {
      const s = get().session;
      if (s) set({ session: { ...s, chat: { ...s.chat, expanded, unread: expanded ? 0 : s.chat.unread } } });
    },

    takeUnsentChat() {
      const s = get().session;
      if (s?.chat.unsent) set({ session: { ...s, chat: { ...s.chat, unsent: null } } });
    },

    setSavedId(game, id) {
      updateSession(game, (s) => ({ ...s, savedId: id }));
    },
  };
});

/** The room's setup (the creator's colour in its first game) from a session's game. */
function roomOf(session: Session): RoomSetup {
  return gameSetup(session.setup, session.game);
}
