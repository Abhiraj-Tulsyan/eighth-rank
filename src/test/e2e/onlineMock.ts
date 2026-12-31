/**
 * The browser test build's stand-in for the Rust side of online play
 * (docs/online-bindings.md: the same commands, events, ordering, `settled` and
 * `horizon`). The relay's clock is the page's `Date.now()` (Playwright's
 * fake clock moves it) plus a skew a test can set.
 *
 * The friend is played by the test through hooks
 * (`window.__eighthRankE2e.online`): join the code, move, offer, answer,
 * resign, chat, go away, leave. Every move carries the board after it
 * (protocol 2): the friend's are worked out here as its window would, unless
 * a test makes the friend's app claim a wrong one (`friendWrongBoard`); the
 * friend's syncs can state its position too (`friendSyncs`). Chat asks first, as Rust's chat machine
 * does: the friend invites, answers an invitation, ends chat; a chat message
 * of the friend's that comes while chat is not open loses its words (Rust
 * drops them), and one from the window is refused unless chat is open. A chat
 * message from the window is checked as Rust checks it (one line, 100
 * characters, 200 bytes, one a second). The network is played through hooks too: drop the
 * connection and reconnect, slow it down, hold the horizon (a flag then waits
 * for confirmation), deliver a resent move with its old stamp.
 *
 * Several games run at once, as in Rust (up to ten, each with its own id,
 * channel, room, connection, chat and call). The hooks act on the latest game
 * made, joined or returned to, or on the one `select` picks (by the order the
 * games were made); `sends` says which game each message went to.
 *
 * URL switches (before the #):
 *   ?onlineGate=update|manual|unreachable|failed   what the version gate says (default ok)
 *   ?online=saved      a game is saved to return to: 5+3, you White, 1. e4 e5 played, your move
 *                      (kept on disk: it runs once Return is pressed)
 *   ?online=running    the same game, which Rust reconnected by itself at start (0.8.0)
 *   ?online=black      as running, but you are Black and only 1. e4 was played: your move
 */
import { opposite } from "chessops/util";
import type { Color } from "@/features/game/game";
import { currentFen, INITIAL_FEN, newGame, playUci } from "@/features/game/game";
import type {
  CallAction,
  CallAvailability,
  CallDevices,
  CallNotice,
  CallView,
  ChatAction,
  ChatAvailability,
  ChatNotice,
  ChatView,
  ConnectionState,
  DeviceKind,
  DeviceNotice,
  GameEvent,
  GameId,
  OnlineBackend,
  OnlineEnd,
  OnlineEvent,
  OnlineGameInfo,
  OnlineGate,
  OnlineLogEntry,
  OnlineMessage,
  RoomSetup,
  SavedOnline,
} from "@/features/online/backend";
import { boardOfFen } from "@/features/online/board";
import { CHAT_GAP_MS, chatFits } from "@/features/online/chat";
import { makeCode } from "@/features/online/code";
import type { Seat } from "@/features/online/log";
import type { AvailableUpdate } from "@/features/updates/updater";
import { onTestReset } from "@/lib/resettable";

export type CreateOutcome = "waiting" | OnlineEnd["kind"];
export type JoinOutcome = "invitation" | OnlineEnd["kind"];

