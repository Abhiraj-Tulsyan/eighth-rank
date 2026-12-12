/**
 * What the window asks of the Rust side of online play, and what it is told:
 * the commands and events of docs/online-bindings.md, as tauri-specta
 * generates them into `src/lib/bindings.ts`. Rust does all the networking and
 * cryptography; the window only gets game events, through one channel per
 * session, the same "one way in" rule the updater follows.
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
  type GameSetup,
  type OnlineEnd,
  type OnlineEvent_Serialize,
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
/** Everything Rust tells the window, on the channel of `create`, `join` or `resume`. */
export type OnlineEvent = OnlineEvent_Serialize;

/** The app event Rust sends when the window is closed during an online game (it is held). */
export const CLOSE_REQUESTED_EVENT = "online-close-requested";

export interface OnlineBackend {
  /** Whether this build can play online at all. */
  readonly available: boolean;
  gate(): Promise<OnlineGate>;
  create(setup: OnlineSetup, onEvent: (event: OnlineEvent) => void): Promise<void>;
  join(code: string, onEvent: (event: OnlineEvent) => void): Promise<void>;
  accept(): Promise<void>;
  send(message: OnlineMessage): Promise<SentMessage>;
  /** A press on the call bar (Talk, Accept, Decline, Hang up, Mute, Unmute, Dismiss). */
  call(action: CallAction): Promise<void>;
  /** A press on the chat's header (Invite to chat, Accept, Decline, Cancel, End chat, Dismiss). */
  chat(action: ChatAction): Promise<void>;
  /** The computer's microphones and speakers, for the call's device choice. */
  callDevices(): Promise<CallDevices>;
  /** A device was chosen (and saved): a call on switches to it at once (null: the default). */
  callDevice(kind: DeviceKind, device: string | null): Promise<void>;
  leave(): Promise<void>;
  saved(): Promise<SavedOnline | null>;
  resume(onEvent: (event: OnlineEvent) => void): Promise<void>;
  /**
   * "Copy diagnostics": versions, OS, connection state, latency, reconnect,
   * resend and gap counts, the last connection events. Never moves, the code or keys.
   */
  diagnostics(): Promise<string>;
  /** Closing the window during an online game was held: `handler` asks. Returns how to stop listening. */
  onCloseRequested(handler: () => void): Promise<() => void>;
  /** The person agreed: the window closes and the session stays saved (the friend sees you away). */
  closeWindow(): Promise<void>;
}

const channel = (onEvent: (event: OnlineEvent) => void): Channel<OnlineEvent> => {
  const c = new Channel<OnlineEvent>();
  c.onmessage = onEvent;
  return c;
};

/** The Rust commands (docs/online-bindings.md). */
export const nativeOnline: OnlineBackend = {
  available: ONLINE_COMMANDS_READY,
  gate: () => commands.onlineGate(),
  create: async (setup, onEvent) => void (await commands.onlineCreate(setup, channel(onEvent))),
  join: async (code, onEvent) => void (await commands.onlineJoin(code, channel(onEvent))),
  accept: async () => void (await commands.onlineAccept()),
  send: (message) => commands.onlineSend(message),
  call: async (action) => void (await commands.onlineCall(action)),
  chat: async (action) => void (await commands.onlineChat(action)),
  callDevices: () => commands.callDevices(),
  callDevice: async (kind, device) => void (await commands.onlineCallDevice(kind, device)),
  leave: async () => void (await commands.onlineLeave()),
  saved: () => commands.onlineSaved(),
  resume: async (onEvent) => void (await commands.onlineResume(channel(onEvent))),
  diagnostics: () => commands.onlineDiagnostics(),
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
