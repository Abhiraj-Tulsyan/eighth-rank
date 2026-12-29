/**
 * Online play in the window (docs/online-play.md, docs/online-bindings.md):
 * the "Play a friend online" dialog (the version gate, making a code, joining
 * with one) and the boards: every online game Rust runs (up to ten), each
 * with its own game, connection, chat and call (docs/online-multi-game-plan.md
 * §15). One board is the main board, the only one a move can be made on; the
 * others are shown small. Their order never changes, and the main board
 * changes only when the person picks another one.
 *
 * A game itself is never kept here as a position: its session holds the log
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

import { notifications } from "@mantine/notifications";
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
import { type OnlineView, useSettingsStore } from "@/features/settings/settingsStore";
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
  type OnlineGameInfo,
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
import { friendIn } from "./friendName";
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
  /** When the room's first game started (relay ms; the same on both apps): tells this room from another. */
  roomStartedAt: number | null;
  /** This game's own id, from Rust (the same on both apps): its Games row is saved under it. */
  onlineGameId: string;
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
  /** Bumped when the board must be redrawn though the position did not change. */
  boardSync: number;
  /** Online play in the room is over (nothing more comes): why. */
  ended: OnlineEnd | null;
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

/** A code on the screen waiting for its friend (Done in the dialog): no game yet. */
export interface WaitingCode {
  code: string;
  expiresAt: number;
  reason: WaitingReason;
  friendJoining: boolean;
  /** What was chosen for it: "5+3, you play White". */
  setup: OnlineSetup;
  /** The code ended before a friend came (it ran out…): why. */
  end: OnlineEnd | null;
}

/** One online board: a game Rust runs, as this window shows it. */
export interface Board {
  id: GameId;
  /** Only this computer knows it: the code's first group unless renamed. */
  name: string;
  /** Its colour dot (0–9), kept while it is open: never the same as another open board's. */
  color: number;
  /** The life of its task heard from (a higher one: Rust restarted it from its file). */
  life: number;
  /** The channel its events come on: events of any other channel are not its. */
  flow: number;
  waiting: WaitingCode | null;
  /** The game, once it started (null while a code waits). */
  session: Session | null;
  connection: Connection;
  /** Chat's consent, as Rust's chat machine last said (null before it said anything in this room). */
  chatConsent: ChatView | null;
  /** The friend's name, as their app sent it (null: none, or an older app; friendName.ts). */
  friendName: string | null;
}

/** A press on a board's chat header: on its way to Rust, or refused (in Rust's words). */
export interface ChatPress {
  busy: boolean;
  error: string | null;
}

/** A game saved on this computer that the screen does not show yet (found at start): "Return to your online game". */
export interface KeptGame {
  id: GameId;
  name: string;
  saved: SavedOnline;
  /** Rust runs it (it reconnected by itself at start): its board is followed already, hidden. */
  running: boolean;
}

/** At most this many boards, as Rust (`MAX_GAMES`): waiting codes and finished boards count. */
export const MAX_BOARDS = 10;
export const BOARDS_FULL = "You have 10 online boards. Finish or leave one first.";

/** The code's first group ("7KQ2"): a game's name until it is renamed, the same on both apps. */
export const codeGroup = (code: string): string => code.slice(0, 4);

/** The name of game `id`'s friend (friendName.ts), or null: none sent, or an older app. */
export const useFriendName = (id: GameId): string | null =>
  useOnlineStore((s) => s.boards[id]?.friendName ?? null);

/** The chat press of a board (none: idle). */
export const chatPressOf = (s: Pick<OnlineStore, "chatPresses">, id: GameId | null): ChatPress =>
  s.chatPresses[id ?? ""] ?? { busy: false, error: null };

export const CONNECTING: Connection = { state: "connecting", retryAt: null, latencyMs: null };

interface OnlineStore {
  dialogOpen: boolean;
  tab: "create" | "join";
  gate: GateState;
  create: CreateStep;
  join: JoinStep;
  /** The game the dialog's create or join made (its board is not on the screen yet). */
  dialogGame: GameId | null;
  /** The name typed for it (null: the code's first group). */
  dialogName: string | null;
  /** Every board, by id: on the screen (`order`) and the dialog's. */
  boards: Record<GameId, Board>;
  /** The boards on the screen, in the order they were made: it never changes. */
  order: GameId[];
  /** The main board: the only one a move can be made on. */
  main: GameId | null;
  /** The screen was left mid-game (Leave): the games go on, Return shows them again. */
  hidden: boolean;
  /** Games found at start, not returned to yet. */
  kept: KeptGame[];
  /** The chat presses, by board ("" holds a press made with no board). */
  chatPresses: Record<string, ChatPress>;
  /** Events dropped: of a channel given up, a game not shown, or an older life (tests). */
  dropped: number;
  /** Returning to, or leaving, a saved game did not work. */
  error: string | null;
  /** The game whose Leave waits for "Leave the game?" to be answered (one at a time). */
  confirmLeave: GameId | null;
  /** Parallel view: the game whose chat is open in its tile's pop-up (its messages are seen). */
  chatPopup: GameId | null;
  /** A compact screen only shows messages while its chat sheet is open. */
  chatInSheet: boolean;
  /** The window was closed during an online game: Rust holds it until the person answers. */
  confirmClose: boolean;
  /** The last game made, to try again when the relay could not be reached. */
  lastCreate: OnlineSetup | null;
  /** The dialog's channel: bumped whenever a create or join starts or is given up (older events are not its). */
  flow: number;

