/**
 * What the window asks of the Rust side of online play, and what it is told:
 * the commands and events of docs/online-bindings.md, as tauri-specta
 * generates them into `src/lib/bindings.ts`. Rust does all the networking and
 * cryptography; the window only gets game events, through one channel per
 * game, the same "one way in" rule the updater follows. Rust runs up to ten
 * games at once: every command names its game by id, and every event says
 * which game (and which life of its task) it is about.
 *
 * This is the one place that calls the commands. The unit tests and the
 * browser test build swap in a stand-in (src/test/e2e/onlineMock.ts).
 */
import { Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  type AudioDevice,
  type CallAction,
  type CallAvailability,
  type CallDevices_Serialize,
  type CallNotice,
  type CallPhase,
  type CallView_Serialize,
  type ChatAction,
  type ChatAvailability,
  type ChatNotice,
  type ChatPhase,
  type ChatView_Serialize,
  type ColorChoice,
  type ConnectionState,
  commands,
  type DeviceKind,
  type DeviceNotice,
  type GameEvent_Serialize,
  type GameId,
  type GameSetup,
  type OnlineEnd,
  type OnlineEvent_Serialize,
  type OnlineGameInfo_Serialize,
  type OnlineGate_Serialize,
  type OnlineLogEntry_Serialize,
  type OnlineMessage,
  type OnlineSetup,
  type Role,
  type SavedOnline,
  type SentMessage,
  type WaitingReason,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

/** Whether this build has the online commands (they are registered in src-tauri/src/lib.rs). */
export const ONLINE_COMMANDS_READY = true;

export type {
  AudioDevice,
  CallAction,
  CallAvailability,
  CallNotice,
  CallPhase,
  ChatAction,
  ChatAvailability,
  ChatNotice,
  ChatPhase,
  ColorChoice,
  ConnectionState,
  DeviceKind,
  DeviceNotice,
  GameId,
  OnlineEnd,
  OnlineMessage,
  OnlineSetup,
  Role,
  SavedOnline,
  SentMessage,
  WaitingReason,
};
/** The bindings' `GameSetup`: the time control and the creator's colour in the room's first game. */
export type RoomSetup = GameSetup;
/** The voice call as Rust sees it (docs/voice-channel-plan.md). */
export type CallView = CallView_Serialize;
/** Chat's consent as Rust sees it (chat asks first; src-tauri/src/online/chat.rs). */
export type ChatView = ChatView_Serialize;
/** The computer's microphones and speakers (the default of each, then all of them). */
export type CallDevices = CallDevices_Serialize;
/** The version gate (online-play.md §11). */
export type OnlineGate = OnlineGate_Serialize;
export type OnlineLogEntry = OnlineLogEntry_Serialize;
/** Everything Rust tells the window about a game. */
export type OnlineEvent = OnlineEvent_Serialize;
/**
 * An event on the channel of `create`, `join` or `resume`: which game (its id),
 * which life of its task (1, then 2 after Rust restarted it from its file),
 * and the event.
 */
export type GameEvent = GameEvent_Serialize;
/** One online game on this computer (`online_games`). */
export type OnlineGameInfo = OnlineGameInfo_Serialize;

/** The app event Rust sends when the window is closed during an online game (it is held). */
export const CLOSE_REQUESTED_EVENT = "online-close-requested";

export interface OnlineBackend {
  /** Whether this build can play online at all. */
  readonly available: boolean;
  gate(): Promise<OnlineGate>;
  /** A new game with a code to give the friend: its id. `name`: only this computer knows it (none: the code's first group). */
  create(setup: OnlineSetup, onEvent: (event: GameEvent) => void, name?: string | null): Promise<GameId>;
  /** A new game from the friend's code: its id. */
  join(code: string, onEvent: (event: GameEvent) => void, name?: string | null): Promise<GameId>;
  accept(id: GameId): Promise<void>;
  send(id: GameId, message: OnlineMessage): Promise<SentMessage>;
  /** A press on the call bar (Talk, Accept, Decline, Hang up, Mute, Unmute, Dismiss). */
  call(id: GameId, action: CallAction): Promise<void>;
  /** A press on the chat's header (Invite to chat, Accept, Decline, Cancel, End chat, Dismiss). */
  chat(id: GameId, action: ChatAction): Promise<void>;
  /** The computer's microphones and speakers, for the call's device choice. */
  callDevices(): Promise<CallDevices>;
  /** A device was chosen (and saved): a call on switches to it at once (null: the default). */
  callDevice(kind: DeviceKind, device: string | null): Promise<void>;
  leave(id: GameId): Promise<void>;
  /** Every online game on this computer: running (they reconnect by themselves at start), or kept. */
  games(): Promise<OnlineGameInfo[]>;
  /** Shows a game again: the game as it is now, then every event after it, on `onEvent`. */
  resume(id: GameId, onEvent: (event: GameEvent) => void): Promise<void>;
  /** Renames a game (only this computer knows names); empty or null: back to the code's first group. */
  rename(id: GameId, name: string | null): Promise<void>;
  /**
   * "Copy diagnostics": versions, OS, connection state, latency, reconnect,
   * resend and gap counts, the last connection events. Never moves, the code or keys.
   */
  diagnostics(id: GameId): Promise<string>;
  /** Closing the window during an online game was held: `handler` asks. Returns how to stop listening. */
  onCloseRequested(handler: () => void): Promise<() => void>;
  /** The person agreed: the window closes and the session stays saved (the friend sees you away). */
  closeWindow(): Promise<void>;
}

const channel = (onEvent: (event: GameEvent) => void): Channel<GameEvent> => {
  const c = new Channel<GameEvent>();
  c.onmessage = onEvent;
  return c;
};

/** The Rust commands (docs/online-bindings.md). */
export const nativeOnline: OnlineBackend = {
  available: ONLINE_COMMANDS_READY,
  gate: () => commands.onlineGate(),
  create: (setup, onEvent, name) => commands.onlineCreate(setup, name ?? null, channel(onEvent)),
  join: (code, onEvent, name) => commands.onlineJoin(code, name ?? null, channel(onEvent)),
  accept: async (id) => void (await commands.onlineAccept(id)),
  send: (id, message) => commands.onlineSend(id, message),
  call: async (id, action) => void (await commands.onlineCall(id, action)),
  chat: async (id, action) => void (await commands.onlineChat(id, action)),
  callDevices: () => commands.callDevices(),
  callDevice: async (kind, device) => void (await commands.onlineCallDevice(kind, device)),
  leave: async (id) => void (await commands.onlineLeave(id)),
  games: () => commands.onlineGames(),
  resume: async (id, onEvent) => void (await commands.onlineResume(id, channel(onEvent))),
  rename: async (id, name) => void (await commands.onlineRename(id, name)),
  diagnostics: (id) => commands.onlineDiagnostics(id),
  async onCloseRequested(handler) {
    const unlisten = await listen(CLOSE_REQUESTED_EVENT, () => handler());
    // Stopping listening can only fail when the app is going away anyway (as for error reports).
    return () => {
      void Promise.resolve()
        .then(unlisten)
        .catch(() => undefined);
    };
  },
  closeWindow: async () => void (await commands.onlineCloseWindow()),
};

let backend: OnlineBackend = nativeOnline;

onTestReset(() => setOnlineBackend(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the real one. */
export function setOnlineBackend(next: OnlineBackend | undefined): void {
  backend = next ?? nativeOnline;
}

export function online(): OnlineBackend {
  return backend;
}

/** A command's error: `{ kind, message }` (kind "online" for online play, "invalidInput" for a mistyped code). */
export function errorOf(err: unknown): { kind: string | null; message: string } {
  if (typeof err === "object" && err !== null) {
    const kind = "kind" in err ? String(err.kind) : null;
    const message = "message" in err ? String(err.message) : String(err);
    return { kind, message };
  }
  return { kind: null, message: String(err) };
}
