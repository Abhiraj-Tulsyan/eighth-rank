# Online play: the window's commands and events

How the window (TypeScript) drives online play in Rust. The design is
[online-play.md](online-play.md); the relay's wire contract is
[online-relay-protocol.md](online-relay-protocol.md). The window never talks to
the network: it calls these commands and reads the events Rust sends on a
`Channel`, as the engine and the updater do.

The commands are ordinary tauri-specta commands (`src-tauri/src/commands.rs`),
so their TypeScript types are generated into `src/lib/bindings.ts`
(`commands.onlineCreate(…)` and so on; field names camelCase, `u64` as
`number`). The type names below are the generated ones. Errors are the usual `CommandError` `{ kind, message }`; online play
adds the kind `"online"`.

## Who decides what

- **Rust:** the code, the key exchange, encryption, delivery (each message
  exactly once, in order, resent until acknowledged), the relay's time stamps,
  and the order of the log. It checks only that a message is well formed (a
  move is UCI text, a time control is in range); it never looks at the rules
  of chess.
- **The window:** everything about the game, as a pure function of the log
  (`src/features/online/log.ts`): position (chessops checks every move), clocks
  (the formula in online-play.md §6, from the stamps), offers, result. Both apps
  get the same log, so both compute the same game.

## Commands

### `online_gate() → OnlineGate`

The version gate (online-play.md §11), using the app's update check (GitHub's
`latest.json`). Call it before showing Create and Join. Online play is only
allowed with `ok`.

```ts
type OnlineGate =
  | { kind: "ok"; version: string }
  // A newer version is published: "Online play needs the newest 8th Rank (0.6.0).
  // You have 0.5.2." with Update (or its release page when update.install.canInstall
  // is false, as for .deb and .rpm), exactly as Settings → Updates does.
  | { kind: "updateNeeded"; update: AvailableUpdate }
  // GitHub could not be reached (decision 3: refused): "Online play needs to check
  // for the newest version first. Check your connection and try again." + Retry.
  | { kind: "unreachable"; reason: string }
  // The check failed otherwise (e.g. a newer version exists, but not for this kind
  // of computer). Refused; show `reason`.
  | { kind: "checkFailed"; reason: string };
```

`online_create` and `online_join` run the gate again themselves (a result from the
last 10 minutes is reused) and fail with kind `"online"` if it is not `ok`.

### `online_create(setup: OnlineSetup, onEvent: Channel<OnlineEvent>) → void`

Makes a code and waits for the friend. Events follow on `onEvent`: first
`waiting` (with the code to show), then `joining`, `started`, … Fails with kind
`"online"` when a game is already running or saved ("one game at a time").

```ts
type OnlineSetup = {
  timeControl: TimeControl;  // { minutes: 1–180, increment: 0–60 }, as clock.ts
  color: ColorChoice;        // the creator's colour in the first game
};
type ColorChoice = "white" | "black" | "random";
```

### `online_join(code: string, onEvent: Channel<OnlineEvent>) → void`