export interface OnlineHooks {
  /** What the next `online_create` does (default: a code). */
  nextCreate(outcome: CreateOutcome): void;
  /** What the next `online_join` does (default: the invitation). */
  nextJoin(outcome: JoinOutcome): void;
  /** The setup the next invitation shows (default 5+3, you Black). */
  invite(minutes: number, increment: number, you: Color): void;
  /** The next Join is accepted, but its game starts only at `releaseStart` (a slow phone). */
  holdStart(): void;
  releaseStart(): void;
  /** The colour "random" gives the creator (default White). */
  randomGives(color: Color): void;
  /** The window is closed during the game: Rust holds it and asks the window (online-close-requested). */
  requestClose(): void;
  /** How often the window was really closed (online_close_window). */
  windowsClosed(): number;
  /** Creator: someone is entering the code. */
  friendEntering(): void;
  /** Creator: the friend joined; the game starts. */
  friendJoins(): void;
  /** Creator: someone entered a wrong code; a new code replaces it. */
  wrongCodeTried(): void;
  /** Creator: the joiner left before the game started; the same code works again. */
  friendLeftBeforeStart(): void;
  /** The friend's next move claims a wrong board (a changed or broken app). */
  friendWrongBoard(): void;
  /** The friend's sync states its position: after `plies` moves, this board (default: the right one). */
  friendSyncs(plies: number, board?: string): void;
  /** The friend's window found the boards differ and says so. */
  friendFindsMismatch(on: "move" | "sync"): void;
  /** The friend's app sends a message, stamped now (or at `stamp`: a resend with its receipt). */
  friendSends(message: OnlineMessage, stamp?: number): void;
  friendMove(uci: string, thinkMs?: number, stamp?: number): void;
  friendOffersDraw(): void;
  friendAnswersDraw(accept: boolean): void;
  friendResigns(): void;
  /** The friend's app sends a chat message (shown only if chat is open: otherwise Rust drops its words). */
  friendChats(text: string): void;
  /** Chat asks first (src-tauri/src/online/chat.rs), as Rust's chat machine answers. */
  /** Whether chat can ask ("yes", default), or is open without asking ("friendOld"). */
  chatAvailable(available: ChatAvailability): void;
  /** The friend presses Invite to chat: "Your friend wants to chat." (or, while we invite, both agreed). */
  friendInvitesChat(): void;
  /** The friend answers our invitation. */
  friendAnswersChat(accept: boolean): void;
  /** The friend ends the open chat, or takes back its invitation. */
  friendEndsChat(): void;
  /** Our invitation got no answer in 30 s, or the friend's ran out here. */
  chatTimesOut(): void;
  /** Chat is open at once (both agreed), for tests about something else. */
  chatOpens(): void;
  /** Every press on the chat's header, in order. */
  chatPresses(): ChatAction[];
  friendAborts(): void;
  friendOffersRematch(): void;
  friendAnswersRematch(accept: boolean): void;
  /** The friend's app leaves the room. */
  friendLeaves(): void;
  friendAway(): void;
  /** The friend's app sends its player's name (null: takes it back), as Rust tells the window (0.8.4). */
  friendNamed(name: string | null): void;
  friendBack(): void;
  /** The relay says the friend is here, but nothing has come from them for 45 s. */
  friendSilent(): void;
  /** The relay's receipts wait: what we send stays unstamped (connected) until released. */
  holdReceipts(): void;
  releaseReceipts(): void;
  /** Our connection drops: what we send waits, unstamped, until `reconnect`. */
  drop(): void;
  reconnect(): void;
  /** The round trip: shown on the connection line, and Rust's estimate for the clocks (half of it each way). */
  latency(ms: number): void;
  /** Relay time = Date.now() + skew; told to the app (a `clock` event) unless `tell` is false. */
  skew(ms: number, tell?: boolean): void;
  /** The horizon stays where it is (a flag waits for confirmation) until released. */
  holdHorizon(): void;
  releaseHorizon(): void;
  /** Online play in the room ends (the relay's problem, another copy took the seat…). */
  end(reason: OnlineEnd): void;
  /** Calls (docs/voice-channel-plan.md), as Rust's call machine answers them. */
  /** Whether Talk can be offered (default "yes" once a game starts). */
  callAvailable(available: CallAvailability): void;
  /** The friend presses Talk: "Your friend wants to talk." */
  friendCalls(): void;
  /** The friend answers our call. */
  friendAnswersCall(accept: boolean): void;
  friendHangsUp(): void;
  /** The friend turns their voice off (true) or on again: "On hold" here while off. */
  friendPauses(paused: boolean): void;
  /** The next Talk is refused by the server with this (not available this month, right now…). */
  refuseNextCall(notice: CallNotice): void;
  /** The call ends here with this notice (no microphone, network, voice lost…). */
  callFails(notice: CallNotice): void;
  /** A speaking level of one side (0–100). */
  callLevel(me: boolean, level: number, speaking: boolean): void;
  /** The voice connection stays at "Connecting voice…" until released. */
  holdVoice(): void;
  releaseVoice(): void;
  /** The friend's audio stops or starts arriving. */
  friendHeard(ok: boolean): void;
  /** Rust's "not arriving" after 10 s without the friend's voice (or arriving again). */
  friendNotArriving(on: boolean): void;
  /** Our voice connection is lost: "Reconnecting voice…" (until `voiceBack` or `voiceGone`). */
  voiceLost(): void;
  /** A new session connected: back in the call. */
  voiceBack(): void;
  /** Reconnecting gave up after a minute: "Voice was lost." */
  voiceGone(): void;
  /** The microphones and speakers `callDevices` lists from now on. */
  setDevices(devices: CallDevices): void;
  /** Rust used the default device instead of the chosen one (a `callDevice` event). */
  deviceNotice(kind: DeviceKind, why: DeviceNotice["why"]): void;
  /** Every device switch the window asked for, in order. */
  deviceChoices(): [DeviceKind, string | null][];
  /** Every press on the call bar, in order. */
  callPresses(): CallAction[];
  /** What this app sent, in order. */
  sent(): OnlineMessage[];
  /** What this app sent, in order, with the id of the game each went to. */
  sends(): { game: GameId; message: OnlineMessage }[];
  /** The hooks act on the `n`-th game made from now on (1: the first). */
  select(n: number): void;
  /** The ids of the games made, in order (left ones too). */
  ids(): GameId[];
  /** How often each command was called. */
  calls(): Record<string, number>;
}

