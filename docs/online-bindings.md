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

## Sessions (0.9.0, in development)

The Sessions page keeps one teaching session in memory across navigation.
A full reload drops the connection and cancels any pending start. There is
no session history. Leaving clears round data and scores. Only explicitly
saved puzzles go into the teacher's personal puzzle library. Update
dialogs and installation wait while connecting or in a session.
The underlying exchange is described in [the relay contract](online-relay-protocol.md#55-teaching-sessions).

- `classroom_open({id, code, position}, onEvent)` runs the online version check.
  Both creating and joining require the latest version. The app can reuse a
  successful check for ten minutes, just as it does for Online games.
  When a fresh check is due, a failed check blocks both actions.
  A null code starts a room with the supplied board. A student supplies a code
  and waits for the teacher's board. The window chooses a new id for each open
  so late events and commands cannot affect a later session.
- `created {code}` opens the teacher's copy dialog. **Done** hides the code
  until the teacher clicks **Show code**. `view {me, people, position, annotations}`
  shows the authenticated roster, with id 0 for the teacher. Students apply the
  snapshot. Teachers keep their local board across roster changes.
- `classroom_update(id, {board: position})` publishes the teacher's board.
  Each snapshot carries `fen`, its 16-digit `fingerprint`, `last`, `line`, `flipped`,
  `proper`, `fivefold`, `bar`, `score`, `quality` and `control`. Free mode accepts
  arbitrary placements and up to two last-change squares. Proper mode uses
  a full FEN and the last UCI move, if any. The teacher plays both sides
  in turn using the Analysis move tree. The selected path from the start
  is `line`, a space-separated string of UCI moves, empty on Free and at
  the start of Proper. Students replay it, check the final FEN and last
  move, then show the path in standard notation without navigation controls.
  Students can see the result of a fivefold repetition from the flag alone.
  Each mode retains its own history, orientation and drawings on the teacher's
  device. Students keep the latest position for each tab in memory.
- In Proper mode, `control` contains the seat numbers for `white` and `black`
  and a `revision`. Zero means the teacher. With no student assigned or on
  Free mode, `control` is null. The teacher can always play the side to move.
  A student leaving releases their colour or colours. Reset releases both.
- A student's `classroom_update(id, {propose: {uci, fingerprint, revision}})`
  reaches the teacher as `proposed {id, proposal}`. Here the event id is
  the authenticated seat. The teacher's app checks membership, turn, permission,
  revision, position and legality before advancing the same game used for
  teacher moves. Students wait for the confirmed position. When Free is
  live, `classroom_update(id, {background: position})` sends the updated
  Proper board as `previous` without switching tabs or changing Free drawings.
- Proper mode reuses the analysis engine on the teacher's computer. Only
  completed scores and move badges are eligible for sharing. Each switch
  starts off. A new move travels immediately. While its score is pending,
  each visible bar keeps its last completed evaluation with the original
  side to move. Hiding the bar clears that display value.
  With the bar off, `bar` is false and `score` is null. With
  feedback off, `quality` is null. The teacher can see up to three suggested
  moves locally. They never appear in a snapshot. Playing a different legal
  move after stepping back replaces the old continuation in Sessions.
  Selecting a move or replaying it preserves Forward. Reset clears the Proper
  tree and its drawings. Leaving the session clears the sharing choices.
- A late join can receive `previous {position, annotations}` for the other tab
  before the first `view`. The window validates both positions and opens on
  the teacher's current tab. An unused tab starts in the initial position.
  The green dot follows the teacher. Selecting the other tab is local and
  keeps the teacher's updates in the background. Automatic following resumes
  when teacher and student are on the same tab again.
- `classroom_update(id, {annotations})` sends up to 12 teacher arrows and circles
  as packed numbers. Only completed changes are sent, in order with board changes.
  Students can only watch in Free mode. Only the teacher has the board tools.
- The session puzzle editor has its own draft. **Made by you** supplies a copy
  of the FEN and solution. Only **Save in your puzzle** writes a puzzle, via
  the existing create command. The draft and the round disappear on leave.
- A student sends `classroom_update(id, {attempt})` with a round number, step,
  sequence number and a move or hint request. Rust delivers the authenticated
  seat with the teacher's `attempt` event. The teacher app checks it against
  that seat's game, hint permission and the round deadline.
- Only the teacher sends `classroom_update(id, {puzzle: {to, notice}})`.
  The named seat receives a `puzzle` event. The app sends one copy per
  student for shared changes. Private answers and hints have one recipient.
  The teacher can publish results independently of stepping through the solution.
  The teacher's app keeps each finished position, solution, correct move count,
  mistakes, hints and solve time in memory. It can publish the results for any
  completed round. Student totals include only published scores. A late join
  receives a recap per round with private scores and unrevealed solutions
  omitted. Missed rounds show **Joined later** and 0 once published.
  The teacher retains earlier scores and names after a student disconnects.
  Leaving and rejoining creates a fresh seat even if the name matches.
  After revealing the solution, the teacher can use ← and → to step, or
  Home and End to jump. Students follow the selected position and see up to
  12 teacher drawings until the next step. They can independently replay
  revealed solutions in the puzzle scoreboard.
- `classroom_update(id, {chat: {to, text}})` sends a group message when
  `to` is null. A private message goes to the teacher (0) or from the
  teacher to one student. A `chat` event confirms delivery to the conversation.
  Only the teacher can send `{mute: true}` or `{mute: false}`. A `muted` event
  updates group posting rights. A `chatFailed` event reports a rejected message
  to its sender. Each conversation keeps up to 200 lines in memory.
- Students get a three-second alert and the Online chime when their playing
  colours or hint permissions change, a puzzle starts, they solve it, the round
  ends, or the teacher reveals the solution or publishes results. Alerts come
  from accepted changes on the student device. They use the existing sound
  settings and require no extra messages. Duplicate updates and stepping
  through an already revealed solution do not repeat the chime.
- Names stay fixed from connection until departure. `online_my_name` only updates games. `classroom_leave(id)` disconnects.
  An unexpected disconnect or refusal delivers `ended {message}`.

For a manual local check, `pnpm online:local --sessions` launches three isolated
profiles on one local Worker. Each person chooses their name and opens Sessions.
Start in one window and use the same code to join in the other two.
Draw on the Free board. Switch to Proper mode, play 1.e4 e5, step back and
play 1...c5. Both students should see just 1.e4 c5, with c5 highlighted.
At the bottom right, Show code should reopen the teacher's invitation. Students
have Leave session in place of End session. In one student window
click Free mode to see the original drawing. Play 2.Nf3 as the teacher. Only
the second student should see the move immediately. In the first student
window click Proper mode to catch up.

Turn on **Top 3 moves**. Only the teacher sees the suggestions, below the board.
Check that the teacher is first in each list, with no pawns. Each student
should see their own name marked (Me) on a yellow background in the second row.

Reset the board. Click the white pawn beside the first student and the black
pawn beside the second. Each student should get a three-second notice and
see their colour below the Proper board after the notice disappears.
Have them play 1.e4 c5 and check all three boards.
Switch the teacher to Free, select Proper on both student windows and play
2.Nf3 d6. The teacher should see that line on returning to Proper.

Open **Puzzles** in Sessions and choose **Create puzzle**. Load
`3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30` as the FEN. Play
30...Rd1+ 31.Re1 Rxe1# and choose **Use puzzle**. Both students should
still see their earlier boards. Set the goal to Find checkmate and start.
Enable hints for one student. Two presses should mark d8 and show the
arrow to d1 on that student's board alone. Play Rd1+ and check that White
replies Re1 automatically. The other student should still have the initial
position. Finish with Rxe1# and check that only the solver and teacher see
the result. Use **End round** below the board. Check that the solver has
8 points and the other student has 0 using **View results**. Close the table
and click **Publish scores**. Check the names, ranks and scores on both
students' screens. Check that only the teacher sees attempts, mistakes,
hints and solve times. Higher totals come first. Equal totals share the same
rank, so two students tied for first are followed by third place.
Press Escape, reveal and step through the solution. Use **New puzzle**
and check that hints and attempts reset while session totals carry forward.
Finish a second puzzle without publishing. Start a third, open **Puzzle
scoreboard** and publish the second. Students can see the new totals and
keep solving the third. Students can replay only the first solution. In
the scoreboard, pick the second puzzle as teacher, check its details and
click **Share solution**. Students can now replay it too. Verify that
the third puzzle stays playable after closing the scoreboard.

Open **Group chat** in all three windows. Send a group message and turn on
**Mute group chat** as teacher. Students should still receive announcements.
Use the chat icon beside the teacher to send a private question. Reply as the
teacher. Check that neither message appears for the other student. Unmute and
send another group message.

Run `pnpm e2e:online -t "Teacher and student sessions"` to check the desktop
workflows in `e2e-app/onlineSessions.test.ts`. The tests start the Worker locally
with temporary keys. Contributors need no Cloudflare account or deployed relay.

## Several games at once (0.8.0)

Rust runs up to **10 online games at once** (docs/online-multi-game-plan.md),
each in its own task with its own connection, room, keys, timers, chat, call
and file. So:

- **Every game has an id**: `GameId`, 32 lowercase hex digits (128 random
  bits), made by Rust. It is local to this computer: never sent to the relay or
  the friend, never in a report. It is not the room. A command with something
  that is not an id is refused by its shape.
- **Every command names its game** (`id`), except the gate, the device list
  and choice, and closing the window.
- **Every event says which game** it is about, and which **life** of that
  game's task: `GameEvent = { game: GameId; life: number; event: OnlineEvent }`.
  A game's task that fails (a panic: a bug in 8th Rank) is started again by
  Rust from the game's file, with life + 1, at most 3 times in 10 minutes; after
  that the game stops (`ended { kind: "stopped" }`), stays on disk and is
  reported. The window applies an event only to the game of its id, and drops
  one of an older life than the game's (and any event of a channel it gave up).
- **The 11th game** (create or join) is refused: "You have 10 online games.
  Finish or leave one first." Codes still waiting for their friend, finished
  games whose room is still open and games kept to return to all count.
- **At start every saved game reconnects by itself**; its events wait for a
  window to attach (`online_resume`).
- **Names** stay on this computer (in the game's file): the default is the
  code's first group (`7KQ2`), the same on both apps.
- The window shows every game as a board (docs/online-multi-game-plan.md §15):
  one main board, where moves are made, and the others small and read-only.
  Each board's events, presses and moves carry its own id, fixed when the board
  is drawn, so a move released just before another board is picked still goes
  to the board it was made on.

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

### `online_create(setup: OnlineSetup, name: string | null, onEvent: Channel<GameEvent>) → GameId`

Makes a code and waits for the friend; the new game's id. Events follow on
`onEvent`: first `waiting` (with the code to show), then `joining`, `started`,
… (the first may come before the command answers). `name`: only this computer
knows it (null: the code's first group). Fails with kind `"online"` at the
11th game, or when another copy of 8th Rank runs online play on this data
folder ("Online play is open in another 8th Rank window.").

```ts
type OnlineSetup = {
  timeControl: TimeControl;  // { minutes: 1–180, increment: 0–60 }, as clock.ts
  color: ColorChoice;        // the creator's colour in the first game
};
type ColorChoice = "white" | "black" | "random";
```

### `online_join(code: string, name: string | null, onEvent: Channel<GameEvent>) → GameId`

Joins with a typed code; the new game's id. The code is checked first (see
[Codes](#codes)): a typing mistake fails at once with kind `"invalidInput"`,
before anything is sent. A code of one of this computer's own games is refused
at once ("This is the code of your own game '7KQ2'. Send it to your friend."),
and so is a code already joined ("You already joined this game: '7KQ2'.").
Then: `invitation` (the setup, to show "5+3, you play Black" and the Join
button), or `ended` (wrong code, not in use, busy, …).

### `online_accept(id: GameId) → void`

The joiner pressed **Join** after `invitation`. Then `started` follows.

### `online_send(id: GameId, message: OnlineMessage) → SentMessage`

Sends one message of the game's current game (the room's latest, after rematches). Rust saves it to disk before it leaves,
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

Fails with kind `"online"` when that game is not running ("No online game is
running."), when its queue of commands is full ("That online game is busy. Try
again in a moment."; other games are not affected), when the message is not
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

### `online_chat(id: GameId, action: ChatAction) → void`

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

### `online_call(id: GameId, action: CallAction) → void`

A press on the call bar ([voice-channel-plan.md](voice-channel-plan.md)):
`"talk" | "accept" | "decline" | "hangUp" | "voiceOff" | "voiceOn" | "dismiss"`
(`dismiss` closes the last notice). Rust's call machine decides everything: a
press that does not fit the call's state is refused with its reason ("There is
no call to answer.", "A call is already on.", "Your friend's app is too old for
calls.", "Voice is not available right now.", "There is no call to turn on or
off."), and the window shows the next `call` event. Talk asks the relay first;
the friend is asked only when voice is available. Hang up while ringing declines.

**Voice off / Voice on** (0.8.0, replacing Mute): this side's switch. Off, the
call is silent both ways at once (the microphone sends silence, the friend is
played as silence) and stays connected; the friend is told and goes silent too
(`CallView.friendPaused`, "On hold"). Sound flows only while both sides are on;
only the side that turned its voice off turns it on again (no new Accept).

**One call at a time** (0.8.0): Talk, Accept and Voice on are refused while
another game's call holds the app's voice (our Talk asked or ringing: "Cancel
your call in '<name>' first."; a call with our voice on, paused by the friend or
not: "Turn off voice in '<name>' first."). Presses go one at a time, so two at
once never both pass; a game's task that ends (a panic too) gives the voice back
at once. `CallView` has `paused` (this side's switch is off) and `friendPaused`.

### `call_devices() → CallDevices`

The computer's microphones and speakers for Settings, Voice (the calls'
microphone and speaker, chosen there only since 0.8.0): `{ microphones, speakers, defaultMicrophone, defaultSpeaker }`,
each device `{ id, name }` (the system's default first in each list; on Linux
the names a desktop shows, through PulseAudio or PipeWire's pulse server; ALSA's
codes when no sound server runs). Works with no game running.

### `online_call_device(kind: "microphone" | "speaker", device: string | null) → void`

A device was chosen in Settings, Voice (the window has saved it already, as the
settings `call.microphone` / `call.speaker`; `null` is the system's default): a
call on (in any game) switches to it at once, without dropping. With no call it
does nothing; the next call opens the saved devices.

### `online_my_name(name: string | null) → void`

Your name changed in Settings (the window saved it already, as the setting
`player.name`; `null`: no name): each running game sends it to its friend if
the friend's app takes names (online-play.md §7, `name`; 0.8.4), and the
friend's window gets `friendName`. A busy game sends it as soon as it can (#47).
A game that starts later reads the setting itself when its task starts. Never
fails.

### `online_leave(id: GameId) → void`

Ends online play for that game's room, whatever its state: the creator cancels
the code, the joiner declines the invitation, a player leaves after (or during)
a game. Rust sends `leave` to the friend (best effort, up to 3 s), closes the
connection and deletes the game's file. The game itself is the window's to save
(in Games, as an unfinished game if it was not over). `ended { reason: { kind:
"left" } }` follows. Also works for a game kept on disk and not running (it is
started only to tell the friend). An id Rust does not hold: nothing to do.

### `online_close_window() → void`, and the event `online-close-requested`

Closing the window during online games (any game running) does not close
it: Rust emits the app event **`online-close-requested`** (its payload: how
many games run) to the window instead. The window asks "Leave the game? Your clock keeps running."
and, if the person agrees, calls `online_close_window`: the window closes and
every game stays saved (each reconnects by itself at the next start; the
friends see you away meanwhile). To stay, the window does nothing. With no game
running the window closes as usual. Listen with
`listen("online-close-requested", …)` from `@tauri-apps/api/event`.

### Games: `games_save_online` and `GameSummary.onlineGameId`

An online game is saved with `games_save_online(input, onlineGameId) → string`
(its row's id), never with `games_save`, which refuses it: `onlineGameId` is the
game's own id from its `started` event or its `SavedOnline` (32 lowercase hex
digits, the same on both apps), and `input.id` is null. The first save makes the
row, every later one updates it; an older save (fewer moves, or unfinished after
finished) leaves it as it is (docs/database.md, "Online games").

`games_list` rows have `online: boolean` (the game has an online game id) and
`onlineGameId: string | null` (`legacy-…` for an online game saved before 0.8.0).

### `online_diagnostics(id: GameId) → string`

"Copy diagnostics" of one game: a plain-text summary (app version, protocol, system,
connection state, role and game, latency median and 90th percentile, counts
of reconnects, resends and gaps) followed by the connection diary, newest
last. For a game not running it reports its file's diary, or that there is
none. The diary holds labels and numbers only: never a move, the
code, a key, a ticket, a MAC, an address or the game's name.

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

### `online_games() → OnlineGameInfo[]`

Every online game on this computer, in the order they were made: the running
ones (at start every saved game reconnects by itself) and the ones kept on disk
to return to (stopped after a problem in 8th Rank, or after the relay's), and
the ones that ended while no window had their events (`over`: the friend left,
the room expired), whose end waits for the window. At most ten, waiting codes
and these included. The window follows a game that is running or over at
start, hidden, and shows "Return to your online game" for it.

A game that was left has `saved: null` while Rust still tells the friend: up to 15 s
with the line away, going on at the next start when the app was closed meanwhile. So
the window does not follow it again, which would save it to Games, where it may have
been deleted since.

```ts
type OnlineGameInfo = {
  id: GameId;
  name: string;               // only this computer knows it; the code's first group unless renamed
  running: boolean;           // its task runs (connected or reconnecting by itself)
  over: boolean;              // it ended unseen: online_resume sends how, then it is forgotten
  saved: SavedOnline | null;  // what its file holds (null: a code still waiting, or a game that was left)
  life: number;               // its task's life
};
type SavedOnline = {
  role: "creator" | "joiner";
  game: number;          // the game number in the room (1, then rematches)
  setup: GameSetup;
  you: Color;            // your colour in that game
  startedAt: number;     // relay ms, when the room's first game started
  onlineGameId: string;  // that game's own id, as its `started` event gives it
};
```

### `online_resume(id: GameId, onEvent: Channel<GameEvent>) → void`

Shows a game again. A running game sends its state as it is now (the latest
`started`, each game's `log`, `connection`, `friend`, `friendName`, `clock`, `chat`, `call`)
and every event after it on `onEvent` (the channel it had before gets nothing
more). A game that ended unseen (`over`) sends its last `log` and its `ended`,
then is forgotten. A game kept on disk starts again from its file (life + 1):
`started`, `friendName` and its `log` at once, then `connection` as it reconnects. Fails with
kind `"online"` when there is no such game (or its file is damaged: it says
so), when it is busy with another call (a moment later works), or when another copy of 8th Rank runs
online play on this data folder (only one app at a time: a lock file).

### `online_rename(id: GameId, name: string | null) → void`

Renames a game: 1–40 characters after trimming, no control characters (nor the
ones that turn text around); empty or null goes back to the code's first group.
Written into the game's file at once. Names are never sent to the relay or the
friend and never appear in the diary, diagnostics or reports.

## Events (`GameEvent`, on the Channel)

Each event on a game's channel is `{ game: GameId; life: number; event: OnlineEvent }`.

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
  // apps. `onlineGameId`: this game's own id (HKDF label `game <n> id`, 32 hex
  // digits), the same on both apps; its Games row is saved under it.
  | { type: "started"; game: number; role: Role; you: Color; setup: GameSetup; startedAt: number;
      onlineGameId: string }
  // The whole ordered log of game `game`, sent again whenever it changes, and with the
  // receipt of each of our syncs while the friend is away or silent (the horizon moved).
  | { type: "log"; game: number; entries: OnlineLogEntry[]; settled: boolean; horizon: number | null;
      friendBoard: { plies: number; board: string } | null } // the friend's position in its latest sync of this game
  // Your own connection to the relay; `latencyMs` is the median round trip
  // (send to receipt) of the last 3 frames, for "Connected · 120 ms".
  | { type: "connection"; state: ConnectionState; retryAt: number | null; latencyMs: number | null }
  // The friend's app. `here`: the relay says it is connected. `lost`: here, but
  // nothing has come from it for 45 s (a sleeping laptop, a dead line).
  // `since` (computer ms): when that began; with `lost`, the friend's last message.
  | { type: "friend"; here: boolean; lost: boolean; since: number }
  // The friend's name as their player chose it, cleaned as both apps show it
  // (message.rs `clean_name`), each time it changes; null when their app sent
  // none or took it back. Only an app whose `hello` carries the `names` mark
  // sends one (0.8.4): with an older friend's app it never comes.
  | { type: "friendName"; name: string | null }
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
- **`settled`** is true when every stamp that can change the game is final (none
  is `null` or still waiting for the friend's app to confirm it), nothing waits
  after a gap, and nothing the friend's `sync` says it sent is missing. What this
  app sent after the last message that can change the game (a rematch offer, chat)
  does not count: a finished game's result stays final while such a message waits
  for its receipt, after a restart too. **No result is final on a
  log that is not settled** (online-play.md §9): a resignation, agreed draw or
  checkmate waits for it too, since an unconfirmed stamp can still move a frame
  to the other side of a deadline.
- **Two stamps for one frame** (a frame sent again without its receipt) are
  resolved by Rust: the stamp of the copy the friend's app received first wins,
  on both sides (online-testing.md).

### Flags and the horizon

`horizon` answers "could a friend's message I have not seen yet be stamped
before time D?". Rust guarantees: on a settled log, **every message of the friend
placed before `horizon` is already in `entries`** (one at that very moment may still
come). It is `null` when nothing can be promised yet.

- A flag (or any decision from the friend's silence) at deadline `D` may be
  decided only when `D < horizon`. Until then show "flag pending confirmation";
  the decision follows when the next `log` brings a later `horizon`.
- Send `flagClaim` when your estimate of relay time passes `D` (online-play.md
  §6). It is **not logged** (it returns `seq: 0`): it sends an asking sync, so
  the relay's receipt and the friend's answer move `horizon` past `D` within a
  round trip. The next `log` brings it: with the friend's answer, or with the
  receipt itself when the friend is away or has been silent for 45 s (the first
  receipt after that: a line that died just before `D` can take up to 70 s), so a
  friend who never comes back still loses on time. Both apps decide the flag the same way
  from the log and their horizon. If your own connection dropped and nothing has
  come from the friend since, the horizon waits below `D` until the friend is back:
  only then is it known that no move of theirs is still on its way.
- The horizon given is saved with the game each time it moves (`Session::snapshot`): a result on
  time that was shown stays after a restart, claimed or not, also while the friend is away.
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
  | { kind: "protocolError"; detail: string } // the friend's app or the relay broke the protocol
  | { kind: "stopped" };          // this game's task failed too often (3 restarts in 10 min): kept to return to
```

After `relayError` or `stopped` the game stays saved, so `online_games` still lists it.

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

**`online_test_corrupt_board`** (`{ id?: GameId }`; only in `online-test` builds; not in
`bindings.ts`; without an id: the only running game): the next move this app sends claims a wrong board (one bit of
its fingerprint flipped), as a broken or changed app's would, so the real-app
test of the board check can see the game stop on both apps
(e2e-app/online.test.ts). Its name is in `scripts/check-no-test-hooks.mjs`, and
the code behind it is compiled only with the feature (a unit test checks both).

**`online_test_log`** (`{ id?: GameId }`; only in `online-test` builds; not in `bindings.ts`):
`window.__TAURI_INTERNALS__.invoke("online_test_log")` returns the current game
of that game's room (without an id: of the only running game):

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