Joins with a typed code. The code is checked first (see [Codes](#codes)): a
typing mistake fails at once with kind `"invalidInput"`, before anything is
sent. Then: `invitation` (the setup, to show "5+3, you play Black" and the Join
button), or `ended` (wrong code, not in use, busy, …).

### `online_accept() → void`

The joiner pressed **Join** after `invitation`. Then `started` follows.

### `online_send(message: OnlineMessage) → SentMessage`

Sends one message of the current game. Rust saves it to disk before it leaves,
resends it until the friend's app acknowledges it, and adds it to the log at
once (`log` follows, with this entry's `stamp: null` until the relay's stamp
is known).

```ts
type OnlineMessage =
  | { type: "move"; ply: number; uci: string; thinkMs: number; board: string } // ply from 0 (White's first move); board: 16 hex digits (board.ts)
  | { type: "drawOffer"; ply: number }        // plies played when offered
  | { type: "drawDecline"; offerSeq: number } // seq of the friend's drawOffer entry
  | { type: "drawAccept"; offerSeq: number }
  | { type: "resign" }
  | { type: "abort" }
  | { type: "flagClaim" }                     // not logged: see "Flags and the horizon"
  | { type: "rematchOffer" }
  | { type: "rematchAccept" }                 // only while the friend's rematchOffer stands
  | { type: "rematchDecline" }
  | { type: "leave" }                         // not sent this way: use online_leave
  | { type: "chat"; text: string }            // see "Chat" below
  | { type: "boardMismatch"; ply: number; on: "move" | "sync" }; // this window found the boards differ: the game stops

type SentMessage = { game: number; seq: number }; // seq 0 for flagClaim (not logged)
```

Fails with kind `"online"` when no game is running, when the message is not
well formed (`uci` must be `[a-h][1-8][a-h][1-8]` plus an optional `q r b n`;
`board` 16 lowercase hex digits: the fingerprint of the board after the move,
docs/online-play.md §7 "The board check"),
when `rematchAccept` answers no offer, or when 16 of your messages are still
waiting for the friend's app (it is away; try again when it is back).

**Chat** (`{ type: "chat"; text }`, docs/online-play.md §7): one line of plain
text, at most 100 characters (Unicode scalar values: `[...text].length`) and at
most 200 bytes of UTF-8, not blank, no control characters; otherwise it fails
with `malformed message: …`. It also fails with "Wait a second between chat
messages." within a second of your last chat message (measured when Rust took
it, so a window that waits a second from the answer is never refused), and
with "Your last messages have not reached your friend's app yet…" while 8 of
your frames wait (the other 8 stay free for the game). Chat can be sent while
the game runs and after it ends, until the room is left. A chat message comes
back in the log like any other entry; it is never part of the game (`log.ts`
leaves it out). An entry restored from the session file has `text: ""`: the
file keeps a chat's place, never its words; show nothing for it.

### `online_chat(action: ChatAction) → void`

A press on the chat's header (chat asks first; `src-tauri/src/online/chat.rs`):
`"invite" | "accept" | "decline" | "cancel" | "end" | "dismiss"` (`cancel`
takes back our invitation, `end` ends the open chat for both, `dismiss` closes
the last notice). Rust's chat machine decides everything: a press that does not
fit is refused with its reason ("There is no invitation to answer.", "Chat is
already open.", "Your friend's app is older, so chat is open without asking.",
"Chat is not available now."), and the window shows the next `chat` event.
`online_send` of a chat message is refused unless chat is open ("Chat is not
open. Invite your friend to chat first."). A friend's chat message that arrives
while chat is not open comes in the log with `text: ""`, like one restored from
the session file: show nothing for it.

### `online_call(action: CallAction) → void`

A press on the call bar ([voice-channel-plan.md](voice-channel-plan.md)):
`"talk" | "accept" | "decline" | "hangUp" | "mute" | "unmute" | "dismiss"`
(`dismiss` closes the last notice). Rust's call machine decides everything: a
press that does not fit the call's state is refused with its reason ("There is
no call to answer.", "A call is already on.", "Your friend's app is too old for
calls.", "Voice is not available right now."), and the window shows the next
`call` event. Talk asks the relay first; the friend is asked only when voice is
available. Hang up while ringing declines.

### `call_devices() → CallDevices`

The computer's microphones and speakers for the call bar's "Microphone and
speaker" popover: `{ microphones, speakers, defaultMicrophone, defaultSpeaker }`,
each device `{ id, name }` (the system's default first in each list; on Linux
the names a desktop shows, through PulseAudio or PipeWire's pulse server; ALSA's
codes when no sound server runs). Works with no game running.

### `online_call_device(kind: "microphone" | "speaker", device: string | null) → void`

A device was chosen in the popover (the window has saved it already, as the
settings `call.microphone` / `call.speaker`; `null` is the system's default): a
call on switches to it at once, without dropping. With no call it does nothing;
the next call opens the saved devices.

### `online_leave() → void`

Ends online play for this room, whatever its state: the creator cancels the code,
the joiner declines the invitation, a player leaves after (or during) a game.
Rust sends `leave` to the friend (best effort, up to 3 s), closes the connection
and deletes the saved session. The game itself is the window's to save (in
Games, as an unfinished game if it was not over). `ended { reason: { kind:
"left" } }` follows. Also works with no session running but one saved (the
start screen's "Leave" for a saved game).

### `online_close_window() → void`, and the event `online-close-requested`

Closing the window during an online game (a session running) does not close
it: Rust emits the app event **`online-close-requested`** (no payload) to the
window instead. The window asks "Leave the game? Your clock keeps running."
and, if the person agrees, calls `online_close_window`: the window closes and
the session stays saved (the next start offers "Return to your online game";
the friend sees you away). To stay, the window does nothing. With no game
running the window closes as usual. Listen with
`listen("online-close-requested", …)` from `@tauri-apps/api/event`.

### Games: `GameSummary.online`

`games_list` rows have `online: boolean`: true for a game saved with
`engine_setup` `{"opponent":"online", …}` (docs/online-play.md §12). No
migration: it is read from the setup JSON.

### `online_diagnostics() → string`

"Copy diagnostics": a plain-text summary (app version, protocol, system,
connection state, role and game, latency median and 90th percentile, counts
of reconnects, resends and gaps) followed by the connection diary, newest
last. With no session running it reports the saved session's diary, or that
there is none. The diary holds labels and numbers only: never a move, the
code, a key, a ticket, a MAC or an address.

```text
8th Rank online diagnostics
app 0.6.0 · protocol 1 · linux x86_64
state: connected · role creator · game 2
latency: median 120 ms, 90th percentile 180 ms
reconnects 2 · resends 5 · gaps 1
diary (newest last):
+12.345s sent game=1 kind=move seq=14
+12.400s receipt game=1 here=true latencyMs=55 seq=14
```

### `online_saved() → SavedOnline | null`

Whether a game can be returned to after a restart (online-play.md §10: "Return to
your online game").

```ts
type SavedOnline = {
  role: "creator" | "joiner";
  game: number;          // the game number in the room (1, then rematches)
  setup: GameSetup;
  you: Color;            // your colour in that game
  startedAt: number;     // relay ms, when the room's first game started
};
```

### `online_resume(onEvent: Channel<OnlineEvent>) → void`

Reopens the saved session: `started` (the current game) and its `log` come at
once from the saved state, then `connection` as it reconnects. Fails with kind
`"online"` when nothing is saved, or when another copy of 8th Rank holds the
session (only one app at a time may run it: a lock file).

## Events (`OnlineEvent`, on the Channel)

All times are **relay time** (ms since the Unix epoch, the relay's clock) unless
named otherwise. `clock` gives the offset to the computer's clock.

```ts
type OnlineEvent =
  // Creator: show this code. `reason` says why it is (still) shown:
  // "new" (first code), "wrongCode" (someone entered a wrong code; this is a new
  // one: "Someone entered a wrong code. Here is a new one"), "friendLeft" (the
  // joiner left before the game started; the same code works again).
  | { type: "waiting"; code: string; expiresAt: number; reason: WaitingReason }
  // Creator: someone is entering the code right now (the key exchange runs).
  | { type: "joining" }
  // Joiner: the key exchange worked; show the setup and the Join button.
  | { type: "invitation"; setup: GameSetup; you: Color }
  // A game began: the first (after Join) or a rematch (colours swapped).
  // `startedAt`: relay ms when the room's first game started, the same on both
  // apps (to key the Games row).
  | { type: "started"; game: number; role: Role; you: Color; setup: GameSetup; startedAt: number }
  // The whole ordered log of game `game`, sent again whenever it changes.
  | { type: "log"; game: number; entries: OnlineLogEntry[]; settled: boolean; horizon: number | null;
      friendBoard: { plies: number; board: string } | null } // the friend's position in its latest sync of this game
  // Your own connection to the relay; `latencyMs` is the median round trip
  // (send to receipt) of the last 3 frames, for "Connected · 120 ms".
  | { type: "connection"; state: ConnectionState; retryAt: number | null; latencyMs: number | null }
  // The friend's app. `here`: the relay says it is connected. `lost`: here, but
  // nothing has come from it for 45 s (a sleeping laptop, a dead line).
  // `since` (computer ms): when that began; with `lost`, the friend's last message.
  | { type: "friend"; here: boolean; lost: boolean; since: number }
  // Relay time ≈ Date.now() + offsetMs (estimated from round trips, docs/online-play.md §6);
  // rttMs: the round trip now; upMs: how long a message takes to reach the relay now.
  | { type: "clock"; offsetMs: number; rttMs: number; upMs: number }
  // The voice call, whenever any of it changes: whether Talk can be offered
  // ("yes", "friendTooOld", "no"), where the call is ("idle", "checking",
  // "calling", "ringing", "connecting", "inCall", "reconnecting": the voice
  // connection was lost and a new one is being made), both mute states,
  // whether the friend's audio arrives, `notArriving` (in a call, nothing of
  // the friend's voice for 10 s: "Your friend's voice is not arriving."), and
  // the last notice (shown until the next call or dismissed): "notThisMonth",
  // "notNow", "network", "declined", "noAnswer", "missed", "ended", "dropped",
  // "tooLong", "lost", "friendFailed", "noMicrophone", "noSpeaker".
  | { type: "call"; call: CallView }
  // About 10 a second for each side during a call: a level 0–100 and whether speaking.
  | { type: "callLevel"; me: boolean; level: number; speaking: boolean }
  // During a call the system's default device took the chosen one's place:
  // kind "microphone" | "speaker", why "missing" (not connected when the call
  // started) | "lost" (it stopped working during the call). The call goes on.
  | { type: "callDevice"; notice: { kind: "microphone" | "speaker"; why: "missing" | "lost" } }
  // Online play in this room is over; nothing more comes on this channel.
  | { type: "ended"; reason: OnlineEnd };

type WaitingReason = "new" | "wrongCode" | "friendLeft";
type ConnectionState = "connecting" | "connected" | "reconnecting"; // retryAt: computer ms
type GameSetup = { timeControl: TimeControl; creatorColor: Color };
type Color = "white" | "black";
type Role = "creator" | "joiner";

type OnlineLogEntry = {
  mine: boolean;        // sent by this app
  seq: number;          // per side and game, from 1
  stamp: number | null; // the relay's time stamp; null only for your own entry not stamped yet
  delivered: boolean;   // the friend's app has it (always true for the friend's entries)
  message: OnlineMessage;
};
```

### The log

- `entries` holds every message of the game except Rust's own (`hello`,
  `ready`, `sync`), chat included, ordered by `(stamp, creator before joiner,
  seq)`. Your own entries without a stamp yet come last.
- A game's log can come again after the next game began (`game` lower than
  the current one): its late chat messages belong to the conversation.
- **Stamps are made consistent before they are shown:** an entry's stamp is
  raised, if needed, to one more than the stamp of the previous entry from the
  same side and of the friend's entry it was sent after. Both apps apply the
  same rule to the same facts, so both get the same stamps and the same order,
  and a side's entries are always in its own order.
- **`settled`** is true when every stamp is final (none is `null` or still
  waiting for the friend's app to confirm it), nothing waits after a gap, and
  nothing the friend's `sync` says it sent is missing. **No result is final on a
  log that is not settled** (online-play.md §9): a resignation, agreed draw or
  checkmate waits for it too, since an unconfirmed stamp can still move a frame
  to the other side of a deadline.
- **Two stamps for one frame** (a frame sent again without its receipt) are
  resolved by Rust: the stamp of the copy the friend's app received first wins,
  on both sides (online-testing.md).

### Flags and the horizon

`horizon` answers "could a friend's message I have not seen yet be stamped
before time D?". Rust guarantees: **every message of the friend stamped at or
before `horizon` is already in `entries`**. It is `null` when nothing can be
promised yet.

- A flag (or any decision from the friend's silence) at deadline `D` may be
  decided only when `D < horizon`. Until then show "flag pending confirmation";
  the decision follows when the next `log` brings a later `horizon`.
- Send `flagClaim` when your estimate of relay time passes `D` (online-play.md
  §6). It is **not logged** (it returns `seq: 0`): it sends an asking sync, so
  the relay's receipt and the friend's answer move `horizon` past `D` within a
  round trip. Both apps decide the flag the same way from the log and their
  horizon; nothing needs repeating while the friend is away (the horizon moves
  when they come back).
- Rust computes it from the friend's frames held in full up to a stamped frame,
  the friend's `sync` (it says how many frames were sent), and relay messages on
  the connection that delivered the receipt of your last move (online-testing.md,
  "decisions from absence"), the last only once every frame of the friend's
  stamped before that connection was seated is held and none is known to be
  missing (online-play.md §6).

### Why online play ended (`OnlineEnd`)

```ts
type OnlineEnd =
  | { kind: "left" }              // you left (online_leave)
  | { kind: "friendLeft" }        // the friend's app sent leave
  | { kind: "codeExpired" }       // creator: 30 minutes passed, or 3 join attempts used
  | { kind: "wrongCode" }         // joiner: "That code did not work."
  | { kind: "notFound" }          // joiner: "This code is not in use. Ask your friend for a new one."
  | { kind: "busy" }              // joiner: "Someone is joining this game right now."
  | { kind: "alreadyStarted" }    // joiner: "This game has already started."
  | { kind: "creatorAway" }       // joiner: "Your friend's connection dropped. Try again."
  | { kind: "connectionLost" }    // joiner, before the game started: try again
  | { kind: "unreachable" }       // Create or Join: the relay could not be reached (three tries):
                                  // "Cannot reach the online play server" with Retry
  | { kind: "full"; opensAt: number; now: number } // "Online play is full for today. It opens again at 00:00 UTC (in 3 h 12 min)."
  | { kind: "updateNeeded" }      // the relay or the friend's app runs another protocol version
  | { kind: "rateLimited" }       // "Too many attempts from your network. Try again in a minute."
  | { kind: "relayError" }        // "The online play server had a problem." (a saved game can resume later)
  | { kind: "replaced" }          // another copy of 8th Rank took this seat; this one stops
  | { kind: "cannotResume" }      // the seat's ticket is no longer valid; save the game unfinished
  | { kind: "roomExpired" }       // the room's 12 hours are over
  | { kind: "protocolError"; detail: string }; // the friend's app or the relay broke the protocol
```

After `relayError` the session stays saved, so `online_saved` still offers it.

## Codes

`7KQ2-M9XA-3FD8`: 12 symbols of Crockford's base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`,
value = position), shown as three groups of four. Typing is forgiving: case is
ignored, `I` and `L` read as `1`, `O` as `0`, hyphens and spaces are skipped; `U`
and anything else is not a symbol.

The Join box can catch typing mistakes itself, with exactly the algorithm Rust
uses (`src-tauri/src/online/code.rs`), **Luhn mod 32** over the symbols' values:

```ts
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function value(c: string): number | undefined {
  const u = c.toUpperCase();
  const v = ALPHABET.indexOf(u === "I" || u === "L" ? "1" : u === "O" ? "0" : u);
  return v < 0 ? undefined : v;
}
/** True when `values` (12 numbers 0–31) end with a correct check symbol. */
function luhn32Valid(values: number[]): boolean {
  let factor = 1, sum = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    const p = factor * values[i];
    sum += Math.floor(p / 32) + (p % 32);
    factor = factor === 2 ? 1 : 2;
  }
  return sum % 32 === 0;
}
```

Every single wrong symbol is caught. Rust's tests check all 12 × 31 single typos;
the window's tests can use these Rust-made codes as fixtures:

| Code | Valid |
|---|---|
| `0000-0000-0000` | yes (room 0, secret 0) |
| `ZZZZ-ZZZZ-ZZZB` | yes (the largest room and secret) |
| `0000-1000-001W` | yes (room 1, secret 1) |
| `03RJ-0XDW-T5HA` | yes (room 123456, secret 987654321) |
| `0000-1000-001V` | no (last symbol mistyped) |
| `03RJ-0XDW-T5HB` | no |
| `03RJ-0XEW-T5HA` | no (one symbol in the secret mistyped) |
| `o3rj 0xdw t5ha` | yes (the same as `03RJ-0XDW-T5HA`) |

## Error reports

Real failures in online play are offered as error reports (docs/error-reports.md),
kind `online`, module `online`, one per kind of failure per session: a frame
the relay forwarded that does not open (`decrypt-failed`), a message this
version does not know or that is out of place (`unknown-message`,
`unexpected-message`), the two logs disagreeing (`log-mismatch`), a close code
that means a bug (`unexpected-close`, also a second 4400), the relay's own
failure (`relay-error`), and a session file that cannot be read
(`session-file-damaged`). A panic in online code is reported as any panic.
The message is `online <failure>`; the stack is five fixed lines (so the same
failure is one issue) and the diary's newest 35 lines (a chat frame appears
there as `kind=chat`, never its words). Drops, reconnects and
the friend being away are never reported.

## Test builds (`online-test`)

A cargo feature for the local end-to-end setup and two windows side by side,
**never in a release** (the release workflow checks that its programs contain
none of these names):

```sh
cargo build --manifest-path src-tauri/Cargo.toml --features online-test
EIGHTH_RANK_ONLINE_RELAY=ws://127.0.0.1:8799 EIGHTH_RANK_ONLINE_SKIP_GATE=1 \
EIGHTH_RANK_WINDOW_LABEL=A EIGHTH_RANK_DATA_DIR=/tmp/a src-tauri/target/debug/eighth-rank
```

| Variable | In `online-test` builds |
|---|---|
| `EIGHTH_RANK_ONLINE_RELAY` | the relay's base address, e.g. `ws://127.0.0.1:8799` (plain `ws://` only to this computer). Without the feature the address is always `wss://relay.8thrank.app`. |
| `EIGHTH_RANK_ONLINE_SKIP_GATE` | `1`: the version gate passes without asking GitHub. |
| `EIGHTH_RANK_WINDOW_LABEL` | added to the window title: "8th Rank — A". |
| `EIGHTH_RANK_WINDOW_GEOMETRY` | `x,y,width,height` in physical pixels: the window's size, then its place, set after any start-up sizing. A value that does not parse is ignored. |

**`online_test_corrupt_board`** (only in `online-test` builds; not in
`bindings.ts`): the next move this app sends claims a wrong board (one bit of
its fingerprint flipped), as a broken or changed app's would, so the real-app
test of the board check can see the game stop on both apps
(e2e-app/online.test.ts). Its name is in `scripts/check-no-test-hooks.mjs`, and
the code behind it is compiled only with the feature (a unit test checks both).

**`online_test_log`** (only in `online-test` builds; not in `bindings.ts`):
`window.__TAURI_INTERNALS__.invoke("online_test_log")` returns the current game:

```ts
{
  game: number; role: "creator" | "joiner";
  entries: { by: "creator" | "joiner"; seq: number; stamp: number | null; message: OnlineMessage }[];
  mine: { sent: number; acknowledged: number };      // our last seq; the friend acknowledged up to
  friend: { received: number; acknowledged: number }; // its seqs we hold in order; we acknowledged up to
  settled: boolean; horizon: number | null;
  hash: string; // SHA-256 of `entries` as JSON: equal on both apps when they agree
  clock: {
    // Rust's relay-time estimate (against its monotonic clock), the round trip, the way up,
    // and what the connection line shows; null until a round trip is known.
    offsetMs: number | null; rttMs: number | null; upMs: number | null; latencyMs: number | null;
    // The latest 64 receipts for our frames (seq) and syncs (seq 0): sent, stamped and
    // received, whether they measured the relay's time (`clean`), and the estimate after.
    trace: { seq: number; sent: number; stamp: number; received: number; clean: boolean;
             offset: number | null; up: number | null }[];
  };
}
```

A chat entry is listed with `text: ""` here (its place, not its words, as the
frames' log hash counts it), so an app restarted from its file still agrees.

Timers stay real in these builds; a harness slows the network instead.
Browser tests mock the commands at the bindings (`mockCommands`); Channel
events can be pushed by the mock.