const SETUP_5_3: RoomSetup = { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" };
const BOARD_E4 = boardOfFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
const BOARD_E4_E5 = boardOfFen("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");

/** The game a room's moves make, in ply order (what the friend's window plays). */
function gameOf(r: Room) {
  const moves = r.entries
    .map((e) => e.message)
    .filter((m): m is Extract<OnlineMessage, { type: "move" }> => m.type === "move")
    .sort((a, b) => a.ply - b.ply);
  let game = newGame();
  for (const m of moves) game = playUci(game, m.uci) ?? game;
  return game;
}

/** The board after `uci` is played on the room's game, as the friend's window works it out. */
function boardAfterMove(r: Room, uci: string): string {
  const next = playUci(gameOf(r), uci);
  return next ? boardOfFen(currentFen(next)) : "0000000000000000";
}

const OFFERED: AvailableUpdate = {
  currentVersion: "0.1.0",
  version: "0.3.1",
  notes: "### Added\n\n- Online play.",
  critical: false,
  required: false,
  date: "2026-12-20T10:00:00Z",
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
  install: { kind: "appImage", canInstall: true, reason: null },
};

interface Entry {
  sender: Seat;
  seq: number;
  stamp: number | null;
  delivered: boolean;
  message: OnlineMessage;
}

interface Room {
  role: Seat;
  setup: RoomSetup;
  game: number;
  startedAt: number;
  entries: Entry[];
  seq: Record<Seat, number>;
}

/**
 * A game's online game id, as Rust derives it from the room's secret and the
 * game's number: here from the board's id and the number (32 hex digits, one
 * per game, a rematch a new one).
 */
function onlineGameIdOf(board: GameId, room: Room): string {
  return `${room.game.toString(16).padStart(8, "0")}${board.slice(8)}`;
}

/** One game, as Rust's task for it holds it. */
interface MockGame {
  id: GameId;
  name: string;
  /** The code's first group: its name when not renamed. */
  group: string;
  /** The channel of the create, join or return that follows it. */
  onEvent: ((e: GameEvent) => void) | null;
  room: Room | null;
  /** What its file holds (null: a code, nothing played yet). */
  saved: Room | null;
  /** Rust runs it (a game saved at start reconnected by itself); after a relay problem it is only kept. */
  running: boolean;
  chosen: { setup: RoomSetup; creatorColor: Color } | null;
  waitingCode: string | null;
  connection: ConnectionState;
  friendHere: boolean;
  receiptsHeld: boolean;
  lastFromFriend: number;
  heldHorizon: number | null | undefined; // undefined: not held
  reconnects: number;
  resends: number;
  lastChat: number | null;
  wrongBoardNext: boolean;
  friendBoard: { plies: number; board: string } | null;
  connectionLog: string[];
  latencies: number[];
  call: CallView;
  refusal: CallNotice | null;
  voiceHeld: boolean;
  chatView: ChatView;
  left: boolean;
  /** The friend's name, as their app sent it (null: none). */
  friendName: string | null;
}

export function installOnlineMock(
  params: URLSearchParams,
  deps: {
    /** A board was renamed (to its name as it is now): its saved games take the name too. */
    onRenamed?: (board: GameId, name: string) => void;
  } = {},
): { backend: OnlineBackend; hooks: OnlineHooks } {
  /**
   * False once the test that installed this mock is over (the unit tests' global reset). Its
   * games' delayed events (a log 5 ms after a send, a resume, a friend leaving) must not reach the
   * next test's store, which is the same module singleton. In the browser build nothing resets.
   */
  let inTest = true;
  onTestReset(() => {
    inTest = false;
  });
  const games: MockGame[] = [];
  /** The game the hooks act on: the latest made, joined or returned to, or the one `select` picked. */
  let current: MockGame | null = null;
  let createOutcome: CreateOutcome = "waiting";
  let joinOutcome: JoinOutcome = "invitation";
  let invitation: { setup: RoomSetup; you: Color } = { setup: SETUP_5_3, you: "black" };
  let randomColor: Color = "white";
  let heldStart: (() => void) | null | undefined; // undefined: not held
  let latencyMs = 120;
  let skewMs = 0;
  const closeHandlers = new Set<() => void>();
  let windowsClosed = 0;
  let lastStamp = 0;
  const sent: { game: GameId; message: OnlineMessage }[] = [];
  // The computer's devices, as Rust would list them (default first).
  let devices: CallDevices = {
    microphones: [
      { id: "mock:laptop-mic", name: "Laptop microphone" },
      { id: "mock:usb-headset-mic", name: "USB headset microphone" },
    ],
    speakers: [
      { id: "mock:laptop-speakers", name: "Laptop speakers" },
      { id: "mock:usb-headset", name: "USB headset" },
    ],
    defaultMicrophone: { id: "mock:laptop-mic", name: "Laptop microphone" },
    defaultSpeaker: { id: "mock:laptop-speakers", name: "Laptop speakers" },
  };
  const deviceChoices: [DeviceKind, string | null][] = [];
  // The call, as Rust's call machine would hold it.
  const idleCall = (available: CallAvailability): CallView => ({
    available,
    phase: "idle",
    paused: false,
    friendPaused: false,
    hearing: false,
    notArriving: false,
    notice: null,
  });
  let callAvailability: CallAvailability = "yes";
  const presses: CallAction[] = [];
  // Chat's consent, as Rust's chat machine would hold it.
  let chatAvailability: ChatAvailability = "yes";
  const idleChat = (available: ChatAvailability): ChatView => ({
    available,
    phase: available === "friendOld" ? "open" : "idle",
    notice: null,
  });
  const chatPresses: ChatAction[] = [];
  const calls: Record<string, number> = {};
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };
  let codeSeed = 7;
  const nextCode = () =>
    makeCode(() => {
      codeSeed = (codeSeed * 9301 + 49297) % 233280;
      return codeSeed / 233280;
    });

  /** A new game (Rust gives it an id); the hooks act on it from now on. */
  const newGameOf = (name: string, group: string): MockGame => {
    const g: MockGame = {
      id: (games.length + 1).toString(16).padStart(32, "0"),
      name: name || group,
      group,
      onEvent: null,
      room: null,
      saved: null,
      running: true,
      chosen: null,
      waitingCode: null,
      connection: "connecting",
      friendHere: true,
      friendName: null,
      receiptsHeld: false,
      lastFromFriend: Date.now(),
      heldHorizon: undefined,
      reconnects: 0,
      resends: 0,
      lastChat: null,
      wrongBoardNext: false,
      friendBoard: null,
      connectionLog: [],
      latencies: [],
      call: idleCall("no"),
      refusal: null,
      voiceHeld: false,
      chatView: idleChat("no"),
      left: false,
    };
    games.push(g);
    current = g;
    return g;
  };
  /** The game the hooks act on (a test about one game never says which). */
  const cur = (): MockGame => {
    if (!current) throw new Error("no online game in the mock");
    return current;
  };
  /** The games Rust holds (not left). */
  const held = () => games.filter((g) => !g.left);
  /** As Rust: a command for a game it does not hold says so. */
  const check = (id: GameId): MockGame => {
    const g = held().find((x) => x.id === id);
    if (!g) throw { kind: "online", message: "No online game is running." };
    return g;
  };

  const relayNow = () => Date.now() + skewMs;
  /** The relay's stamps only go up (online-play.md §5.3). */
  const stamp = () => {
    lastStamp = Math.max(lastStamp + 1, relayNow());
    return lastStamp;
  };
  const emit = (g: MockGame, event: OnlineEvent) => {
    const target = g.onEvent;
    // Rust's events come on a channel: never inside the command's own call (and with no timer,
    // so a test's stopped clock does not hold them), each saying which game it is about.
    if (target && inTest)
      queueMicrotask(() => {
        if (inTest) target({ game: g.id, life: 1, event });
      });
  };
  const note = (g: MockGame, what: string) => {
    g.connectionLog.push(`${new Date().toISOString().slice(11, 19)} ${what}`);
    if (g.connectionLog.length > 20) g.connectionLog.shift();
  };
  const setConnection = (g: MockGame, state: ConnectionState, retryAt: number | null = null) => {
    g.connection = state;
    note(g, state);
    if (state === "connected") g.latencies.push(latencyMs);
    emit(g, { type: "connection", state, retryAt, latencyMs: state === "connected" ? latencyMs : null });
  };
  const you = (r: Room): Color => {
    const creator = r.game % 2 === 1 ? r.setup.creatorColor : opposite(r.setup.creatorColor);
    return r.role === "creator" ? creator : opposite(creator);
  };

  /** The log as Rust sends it (online-bindings.md, "The log"). */
  const emitLog = (g: MockGame) => {
    const r = g.room;
    if (!r) return;
    const order = { creator: 0, joiner: 1 };
    const stamped = r.entries
      .filter((e) => e.stamp !== null)
      .sort((a, b) => (a.stamp ?? 0) - (b.stamp ?? 0) || order[a.sender] - order[b.sender] || a.seq - b.seq);
    const unstamped = r.entries.filter((e) => e.stamp === null);
    const entries: OnlineLogEntry[] = [...stamped, ...unstamped].map((e) => ({
      mine: e.sender === r.role,
      seq: e.seq,
      stamp: e.stamp,
      delivered: e.delivered,
      message: e.message,
    }));
    // The friend's messages arrive at once here, so everything up to now is known.
    const horizon = g.heldHorizon === undefined ? relayNow() : g.heldHorizon;
    emit(g, {
      type: "log",
      game: r.game,
      entries,
      settled: unstamped.length === 0,
      horizon,
      friendBoard: g.friendBoard,
    });
  };
  /** Like the relay's next message: the horizon moves past what was just stamped. */
  const emitLogSoon = (g: MockGame) => {
    emitLog(g);
    setTimeout(() => emitLog(g), 5);
  };

  const setCall = (g: MockGame, next: Partial<CallView>) => {
    g.call = { ...g.call, ...next };
    emit(g, { type: "call", call: { ...g.call } });
  };
  /** Both agreed: the voice connects (unless held). */
  const goLive = (g: MockGame) => {
    setCall(g, { phase: "connecting", notice: null, paused: false, friendPaused: false, hearing: false });
    if (!g.voiceHeld) setCall(g, { phase: "inCall", hearing: true });
  };
  const live = (g: MockGame) =>
    g.call.phase === "connecting" || g.call.phase === "inCall" || g.call.phase === "reconnecting";
  /** As Rust's manager: another game whose call holds the app's one voice refuses Talk, Accept and Voice on. */
  const voiceRule = (g: MockGame) => {
    for (const other of held()) {
      if (other === g) continue;
      const p = other.call.phase;
      if (p === "checking" || p === "calling") throw callError(`Cancel your call in '${other.name}' first.`);
      if (live(other) && !other.call.paused) throw callError(`Turn off voice in '${other.name}' first.`);
    }
  };
  const callError = (message: string) => ({ kind: "online", message });
  const setChat = (g: MockGame, next: Partial<ChatView>) => {
    g.chatView = { ...g.chatView, ...next };
    emit(g, { type: "chat", chat: { ...g.chatView } });
  };
  const chatNotice = (g: MockGame, phase: ChatView["phase"], notice: ChatNotice | null) =>
    setChat(g, { phase, notice });

  const startGame = (g: MockGame, r: Room, restored = false) => {
    g.friendBoard = null;
    if (!g.room) {
      g.call = idleCall(callAvailability);
      g.chatView = idleChat(chatAvailability);
    }
    g.room = r;
    g.saved = r;
    emit(g, {
      type: "started",
      game: r.game,
      role: r.role,
      you: you(r),
      setup: r.setup,
      startedAt: r.startedAt,
      onlineGameId: onlineGameIdOf(g.id, r),
    });
    // A game back from its file: Rust tells its friend's name again, before the log (session.rs restore).
    if (restored && g.friendName !== null) emit(g, { type: "friendName", name: g.friendName });
    emitLog(g);
    emit(g, { type: "call", call: { ...g.call } });
    emit(g, { type: "chat", chat: { ...g.chatView } });
  };

  const friendSends = (g: MockGame, message: OnlineMessage, at?: number) => {
    const r = g.room;
    if (!r) throw new Error("no online game in the mock");
    const friend = r.role === "creator" ? "joiner" : "creator";
    g.lastFromFriend = Date.now();
    // As Rust: a flag claim is a sync that asks for one (online-bindings.md, "Flags and the horizon"),
    // never an entry of the log.
    if (message.type !== "flagClaim") {
      r.seq[friend] += 1;
      r.entries.push({ sender: friend, seq: r.seq[friend], stamp: at ?? stamp(), delivered: true, message });
    }
    emitLogSoon(g);
    // As Rust (session.rs `check_rematch`): the next game starts only on an accept. Two offers that
    // crossed agree in the log, and the window then sends the accept.
    if (message.type === "rematchAccept") nextGame(g, r);
  };

  const nextGame = (g: MockGame, r: Room) => {
    startGame(g, { ...r, game: r.game + 1, entries: [], seq: { creator: 0, joiner: 0 } });
  };

  const lastOf = (g: MockGame, sender: Seat, type: OnlineMessage["type"]) =>
    g.room?.entries.filter((e) => e.sender === sender && e.message.type === type).at(-1);

  /** What waited is sent (again) now; it is stamped as it reaches the relay. */
  const stampWaiting = (g: MockGame) => {
    const r = g.room;
    if (!r) return;
    for (const e of r.entries) {
      if (e.stamp === null) {
        g.resends += 1;
        e.stamp = stamp();
        e.delivered = g.friendHere;
      }
    }
    emitLogSoon(g);
  };

  const endRoom = (g: MockGame, reason: OnlineEnd) => {
    g.call = idleCall("no");
    emit(g, { type: "call", call: { ...g.call } });
    g.chatView = idleChat("no");
    emit(g, { type: "chat", chat: { ...g.chatView } });
    emit(g, { type: "ended", reason });
    // Rust keeps the file of these, to return to.
    if (!["relayError", "stopped", "replaced"].includes(reason.kind)) {
      g.saved = null;
      g.left = true;
    }
    g.running = false;
    g.room = null;
  };

  /** As Rust: an 11th game is refused (waiting codes and finished games count). */
  const roomForOneMore = () => {
    if (held().length >= 10)
      throw { kind: "online", message: "You have 10 online games. Finish or leave one first." };
  };

  // A game saved to return to (after a restart): 5+3, you White, 1. e4 e5 played (or Black, 1. e4).
  const found = params.get("online");
  if (found === "saved" || found === "running" || found === "black") {
    const black = found === "black";
    const start = Date.now() - 60_000;
    const g = newGameOf("", "7KQ2");
    g.running = found !== "saved";
    g.saved = {
      role: black ? "joiner" : "creator",
      setup: SETUP_5_3,
      game: 1,
      startedAt: start,
      entries: [
        {
          sender: "creator",
          seq: 1,
          stamp: start + 1_000,
          delivered: true,
          message: { type: "move", ply: 0, uci: "e2e4", thinkMs: 2_000, board: BOARD_E4 },
        },
        {
          sender: "joiner",
          seq: 1,
          stamp: start + 4_000,
          delivered: true,
          message: { type: "move", ply: 1, uci: "e7e5", thinkMs: 2_800, board: BOARD_E4_E5 },
        },
      ].slice(0, black ? 1 : 2) as Entry[],
      seq: { creator: 1, joiner: black ? 0 : 1 },
    };
    lastStamp = start + 4_000;
  }

  /** A create or join that does not get its code or invitation: why online play there ended. */
  const failed = (g: MockGame, outcome: CreateOutcome | JoinOutcome): boolean => {
    if (outcome === "unreachable") {
      // Three tries, then online play in this room is over (Rust: OnlineEnd "unreachable").
      setConnection(g, "connecting", Date.now() + 1_000);
      emit(g, { type: "ended", reason: { kind: "unreachable" } });
      g.left = true;
      return true;
    }
    if (outcome === "waiting" || outcome === "invitation") return false;
    const now = relayNow();
    emit(g, {
      type: "ended",
      reason:
        outcome === "full"
          ? { kind: "full", opensAt: now + (3 * 60 + 12) * 60_000, now }
          : outcome === "protocolError"
            ? { kind: "protocolError", detail: "test" }
            : ({ kind: outcome } as OnlineEnd),
    });
    g.left = true;
    return true;
  };

  const gateMode = params.get("onlineGate");
  const backend: OnlineBackend = {
    available: true,

    async gate(): Promise<OnlineGate> {
      count("gate");
      await new Promise((done) => setTimeout(done, 30));
      switch (gateMode) {
        case "update":
          return { kind: "updateNeeded", update: OFFERED };
        case "manual":
          return {
            kind: "updateNeeded",
            update: {
              ...OFFERED,
              install: {
                kind: "deb",
                canInstall: false,
                reason:
                  "8th Rank was installed from its .deb package, which only your system's package manager can update. Download the new .deb from the release page and open it.",
              },
            },
          };
        case "unreachable":
          return { kind: "unreachable", reason: "error sending request: dns error" };
        case "failed":
          return { kind: "checkFailed", reason: "no build of 0.3.1 for this kind of computer" };
        default:
          return { kind: "ok", version: "0.1.0" };
      }
    },

    async create(setup, listener, name) {
      count("create");
      roomForOneMore();
      const g = newGameOf(name ?? "", "");
      g.onEvent = listener;
      const creatorColor = setup.color === "random" ? randomColor : setup.color;
      g.chosen = { setup: { timeControl: setup.timeControl, creatorColor }, creatorColor };
      if (failed(g, createOutcome)) return g.id;
      setConnection(g, "connected");
      g.waitingCode = nextCode();
      g.group = g.waitingCode.slice(0, 4);
      g.name = name || g.group;
      emit(g, { type: "waiting", code: g.waitingCode, expiresAt: Date.now() + 30 * 60_000, reason: "new" });
      return g.id;
    },

    async join(code, listener, name) {
      count("join");
      roomForOneMore();
      const g = newGameOf(name ?? "", code.slice(0, 4));
      g.onEvent = listener;
      if (failed(g, joinOutcome)) return g.id;
      setConnection(g, "connected");
      emit(g, { type: "invitation", setup: invitation.setup, you: invitation.you });
      return g.id;
    },

    async accept(id) {
      count("accept");
      const g = check(id);
      const creatorColor = opposite(invitation.you);
      const start = () => {
        startGame(g, {
          role: "joiner",
          setup: { ...invitation.setup, creatorColor },
          game: 1,
          startedAt: relayNow(),
          entries: [],
          seq: { creator: 0, joiner: 0 },
        });
        emit(g, { type: "friend", here: true, lost: false, since: Date.now() });
        emit(g, { type: "clock", offsetMs: skewMs, rttMs: latencyMs, upMs: latencyMs / 2 });
      };
      if (heldStart === undefined) start();
      else heldStart = start;
    },

    async send(id, message) {
      count("send");
      const g = check(id);
      const r = g.room;
      if (!r) throw { kind: "online", message: "online: no game is running" };
      if (message.type === "move" && !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(message.uci)) {
        throw { kind: "online", message: "online: a move must be UCI" };
      }
      // As Rust (message.rs): protocol 2's moves carry their board, 16 hex digits.
      if (message.type === "move" && !/^[0-9a-f]{16}$/.test(message.board)) {
        throw { kind: "online", message: "malformed message: not a board fingerprint" };
      }
      if (message.type === "chat") {
        // As Rust (session.rs): nothing goes before both agreed to chat.
        if (g.chatView.phase !== "open") {
          throw { kind: "online", message: "Chat is not open. Invite your friend to chat first." };
        }
        // As Rust (message.rs `chat_ok`, session.rs): one line of text within both limits, one a second.
        if (message.text.trim() === "" || !chatFits(message.text) || /\p{Cc}/u.test(message.text)) {
          throw { kind: "online", message: "malformed message: a chat message out of bounds" };
        }
        if (g.lastChat !== null && Date.now() - g.lastChat < CHAT_GAP_MS) {
          throw { kind: "online", message: "Wait a second between chat messages." };
        }
        g.lastChat = Date.now();
      }
      const friend = r.role === "creator" ? "joiner" : "creator";
      const friendOffer = lastOf(g, friend, "rematchOffer");
      if (message.type === "rematchAccept" && !friendOffer) {
        throw { kind: "online", message: "online: no rematch offer to accept" };
      }
      sent.push({ game: id, message });
      const waits = g.connection !== "connected" || g.receiptsHeld;
      if (message.type === "flagClaim") {
        // As Rust: not logged; what answers it moves the horizon.
        if (!waits) emitLogSoon(g);
        return { game: r.game, seq: 0 };
      }
      r.seq[r.role] += 1;
      const seq = r.seq[r.role];
      r.entries.push({
        sender: r.role,
        seq,
        stamp: waits ? null : stamp(),
        delivered: g.friendHere && !waits,
        message,
      });
      emitLogSoon(g);
      if (message.type === "rematchAccept") nextGame(g, r);
      return { game: r.game, seq };
    },

    async call(id, action) {
      count("call");
      presses.push(action);
      const g = held().find((x) => x.id === id);
      if (!g?.room) throw callError("No online game is running.");
      if (action === "talk" || action === "accept" || action === "voiceOn") voiceRule(g);
      switch (action) {
        case "talk":
          if (g.call.phase === "ringing") return goLive(g);
          if (g.call.phase !== "idle") throw callError("A call is already on.");
          if (g.call.available === "friendTooOld") throw callError("Your friend's app is too old for calls.");
          if (g.call.available !== "yes") throw callError("Voice is not available right now.");
          setCall(g, { phase: "checking", notice: null });
          if (g.refusal) {
            const notice = g.refusal;
            g.refusal = null;
            setCall(g, { phase: "idle", notice });
          } else setCall(g, { phase: "calling" });
          return;
        case "accept":
          if (g.call.phase !== "ringing") throw callError("There is no call to answer.");
          return goLive(g);
        case "decline":
          if (g.call.phase !== "ringing") throw callError("There is no call to answer.");
          return setCall(g, { phase: "idle" });
        case "hangUp":
          if (g.call.phase === "ringing") return setCall(g, { phase: "idle" });
          if (g.call.phase === "checking" || g.call.phase === "calling") return setCall(g, { phase: "idle" });
          if (live(g))
            return setCall(g, { phase: "idle", notice: "ended", paused: false, friendPaused: false });
          throw callError("There is no call to hang up.");
        case "voiceOff":
        case "voiceOn":
          if (!live(g)) throw callError("There is no call to turn on or off.");
          return setCall(g, { paused: action === "voiceOff" });
        case "dismiss":
          return setCall(g, { notice: null });
      }
    },

    async chat(id, action) {
      count("chat");
      chatPresses.push(action);
      const g = held().find((x) => x.id === id);
      if (!g?.room) throw callError("No online game is running.");
      if (action === "dismiss") return setChat(g, { notice: null });
      if (g.chatView.available === "friendOld")
        throw callError("Your friend's app is older, so chat is open without asking.");
      if (g.chatView.available !== "yes") throw callError("Chat is not available now.");
      const phase = g.chatView.phase;
      switch (action) {
        case "invite":
          if (phase === "invited") return chatNotice(g, "open", null);
          if (phase === "open") throw callError("Chat is already open.");
          if (phase === "inviting") throw callError("Your invitation is waiting for your friend's answer.");
          return chatNotice(g, "inviting", null);
        case "accept":
          if (phase !== "invited") throw callError("There is no invitation to answer.");
          return chatNotice(g, "open", null);
        case "decline":
          if (phase !== "invited") throw callError("There is no invitation to answer.");
          return setChat(g, { phase: "idle" });
        case "cancel":
          if (phase !== "inviting") throw callError("There is no invitation to take back.");
          return setChat(g, { phase: "idle" });
        case "end":
          if (phase === "inviting" || phase === "invited") return setChat(g, { phase: "idle" });
          if (phase !== "open") throw callError("Chat is not open.");
          return chatNotice(g, "idle", "ended");
      }
    },

    async callDevices() {
      count("callDevices");
      return structuredClone(devices);
    },

    async callDevice(kind, device) {
      count("callDevice");
      deviceChoices.push([kind, device]);
    },

    async leave(id) {
      count("leave");
      // As Rust: leaving a game it does not hold does nothing.
      const g = held().find((x) => x.id === id);
      if (!g) return;
      g.saved = null;
      g.left = true;
      g.call = idleCall("no");
      g.chatView = idleChat("no");
      if (g.room || g.waitingCode || g.onEvent) {
        emit(g, { type: "ended", reason: { kind: "left" } });
      }
      g.room = null;
      g.waitingCode = null;
    },

    async games(): Promise<OnlineGameInfo[]> {
      count("games");
      return held().map((g) => {
        const r = g.room ?? g.saved;
        const summary: SavedOnline | null = r && {
          role: r.role,
          game: r.game,
          setup: r.setup,
          you: you(r),
          startedAt: r.startedAt,
          onlineGameId: onlineGameIdOf(g.id, r),
        };
        // A game saved at start reconnects by itself in Rust (running); a kept one does not.
        return {
          id: g.id,
          name: g.name,
          running: g.room !== null || g.running,
          over: false,
          saved: summary,
          life: 1,
        };
      });
    },

    async resume(id, listener) {
      count("resume");
      const g = held().find((x) => x.id === id);
      if (!g?.saved) throw { kind: "online", message: "online: nothing is saved" };
      g.onEvent = listener;
      current = g;
      startGame(g, g.saved, true);
      setConnection(g, "connecting");
      setTimeout(() => {
        setConnection(g, "connected");
        emit(g, { type: "friend", here: g.friendHere, lost: false, since: Date.now() });
        emitLogSoon(g);
      }, 20);
    },

    async rename(id, name) {
      count("rename");
      const g = check(id);
      const named = name?.trim() ?? "";
      if (named.length > 40) throw { kind: "online", message: "A name is at most 40 characters." };
      g.name = named || g.group;
      deps.onRenamed?.(id, g.name);
    },

    async onCloseRequested(handler) {
      closeHandlers.add(handler);
      return () => void closeHandlers.delete(handler);
    },

    async closeWindow() {
      count("closeWindow");
      windowsClosed += 1;
    },

    async diagnostics(id) {
      count("diagnostics");
      const g = held().find((x) => x.id === id);
      if (!g) return "8th Rank 0.1.0 (online protocol 2)\nstate: no online game";
      const sorted = [...g.latencies].sort((a, b) => a - b);
      const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
      return [
        "8th Rank 0.1.0 (online protocol 2)",
        "System: browser test build",
        `Connection: ${g.connection}`,
        `Latency: median ${at(0.5)} ms, 90th percentile ${at(0.9)} ms`,
        `Reconnects: ${g.reconnects} · Resends: ${g.resends} · Gaps: 0`,
        "Last connection events:",
        ...g.connectionLog.map((line) => `  ${line}`),
      ].join("\n");
    },
  };

  const hooks: OnlineHooks = {
    nextCreate(outcome) {
      createOutcome = outcome;
    },
    nextJoin(outcome) {
      joinOutcome = outcome;
    },
    invite(minutes, increment, color) {
      invitation = {
        setup: { timeControl: { minutes, increment }, creatorColor: opposite(color) },
        you: color,
      };
    },
    holdStart() {
      heldStart = null;
    },
    releaseStart() {
      heldStart?.();
      heldStart = undefined;
    },
    randomGives(color) {
      randomColor = color;
    },
    requestClose() {
      // Rust holds the close while a game runs or a code waits; otherwise the window just closes.
      if (held().some((g) => g.room || g.waitingCode)) for (const handler of closeHandlers) handler();
      else windowsClosed += 1;
    },
    windowsClosed: () => windowsClosed,
    friendEntering() {
      emit(cur(), { type: "joining" });
    },
    friendJoins() {
      const g = cur();
      if (!g.chosen) throw new Error("no code is waiting in the mock");
      g.waitingCode = null;
      startGame(g, {
        role: "creator",
        setup: g.chosen.setup,
        game: 1,
        startedAt: relayNow(),
        entries: [],
        seq: { creator: 0, joiner: 0 },
      });
      emit(g, { type: "friend", here: true, lost: false, since: Date.now() });
      emit(g, { type: "clock", offsetMs: skewMs, rttMs: latencyMs, upMs: latencyMs / 2 });
    },
    wrongCodeTried() {
      const g = cur();
      g.waitingCode = nextCode();
      emit(g, {
        type: "waiting",
        code: g.waitingCode,
        expiresAt: Date.now() + 30 * 60_000,
        reason: "wrongCode",
      });
    },
    friendLeftBeforeStart() {
      const g = cur();
      if (!g.waitingCode) return;
      emit(g, {
        type: "waiting",
        code: g.waitingCode,
        expiresAt: Date.now() + 25 * 60_000,
        reason: "friendLeft",
      });
    },
    friendSends: (message, at) => friendSends(cur(), message, at),
    friendMove(uci, thinkMs = 1_000, at) {
      const g = cur();
      const r = g.room;
      if (!r) throw new Error("no online game in the mock");
      const plies = r.entries.filter((e) => e.message.type === "move").length;
      const board = g.wrongBoardNext ? "0000000000000000" : boardAfterMove(r, uci);
      g.wrongBoardNext = false;
      friendSends(g, { type: "move", ply: plies, uci, thinkMs, board }, at);
    },
    friendWrongBoard() {
      cur().wrongBoardNext = true;
    },
    friendSyncs(plies, board) {
      const g = cur();
      const r = g.room;
      if (!r) throw new Error("no online game in the mock");
      g.friendBoard = {
        plies,
        board: board ?? boardOfFen(gameOf(r).moves[plies - 1]?.fenAfter ?? INITIAL_FEN),
      };
      emitLog(g);
    },
    friendFindsMismatch(on) {
      const g = cur();
      const plies = g.room ? gameOf(g.room).moves.length : 0;
      friendSends(g, { type: "boardMismatch", ply: plies, on });
    },
    friendOffersDraw() {
      const g = cur();
      const plies = g.room?.entries.filter((e) => e.message.type === "move").length ?? 0;
      friendSends(g, { type: "drawOffer", ply: plies });
    },
    friendAnswersDraw(accept) {
      const g = cur();
      const offer = g.room && lastOf(g, g.room.role, "drawOffer");
      if (!offer) throw new Error("no draw offer of ours in the mock");
      friendSends(
        g,
        accept ? { type: "drawAccept", offerSeq: offer.seq } : { type: "drawDecline", offerSeq: offer.seq },
      );
    },
    friendResigns: () => friendSends(cur(), { type: "resign" }),
    // A line that comes while chat is not open keeps its place in the log, without its words.
    friendChats: (text) =>
      friendSends(cur(), { type: "chat", text: cur().chatView.phase === "open" ? text : "" }),
    chatAvailable(available) {
      chatAvailability = available;
      const g = current;
      if (g?.room) {
        g.chatView = idleChat(available);
        emit(g, { type: "chat", chat: { ...g.chatView } });
      }
    },
    friendInvitesChat() {
      const g = cur();
      if (g.chatView.available !== "yes") return;
      // Both invited: the invitations cross and both agreed.
      if (g.chatView.phase === "inviting") chatNotice(g, "open", null);
      else if (g.chatView.phase !== "open") chatNotice(g, "invited", null);
    },
    friendAnswersChat(accept) {
      const g = cur();
      if (g.chatView.phase !== "inviting") return;
      if (accept) chatNotice(g, "open", null);
      else chatNotice(g, "idle", "declined");
    },
    friendEndsChat() {
      const g = cur();
      if (g.chatView.phase === "invited") chatNotice(g, "idle", "missed");
      else if (g.chatView.phase === "open" && g.chatView.available === "yes") chatNotice(g, "idle", "ended");
    },
    chatTimesOut() {
      const g = cur();
      if (g.chatView.phase === "inviting") chatNotice(g, "idle", "noAnswer");
      else if (g.chatView.phase === "invited") chatNotice(g, "idle", "missed");
    },
    chatOpens() {
      const g = cur();
      if (g.chatView.available === "yes") chatNotice(g, "open", null);
    },
    chatPresses: () => [...chatPresses],
    friendAborts: () => friendSends(cur(), { type: "abort" }),
    friendOffersRematch: () => friendSends(cur(), { type: "rematchOffer" }),
    friendAnswersRematch: (accept) =>
      friendSends(cur(), accept ? { type: "rematchAccept" } : { type: "rematchDecline" }),
    friendLeaves() {
      const g = cur();
      if (g.room) friendSends(g, { type: "leave" });
      setTimeout(() => endRoom(g, { kind: "friendLeft" }), 10);
    },
    friendAway() {
      const g = cur();
      g.friendHere = false;
      emit(g, { type: "friend", here: false, lost: false, since: Date.now() });
    },
    friendNamed(name) {
      const g = cur();
      g.friendName = name;
      emit(g, { type: "friendName", name });
    },
    friendBack() {
      const g = cur();
      g.friendHere = true;
      emit(g, { type: "friend", here: true, lost: false, since: Date.now() });
      if (g.room) for (const e of g.room.entries) e.delivered = true;
      emitLog(g);
    },
    friendSilent() {
      const g = cur();
      emit(g, { type: "friend", here: true, lost: true, since: g.lastFromFriend });
    },
    holdReceipts() {
      cur().receiptsHeld = true;
    },
    releaseReceipts() {
      const g = cur();
      g.receiptsHeld = false;
      stampWaiting(g);
    },
    drop() {
      setConnection(cur(), "reconnecting", Date.now() + 1_000);
    },
    reconnect() {
      const g = cur();
      g.reconnects += 1;
      setConnection(g, "connected");
      stampWaiting(g);
    },
    latency(ms) {
      const g = cur();
      latencyMs = ms;
      if (g.connection === "connected") setConnection(g, "connected");
      // Rust's estimate of the relay's clock comes from the same round trips.
      emit(g, { type: "clock", offsetMs: skewMs, rttMs: ms, upMs: ms / 2 });
    },
    skew(ms, tell = true) {
      skewMs = ms;
      if (tell && current)
        emit(current, { type: "clock", offsetMs: ms, rttMs: latencyMs, upMs: latencyMs / 2 });
    },
    holdHorizon() {
      cur().heldHorizon = lastStamp;
    },
    releaseHorizon() {
      const g = cur();
      g.heldHorizon = undefined;
      emitLog(g);
    },
    end: (reason) => endRoom(cur(), reason),
    callAvailable(available) {
      callAvailability = available;
      const g = current;
      if (g?.room) setCall(g, { available });
    },
    friendCalls() {
      const g = cur();
      if (g.call.phase === "idle") setCall(g, { phase: "ringing", notice: null });
    },
    friendAnswersCall(accept) {
      const g = cur();
      if (g.call.phase !== "calling") return;
      if (accept) goLive(g);
      else setCall(g, { phase: "idle", notice: "declined" });
    },
    friendHangsUp() {
      const g = cur();
      if (g.call.phase === "ringing") setCall(g, { phase: "idle", notice: "missed" });
      else if (live(g)) setCall(g, { phase: "idle", notice: "ended", paused: false, friendPaused: false });
    },
    friendPauses(paused) {
      const g = cur();
      if (live(g)) setCall(g, { friendPaused: paused });
    },
    refuseNextCall(notice) {
      cur().refusal = notice;
    },
    callFails(notice) {
      setCall(cur(), { phase: "idle", notice, paused: false, friendPaused: false, hearing: false });
    },
    callLevel(me, level, speaking) {
      emit(cur(), { type: "callLevel", me, level, speaking });
    },
    holdVoice() {
      cur().voiceHeld = true;
    },
    releaseVoice() {
      const g = cur();
      g.voiceHeld = false;
      if (g.call.phase === "connecting") setCall(g, { phase: "inCall", hearing: true });
    },
    friendHeard(ok) {
      const g = cur();
      if (live(g)) setCall(g, { hearing: ok });
    },
    friendNotArriving(on) {
      const g = cur();
      if (g.call.phase === "inCall") setCall(g, { notArriving: on, hearing: !on });
    },
    voiceLost() {
      const g = cur();
      if (live(g)) setCall(g, { phase: "reconnecting", hearing: false, notArriving: false });
    },
    voiceBack() {
      const g = cur();
      if (g.call.phase === "reconnecting") setCall(g, { phase: "inCall", hearing: true });
    },
    voiceGone() {
      const g = cur();
      if (live(g))
        setCall(g, { phase: "idle", notice: "lost", paused: false, friendPaused: false, hearing: false });
    },
    setDevices(next) {
      devices = structuredClone(next);
    },
    deviceNotice(kind, why) {
      emit(cur(), { type: "callDevice", notice: { kind, why } });
    },
    deviceChoices: () => deviceChoices.map(([k, d]) => [k, d]),
    callPresses: () => [...presses],
    sent: () => sent.map((s) => s.message),
    sends: () => sent.map((s) => ({ ...s })),
    select(n) {
      const g = games[n - 1];
      if (!g) throw new Error(`the mock has no game ${n}`);
      current = g;
    },
    ids: () => games.map((g) => g.id),
    calls: () => ({ ...calls }),
  };

  return { backend, hooks };
}
