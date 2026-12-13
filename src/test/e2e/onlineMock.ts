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
 * URL switches (before the #):
 *   ?onlineGate=update|manual|unreachable|failed   what the version gate says (default ok)
 *   ?online=saved      a game is saved to return to: 5+3, you White, 1. e4 e5 played, your move
 *                      (kept on disk: it runs once Return is pressed)
 *   ?online=running    the same game, which Rust reconnected by itself at start (0.8.0)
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

export type CreateOutcome = "waiting" | OnlineEnd["kind"];
export type JoinOutcome = "invitation" | OnlineEnd["kind"];

export interface OnlineHooks {
  /** What the next `online_create` does (default: a code). */
  nextCreate(outcome: CreateOutcome): void;
  /** What the next `online_join` does (default: the invitation). */
  nextJoin(outcome: JoinOutcome): void;
  /** The setup the next invitation shows (default 5+3, you Black). */
  invite(minutes: number, increment: number, you: Color): void;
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
  friendMutes(muted: boolean): void;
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

export function installOnlineMock(params: URLSearchParams): { backend: OnlineBackend; hooks: OnlineHooks } {
  let onEvent: ((e: GameEvent) => void) | null = null;
  /** The game the mock plays (Rust runs one per id; this stand-in plays one at a time). */
  let gameId: GameId | null = null;
  let gameCount = 0;
  const newGameId = (): GameId => {
    gameCount += 1;
    return gameCount.toString(16).padStart(32, "0");
  };
  let room: Room | null = null;
  let saved: Room | null = null;
  /** Rust runs the saved game (it reconnected by itself at start); after a relay problem it is only kept. */
  let savedRunning = false;
  let createOutcome: CreateOutcome = "waiting";
  let joinOutcome: JoinOutcome = "invitation";
  let invitation: { setup: RoomSetup; you: Color } = { setup: SETUP_5_3, you: "black" };
  let randomColor: Color = "white";
  let chosen: { setup: RoomSetup; creatorColor: Color } | null = null;
  let waitingCode: string | null = null;
  let connection: ConnectionState = "connecting";
  let latencyMs = 120;
  const latencies: number[] = [];
  let skewMs = 0;
  let friendHere = true;
  let receiptsHeld = false;
  const closeHandlers = new Set<() => void>();
  let windowsClosed = 0;
  let lastFromFriend = Date.now();
  let lastStamp = 0;
  let heldHorizon: number | null | undefined; // undefined: not held
  let reconnects = 0;
  let resends = 0;
  let lastChat: number | null = null;
  let wrongBoardNext = false;
  let friendBoard: { plies: number; board: string } | null = null;
  const connectionLog: string[] = [];
  const sent: OnlineMessage[] = [];
  // The call, as Rust's call machine would hold it.
  const idleCall = (available: CallAvailability): CallView => ({
    available,
    phase: "idle",
    muted: false,
    friendMuted: false,
    hearing: false,
    notArriving: false,
    notice: null,
  });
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
  let call: CallView = idleCall("no");
  let callAvailability: CallAvailability = "yes";
  let refusal: CallNotice | null = null;
  let voiceHeld = false;
  const presses: CallAction[] = [];
  // Chat's consent, as Rust's chat machine would hold it.
  let chatAvailability: ChatAvailability = "yes";
  const idleChat = (available: ChatAvailability): ChatView => ({
    available,
    phase: available === "friendOld" ? "open" : "idle",
    notice: null,
  });
  let chatView: ChatView = idleChat("no");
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

  const relayNow = () => Date.now() + skewMs;
  /** The relay's stamps only go up (online-play.md §5.3). */
  const stamp = () => {
    lastStamp = Math.max(lastStamp + 1, relayNow());
    return lastStamp;
  };
  const emit = (event: OnlineEvent) => {
    const target = onEvent;
    const game = gameId;
    // Rust's events come on a channel: never inside the command's own call (and with no timer,
    // so a test's stopped clock does not hold them), each saying which game it is about.
    if (target && game) queueMicrotask(() => target({ game, life: 1, event }));
  };
  /** As Rust: a command for a game it does not run says so. */
  const check = (id: GameId) => {
    if (id !== gameId) throw { kind: "online", message: "No online game is running." };
  };
  const note = (what: string) => {
    connectionLog.push(`${new Date().toISOString().slice(11, 19)} ${what}`);
    if (connectionLog.length > 20) connectionLog.shift();
  };
  const setConnection = (state: ConnectionState, retryAt: number | null = null) => {
    connection = state;
    note(state);
    if (state === "connected") latencies.push(latencyMs);
    emit({ type: "connection", state, retryAt, latencyMs: state === "connected" ? latencyMs : null });
  };
  const you = (r: Room): Color => {
    const creator = r.game % 2 === 1 ? r.setup.creatorColor : opposite(r.setup.creatorColor);
    return r.role === "creator" ? creator : opposite(creator);
  };

  /** The log as Rust sends it (online-bindings.md, "The log"). */
  const emitLog = () => {
    const r = room;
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
    const horizon = heldHorizon === undefined ? relayNow() : heldHorizon;
    emit({ type: "log", game: r.game, entries, settled: unstamped.length === 0, horizon, friendBoard });
  };
  /** Like the relay's next message: the horizon moves past what was just stamped. */
  const emitLogSoon = () => {
    emitLog();
    setTimeout(emitLog, 5);
  };

  const setCall = (next: Partial<CallView>) => {
    call = { ...call, ...next };
    emit({ type: "call", call: { ...call } });
  };
  /** Both agreed: the voice connects (unless held). */
  const goLive = () => {
    setCall({ phase: "connecting", notice: null, muted: false, friendMuted: false, hearing: false });
    if (!voiceHeld) setCall({ phase: "inCall", hearing: true });
  };
  const live = () => call.phase === "connecting" || call.phase === "inCall" || call.phase === "reconnecting";
  const callError = (message: string) => ({ kind: "online", message });
  const setChat = (next: Partial<ChatView>) => {
    chatView = { ...chatView, ...next };
    emit({ type: "chat", chat: { ...chatView } });
  };
  const chatNotice = (phase: ChatView["phase"], notice: ChatNotice | null) => setChat({ phase, notice });

  const startGame = (r: Room) => {
    friendBoard = null;
    if (!room) {
      call = idleCall(callAvailability);
      chatView = idleChat(chatAvailability);
    }
    room = r;
    saved = r;
    emit({
      type: "started",
      game: r.game,
      role: r.role,
      you: you(r),
      setup: r.setup,
      startedAt: r.startedAt,
    });
    emitLog();
    emit({ type: "call", call: { ...call } });
    emit({ type: "chat", chat: { ...chatView } });
  };

  const friendSends = (message: OnlineMessage, at?: number) => {
    const r = room;
    if (!r) throw new Error("no online game in the mock");
    const friend = r.role === "creator" ? "joiner" : "creator";
    lastFromFriend = Date.now();
    r.seq[friend] += 1;
    r.entries.push({ sender: friend, seq: r.seq[friend], stamp: at ?? stamp(), delivered: true, message });
    emitLogSoon();
    // As Rust (session.rs `check_rematch`): the next game starts only on an accept. Two offers that
    // crossed agree in the log, and the window then sends the accept.
    if (message.type === "rematchAccept") nextGame(r);
  };

  const nextGame = (r: Room) => {
    startGame({ ...r, game: r.game + 1, entries: [], seq: { creator: 0, joiner: 0 } });
  };

  const lastOf = (sender: Seat, type: OnlineMessage["type"]) =>
    room?.entries.filter((e) => e.sender === sender && e.message.type === type).at(-1);

  /** What waited is sent (again) now; it is stamped as it reaches the relay. */
  const stampWaiting = () => {
    const r = room;
    if (!r) return;
    for (const e of r.entries) {
      if (e.stamp === null) {
        resends += 1;
        e.stamp = stamp();
        e.delivered = friendHere;
      }
    }
    emitLogSoon();
  };

  const endRoom = (reason: OnlineEnd) => {
    call = idleCall("no");
    emit({ type: "call", call: { ...call } });
    chatView = idleChat("no");
    emit({ type: "chat", chat: { ...chatView } });
    emit({ type: "ended", reason });
    if (reason.kind !== "relayError") saved = null;
    savedRunning = false;
    room = null;
  };

  // A game saved to return to (after a restart): 5+3, you White, 1. e4 e5 played.
  if (params.get("online") === "saved" || params.get("online") === "running") {
    const start = Date.now() - 60_000;
    gameId = newGameId();
    savedRunning = params.get("online") === "running";
    saved = {
      role: "creator",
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
      ],
      seq: { creator: 1, joiner: 1 },
    };
    lastStamp = start + 4_000;
  }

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

    async create(setup, listener) {
      count("create");
      if (room || saved) throw { kind: "online", message: "online: one game at a time" };
      onEvent = listener;
      gameId = newGameId();
      const id = gameId;
      chosen = {
        setup: {
          timeControl: setup.timeControl,
          creatorColor: setup.color === "random" ? randomColor : setup.color,
        },
        creatorColor: setup.color === "random" ? randomColor : setup.color,
      };
      if (createOutcome === "unreachable") {
        // Three tries, then online play in this room is over (Rust: OnlineEnd "unreachable").
        setConnection("connecting", Date.now() + 1_000);
        emit({ type: "ended", reason: { kind: "unreachable" } });
        return id;
      }
      if (createOutcome !== "waiting") {
        const now = relayNow();
        emit({
          type: "ended",
          reason:
            createOutcome === "full"
              ? { kind: "full", opensAt: now + (3 * 60 + 12) * 60_000, now }
              : createOutcome === "protocolError"
                ? { kind: "protocolError", detail: "test" }
                : ({ kind: createOutcome } as OnlineEnd),
        });
        return id;
      }
      setConnection("connected");
      waitingCode = nextCode();
      emit({ type: "waiting", code: waitingCode, expiresAt: Date.now() + 30 * 60_000, reason: "new" });
      return id;
    },

    async join(code, listener) {
      count("join");
      if (room || saved) throw { kind: "online", message: "online: one game at a time" };
      onEvent = listener;
      gameId = newGameId();
      const id = gameId;
      if (joinOutcome === "unreachable") {
        setConnection("connecting", Date.now() + 1_000);
        emit({ type: "ended", reason: { kind: "unreachable" } });
        return id;
      }
      if (joinOutcome !== "invitation") {
        const now = relayNow();
        emit({
          type: "ended",
          reason:
            joinOutcome === "full"
              ? { kind: "full", opensAt: now + (3 * 60 + 12) * 60_000, now }
              : joinOutcome === "protocolError"
                ? { kind: "protocolError", detail: "test" }
                : ({ kind: joinOutcome } as OnlineEnd),
        });
        return id;
      }
      void code;
      setConnection("connected");
      emit({ type: "invitation", setup: invitation.setup, you: invitation.you });
      return id;
    },

    async accept(id) {
      count("accept");
      check(id);
      const creatorColor = opposite(invitation.you);
      startGame({
        role: "joiner",
        setup: { ...invitation.setup, creatorColor },
        game: 1,
        startedAt: relayNow(),
        entries: [],
        seq: { creator: 0, joiner: 0 },
      });
      emit({ type: "friend", here: true, lost: false, since: Date.now() });
      emit({ type: "clock", offsetMs: skewMs, rttMs: latencyMs, upMs: latencyMs / 2 });
    },

    async send(id, message) {
      count("send");
      check(id);
      const r = room;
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
        if (chatView.phase !== "open") {
          throw { kind: "online", message: "Chat is not open. Invite your friend to chat first." };
        }
        // As Rust (message.rs `chat_ok`, session.rs): one line of text within both limits, one a second.
        if (message.text.trim() === "" || !chatFits(message.text) || /\p{Cc}/u.test(message.text)) {
          throw { kind: "online", message: "malformed message: a chat message out of bounds" };
        }
        if (lastChat !== null && Date.now() - lastChat < CHAT_GAP_MS) {
          throw { kind: "online", message: "Wait a second between chat messages." };
        }
        lastChat = Date.now();
      }
      const friend = r.role === "creator" ? "joiner" : "creator";
      const friendOffer = lastOf(friend, "rematchOffer");
      if (message.type === "rematchAccept" && !friendOffer) {
        throw { kind: "online", message: "online: no rematch offer to accept" };
      }
      sent.push(message);
      r.seq[r.role] += 1;
      const seq = r.seq[r.role];
      const waits = connection !== "connected" || receiptsHeld;
      r.entries.push({
        sender: r.role,
        seq,
        stamp: waits ? null : stamp(),
        delivered: friendHere && !waits,
        message,
      });
      emitLogSoon();
      if (message.type === "rematchAccept") nextGame(r);
      return { game: r.game, seq };
    },

    async call(id, action) {
      count("call");
      presses.push(action);
      if (!room || id !== gameId) throw callError("No online game is running.");
      switch (action) {
        case "talk":
          if (call.phase === "ringing") return goLive();
          if (call.phase !== "idle") throw callError("A call is already on.");
          if (call.available === "friendTooOld") throw callError("Your friend's app is too old for calls.");
          if (call.available !== "yes") throw callError("Voice is not available right now.");
          setCall({ phase: "checking", notice: null });
          if (refusal) {
            const notice = refusal;
            refusal = null;
            setCall({ phase: "idle", notice });
          } else setCall({ phase: "calling" });
          return;
        case "accept":
          if (call.phase !== "ringing") throw callError("There is no call to answer.");
          return goLive();
        case "decline":
          if (call.phase !== "ringing") throw callError("There is no call to answer.");
          return setCall({ phase: "idle" });
        case "hangUp":
          if (call.phase === "ringing") return setCall({ phase: "idle" });
          if (call.phase === "checking" || call.phase === "calling") return setCall({ phase: "idle" });
          if (live()) return setCall({ phase: "idle", notice: "ended", muted: false, friendMuted: false });
          throw callError("There is no call to hang up.");
        case "mute":
        case "unmute":
          if (!live()) throw callError("There is no call to mute.");
          return setCall({ muted: action === "mute" });
        case "dismiss":
          return setCall({ notice: null });
      }
    },

    async chat(id, action) {
      count("chat");
      chatPresses.push(action);
      if (!room || id !== gameId) throw callError("No online game is running.");
      if (action === "dismiss") return setChat({ notice: null });
      if (chatView.available === "friendOld")
        throw callError("Your friend's app is older, so chat is open without asking.");
      if (chatView.available !== "yes") throw callError("Chat is not available now.");
      const phase = chatView.phase;
      switch (action) {
        case "invite":
          if (phase === "invited") return chatNotice("open", null);
          if (phase === "open") throw callError("Chat is already open.");
          if (phase === "inviting") throw callError("Your invitation is waiting for your friend's answer.");
          return chatNotice("inviting", null);
        case "accept":
          if (phase !== "invited") throw callError("There is no invitation to answer.");
          return chatNotice("open", null);
        case "decline":
          if (phase !== "invited") throw callError("There is no invitation to answer.");
          return setChat({ phase: "idle" });
        case "cancel":
          if (phase !== "inviting") throw callError("There is no invitation to take back.");
          return setChat({ phase: "idle" });
        case "end":
          if (phase === "inviting" || phase === "invited") return setChat({ phase: "idle" });
          if (phase !== "open") throw callError("Chat is not open.");
          return chatNotice("idle", "ended");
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
      if (id !== gameId) return;
      saved = null;
      call = idleCall("no");
      chatView = idleChat("no");
      if (room || waitingCode || onEvent) {
        emit({ type: "ended", reason: { kind: "left" } });
      }
      room = null;
      waitingCode = null;
    },

    async games(): Promise<OnlineGameInfo[]> {
      count("games");
      const r = room ?? saved;
      if (!r || !gameId) return [];
      const summary: SavedOnline = {
        role: r.role,
        game: r.game,
        setup: r.setup,
        you: you(r),
        startedAt: r.startedAt,
      };
      // A game saved at start reconnects by itself in Rust (running); a kept one does not.
      return [
        {
          id: gameId,
          name: "7KQ2",
          running: room !== null || savedRunning,
          over: false,
          saved: summary,
          life: 1,
        },
      ];
    },

    async resume(id, listener) {
      count("resume");
      if (!saved || id !== gameId) throw { kind: "online", message: "online: nothing is saved" };
      onEvent = listener;
      startGame(saved);
      setConnection("connecting");
      setTimeout(() => {
        setConnection("connected");
        emit({ type: "friend", here: friendHere, lost: false, since: Date.now() });
        emitLogSoon();
      }, 20);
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
      if (id !== gameId) return "8th Rank 0.1.0 (online protocol 2)\nstate: no online game";
      const sorted = [...latencies].sort((a, b) => a - b);
      const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
      return [
        "8th Rank 0.1.0 (online protocol 2)",
        "System: browser test build",
        `Connection: ${connection}`,
        `Latency: median ${at(0.5)} ms, 90th percentile ${at(0.9)} ms`,
        `Reconnects: ${reconnects} · Resends: ${resends} · Gaps: 0`,
        "Last connection events:",
        ...connectionLog.map((line) => `  ${line}`),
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
    randomGives(color) {
      randomColor = color;
    },
    requestClose() {
      // Rust holds the close only while a session runs; otherwise the window just closes.
      if (room) for (const handler of closeHandlers) handler();
      else windowsClosed += 1;
    },
    windowsClosed: () => windowsClosed,
    friendEntering() {
      emit({ type: "joining" });
    },
    friendJoins() {
      if (!chosen) throw new Error("no code is waiting in the mock");
      waitingCode = null;
      startGame({
        role: "creator",
        setup: chosen.setup,
        game: 1,
        startedAt: relayNow(),
        entries: [],
        seq: { creator: 0, joiner: 0 },
      });
      emit({ type: "friend", here: true, lost: false, since: Date.now() });
      emit({ type: "clock", offsetMs: skewMs, rttMs: latencyMs, upMs: latencyMs / 2 });
    },
    wrongCodeTried() {
      waitingCode = nextCode();
      emit({ type: "waiting", code: waitingCode, expiresAt: Date.now() + 30 * 60_000, reason: "wrongCode" });
    },
    friendLeftBeforeStart() {
      if (!waitingCode) return;
      emit({ type: "waiting", code: waitingCode, expiresAt: Date.now() + 25 * 60_000, reason: "friendLeft" });
    },
    friendSends: (message, at) => friendSends(message, at),
    friendMove(uci, thinkMs = 1_000, at) {
      const r = room;
      if (!r) throw new Error("no online game in the mock");
      const plies = r.entries.filter((e) => e.message.type === "move").length;
      const board = wrongBoardNext ? "0000000000000000" : boardAfterMove(r, uci);
      wrongBoardNext = false;
      friendSends({ type: "move", ply: plies, uci, thinkMs, board }, at);
    },
    friendWrongBoard() {
      wrongBoardNext = true;
    },
    friendSyncs(plies, board) {
      const r = room;
      if (!r) throw new Error("no online game in the mock");
      friendBoard = {
        plies,
        board: board ?? boardOfFen(gameOf(r).moves[plies - 1]?.fenAfter ?? INITIAL_FEN),
      };
      emitLog();
    },
    friendFindsMismatch(on) {
      const r = room;
      const plies = r ? gameOf(r).moves.length : 0;
      friendSends({ type: "boardMismatch", ply: plies, on });
    },
    friendOffersDraw() {
      const plies = room?.entries.filter((e) => e.message.type === "move").length ?? 0;
      friendSends({ type: "drawOffer", ply: plies });
    },
    friendAnswersDraw(accept) {
      const r = room;
      const offer = r && lastOf(r.role, "drawOffer");
      if (!offer) throw new Error("no draw offer of ours in the mock");
      friendSends(
        accept ? { type: "drawAccept", offerSeq: offer.seq } : { type: "drawDecline", offerSeq: offer.seq },
      );
    },
    friendResigns: () => friendSends({ type: "resign" }),
    // A line that comes while chat is not open keeps its place in the log, without its words.
    friendChats: (text) => friendSends({ type: "chat", text: chatView.phase === "open" ? text : "" }),
    chatAvailable(available) {
      chatAvailability = available;
      if (room) {
        chatView = idleChat(available);
        emit({ type: "chat", chat: { ...chatView } });
      }
    },
    friendInvitesChat() {
      if (chatView.available !== "yes") return;
      // Both invited: the invitations cross and both agreed.
      if (chatView.phase === "inviting") chatNotice("open", null);
      else if (chatView.phase !== "open") chatNotice("invited", null);
    },
    friendAnswersChat(accept) {
      if (chatView.phase !== "inviting") return;
      if (accept) chatNotice("open", null);
      else chatNotice("idle", "declined");
    },
    friendEndsChat() {
      if (chatView.phase === "invited") chatNotice("idle", "missed");
      else if (chatView.phase === "open" && chatView.available === "yes") chatNotice("idle", "ended");
    },
    chatTimesOut() {
      if (chatView.phase === "inviting") chatNotice("idle", "noAnswer");
      else if (chatView.phase === "invited") chatNotice("idle", "missed");
    },
    chatOpens() {
      if (chatView.available === "yes") chatNotice("open", null);
    },
    chatPresses: () => [...chatPresses],
    friendAborts: () => friendSends({ type: "abort" }),
    friendOffersRematch: () => friendSends({ type: "rematchOffer" }),
    friendAnswersRematch: (accept) =>
      friendSends(accept ? { type: "rematchAccept" } : { type: "rematchDecline" }),
    friendLeaves() {
      if (room) friendSends({ type: "leave" });
      setTimeout(() => endRoom({ kind: "friendLeft" }), 10);
    },
    friendAway() {
      friendHere = false;
      emit({ type: "friend", here: false, lost: false, since: Date.now() });
    },
    friendBack() {
      friendHere = true;
      emit({ type: "friend", here: true, lost: false, since: Date.now() });
      if (room) for (const e of room.entries) e.delivered = true;
      emitLog();
    },
    friendSilent() {
      emit({ type: "friend", here: true, lost: true, since: lastFromFriend });
    },
    holdReceipts() {
      receiptsHeld = true;
    },
    releaseReceipts() {
      receiptsHeld = false;
      stampWaiting();
    },
    drop() {
      setConnection("reconnecting", Date.now() + 1_000);
    },
    reconnect() {
      reconnects += 1;
      setConnection("connected");
      stampWaiting();
    },
    latency(ms) {
      latencyMs = ms;
      if (connection === "connected") setConnection("connected");
      // Rust's estimate of the relay's clock comes from the same round trips.
      emit({ type: "clock", offsetMs: skewMs, rttMs: ms, upMs: ms / 2 });
    },
    skew(ms, tell = true) {
      skewMs = ms;
      if (tell) emit({ type: "clock", offsetMs: ms, rttMs: latencyMs, upMs: latencyMs / 2 });
    },
    holdHorizon() {
      heldHorizon = lastStamp;
    },
    releaseHorizon() {
      heldHorizon = undefined;
      emitLog();
    },
    end: (reason) => endRoom(reason),
    callAvailable(available) {
      callAvailability = available;
      if (room) setCall({ available });
    },
    friendCalls() {
      if (call.phase === "idle") setCall({ phase: "ringing", notice: null });
    },
    friendAnswersCall(accept) {
      if (call.phase !== "calling") return;
      if (accept) goLive();
      else setCall({ phase: "idle", notice: "declined" });
    },
    friendHangsUp() {
      if (call.phase === "ringing") setCall({ phase: "idle", notice: "missed" });
      else if (live()) setCall({ phase: "idle", notice: "ended", muted: false, friendMuted: false });
    },
    friendMutes(muted) {
      if (live()) setCall({ friendMuted: muted });
    },
    refuseNextCall(notice) {
      refusal = notice;
    },
    callFails(notice) {
      setCall({ phase: "idle", notice, muted: false, friendMuted: false, hearing: false });
    },
    callLevel(me, level, speaking) {
      emit({ type: "callLevel", me, level, speaking });
    },
    holdVoice() {
      voiceHeld = true;
    },
    releaseVoice() {
      voiceHeld = false;
      if (call.phase === "connecting") setCall({ phase: "inCall", hearing: true });
    },
    friendHeard(ok) {
      if (live()) setCall({ hearing: ok });
    },
    friendNotArriving(on) {
      if (call.phase === "inCall") setCall({ notArriving: on, hearing: !on });
    },
    voiceLost() {
      if (live()) setCall({ phase: "reconnecting", hearing: false, notArriving: false });
    },
    voiceBack() {
      if (call.phase === "reconnecting") setCall({ phase: "inCall", hearing: true });
    },
    voiceGone() {
      if (live())
        setCall({ phase: "idle", notice: "lost", muted: false, friendMuted: false, hearing: false });
    },
    setDevices(next) {
      devices = structuredClone(next);
    },
    deviceNotice(kind, why) {
      emit({ type: "callDevice", notice: { kind, why } });
    },
    deviceChoices: () => deviceChoices.map(([k, d]) => [k, d]),
    callPresses: () => [...presses],
    sent: () => [...sent],
    calls: () => ({ ...calls }),
  };

  return { backend, hooks };
}