  openDialog(): void;
  closeDialog(): void;
  setTab(tab: "create" | "join"): void;
  /** Asks Rust's version gate (§11): only `ok` opens Create and Join. */
  checkGate(): Promise<void>;
  createGame(setup: OnlineSetup, name?: string | null): Promise<void>;
  /** After a code ended or failed: back to the choices. */
  createAgain(): void;
  /** Create again with the same choices (after the relay could not be reached). */
  retryCreate(): Promise<void>;
  /** The code is sent: the dialog closes and the code waits on its own board. */
  keepWaiting(): void;
  joinGame(input: string, name?: string | null): Promise<void>;
  /** Join pressed after seeing the setup. */
  acceptJoin(): Promise<void>;
  /** Back from the invitation (declined) or from a failure to the code box. */
  joinAgain(): void;
  /** Join again with the same code (after the relay could not be reached). */
  retryJoin(): Promise<void>;
  /** The games saved on this computer (at start): the running ones are followed at once, hidden. */
  loadSaved(): Promise<void>;
  /** Shows the boards again, and opens the saved games not running. */
  returnToGame(): Promise<void>;
  /** Gives up the saved games for good (the start screen's "Leave it"). */
  leaveSaved(): Promise<void>;
  /** An event as it comes on a channel: applied to the board of its game (its channel, its life). */
  take(event: GameEvent, flow: number): void;

  /** Makes a board on the screen the main board; a half-made move on the one left is dropped. */
  show(id: GameId): void;
  rename(id: GameId, name: string | null): Promise<void>;

  tryMove(id: GameId, from: SquareName, to: SquareName): MoveAttempt;
  promote(id: GameId, role: Role): boolean;
  cancelPromotion(id: GameId): void;
  offerDraw(id: GameId): void;
  answerDraw(id: GameId, accept: boolean): void;
  resign(id: GameId): void;
  abort(id: GameId): void;
  claimFlag(id: GameId): void;
  offerRematch(id: GameId): void;
  answerRematch(id: GameId, accept: boolean): void;
  /** Leave: mid-game asks first, then only the screen closes; after the game (or a code), the board closes. */
  askLeave(id: GameId): void;
  cancelLeave(): void;
  leave(id: GameId): Promise<void>;
  dismissFlagCancelled(id: GameId): void;
  /** Sends a chat message (trimmed); false when nothing went (empty, chat not open, or within a second of the last). */
  sendChat(id: GameId | null, text: string): boolean;
  /** A press on the chat's header: Invite to chat, Accept, Decline, Cancel, End chat, or closing the notice. */
  pressChat(id: GameId | null, action: ChatAction): Promise<void>;
  /** Folds the chat away or unfolds it. */
  setChatExpanded(id: GameId, expanded: boolean): void;
  /** Parallel view: a tile's chat pop-up opened (the game's id) or closed (null). */
  setChatPopup(id: GameId | null): void;
  /** Main board or Parallel view (#32), kept as a setting; back on the main board its chat is in view. */
  setView(view: OnlineView): void;
  /** The words of a message that did not go are back in the box. */
  takeUnsentChat(id: GameId): void;
  /** Rust held the window's closing during an online game: ask first. */
  askClose(): void;
  cancelClose(): void;
  /** The person agreed: the window closes, the games stay saved and the friends see you away. */
  closeWindow(): Promise<void>;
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

/** A game is going on (not over, the room open). */
export const inProgress = (session: Session): boolean => session.ended === null && !isFinal(session);

/** An online game is being played on any board (shown or not): updates wait for it. */
export function onlineGameInProgress(s: Pick<OnlineStore, "boards">): boolean {
  return Object.values(s.boards).some((b) => b.session !== null && inProgress(b.session));
}

/** It is your move on this board (the game going on). */
export function yourMove(board: Board | undefined): boolean {
  const session = board?.session;
  if (!session || session.ended) return false;
  const state = shownState(session);
  return state.end === null && sideToMove(state) === session.you;
}

/** How many boards wait for your move (the Online menu's badge). */
export const yourMoveCount = (s: Pick<OnlineStore, "boards" | "order">): number =>
  s.order.filter((id) => yourMove(s.boards[id])).length;

/** The screen shows the boards (some are open, and it was not left). */
export const boardsShown = (s: Pick<OnlineStore, "order" | "hidden">): boolean =>
  s.order.length > 0 && !s.hidden;

/** The boards with a game (a code still waiting for its friend is in the waiting list instead). */
export const playing = (s: Pick<OnlineStore, "order" | "boards">): GameId[] =>
  s.order.filter((id) => s.boards[id]?.session);

/** Parallel view (#32) is what the boards look like: chosen, with two games or more. */
export const parallelShown = (s: Pick<OnlineStore, "order" | "boards">, view: OnlineView): boolean =>
  view === "parallel" && playing(s).length >= 2;

/** Games to return to: the boards left mid-game, or games saved on this computer. */
export const toReturnTo = (s: Pick<OnlineStore, "order" | "hidden" | "kept">): number =>
  (s.hidden ? s.order.length : 0) + s.kept.filter((k) => !k.running).length;

/** Trouble at the relay (or in 8th Rank) ended it: Rust keeps its file, and opens it at the next start. */
const keptByRust = (s: Session): boolean => s.ended?.kind === "relayError" || s.ended?.kind === "stopped";

/** A game that such trouble ended before it was over: it can go on later. */
const canGoOn = (s: Session): boolean => !isFinal(s) && keptByRust(s);

/**
 * Whether an online game can still be saved again, by a move, its result or its board's new name: it
 * is on a board, or kept to return to. On a phone (`phone`) a board that Play does not show and whose
 * game is over has no Leave button, so it does not count, unless Rust still keeps its file: tapping
 * Online leaves it.
 */
export const gameOpen = (
  s: Pick<OnlineStore, "boards" | "kept" | "order" | "hidden">,
  onlineGameId: string | null | undefined,
  phone = false,
): boolean =>
  !!onlineGameId &&
  (s.kept.some((k) => !k.running && k.saved.onlineGameId === onlineGameId) ||
    Object.values(s.boards).some(
      ({ session }) =>
        session?.onlineGameId === onlineGameId &&
        !(phone && session.ended && !keptByRust(session) && !boardsShown(s)),
    ));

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

function newSession(game: number, role: Seat, you: Color, room: RoomSetup, onlineGameId: string): Session {
  const setup = gameSetup(room, game);
  const session: Session = {
    game,
    role,
    you,
    setup,
    roomStartedAt: null,
    onlineGameId,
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
    boardSync: 0,
    ended: null,
    flagCancelled: false,
    friendFrames: 0,
    chat: newChat(),
    friendBoard: null,
    finalEnd: null,
  };
  return markTurn(session);
}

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
  const lines: ChatLine[] = [];
  const mineSeqs = new Set<number>();
  for (const e of entries) {
    if (e.message.type !== "chat") continue;
    if (e.mine) mineSeqs.add(e.seq);
    if (e.message.text === "") continue;
    lines.push({
      id: `${game}:${e.mine ? "you" : "friend"}:${e.seq}`,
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
  ].slice(-CHAT_KEEP);
  // Only a line kept can be new: one that scrolled out long ago comes again with every log.
  const unseen = inView ? [] : all.filter((l) => !l.mine && !known.has(l.id));
  return {
    ...chat,
    lines: all,
    unread: chat.unread + unseen.length,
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

/** The log Rust sent, read into the session (`inView`: its chat panel is seen). */
function withLog(
  session: Session,
  entries: readonly OnlineLogEntry[],
  settled: boolean,
  horizon: number | null,
  inView: boolean,
): Session {
  const { log, unstamped } = readLog(entries, session.role);
  // What we sent is in the log now: by its number, or (a move) by its ply. A flag claim never is:
  // it has done its work once the horizon moved, and the next one may go (this one came too early,
  // or a move had come in time).
  const mine = entries.filter((e) => e.mine);
  const local = session.local.filter(
    (p) =>
      (p.body.type !== "flagClaim" || horizon === session.horizon) &&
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
    chat: chatWithLog(session.chat, session.game, entries, inView),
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
/** Numbers the channels (each create, join and return has its own). */
let channels = 0;
onTestReset(() => {
  channels = 0;
});

export const useOnlineStore = create<OnlineStore>()((set, get) => {
  /** Changes a board, if it is still there. */
  const patch = (id: GameId, change: (b: Board) => Partial<Board> | null) => {
    const b = get().boards[id];
    const p = b && change(b);
    if (b && p) set({ boards: { ...get().boards, [id]: { ...b, ...p } } });
  };
  const setChatPress = (id: GameId | null, change: Partial<ChatPress>) =>
    set({ chatPresses: { ...get().chatPresses, [id ?? ""]: { ...chatPressOf(get(), id), ...change } } });
  const sessionOf = (id: GameId | null) => (id === null ? null : (get().boards[id]?.session ?? null));
  const setSession = (id: GameId, session: Session) => patch(id, () => ({ session }));
  /** Changes a board's session if it is still game `game` (the one shown when it was asked). */
  const updateSession = (id: GameId, game: number, change: (s: Session) => Session) =>
    patch(id, (b) => (b.session?.game === game ? { session: change(b.session) } : null));
  /** Whether a board's chat panel is in view: the main board, shown, unfolded. */
  // In Parallel view no board is the main one shown: a chat is in view only in its pop-up.
  const chatInView = (id: GameId, session: Session) => {
    const s = get();
    const onMain =
      !s.chatInSheet && s.main === id && !parallelShown(s, useSettingsStore.getState().settings.onlineView);
    return !s.hidden && (onMain || s.chatPopup === id) && session.chat.expanded;
  };
  /** The board's chat is in view now: what came meanwhile has been seen. */
  const chatSeen = (id: GameId) =>
    patch(id, (b) =>
      b.session && chatInView(id, b.session) && b.session.chat.unread > 0
        ? { session: { ...b.session, chat: { ...b.session.chat, unread: 0 } } }
        : null,
    );

  const addBoard = (id: GameId, fields: Pick<Board, "name" | "life" | "flow"> & Partial<Board>) => {
    const used = new Set(Object.values(get().boards).map((b) => b.color));
    const color = [...Array(MAX_BOARDS).keys()].find((c) => !used.has(c)) ?? 0;
    const board: Board = {
      id,
      color,
      waiting: null,
      session: null,
      connection: CONNECTING,
      chatConsent: null,
      friendName: null,
      ...fields,
    };
    set({ boards: { ...get().boards, [id]: board } });
  };
  /** The board goes on the screen, last; it becomes the main board when asked, or when there is none. */
  const putOnScreen = (id: GameId, makeMain: boolean) => {
    const { order, main } = get();
    set({ order: order.includes(id) ? order : [...order, id], main: makeMain || main === null ? id : main });
  };
  /** The board goes; closing the main board makes the next one (in order) the main one. */
  const removeBoard = (id: GameId) => {
    const { boards, order, main, dialogGame } = get();
    if (!boards[id]) return;
    const { [id]: _gone, ...rest } = boards;
    const { [id]: _press, ...presses } = get().chatPresses;
    const at = order.indexOf(id);
    const left = order.filter((x) => x !== id);
    const next = main !== id ? main : (left[at] ?? left[0] ?? null);
    set({
      boards: rest,
      chatPresses: presses,
      order: left,
      main: next,
      dialogGame: dialogGame === id ? null : dialogGame,
      hidden: get().hidden && left.length > 0,
    });
    useCallStore.getState().forget(id);
    // The main board's chat may be in view again (another board, or the end of Parallel view).
    if (next !== null) chatSeen(next);
  };

  /** Sends one message of a board's game, showing it at once. */
  const send = (id: GameId, body: OnlineMessage) => {
    const s = sessionOf(id);
    if (!s || s.ended) return;
    const entry: Pending = { body, seq: null };
    const lastMove =
      body.type === "move" ? { ply: body.ply, state: "sending" as const, since: Date.now() } : s.lastMove;
    setSession(id, markTurn({ ...s, local: [...s.local, entry], sendError: null, lastMove }));
    online()
      .send(id, body)
      .then(
        ({ seq }) =>
          updateSession(id, s.game, (now) => {
            // Already in the log (it came before this answer): nothing is waiting any more.
            const logged =
              now.log.some((e) => e.sender === now.role && e.seq === seq) ||
              (body.type === "move" && now.unstamped.some((u) => u.type === "move" && u.ply === body.ply));
            const local = logged
              ? now.local.filter((p) => p !== entry)
              : now.local.map((p) => (p === entry ? { ...p, seq } : p));
            return markTurn({ ...now, local });
          }),
        (err: unknown) =>
          updateSession(id, s.game, (now) =>
            markTurn({
              ...now,
              local: now.local.filter((p) => p !== entry),
              sendError: `That could not be sent: ${message(err)}`,
              boardSync: now.boardSync + 1,
            }),
          ),
      );
  };

  /** A board's game as shown, for the player's own actions. */
  const shown = (id: GameId) => {
    const s = sessionOf(id);
    return s && !s.ended ? { session: s, state: shownState(s) } : null;
  };

  const startFlow = () => {
    channels += 1;
    set({ flow: channels });
    return channels;
  };
  const listener = (flow: number) => (event: GameEvent) => get().take(event, flow);
  /** The dialog's create or join has its game's id: its board, not on the screen yet. */
  const adopt = (id: GameId, life: number, flow: number) => {
    addBoard(id, { name: get().dialogName ?? "", life, flow });
    set({ dialogGame: id });
  };
  /** The dialog's game is given up (its board goes; the room is left if it is still open). */
  const dropDialogGame = (leave: boolean, what: string) => {
    const id = get().dialogGame;
    if (id === null) return;
    removeBoard(id);
    if (leave) giveUp(id, what);
  };
  /** Follows a saved game: its state now, then its events. */
  const attach = async (g: Pick<KeptGame, "id" | "name" | "saved">, hidden: boolean) => {
    channels += 1;
    const flow = channels;
    const { saved } = g;
    // Its Games row is found again by the game's id, which Rust works out again from the game's keys.
    const session = {
      ...newSession(saved.game, saved.role, saved.you, saved.setup, saved.onlineGameId),
      roomStartedAt: saved.startedAt,
    };
    removeBoard(g.id);
    addBoard(g.id, { name: g.name, life: 0, flow, session });
    putOnScreen(g.id, false);
    set({ hidden, error: null });
    try {
      await online().resume(g.id, listener(flow));
      return true;
    } catch (err) {
      if (get().boards[g.id]?.flow === flow) removeBoard(g.id);
      set({ error: `Your online game could not be opened: ${message(err)}` });
      return false;
    }
  };
  /** Leaves a game this window no longer follows (its create or join was given up). */
  const giveUp = (id: GameId, what: string) => {
    online()
      .leave(id)
      .catch((err: unknown) => console.warn(`could not give up ${what}:`, message(err)));
  };

  /** Plays a move on a board (the think time measured since your turn began). */
  const sendMove = (
    id: GameId,
    session: Session,
    state: OnlineGameState,
    from: SquareName,
    to: SquareName,
    role?: Role,
  ) => {
    const next = playMove(state.game, from, to, role);
    const played = next?.moves.at(-1);
    if (!next || !played) return false;
    send(id, {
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
  const checkBoards = (id: GameId) => {
    const s = sessionOf(id);
    if (!s || s.ended) return;
    const said = (b: EventBody) => b.type === "boardMismatch";
    if (s.log.some((e) => said(e.body)) || s.unstamped.some(said) || s.local.some((p) => said(p.body)))
      return;
    const game = stampedState(s).game;
    const found = moveMismatch(game, s.log) ?? syncMismatch(game, s.friendBoard);
    if (found) send(id, { type: "boardMismatch", ply: found.ply, on: found.on });
  };

  /**
   * Both pressed Rematch at the same moment (docs/online-play.md §9): the two
   * offers crossed, so the log says the rematch is agreed, but Rust starts the
   * next game only on an accept (an old, declined offer must never count as a
   * yes). This app then sends one `rematchAccept`: once per game (none while an
   * accept of either side is in the log or on its way), only once the game is
   * final, and never after either player left.
   */
  const acceptCrossedRematch = (id: GameId) => {
    const s = sessionOf(id);
    if (!s || s.ended || !isFinal(s) || !stampedState(s).rematch.agreed) return;
    const said = [...s.log.map((e) => e.body), ...s.unstamped, ...s.local.map((p) => p.body)];
    if (said.some((b) => b.type === "rematchAccept" || b.type === "leave")) return;
    send(id, { type: "rematchAccept" });
  };

  /** Everything Rust says about one board's game. */
  const handle = (id: GameId, event: OnlineEvent) => {
    const { create, join, dialogGame } = get();
    const inDialog = dialogGame === id;
    const board = get().boards[id] as Board;
    const session = board.session;
    switch (event.type) {
      case "waiting": {
        const step = {
          code: event.code,
          expiresAt: event.expiresAt,
          reason: event.reason,
          friendJoining: false,
        };
        if (inDialog) set({ create: { step: "waiting", ...step } });
        else patch(id, (b) => (b.waiting ? { waiting: { ...b.waiting, ...step } } : null));
        patch(id, (b) => (b.name ? null : { name: codeGroup(event.code) }));
        return;
      }
      case "joining":
        if (inDialog && create.step === "waiting") set({ create: { ...create, friendJoining: true } });
        else if (!inDialog)
          patch(id, (b) => (b.waiting ? { waiting: { ...b.waiting, friendJoining: true } } : null));
        return;
      case "friendName":
        patch(id, () => ({ friendName: event.name ?? null }));
        return;
      case "invitation":
        if (inDialog && join.step === "connecting") {
          set({
            join: { step: "invitation", code: join.code, setup: gameSetup(event.setup, 1), you: event.you },
          });
        }
        return;
      case "started": {
        if (session?.game === event.game && session.role === event.role) return;
        // A code that waited in the list at the top right: its friend is here (said below).
        const joined =
          !session && !inDialog && (get().main !== id || get().hidden) && get().boards[id]?.waiting != null;
        // A new room: the last room's device notice is not shown (a rematch keeps it).
        if (!session) useCallDevicesStore.getState().dismiss();
        // Each game its own id from Rust (a rematch a new one): its Games row is saved under it.
        const next = {
          ...newSession(event.game, event.role, event.you, event.setup, event.onlineGameId),
          roomStartedAt: event.startedAt,
        };
        patch(id, () => ({
          waiting: null,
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
        }));
        if (get().confirmLeave === id) set({ confirmLeave: null });
        // The game the dialog was waiting for: the dialog closes and it is the main board (the
        // person was looking at it). A code waiting on the screen starts where it is.
        if (inDialog) {
          set({
            dialogGame: null,
            dialogOpen: false,
            create: { step: "form" },
            join: { step: "form", error: null },
            hidden: false,
          });
          putOnScreen(id, true);
        }
        // Said for a few seconds at the top right, as narrow as the rail of small boards (never over
        // the board being played); the game joins the boards (the main board stays).
        if (joined)
          notifications.show({
            id: `joined-${id}`,
            message: `${friendIn(get().boards[id]?.friendName ?? null, true)} joined ${get().boards[id]?.name ?? "a board"}.`,
            autoClose: 4_000,
            position: "top-right",
            style: { width: 210, marginLeft: "auto" },
          });
        return;
      }
      case "log":
        if (session && event.game === session.game) {
          setSession(id, {
            ...withLog(session, event.entries, event.settled, event.horizon, chatInView(id, session)),
            friendBoard: event.friendBoard,
          });
          checkBoards(id);
          acceptCrossedRematch(id);
        } else if (session && event.game < session.game) {
          // The last game's late messages (a chat sent as the rematch began): chat only.
          setSession(id, {
            ...session,
            chat: chatWithLog(session.chat, event.game, event.entries, chatInView(id, session)),
          });
        }
        return;
      case "connection":
        patch(id, () => ({
          connection: { state: event.state, retryAt: event.retryAt, latencyMs: event.latencyMs ?? null },
        }));
        return;
      case "friend":
        if (session) {
          setSession(id, {
            ...session,
            friendHere: event.here,
            friendSince: event.here ? null : event.since,
            friendLostSince: event.here && event.lost ? event.since : null,
          });
        }
        return;
      case "clock":
        if (session) setSession(id, { ...session, offset: event.offsetMs, rtt: event.rttMs, up: event.upMs });
        return;
      case "call":
        useCallStore.getState().take(id, event.call);
        return;
      case "chat": {
        const opened = chatIsOpen(event.chat) && !chatIsOpen(board.chatConsent);
        patch(id, () => ({ chatConsent: event.chat }));
        setChatPress(id, { error: null });
        // Chat has just opened (both agreed): unfold it, so the box is there to type in.
        if (opened && session && !session.chat.expanded) {
          setSession(id, { ...session, chat: { ...session.chat, expanded: true, unread: 0 } });
        }
        return;
      }
      case "callLevel":
        useCallStore.getState().level(id, event.me, event.level, event.speaking);
        return;
      case "callDevice":
        useCallDevicesStore.getState().takeNotice(event.notice);
        return;
      case "ended":
        if (session) {
          // After a problem at the relay the game stays saved: it can be returned to later.
          setSession(id, { ...session, ended: event.reason, promotion: null });
        } else if (inDialog && (create.step === "creating" || create.step === "waiting")) {
          set({ create: { step: "ended", end: event.reason } });
        } else if (
          inDialog &&
          (join.step === "connecting" || join.step === "invitation" || join.step === "starting")
        ) {
          set({ join: { step: "ended", code: join.code, end: event.reason } });
        } else if (!inDialog) {
          patch(id, (b) => (b.waiting ? { waiting: { ...b.waiting, end: event.reason } } : null));
        }
        return;
    }
  };

  return {
    dialogOpen: false,
    tab: "create",
    gate: { kind: "checking" },
    create: { step: "form" },
    join: { step: "form", error: null },
    dialogGame: null,
    dialogName: null,
    boards: {},
    order: [],
    main: null,
    hidden: false,
    kept: [],
    chatPresses: {},
    dropped: 0,
    error: null,
    confirmLeave: null,
    chatPopup: null,
    chatInSheet: false,
    confirmClose: false,
    lastCreate: null,
    flow: 0,

    openDialog() {
      set({ dialogOpen: true, create: { step: "form" }, join: { step: "form", error: null }, error: null });
      void get().checkGate();
    },

    closeDialog() {
      const { create, join } = get();
      // Closing gives up a code that is waiting, or an invitation not yet taken.
      const waiting = create.step === "creating" || create.step === "waiting";
      const joining = join.step === "connecting" || join.step === "invitation";
      startFlow();
      set({ dialogOpen: false, create: { step: "form" }, join: { step: "form", error: null } });
      // A game whose id is not known yet is given up when its id comes (createGame, joinGame).
      dropDialogGame(waiting || joining, "the code");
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

    async createGame(setup, name = null) {
      const flow = startFlow();
      dropDialogGame(false, "the code");
      const named = name?.trim() || null;
      set({ lastCreate: setup, dialogName: named, create: { step: "creating" } });
      const settings = useSettingsStore.getState();
      void settings.update("onlineTimeControl", setup.timeControl);
      void settings.update("onlineColor", setup.color);
      try {
        const id = await online().create(setup, listener(flow), named);
        // Given up while Rust made it (the dialog closed): leave it.
        if (get().flow !== flow) giveUp(id, "the code");
        else if (get().dialogGame === null) adopt(id, 0, flow);
      } catch (err) {
        if (get().flow !== flow) return;
        const { kind, message: text } = errorOf(err);
        set({ create: { step: "failed", message: text } });
        // Too old since the window opened (a phone): the gate says so, with Update.
        if (kind === "update") void get().checkGate();
      }
    },

    createAgain() {
      startFlow();
      dropDialogGame(false, "the code");
      set({ create: { step: "form" } });
    },

    async retryCreate() {
      const setup = get().lastCreate;
      if (setup) await get().createGame(setup, get().dialogName);
    },

    keepWaiting() {
      const { create, dialogGame: id, lastCreate } = get();
      if (create.step !== "waiting" || id === null || !lastCreate) return;
      const { step: _step, ...code } = create;
      patch(id, () => ({ waiting: { ...code, setup: lastCreate, end: null } }));
      set({ dialogGame: null, dialogOpen: false, create: { step: "form" } });
      putOnScreen(id, false);
    },

    async joinGame(input, name = null) {
      const reading = readCode(input);
      if (reading.kind !== "ok") return;
      const flow = startFlow();
      dropDialogGame(false, "the invitation");
      const named = name?.trim() || null;
      set({ dialogName: named ?? codeGroup(reading.code), join: { step: "connecting", code: reading.code } });
      try {
        const id = await online().join(reading.code, listener(flow), named);
        if (get().flow !== flow) giveUp(id, "the invitation");
        else if (get().dialogGame === null) adopt(id, 0, flow);
      } catch (err) {
        if (get().flow !== flow) return;
        const { kind, message: text } = errorOf(err);
        // A typing mistake Rust caught (the box catches them first, with the same rule).
        if (kind === "invalidInput") set({ join: { step: "form", error: codeHint({ kind: "typo" }) } });
        else set({ join: { step: "failed", code: reading.code, message: text } });
        if (kind === "update") void get().checkGate();
      }
    },

    async acceptJoin() {
      const join = get().join;
      if (join.step !== "invitation") return;
      const flow = get().flow;
      const id = get().dialogGame;
      set({ join: { ...join, step: "starting" } });
      try {
        if (id === null) throw new Error("No online game is running.");
        await online().accept(id);
      } catch (err) {
        if (get().flow !== flow || sessionOf(id)) return;
        set({ join: { step: "failed", code: join.code, message: message(err) } });
      }
    },

    async retryJoin() {
      const join = get().join;
      if (join.step === "ended" || join.step === "failed") await get().joinGame(join.code, get().dialogName);
    },

    joinAgain() {
      const join = get().join;
      startFlow();
      set({ join: { step: "form", error: null } });
      dropDialogGame(join.step === "invitation" || join.step === "connecting", "the invitation");
    },

    async loadSaved() {
      try {
        const games = await online().games();
        if (Object.keys(get().boards).length > 0) return;
        // A code still waiting for its friend has nothing to return to.
        const kept = games.flatMap((g: OnlineGameInfo): KeptGame[] =>
          g.saved ? [{ id: g.id, name: g.name, saved: g.saved, running: g.running || g.over }] : [],
        );
        set({ kept });
        // Rust reconnected them at start (or they ended since): followed at once, hidden until
        // Return, so nothing plays unseen (their moves are saved to Games, a flag is claimed, an
        // update waits).
        for (const g of kept) if (g.running) await attach(g, true);
      } catch (err) {
        console.warn("could not read the saved online games:", message(err));
      }
    },

    async returnToGame() {
      if (get().hidden) {
        set({ hidden: false });
        const main = get().main;
        if (main !== null) chatSeen(main);
      }
      const failed: KeptGame[] = [];
      for (const k of get().kept) if (!k.running && !(await attach(k, false))) failed.push(k);
      set({ kept: failed });
    },

    async leaveSaved() {
      const { kept, hidden, order } = get();
      // Only games found at start: a game left mid-game is returned to, never given up from here.
      if (kept.length === 0 || (order.length > 0 && !hidden)) return;
      try {
        for (const k of kept) {
          await online().leave(k.id);
          removeBoard(k.id);
          set({ kept: get().kept.filter((x) => x.id !== k.id) });
        }
        set({ error: null });
      } catch (err) {
        set({ error: `The online game could not be left: ${message(err)}` });
      }
    },

    take({ game, life, event }, flow) {
      let board = get().boards[game];
      // The first event of the dialog's new game can come before Rust's answer: its board.
      const { create, join, dialogGame } = get();
      const dialogBusy = create.step !== "form" || join.step !== "form";
      if (!board && flow === get().flow && dialogGame === null && dialogBusy) {
        adopt(game, life, flow);
        board = get().boards[game];
      }
      // A channel given up, a game no longer shown, or an event from before its task was restarted.
      if (!board || board.flow !== flow || life < board.life) {
        set({ dropped: get().dropped + 1 });
        return;
      }
      if (life > board.life) patch(game, () => ({ life }));
      handle(game, event);
    },

    show(id) {
      const { main, order } = get();
      if (main === id || !order.includes(id)) return;
      // A half-made move on the board left is dropped: its promotion choice (a picked piece or a
      // drag goes with that board's drawing).
      if (main !== null) {
        patch(main, (b) =>
          b.session?.promotion
            ? { session: { ...b.session, promotion: null, boardSync: b.session.boardSync + 1 } }
            : null,
        );
      }
      set({ main: id, confirmLeave: null });
      chatSeen(id);
    },

    async rename(id, name) {
      await online().rename(id, name?.trim() || null);
      // As Rust has it now (back to the code's first group when cleared).
      const named = (await online().games()).find((g) => g.id === id)?.name;
      if (named) patch(id, () => ({ name: named }));
    },

    tryMove(id, from, to) {
      const now = shown(id);
      if (!now) return "illegal";
      const { session, state } = now;
      const redraw = () => {
        setSession(id, { ...session, boardSync: session.boardSync + 1 });
        return "illegal" as const;
      };
      if (session.promotion || sideToMove(state) !== session.you) return redraw();
      // Your own clock has run out: a move now would not count.
      if ((yourTimeLeft(session, Date.now()) ?? 1) <= 0) return redraw();
      if (needsPromotion(currentPosition(state.game), from, to)) {
        setSession(id, { ...session, promotion: { from, to } });
        return "promotion";
      }
      return sendMove(id, session, state, from, to) ? "played" : redraw();
    },

    promote(id, role) {
      const now = shown(id);
      const promotion = now?.session.promotion;
      if (!now || !promotion) return false;
      const { session, state } = now;
      setSession(id, { ...session, promotion: null, boardSync: session.boardSync + 1 });
      if (sideToMove(state) !== session.you) return false;
      return sendMove(id, session, state, promotion.from, promotion.to, role);
    },

    cancelPromotion(id) {
      const s = sessionOf(id);
      if (s) setSession(id, { ...s, promotion: null, boardSync: s.boardSync + 1 });
    },

    offerDraw(id) {
      const now = shown(id);
      if (!now || now.state.end) return;
      const { session, state } = now;
      const offer = state.drawOffer;
      // The friend's offer is open: offering back accepts it.
      if (offer && offer.by !== session.role) send(id, { type: "drawAccept", offerSeq: offer.seq });
      else if (!offer && !state.drawBlocked[session.role]) {
        send(id, { type: "drawOffer", ply: state.game.moves.length });
      }
    },

    answerDraw(id, accept) {
      const now = shown(id);
      const offer = now?.state.drawOffer;
      if (!now || now.state.end || !offer || offer.by === now.session.role) return;
      send(
        id,
        accept ? { type: "drawAccept", offerSeq: offer.seq } : { type: "drawDecline", offerSeq: offer.seq },
      );
    },

    resign(id) {
      const now = shown(id);
      if (now && !now.state.end) send(id, { type: "resign" });
    },

    abort(id) {
      const now = shown(id);
      if (now && canAbort(now.state)) send(id, { type: "abort" });
    },

    claimFlag(id) {
      const now = shown(id);
      if (now && !now.state.end) send(id, { type: "flagClaim" });
    },

    offerRematch(id) {
      const now = shown(id);
      const end = now?.state.end;
      if (!now || !end || end.kind === "illegal" || end.kind === "mismatch" || !isFinal(now.session)) return;
      const { session, state } = now;
      const r = state.rematch;
      if (r.left || r.mismatch || r.agreed) return;
      if (r.offer && r.offer.by !== session.role) send(id, { type: "rematchAccept" });
      else if (!r.offer) send(id, { type: "rematchOffer" });
    },

    answerRematch(id, accept) {
      const now = shown(id);
      const offer = now?.state.rematch.offer;
      if (!now?.state.end || !offer || offer.by === now.session.role) return;
      send(id, accept ? { type: "rematchAccept" } : { type: "rematchDecline" });
    },

    askLeave(id) {
      const b = get().boards[id];
      if (!b) return;
      if (b.session && inProgress(b.session)) set({ confirmLeave: id });
      else void get().leave(id);
    },

    cancelLeave() {
      set({ confirmLeave: null });
    },

    async leave(id) {
      const b = get().boards[id];
      if (!b) return;
      const s = b.session;
      // Mid-game only the screen closes: the games go on and your clocks keep running.
      if (s && inProgress(s)) {
        setSession(id, { ...s, promotion: null });
        set({ hidden: true, confirmLeave: null });
        return;
      }
      removeBoard(id);
      set({ confirmLeave: null });
      // After a problem at the relay (or in 8th Rank) the game stays saved, to return to later.
      if (s && canGoOn(s)) {
        const saved = {
          role: s.role,
          game: s.game,
          setup: roomOf(s),
          you: s.you,
          startedAt: s.roomStartedAt ?? 0,
          onlineGameId: s.onlineGameId,
        };
        set({ kept: [...get().kept, { id, name: b.name, saved, running: false }] });
      }
      // Nothing more to tell Rust when the room is over, but for a finished game whose file it keeps.
      const over = s ? s.ended : b.waiting?.end;
      if (over && !(s && isFinal(s) && keptByRust(s))) return;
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

    dismissFlagCancelled(id) {
      const s = sessionOf(id);
      if (s) setSession(id, { ...s, flagCancelled: false });
    },

    sendChat(id, typed) {
      const s = sessionOf(id);
      if (id === null || !s || s.ended || !chatIsOpen(get().boards[id]?.chatConsent ?? null)) return false;
      const text = chatToSend(typed);
      if (text === null) return false;
      const last = s.chat.lastSentAt;
      if (last !== null && monotonic() - last < CHAT_GAP_MS) {
        setSession(id, { ...s, chat: { ...s.chat, error: "Wait a second between chat messages." } });
        return false;
      }
      chatKeys += 1;
      const key = chatKeys;
      const game = s.game;
      /** Changes the chat of the room still open (whatever game it is at now). */
      const update = (change: (c: ChatState) => ChatState) =>
        patch(id, (b) =>
          b.session && b.session.role === s.role && b.session.roomStartedAt === s.roomStartedAt
            ? { session: { ...b.session, chat: change(b.session.chat) } }
            : null,
        );
      setSession(id, {
        ...s,
        chat: {
          ...s.chat,
          pending: [...s.chat.pending, { key, game, text, seq: null }],
          error: null,
          unsent: null,
          lastSentAt: monotonic(),
        },
      });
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

    async pressChat(id, action) {
      setChatPress(id, { busy: true, error: null });
      try {
        if (id === null || !get().boards[id]) throw new Error("No online game is running.");
        await online().chat(id, action);
        setChatPress(id, { busy: false });
      } catch (err) {
        setChatPress(id, { busy: false, error: message(err) });
      }
    },

    setChatExpanded(id, expanded) {
      const s = sessionOf(id);
      if (s) setSession(id, { ...s, chat: { ...s.chat, expanded, unread: expanded ? 0 : s.chat.unread } });
    },

    setChatPopup(id) {
      set({ chatPopup: id });
      if (id !== null) get().setChatExpanded(id, true);
    },

    setView(view) {
      void useSettingsStore.getState().update("onlineView", view);
      const { main } = get();
      if (main !== null) chatSeen(main);
    },

    takeUnsentChat(id) {
      const s = sessionOf(id);
      if (s?.chat.unsent) setSession(id, { ...s, chat: { ...s.chat, unsent: null } });
    },
  };
});

/** The room's setup (the creator's colour in its first game) from a session's game. */
function roomOf(session: Session): RoomSetup {
  return gameSetup(session.setup, session.game);
}
