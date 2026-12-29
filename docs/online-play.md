# Online play with a friend: design

Status: **proposal, for approval. Nothing here is built yet.** Written 2026-12-11.

Facts about Cloudflare, the RFCs and the crates are marked **(V*n*)**, which means
verified, with its source in [Sources](#sources). **(A*n*)** marks an assumption
that still has to be checked; [Verified and assumed](#verified-and-assumed) lists
both kinds.

---

## Summary for the owner

**What the player sees**

1. Play → **Play a friend online**, marked *Beta* (the owner renamed "Experimental" to "Beta", 2026-12-12). First the app checks that it
   is the newest version. If it is not, it says "Online play needs the newest 8th Rank"
   and offers **Update** (or the download page for `.deb` and `.rpm` installs).
2. **Create a game:** choose the time (the presets from "Play a friend here", or your
   own: 1–180 minutes + 0–60 seconds) and your colour (White, Black or random). The app
   shows a code such as `7KQ2-M9XA-3FDR` with a Copy button: "Send this to your friend.
   It works once, for 30 minutes."
3. **Join a game:** your friend types the code. A typing mistake is caught before
   anything is sent. They see "5+3, you play Black" and press **Join**.
4. Both boards open. The clocks start after White's first move. A line under the board
   shows the connection: connected, reconnecting, or "Your friend is away (0:23)".
5. You can resign, offer a draw, or abort while one of you has not moved yet. If your
   friend is away, the game waits for them: their clock keeps running, and if it runs
   out, they lose on time as in any game.
6. After the game you can choose **Rematch** (colours swap) or **Leave**. The game is
   saved in Games like any other, marked Online.

**What is private and what is not**

- Moves are encrypted on your computer and opened only on your friend's. The relay (a
  small program on Cloudflare) passes sealed messages along; it cannot read or change
  them.
- The code's secret part never leaves the two computers. Even someone who sees all of
  the relay's traffic has about one chance in a billion per guess, and at most three
  guesses per code.
- Your friend never sees your IP address. Cloudflare does, as for any website.
- The relay keeps nothing about you or your games: no accounts, no moves, no addresses,
  no ratings, no logs.
- **Not private:** Cloudflare sees that two addresses are talking, when, and how many
  messages. Requests the firewall blocks can stay in Cloudflare's security log, with
  their address, for up to 31 days. The app's own requests are not blocked.
- **Trust:** the relay keeps the time. A modified app can take up to 0.5 s per move off
  its own clock, or use an engine. It cannot change your clock, make an illegal move
  count, or fake a win.

**Limits:**

- One game at a time, two players, always with a clock.
- On the free plan, about 700 fifteen-minute games a day if each message counts as a
  request there, or about 10,000 if Cloudflare's 20:1 message counting applies.
  Cloudflare's pricing page does not say which.
- A daily cap (5,000 games, the owner's choice) and a measured request budget stop new
  games before the allowance runs out; running games always finish.
- Both players need the newest version, and the app must be able to reach GitHub to check.
- Chat between friends (owner, 2026-12-12): plain text, never saved. It asks first (0.7.0):
  Invite to chat, the friend's Accept or Decline, End chat for both.
- Not in phase 1: lobby, take-backs, premoves, spectators.

**Estimate:** phase 1 (play a friend by code), tests included: about 14–18 working
days. A lobby would take 6–9 more days, and chat 2–4.

**Decisions** (owner, 2026-12-11)

1. Network allowance per move, not charged to the clock: **0.5 s**.
2. Friend silent on their move: **no claim; the game waits.** Their clock keeps running,
   and a flag falls as in any game. Resign and draw offers stay possible.
3. GitHub unreachable for the version check: **online play is refused** until the check
   succeeds ("Online play needs to check for the newest version first", with Retry).
4. **Daily cap: 5,000 games**, counted on Cloudflare per UTC day (with the relay's other daily totals). Because the 1:1
   estimate is about 700 games, the relay also measures its own request use and stops
   new games when the day's measured use nears Cloudflare's limit (§14), so running
   games are never cut off.
5. Relay address: **`relay.8thrank.app` with workers.dev off**, so the firewall applies.
6. Key exchange: **SPAKE2 (`spake2`, RustCrypto) behind our own interface**; CPace
   (`pake-cpace`) as the fallback.
7. **Ask Cloudflare before launch** whether the 20:1 counting applies on the free plan.

---

## 1. Goals and limits of phase 1

- Two people, one game code, a timed game, end-to-end encrypted, through one relay.
- No accounts, no ratings, nothing about the players stored on a server.
- Nothing in the window talks to the network: the webview's CSP stays
  `connect-src 'self' ipc: http://ipc.localhost`. All networking and cryptography is in
  Rust. The window only gets game events, the same "one way in" rule the updater
  follows.
- The rules of chess stay in the frontend, through chessops, as they do everywhere
  else. Rust delivers a reliable, ordered, timestamped log of events. Both apps
  interpret that log with the same pure TypeScript code, check every move with
  chessops, and reach the same game.
- The protocol has room for a later lobby (see [§7](#7-message-format)). Chat between friends
  is built (§7, "Chat").

## 2. How it fits together

```
 App A (creator)                     Cloudflare                         App B (joiner)
 ┌──────────────┐  WSS  ┌──────────────────────────────────┐  WSS  ┌──────────────┐
 │ window (TS)  │       │ Worker "online-relay"            │       │ window (TS)  │
 │  chessops,   │       │  /v1/create|join|resume/<room>   │       │  chessops,   │
 │  clocks      │       │   → Room object (one per game,   │       │  clocks      │
 │      ▲ IPC   │       │     hibernating WebSockets)      │       │      ▲ IPC   │
 │ Rust: code,  │◄─────►│   stamps the time on each frame, │◄─────►│ Rust: code,  │
 │ SPAKE2, keys,│       │   forwards it, signs receipts    │       │ SPAKE2, keys,│
 │ frames, sync │       │ Budget object: games today (one  │       │ frames, sync │
 └──────────────┘       │   number per UTC day)            │       └──────────────┘
                        └──────────────────────────────────┘
       sealed frames: the relay sees their size (always the same), time and count only
```

## 3. The game code

`7KQ2-M9XA-3FDR`: 12 characters from Crockford's base32 alphabet, shown in three groups
of four.

| Part | Characters | Bits | Who sees it |
|---|---|---|---|
| Room | 1–5 | 25 | the relay (it picks the Room object) |
| Secret | 6–11 | 30 | only the two apps (the SPAKE2 password) |
| Check | 12 | – | only the apps; catches typing mistakes |

- **Crockford's base32** (V16): `0-9` and the letters without `I L O U`. Input is
  case-insensitive, `I` and `L` read as `1` and `O` as `0`, and hyphens and spaces are
  ignored.
- **The check character.** Crockford's own check symbol uses the extra characters
  `* ~ $ = U` (V16), which are awkward to type. We use one more character from the same
  alphabet instead, chosen (Luhn mod 32) so that every single wrong character is
  caught. A test tries all 12 × 31 single-character mistakes on many codes. A typo in
  the secret is caught before anything is sent, so it never uses up the code.
- **Why the secret never goes to the relay.** If the room were derived from the whole
  code, anyone with the relay's data could try all 2³⁰ secrets offline in seconds.
  With a PAKE, an attacker who tries a code learns only whether that one guess was
  right (V22; [§4](#4-handshake-and-encryption)).
- **Room collisions:** if the room is already in use, the relay refuses the create and
  the app draws another code. With 2²⁵ rooms and a few hundred games a day, this is
  rare.
- **Life of a code:** it works until a game starts with it, the creator cancels, or 30
  minutes pass. If the creator's connection drops while waiting, the app opens the same
  room again when it reconnects, so the code keeps working for the rest of its 30
  minutes.

## 4. Handshake and encryption

**Key exchange: SPAKE2** (RFC 9382, V17), from the RustCrypto `spake2` crate (V19). The
creator plays side A and the joiner side B. The identities are
`"8th Rank online 1 creator"` and `"… joiner"`, and the 30-bit secret is the password.

1. When the joiner arrives, the relay tells the creator. Each app sends its SPAKE2
   message (33 bytes).
2. Both derive keys with **HKDF-SHA256** (`hkdf`, V21). The salt is
   `"8th Rank online 1" ‖ room`; the input is the SPAKE2 key. Four labels give four
   keys: `confirm creator`, `confirm joiner`, `game <n> creator to joiner` and
   `game <n> joiner to creator`, where `n` is the game number in the room
   (rematches). A fifth label, `game <n> id`, gives the game's own id (16
   bytes, in hex): the same on both apps and never sent; each app saves its
   Games row of the game under it (§12).
3. **Key confirmation, as RFC 9382 does it (V17):** the joiner sends an HMAC of the
   transcript (both SPAKE2 messages, the room and the protocol version) under its
   confirmation key. The creator checks it.
   - **Wrong:** the creator's app throws the code away, tells the relay, and shows a
     new code ("Someone entered a wrong code. Here is a new one"). That attempt cost an
     attacker their only guess.
   - **Right:** the creator sends its own confirmation and its `hello` (the time
     control and the colours). The joiner checks the confirmation, sees the setup and
     presses Join.
4. **Each frame is sealed with XChaCha20-Poly1305** (the `chacha20poly1305` crate, V21),
   with one key per direction and per game.
   - Each frame has a random 24-byte nonce, so even an app that crashes and restarts can
     never reuse one.
   - The frame's header (version, kind, sender, game number, sequence number, nonce)
     and the room are authenticated as associated data.
   - A frame from another room, another game, or the other direction does not open.

**How many guesses an attacker gets.** SPAKE2 gives an active attacker one password
guess per run, even when the attacker is the relay (V19, V22).

- The creator's app burns the code after one failed confirmation.
- The relay allows at most 3 join attempts per code. An attempt that drops before
  confirmation still counts.
- So a code allows at most 3 guesses, each with a chance of one in 2³⁰ (about a
  billion).

**Why SPAKE2 from `spake2`, and what to know about it** (open decision 6):

- It is maintained by the RustCrypto group (0.4.0, plus a 0.5.0 pre-release in January
  2026) under MIT or Apache-2.0, so its licence is compatible with the GPL.
  magic-wormhole uses the same construction for short codes (V22).
- Its README says it was **never independently audited** and is **probably not
  constant-time**. Timing is a smaller worry here, because our passwords are random and
  used once, as its docs note.
- It follows an older SPAKE2 draft (draft-10, compatible with python-spake2), **not
  RFC 9382 byte for byte**. Key confirmation is left to the application (V19), so
  step 3 above adds it.
- CPace is the construction the CFRG picked. RFC 9382 itself says SPAKE2 was not
  selected (V17). CPace is still a draft (draft-21, with the RFC Editor) (V18). Its
  Rust crate, `pake-cpace` (ISC), has one maintainer and follows an older CPace draft
  (V20).
- Either library sits behind our own `Pake` interface (one file), as the dependency
  policy asks, so switching later is a one-file change.

**Why a PAKE at all.** A key made only from a 30-bit secret would let anyone who
records the handshake try every code offline. A PAKE leaves only online guessing, and
the rules above limit that.

## 5. The relay

A Cloudflare Worker `online-relay`, kept in `workers/online-relay/` like the error-report
relay. It has two Durable Object classes, `Room` and `Budget`, both SQLite-backed, the
only kind the free plan allows (V1).

### 5.1 Endpoints

`wss://relay.8thrank.app/v1/{create,join,resume}/<room>` with the WebSocket
subprotocol `eighth-rank.1`.

- `v1` is the protocol version; an unknown one is refused with close code `4426`, and
  the app answers with "Update to play online".
- The Worker checks the path, the method and the subprotocol, applies the per-address
  limit, and hands the upgrade to the room's object (`idFromName(room)`).
- A Durable Object is created near the first request for it and does not move
  afterwards (V6), so a room lives near the person who created it.

### 5.2 Room rules

| Rule | Value |
|---|---|
| Seats | 2: creator and joiner. Anyone else is refused. |
| Life of an unused code | 30 min after create, or until the creator cancels (a short drop on the creator's side does not end it, §3) |
| Join attempts per code | 3 |
| Longest room life | 12 h after the game starts (seat tickets expire then) |
| Frames | handshake ≤ 64 bytes (during the handshake only); sealed exactly 588 bytes, or 612 when it carries a receipt; control (JSON) ≤ 256 bytes; anything else closes the socket |
| Rate per connection | 5 frames per second, bursts of up to 20 |
| New connections per address | 30 a minute (Rate Limiting binding, keyed by a salted hash of the address, as the error relay does) |
| Storage | **none** in Room. Per-connection facts (role, state, created time, attempts) live in the WebSocket's attachment (≤ 16 KB, gone when the socket closes, V3). |
| Timers and alarms | none. Every rule is checked when an event arrives, so the object can hibernate. |
| Cleanup | nothing to clean. When both sockets are closed, Cloudflare drops the object. |
| Logs | Workers observability off, no `console` calls, no request logs. A test fails if a Room touches storage or writes to the console. |

**Hibernation (V3, V4, V5).**

- The room accepts sockets with `ctx.acceptWebSocket`.
- The app keeps the connection alive with WebSocket protocol pings every 25 s. The
  runtime answers pings itself without calling the object (V3), and pings are not
  billed (V1). Cloudflare closes sockets that stay idle too long, and its docs do not
  give the number (A6).
- After 10 s without events the object hibernates (V5). Its memory is dropped, the
  sockets stay open, and the constructor runs again on the next message. This is why
  the room keeps nothing in memory that it cannot rebuild from the attachments and from
  what the apps carry.

### 5.3 Time stamps, receipts and seat tickets

The relay has one secret, `RELAY_SECRET`, set with `wrangler secret put`. A second,
`RELAY_SECRET_OLD`, is also accepted while the secret is being changed. The relay uses
it to sign two things, so it can check them later without having stored them:

- **Time stamps.**
  - When a sealed frame arrives, the relay notes its own time T in milliseconds. Within
    one object's life, each stamp is at least one more than the last.
  - It forwards T with the frame to the other seat (304 bytes).
  - It sends the sender a **receipt**: `{seq, game, T, peer: here|away}` plus
    `HMAC(secret, "receipt" ‖ room ‖ T ‖ SHA-256(frame))`.
  - If the frame is sent again later (the friend was away, or after a reconnect) with
    its receipt attached, the relay checks the receipt and forwards the frame with the
    original T. So a move keeps the time it was made, even if the relay was restarted
    in between.
- **Seat tickets.**
  - When the creator reports a confirmed handshake (`start`), the relay gives each seat
    a ticket: `room ‖ role ‖ issued ‖ HMAC(…)`.
  - To come back, an app connects to `/v1/resume/<room>` and sends its ticket as the
    first message.
  - A valid ticket takes the seat and closes any old connection on it (code `4001`,
    replaced). It works after a network change or after Cloudflare restarted the
    object.

In Workers, `Date.now()` stands still while code runs and moves on after I/O (V15). The
stamp is therefore the time the message's event started, which we assume is within a
few milliseconds of its arrival (A4; the live test measures it).

### 5.4 What the relay stores, sees and logs

- **Stores:** nothing in Room. Budget keeps one row per UTC day for 90 days: games
  started, measured requests ([§14](#14-the-free-plan-budget)) and the daily health
  numbers, totals only ([online-relay-stats.md](online-relay-stats.md)).
- **Sees:** the two IP addresses (in memory, for the connection and the per-address
  limit, which only gets a salted hash), the 5-character room, and when frames pass and
  how many. All sealed frames are the same size, so moves, syncs and offers look
  alike. It never sees the secret, the keys, the moves or the names.
- **Logs:** nothing of ours. Cloudflare, as the network operator, keeps its own records
  under its privacy policy. If the firewall blocks a request, the sampled security log
  can show its address for up to 31 days (V14). Normal requests from the app are not
  blocked.

### 5.5 Abuse limits

- **In the Worker:** the per-address limit (V9). This binding is already used by the
  error-report relay on this account; Cloudflare's page does not say which plans
  include it (A2).
- **On the 8thrank.app zone** (open decision 5): the Worker is served on a custom
  domain and `workers_dev = false`, because zone firewall rules do not cover
  workers.dev.
  - Up to 5 custom rules, without regular expressions (V10). For example: block what
    is not a `GET` to `/v1/` with the subprotocol header, and block requests with no
    user agent.
  - One rate rule: per IP, 10 s periods (V11), set generously, because many people can
    share one address behind CGNAT.
- These rules stop scanners and floods before they reach the Worker. Custom rules and
  rate rules run in earlier phases than Snippets (V12), Snippets run before Workers
  (V13), and "only requests that hit a Worker" are billed (V8). So blocked requests
  should not count, but this is **inferred** (A3); the live test checks it.
- Anyone can read the open-source app and imitate it. These rules only cut noise. The
  real protection is the PAKE, the seat limit and the per-address limit.

## 6. Who keeps time

**Decision: the relay's clock is the game's clock**, with a small credit for network
delay that both apps work out the same way.

For each move, the apps use:

- the relay's stamp on this move (`T_move`) and on the opponent's previous move
  (`T_prev`);
- the think time the mover's app measured with its own monotonic clock, sent inside
  the sealed move (`think`);
- the allowance `LAG`, 0.5 s (open decision 1).

```
elapsed = T_move − T_prev
charged = min(elapsed, max(think, elapsed − LAG))
on time ⇔ T_move < T_prev + left + LAG  and  charged ≤ left
left'   = left − charged + increment
```

- **Honest players** are charged exactly their think time, provided their network
  round trip is under 0.5 s. A friend far from the room is not punished for distance.
- **A modified app** can claim a think time of zero, but it is still charged
  `elapsed − 0.5 s`. It can gain at most 0.5 s per move. It cannot touch the other
  player's clock, which depends only on the relay's stamps and that player's own
  report.
- **The flag.**
  - The deadline for the side to move is `T_prev + left + LAG`. Any frame from either
    side stamped after the deadline settles it, provided no move by the side to move
    was stamped before it.
  - The waiting app sends a `flag-claim` when its estimate of relay time passes the
    deadline, and again each second if the claim arrived early.
  - A flag is final only once Rust's **horizon** is past the deadline: every frame
    of the friend's stamped up to the horizon is held. Rust takes it from the
    friend's frames and syncs, and from the relay's time on a connection that has
    stayed open since our last move's receipt came on it, **but only once the
    friend's frames from before that connection was seated are all held** and
    nothing is known to be missing (0.7.1, G2). Without that, a reconnect could
    pass a frame the friend sent while we were away (the relay keeps no copy, the
    friend resends it when it hears we are back): you offer a draw and drop, your
    friend accepts, you come back and your waiting move goes out, and your app
    must not see your friend lose on time before the late acceptance arrives
    (`Session::horizon`). A rematch begun on a connection open since before it
    needs no such wait (`Session::begun_after`).
  - When the opponent cannot checkmate by any legal sequence of moves, the game is
    drawn, as in the local game (FIDE 6.9, `outcomeOf`).
- **Same answer on both sides.** Both apps hold the same stamps and the same reported
  think times, so they compute the same clocks and the same flag without comparing
  their computers' clocks. **Clock skew between the two computers does not matter.**
  Wall clocks decide nothing. The date in a game's PGN is the relay's stamp of the first
  message; only the time in the Games list, when the game was last saved, is this computer's.
- **The display.** The decision comes only from the stamps; the display estimates them.
  - Your friend's running clock counts from `T_prev` in estimated relay time.
  - Your own counts your local think time, but never shows more than the relay will
    grant (docs/online-testing.md, H16). It runs from the earlier of when your turn
    began and `T_prev + LAG − up`, where `up` is how long your move takes to reach the
    relay.
  - A move of yours not stamped yet is shown as its stamp will be. It reaches the
    relay `up` after you made it, so your friend's clock starts then, and your clock is
    charged `charged` for it. The stamp, when it comes, sets both exactly.
- **Relay time, estimated** (`src-tauri/src/online/relay_clock.rs`).
  - Each receipt for a frame or sync of ours is a round trip: sent at `s`, stamped
    `T`, receipt back at `r`, on this computer's clock. The relay stamped it in
    between, so relay time − our time lies in `[T − r, T − s]`, however slow or
    lopsided the link.
  - Only a receipt that answers exactly one send counts. A resend that carries its
    receipt keeps its first stamp, and a frame or sync sent again before its receipt
    came cannot say which send it answers: neither measures anything.
  - The offset is the middle of the narrowest round trip seen. Its width grows with
    its age by 100 ppm (clocks drift apart), and a newer round trip replaces it once
    narrower. A link that turns slow keeps the old, narrow estimate: it is still right.
    A round trip that cannot hold the offset (the relay restarted on another machine,
    this computer slept) starts the estimate again.
  - `up` is each round trip's way up, `T − offset − s`: the larger of the latest and
    the median of the last 3. The connection line shows the median of the last 3
    round trips.
  - Rust keeps time on a monotonic clock, which stands still while the computer
    sleeps. The window gets the offset against its own `Date.now()`, converted as it
    is sent, and gets the estimate again when a game starts.
- **How far the two windows can part** (no move on its way between them):
  - **Your friend's clock** on your screen and their own clock on theirs agree within
    the offset's error: half the difference between the two ways of the narrowest
    round trip, plus the drift since. On a symmetric link of any speed that is a few
    milliseconds. On a lopsided link it is at most half the asymmetry, and nothing if
    the link was fast at some time in the game. Measured on two real apps through the
    local relay, A at 0, 0.8 and 3 s each way and back, six runs: within 57 ms, most
    within 15 ms (`e2e-app/online.test.ts`).
  - **Your own clock** shows what the relay will charge. On a link slower than `LAG`
    each way it therefore runs `up − LAG` behind your friend's view of it: 0.3 s at
    0.8 s each way, 2.5 s at 3 s each way. This is deliberate (H16): showing your
    friend's view would show time your move cannot use. It is exact on a lopsided
    link too, since `up` is measured against the same offset and the error cancels.
    Measured: within 14 ms of `LAG − up`, except once by 257 ms, when one frame's way
    up took 3.25 s instead of 3 s and the clock counted it.
  - **After a change of speed:** a slower link counts from the first frame you send
    on it, a faster one from the second, so your own clock errs on the safe side; the
    connection line follows within two frames. The offset does not move with the
    speed. Only if no faster round trip was ever seen can a round trip that crosses
    the change move it, by up to half the change, until the next one.
- **First move:** as in `clock.ts`, the clocks start after White's first move, so
  Black's clock runs from the stamp of White's first move.

**Rejected: each app runs both clocks and the two reconcile.** Each app would measure
the other's time through its own network delay, so the apps would disagree on every
close flag and need a dispute rule. Either app could also bend that rule. Stamping at
the relay costs the relay one line of code and removes the disagreement.

**What remains to trust**, written plainly:

- **The relay** (our Worker on Cloudflare) is trusted for time and delivery. If it were
  compromised, it could shift stamps or drop frames, and so decide flags. It still
  could not read moves or forge them.
- **A modified app** can use an engine, take up to 0.5 s per move, or leave the game.
  It cannot make an illegal move count, backdate a move (stamps come from the relay,
  and only stamps the relay signed are accepted), fake a flag, or read anything without
  the code.
- **Time lost while the relay is down** is charged to the side to move.
- This is meant for games between friends. It is not an anti-cheating system.

## 7. Message format

**Client to relay, sealed frame (588 bytes; version 2 since 0.7.0, 1 in 0.6.0):**

| Bytes | Field |
|---|---|
| 0 | protocol version (2) |
| 1 | kind: 1 handshake, 2 sealed (3–15 reserved) |
| 2 | sender: 0 creator, 1 joiner |
| 3 | reserved (0) |
| 4–7 | game number in the room (u32) |
| 8–15 | sequence number, per direction and game, from 1 (u64) |
| 16–39 | nonce (24 bytes) |
| 40–587 | ciphertext: 532 bytes of plaintext + 16-byte tag |

When the frame is sent again, it carries its 24-byte receipt (stamp and MAC) after
these bytes. The relay forwards the 24-byte receipt followed by the 588 bytes. Control
messages between an app and the relay (`start`, `failed`, `ticket`, `peer`, `receipt`,
`error`) are short JSON text frames that hold no game data.

**Plaintext (532 bytes, padded with zeros):**

| Bytes | Field |
|---|---|
| 0 | type |
| 1 | flags |
| 2–9 | highest sequence number received in order from the other side (every frame acknowledges) |
| 10–11 | number of plies the sender has |
| 12–19 | first 8 bytes of the SHA-256 of the sender's ordered event log |
| 20–531 | body (512 bytes) |

**Types:**

| Range | Types |
|---|---|
| `0x01–0x0F` | `hello` (protocol and app version; from the creator: time control and colours), `ready`, `0x03` `name` (0.8.4: the sender's name as its player chose it, a length byte then at most 80 bytes of UTF-8; empty takes a name back; sent after the sender's `hello`, again when it changes, only to an app whose `hello` version carries the `names` mark; never part of the game's log the window sees; both apps show it cleaned: no control or text-reordering characters, white space as single spaces, at most 20 characters) |
| `0x10–0x1F` | `move` (ply, UCI move, think ms, the board after it: 8 bytes), `sync` (the stamps the sender holds for the other side's last 8 frames, and the sender's current position: the moves played and its board) |
| `0x20–0x2F` | `draw-offer`, `draw-decline`, `draw-accept` (each naming the offer), `resign`, `abort`, `flag-claim`, `0x26` `board-mismatch` (the moves played when found, and where: 0 a move, 1 a sync) |
| `0x30–0x3F` | `rematch-offer`, `rematch-accept`, `rematch-decline`, `leave` |
| `0x40–0x5F` | reserved: lobby |
| `0x60–0x7F` | chat: `0x60` `chat` (a text message, below); `0x61` invite, `0x62` accept, `0x63` decline, `0x64` end (chat asks first, below; each names the chat by its 16 random bytes, nothing after them); `0x65–0x7F` reserved (for example preset phrases for a lobby) |
| `0x80–0x8F` | calls ([voice-channel-plan.md](voice-channel-plan.md)): `0x80` request, `0x81` accept, `0x82` decline, `0x83` end (with why: hang-up, no answer, failed, lost), `0x84` pause (since 0.8.0: the sender's Voice off, which makes the call silent both ways until it is on again; before, its microphone muted), `0x85` reconnect ("your voice is not arriving here: connect again"); each names the call by its 16 random bytes. Sent only to an app whose `hello` version carries the `calls` mark; never part of the game's log the window sees |
| `0x90–0xFF` | reserved |

- Both apps must run the same protocol version: the URL carries it and `hello`
  repeats it. A type the version does not know is a protocol error.

**The board check** (protocol 2, 0.7.0; owner 2026-12-12: "compare the whole board
after every move"; `src/features/online/board.ts`):

- **Every move carries the board after it**: the first 8 bytes of the SHA-256 of
  the position's FEN, its first four fields (placement, side to move, castling,
  en passant as chessops writes it: only when a pawn can really take), as the
  mover's window works it out with chessops. **Every sync carries the sender's
  current position**: the moves its log holds and the board after the latest
  (the starting position's, `05bd4852088c5cfd`, before any move). Rust knows no
  chess: it carries the bytes (the move's body gains 8 bytes, the sync's 10; both
  fit the 512 body bytes) and puts the friend's latest sync position in the log
  event (`friendBoard`).
- **8 bytes**: two different positions share a fingerprint by chance with odds
  of 2⁻⁶⁴ (about 5 × 10⁻²⁰) per comparison; a billion compared moves would still
  leave odds of about 5 × 10⁻¹¹ of one slipping through. It is a check against
  bugs and changed apps, not a secret. Measured cost: about 3.6 µs a board
  (`board.test.ts`); a 100-move game's whole log is checked in well under a
  millisecond.
- **The receiving window compares**, after replaying the log with chessops:
  each move's board with its own board after that move (only the move the game
  took for each ply), and the friend's sync with its own board after as many
  moves (once it has played as far). The first difference **stops the game on
  both sides**: the window that found it sends `board-mismatch` (sealed, once),
  shows the stop at once, and both apps then end the game where that message
  falls in the log: "Your boards don't match: the game stops.", a line saying
  which app found it and after how many moves, Copy diagnostics, no rematch. The
  game is kept in Games unfinished, no result (PGN `Termination "abandoned"`,
  `Result "*"`), with the reason "Stopped: the two apps' boards did not match".
  Found after a game ended, it leaves the result as it was but allows no
  rematch. Both apps file an error report (kind `online`, "online
  board-mismatch", with the diary's newest lines and never a board or a move),
  so real bugs reach us. A mismatch is never mended silently.
- **Compulsory**: an optional mark would let a changed app pretend to be old and
  leave the check out, so it is protocol 2 (`/v2/`, `eighth-rank.2`, `hello`'s
  protocol 2, the version byte of every frame and of the key's transcript), and a
  protocol 2 app never speaks protocol 1. The relay serves protocol 2 only: 0.6.0
  (protocol 1) cannot play online any more and is told to update
  ([online-relay-protocol.md](online-relay-protocol.md) §1, "Versions").
- A later version can add types in the reserved ranges, and the lobby gets endpoints of
  its own (`/v1/lobby`), so phase 1's frames do not change.
- Fixed-size frames hide which type a frame is: the relay cannot tell a chat message from a
  move.

**Chat** (owner, 2026-12-12; built):

- **Body:** one length byte, then the text in UTF-8 (at most 201 of the 512 body bytes; the
  rest zero). The text is at most **200 bytes** and at most **100 characters** (Unicode scalar
  values), whichever comes first, not blank, and without control characters (one line of plain
  text). Both ends check it; a body that breaks the rule (bad UTF-8, too long, empty) is refused
  as any malformed message is.
- **Delivery:** a chat message is an ordinary logged frame: sealed, sequenced, acknowledged,
  resent until acknowledged, delivered once and in order ([§8](#8-reliability)). It never
  touches the game: the window's `log.ts` leaves it out (no clock, no flag, no offer, no
  result), and Rust refuses a chat message while 8 frames wait (of the 16 allowed), so a move,
  an offer or a resignation always has room.
- **Rate:** at most one chat message a second from each player, enforced in the app (the
  window and again in Rust). The relay is unchanged.
- **The log hash** counts a chat message by its type and place, not its words, so an app that
  restarted from its session file (which keeps no words, §12) still agrees with its friend's.
- **Chat asks first** (owner, 2026-12-12; 0.7.0, `src-tauri/src/online/chat.rs`). Chat is
  closed until both agree, the same way a call is:
  - **Invite to chat** sends `0x61` invite; the inviter sees "Waiting for your friend…" with
    Cancel (`0x64` end). The friend sees "Your friend wants to chat." with **Accept** (`0x62`)
    and **Decline** (`0x63`; the inviter sees "Your friend declined."). No answer in 30 s: the
    inviter takes it back ("No answer."; the friend's prompt goes 5 s later, "You missed an
    invitation to chat."). An invitation stamped more than 30 s before the relay's time now
    never pops up (one resent after a reconnect).
  - **Open**: the lines, the box, Send and **End chat**. Either side ends it for both (`0x64`
    end; the other sees "Chat ended."), and either can invite again. End chat replaces 0.6.0's
    Mute.
  - **Crossing invitations** (both pressed Invite before seeing the other's) are an agreement,
    as crossing draw offers are: the lower chat id wins, and the other side accepts it at once.
  - **A friend's line counts only while chat is open here**: one that arrives otherwise (sent
    just before this side's End reached the friend, say) keeps its place in the log, so both
    logs still agree, and loses its words on arrival: the window never shows it, and the
    diary notes `chatDropped` with its number only. The window cannot send unless chat is
    open, and Rust refuses a chat message then too ("Chat is not open. Invite your friend to
    chat first.").
  - **Talk and chat are independent**: both may be open at once; ending one never ends the
    other. Chat survives reconnects and restarts (its state, never any words, is in the
    session file); it closes with the room (leaving, the friend leaving).
  - **An older friend's app** cannot take an invitation: its `hello` has no `chat`
    mark (an app says `0.7.0+calls.chat`, and from 0.8.4 `0.8.4+calls.chat.names`; a
    version too long to carry the marks carries none, and an app whose own hello is
    unmarked behaves as an old one too). With such a
    friend chat is open without asking, as it was in 0.6.0, with a small dimmed line "Your
    friend's app is older, so chat is open without asking.", and no invitation is ever sent
    (an app that does not know the type would refuse it and end the game). Since protocol 2
    (the board check) a real 0.6.0 app can never be in the same room, so this, and the
    calls' `calls` mark, only matter between protocol 2 apps of different builds (a later
    version, or a build whose version is too long for the marks).
- **Not saved:** not in Games, not in the PGN, not in diagnostics or error reports (the diary
  notes `kind=chat`, never words). During the room the conversation lives in the window's
  memory, across rematches, and is gone when the room is left.

## 8. Reliability

- **One ordered log.** Each app holds every event of the game: `(sender, seq, stamp,
  payload)`, ordered by `(stamp, sender, seq)`. The game (position, clocks, offers,
  result) is a pure function of that log ([§13](#13-code-layout)), so any two apps with
  the same log show the same game.
- **Resent until acknowledged.**
  - Every frame carries the sender's highest in-order sequence number received, so
    every frame is also an acknowledgement.
  - A frame stays pending, saved before it is sent ([§12](#12-saved-locally)),
    until the other side acknowledges it.
  - It is sent again when: the receipt said `peer: away` and the relay later reports
    the friend back; the app reconnects; or no acknowledgement came within 35 s.
- **Sync every 15–30 s.** When an app has sent nothing for a random 15–30 s, it sends
  a `sync`. While moves are flowing, every frame already carries the sync data, so
  extra syncs are only sent during long thinks. A sync that shows a gap (a lower
  acknowledgement, a different ply count or log hash) makes the other side send what
  is missing.
- **Duplicates and order.**
  - A frame whose sequence number was already seen is acknowledged and dropped. The
    same sequence number with different bytes is a protocol error and is ignored.
  - Frames that arrive after a gap wait until the gap is filled.
  - If two stamps exist for one frame (it was stamped, delivered, then sent again
    without its receipt), both apps keep the earlier one. Each side reports the stamps
    it holds in `sync`. A false stamp can only make the opponent's move earlier, which
    costs the liar time, never the opponent.
- **Reconnecting.** After 0.5, 1, 2, 4 and 8 s, then every 10 s (each with jitter). The
  app connects with its seat ticket, then resends what is pending.

## 9. Game rules online

The game rules are those of "Play a friend here" (`clock.ts`, `game.ts`): Fischer
increment from the first move, a flag loses unless the opponent cannot mate (FIDE 6.9),
and no take-backs.

- **Draw offers:** either player can offer at any time. The offer stands until the
  friend accepts, declines or makes a move (FIDE 9.1.2). Only one offer can be open at
  a time; after a declined offer, the player can offer again after their next move.
- **Resign:** at any time; final once both apps' times are confirmed (below).
- **No result is final before the log is settled** (0.7.1, G1). A frame sent twice
  after a short drop can carry two stamps, one on each app, until the friend's `sync`
  reports which one its app holds. Until then the two apps may place a resignation, an
  accepted draw or a move on different sides of a deadline: one sees "resigned", the
  other "lost on time". So every end (a resignation, an agreed draw, checkmate, a
  flag, an abort, a move that is not legal, boards that differ) waits until Rust says
  the log is settled: every stamp that can change the game final, nothing after a gap, and
  nothing the friend's `sync` says it sent missing (`GameLog::settled`). A flag or an abort also waits for
  the horizon ([§6](#6-who-keeps-time)). Meanwhile the window shows "The game is over.
  Waiting for your friend's app to confirm the result." (about one round trip), and
  nothing is saved finished. If the friend's app leaves for good first, the game is
  saved unfinished, never with a guessed result.
- **Abort:** possible while either side has yet to make its first move. Aborted games
  are not kept.
- **Away:** there is no away claim (owner, 2026-12-11). When the friend is away, the
  game waits: the app shows how long they have been away, their clock keeps running,
  and if it runs out they lose on time (or it is a draw if you cannot mate). Resign and
  draw offers stay possible.
- **Rematch:** either player offers, and the other accepts. The game number goes up,
  so the keys are new; the colours swap and the time control stays. Rematches are
  possible while the room lives (12 h).
  - **Both press Rematch at the same moment** (0.7.1, G3): the two offers cross, and
    both logs say the rematch is agreed (`log.ts`). Rust starts the next game only on
    a `rematchAccept` (`check_rematch`; two offers alone must never start one, or an
    old offer the friend declined would count as a yes). So each window, when its log
    shows the rematch agreed by crossing offers, sends one `rematchAccept` itself:
    once per game, only when the game is final, and never when an accept of either
    side is already in the log or on its way, or a player left
    (`onlineStore.ts` `acceptCrossedRematch`). The first accept to arrive starts the
    next game on both apps; a second one, sent at the same moment, lands in the old
    game's log and changes nothing. Until 0.7.1 the game never started.
- **Illegal move from the friend's app** (only possible with a modified or broken app):
  the game stops with "Your friend's app sent a move that is not legal", and it is
  saved unfinished.
- **Two different moves for one ply** (a modified app): the one stamped first counts.

## 10. Edge cases

| Situation | What happens |
|---|---|
| You close the app mid-game | "Leave the game? Your clock keeps running." The session is saved, and the next start offers "Return to your online game". |
| Network drops | "Reconnecting…", reconnect with the ticket, pending frames resent. Your friend sees "away". |
| Laptop sleeps | The same as a drop, on waking. Your clock ran in relay time. Local think time does not count sleep, so the `elapsed − LAG` floor charges it. |
| Reconnect on another network | The ticket takes the seat and the old connection is closed. |
| Both disconnect | Nothing is decided while either is away. When both are back, the stamps settle any flag that fell meanwhile. |
| Flag falls while disconnected | It counts at `T_prev + left + 0.5 s`, settled by the next stamped frame from either side. There is no extra wait. It is a draw if the other side cannot mate. |
| Friend away on their move | "Your friend is away (1:23)" is shown. The game waits; their clock keeps running, and a flag falls as usual ([§9](#9-game-rules-online)), whether they come back or not. When their line dies without the relay noticing, that takes up to 45 s more. |
| Draw offer while a move is in flight | Stamps decide the order. An offer stamped after the friend's move is still standing; a move stamped after the offer declines it. |
| Resign and flag at the same moment | The one stamped first. |
| Versions differ | Unknown URL version: refused with "Update". Different protocol in `hello`: both apps stop before the game starts. |
| Update offered during a game | Installing waits until the game is over, and then until its result is saved. It looks again when the download ends: a rematch may have begun. |
| Code entered twice | While a join is in progress: "Someone is joining this game right now." After the start: "This game has already started" (if it is your game, open it from Return to game). |
| Code expired or cancelled | "This code is not in use. Ask your friend for a new one." |
| A third person | Refused. Two seats, and joining works only while the creator is waiting. |
| Wrong secret | The code is burned and the creator gets a new one. The joiner is told: "That code did not work." |
| Typing mistake | Caught by the check character, before connecting. |
| Relay restart or object eviction | Cloudflare closes the sockets (V5). The apps resume with tickets, and resent frames keep their stamps. The downtime is charged to the side to move. |
| The relay keeps failing (4500) | Each relay error is reported once and retried, but the third within 10 minutes ends the game (0.7.1): "The online play server had a problem. You can return to this game later." It stays saved, in Games and to return to. A relay bug that repeats would otherwise keep one stuck game reconnecting for hours (about a quarter of the free plan's daily requests in 12 hours). |
| Relay deployed with new code | Hibernated sockets stay connected. A forced update closes them (V3), and the apps resume as above. |
| Clock skew between computers | Has no effect ([§6](#6-who-keeps-time)). |
| Duplicate, out-of-order or replayed frame | Dropped, buffered or rejected ([§8](#8-reliability)). A frame from another game, room or direction does not decrypt. |
| Daily cap reached | New games: "Online play is full for today. It opens again at 00:00 UTC (in 3 h 12 min)." Running games carry on. |
| Relay unreachable | "Cannot reach the online play server" with Retry. A game in progress keeps reconnecting. |
| A network that allows only an HTTP proxy | Probably fails in phase 1 (A9). The message says so. |

## 11. The version gate

- Before creating or joining, the app runs the existing update check (`update_check`,
  through GitHub's `latest.json`).
  - **Up to date:** go on.
  - **Available:** "Online play needs the newest 8th Rank (0.6.0). You have 0.5.2."
    with **Update**. The release page is shown for `.deb` and `.rpm`, as in Settings →
    Updates.
  - **Unreachable:** refused (decision 3): "Online play needs to check for the newest
    version first. Check your connection and try again." with **Retry**.
- A game in progress is never stopped by a new release. Installing waits until the game
  ends.
- **The relay accepts only the current protocol version.** A release that changes the
  protocol ends online play for the versions before it at once (owner, 2026-12-13, for
  0.7.0): they get the version refusal and say "Update to play online", and their games
  still running when the new relay is deployed end there. `hello` checks that both apps
  run the same protocol.

## 12. Saved locally

- **The game** goes into `games` like a game against a friend on this computer: mode
  `two_player`, with `engine_setup` set to
  `{"opponent":"online","timeControl":{…},"color":"white","protocol":1}`.
  - White and Black are stored as "You" and "Friend".
  - The PGN has `TimeControl`, `[%clk]` after each move (from the computed clocks), and
    Termination `normal`, `time forfeit` or `abandoned`.
  - Migration 0001 already allows this: `mode` includes `two_player`, and
    `engine_setup` is any JSON. **No migration.**
  - An older version opens such a game as a free-board game with its moves intact.
  - Since 0.8.0 (schema 6) the row also holds the game's online game id (§4), the same
    on both apps; every save finds the row by it, so a game never has two rows
    (docs/database.md, "Online games").
- **The live session**, which is needed to resume, goes in a file of its own in the
  app data folder (built with `Path::join`), readable only by the user.
  - It holds the room, the role, the keys, the ticket, the sequence numbers, the
    stamped log and the pending frames.
  - **Chat words are not in it:** a chat entry keeps its place in the log with an empty
    text. Our chat frames not yet acknowledged stay sealed (as every pending frame), so they
    are still delivered after a restart; the friend's chat frames waiting after a gap are left
    out (unacknowledged, they come again). The only words kept are those of a game the window
    has not been shown yet (a rematch the friend's app started first), until it starts here.
  - It is written atomically before each frame is sent, and deleted when the game ends.
  - It is never in the database, so never in backups, and it is never sent to the
    window.
  - Logs and error reports never contain the code, the keys or the ticket, and a test
    checks this.

## 13. Code layout

```
src-tauri/src/online/
  code.rs        game codes: make, parse, check character
  pake.rs        our Pake interface; SPAKE2 behind it
  keys.rs        HKDF labels; confirmation MACs
  frame.rs       header, padding, XChaCha20-Poly1305 seal/open, plaintext types
  session.rs     the protocol state machine, sans-IO: events in (bytes, connected,
                 dropped, timer, user action, time), actions out (send, save, emit,
                 set timer); time is passed in, as clock.ts does
  relay_clock.rs the relay's time estimated from round trips (§6)
  transport.rs   tokio-tungstenite over rustls; pings; reconnect with backoff
  saved.rs       the session file
  gate.rs        the version gate
  mod.rs         commands: online_create, online_join, online_accept, online_send,
                 online_resume, online_leave; events to the window on a Channel
src/features/online/
  log.ts         ordered event log → position, clocks, offers, result (pure)
  onlineClock.ts the formula in §6 (pure, builds on clock.ts)
  onlineStore.ts zustand store (module state registers onTestReset)
  CreateGame.tsx, JoinGame.tsx, OnlineGame.tsx (reuses Board, ClockBar, move list)
workers/online-relay/
  src/index.ts   routing, checks, per-address limit
  src/room.ts    the Room object; src/budget.ts the Budget object
  src/signing.ts receipts and tickets
docs/online-privacy.md   the public page (§17)
```

**New Rust dependencies**, each checked on crates.io on 2026-12-11 (V21):

| Crate | Version | Notes |
|---|---|---|
| `tokio-tungstenite` | 0.30.0 (July 2026), MIT | uses the rustls already in the build; tokio needs its `net` feature |
| `spake2` | 0.4.0 (MIT/Apache-2.0) | RustCrypto group |
| `hkdf` | 0.13.0 (MIT/Apache-2.0) | |
| `chacha20poly1305` | 0.11.0 (June 2026; Apache-2.0/MIT) | |
| `hmac` | – | already used with `sha2` 0.11 |
| `proptest` | 1.12.0 (MIT/Apache-2.0) | dev-only |

All of these licences are compatible with GPL-3.0.

## 14. The free-plan budget

**Free-plan limits (V1, V7, V8):**

- **Durable Objects:**
  - 100,000 requests a day.
  - 13,000 GB-s of duration a day.
  - 100,000 rows written a day.
  - 5 GB of storage.
  - Only SQLite-backed objects.
  - The allowance resets at 00:00 UTC.
  - Past a limit, "further operations of that type will fail with an error."
- **Workers:**
  - 100,000 requests a day per account, so the error relay draws on the same
    allowance.
  - 10 ms of CPU per request.
  - Error 1027 past the limit.

**How the relay is counted:**

| Item | Counted as | Source |
|---|---|---|
| Opening a WebSocket | 1 Worker request + 1 Durable Object request | V8, V1 |
| Incoming message to the object | a Durable Object request: **20 messages = 1 request** in the footnote on the Paid column. The free plan is **not stated** (A1). | V1 |
| Outgoing messages, protocol pings | free | V1 |
| Messages through the Worker | not Worker requests | V8 |
| Duration | billed only while code runs; idle objects that can hibernate are not billed | V1 |

**One 15-minute game with about 80 plies** (estimate, A7):

- **Incoming messages:** 80 moves, about 40 syncs during long thinks, about 10
  handshake, start and other frames, for about 130 in all.
- **Requests:** 2 connections and 1 Budget call, plus a few reconnects.

| Counting on the free plan | Requests per game | Games a day (100,000) |
|---|---|---|
| 1:1 (if the 20:1 note is Paid-only) | ~135 | **~740** |
| 20:1 | ~10 | **~10,000** |

- **Duration does not limit us while hibernation works.** 13,000 GB-s at 128 MB is
  about 28 hours of awake object time a day. At ≤ 10 ms per event (A5), a game costs
  about 0.2 GB-s.
- **If hibernation failed,** a 15-minute game would keep its object awake for 900 s
  (115 GB-s), and only about 110 games a day would fit. The live test reads one game's
  duration from the dashboard to rule this out.
- **Worker requests (2–6 a game) and Budget's row writes (1 a game) are far from their
  limits.**

**When the budget runs out:**

- **No cap on the number of games** (owner, 2026-12-15). Until then the Budget object
  also refused new games past `DAILY_GAME_CAP`, a Worker variable: 5,000 (owner,
  2026-12-11).
- **Measured budget.** The relay counts what it uses: each Room reports its request
  count to the Budget object when its game starts, every 30 minutes while it runs and
  when it ends, and the Budget object refuses new games once the day's requests used
  plus an estimate for the games still running reach 85% of the daily allowance
  (owner, 2026-12-15; 70% before). The counting calls and the Budget's alarm are
  themselves requests and are in the count. With `CF_ACCOUNT_ID` and
  `CF_ANALYTICS_TOKEN` set, Cloudflare's own count of the day's requests is read every
  5 minutes while games run, and the larger of the two decides
  ([online-relay-protocol.md](online-relay-protocol.md) §6). The estimate per game is
  set from real numbers (about 14 requests a game, 2026-12-14).
- **The player's message:** "Online play is full for today. It opens again at 00:00
  UTC (in 3 h 12 min)." Games already running continue, which is what the 15% margin
  is for.
- **If Cloudflare's own limit is reached anyway,** the app shows "The online play server
  stopped answering". The game is saved unfinished, and it can resume when the relay is
  back (by then the clocks will have run).
- **Workers Paid** (from $5 a month) raises every limit: the account is on it since
  2026-12-15 (owner). It includes 1 million Durable Object requests a month, then
  $0.15 a million: at 85% of 100,000 a day, at most about $0.30 a month more.

## 15. Test plan

Every test stands alone (CLAUDE.md rule 7). Each one gets its own room, its own relay
(a Rust model, or a `wrangler dev` process with its own data folder), its own app data
folder and its own sockets, and stops what it started. Expected values come from the
FIDE Laws, the RFCs and the crates' published vectors, never from what the code
outputs.

| Layer | What it checks |
|---|---|
| **Rust units** | **Codes:** every single-character mistake caught (all positions × all symbols); `I L O` aliases, case, hyphens and spaces; room/secret split. **PAKE wrapper:** same code gives the same key; a different code fails confirmation and burns the code; a man in the middle with one guess fails; identities and transcript bound. **Keys:** the four labels differ, and so do the keys per game and per direction. **Frames:** round trip; flipping any bit of header, nonce, ciphertext or tag is rejected; wrong direction, game or room rejected; every type pads to 588 bytes. **Session:** each state and transition, with time passed in. |
| **Property tests** (proptest) | Decoding any bytes (frames, control JSON, codes, tickets) never panics. **Chaos simulation:** two sessions through the Rust relay model, in seeded runs that drop, delay, duplicate and reorder frames, cut and resume sockets, restart the relay, and have the friend away. At the end both logs are equal, each event applied once, and the clocks and result equal on both sides. Thousands of runs per CI job; a failing seed is printed so it can be replayed. |
| **Fuzzing** (cargo-fuzz, nightly) | Frame, envelope, control, code and `session.handle(bytes)` targets. A weekly scheduled job runs each one for 10 minutes; they can also be run by hand. Not part of `pnpm verify`. |
| **Relay in workerd** (the Workers Vitest integration, V24) | **Room rules (§5.2):** seats, expiry, 3 attempts, sizes, rates, the 12 h limit. **Signing:** receipts valid, tampered, from another room, or under the old secret; tickets likewise. **Forwarding:** with the original stamp; stamps strictly increasing; peer here/away notices. **Rebuild:** after the constructor runs again with existing attachments. **Rooms:** never touch storage and never write to the console. **Budget:** counts and refuses at the cap. |
| **Conformance** | A single list of scenarios, run against the Worker and against the Rust relay model, so the model the chaos tests use cannot drift from the real relay. |
| **Integration with the real Worker** | The Rust client against `wrangler dev` (pinned devDependency, run with `pnpm exec`), through a chaos proxy: delays, stalls, cut connections, half-open sockets, one-way blackholes. A full game, reconnects, flags, rematch. Skipped when no relay is set up, and failing when one is set up but broken, as the voice tests are. |
| **Frontend units** (Vitest) | **`log.ts`:** increments; FIDE 6.9 at a flag; 9.1.2 offers; resign/flag/offer races ordered by stamps. **`onlineClock.ts`:** the formula with made-up stamps (honest, lagging, lying, sleeping). **fast-check:** any delivery order or duplication of the same stamped log gives the same game, clocks and result. **Store:** fake timers. |
| **Browser** (Playwright, Chromium and WebKit) | Online commands mocked at the bindings. Every screen and message in §10: create, copy, expiry, typo, wrong code, full, version too old, cap reached, reconnecting, away countdown and claim, game over, rematch, Games and Analysis, the Beta label. Layout at 900×600 and with text at ×1.3. |
| **Real app** (`e2e-app`, WebKitGTK) | The built app against a scripted Rust peer (a test binary using the same session code) through a local relay. Covers: a full game; flag; resign; draw; rematch; the app restarted mid-game and resumed; the relay restarted mid-game; the logs contain no code or key. One test with two real apps, if two `tauri-driver` sessions can run side by side (second pair of ports 4446/4447; to prove first, A8). |
| **Version gate** | Rust tests against a local `latest.json` (newer: refused; same: allowed; unreachable: refused, decision 3) and the Update button in the browser tests. |
| **Live, opt-in** (`pnpm online:live`) | Two scripted peers through the deployed relay play a short game, with a reconnect, receipts, a wrong code that burns, a third join refused, and a stamp-versus-arrival measurement (A4). Also checks the firewall answers a non-app request before the Worker (the Worker's count does not change, A3), that workers.dev is off, and one 10-minute game's object duration (A5). Leaves nothing behind: rooms end with their sockets. |

Coverage: `src-tauri/src/online/` and `src/features/online/` at 95% of lines, like
the analysis code. The Worker's tests run in `pnpm test` (Linux, Windows and macOS).
The `wrangler dev` integration and the real-app tests run in the Linux jobs.

## 16. Phases and estimates

**Phase 1, play a friend by code: about 14–18 working days.**

| Part | Days |
|---|---|
| Relay: rooms, stamps, receipts, tickets, limits, Budget, tests in workerd, deploy, custom domain, firewall rules | 2.5–3 |
| Rust: codes, PAKE and keys, frames, the sans-IO session (acks, resends, sync, reconnect), transport, saved session, gate, commands | 4.5–5.5 |
| Frontend: log and clocks, store, create/join/wait/play/over screens, Games, Beta label | 3–4 |
| Chaos simulation, conformance, integration, browser, real-app (incl. proving two apps), live tests | 3.5–4.5 |
| Public page, README, CHANGELOG, architecture and testing docs, screenshots | 0.5–1 |

**Later (not now):**

- **Lobby: 6–9 days.**
  - One `Lobby` object (in memory): players waiting, with generated nicknames; play
    requests that can be accepted or declined.
  - Abuse limits, and ignoring a player.
  - Strangers share no secret, so their key exchange (X25519 through the relay) cannot
    stop a dishonest relay from reading along. The app will say so.
- **Chat with strangers (with a lobby).** Chat between friends is built (§7): it asks
  first, text up to 100 characters or 200 bytes, End chat for both, links shown as text. A
  lobby would add preset phrases for strangers (in `0x65–0x7F`).

## 17. The public page (draft for `docs/online-privacy.md`)

> **Online play: what happens to your data**
>
> When you play a friend online, your moves are encrypted on your computer and can only
> be opened on your friend's. They travel through a small relay that runs on Cloudflare.
> The relay passes the sealed messages along and adds the time it received each one, so
> both clocks agree. It cannot read your moves, and it does not store them.
>
> The relay keeps nothing about you or your games: no account, no moves, no address, no
> rating, no log.
>
> Your friend never sees your IP address. Cloudflare sees it, as it does for any
> website, and handles it under its own privacy policy. The relay uses it only for a
> moment, as a salted hash, to limit how often one address can connect.
>
> The secret part of the game code never leaves your two computers. The relay's code is
> in this repository (`workers/online-relay/`), so anyone can check all of this.

## 18. Rejected options

- **WebRTC in the webview.** WebKitGTK builds WebRTC only with its experimental
  features, which are off in normal builds (V23). Direct connections would also show
  each player the other's IP address.
- **Direct peer to peer** (with or without iroh). It shows IP addresses, which the
  owner ruled out. Players behind carrier-grade or symmetric NAT need a relay anyway
  (earlier research put them at 10–30% of players; not re-checked here). iroh's relays
  would have to be paid for or hosted, and Workers cannot run a UDP relay (A10).
- **A key derived from the code alone.** It can be attacked offline ([§4](#4-handshake-and-encryption)).
- **Clocks kept on each computer and reconciled.** [§6](#6-who-keeps-time).
- **Durable Object storage or alarms in Room.** They would store data and keep objects
  awake. Signed receipts and tickets carry the state instead.

## Verified and assumed

**Verified** (read on 2026-12-11):

- Durable Objects are on the free plan, SQLite-backed only. The free limits are 100,000
  requests a day, 13,000 GB-s a day, 100,000 rows written a day and 5 GB; they reset
  at 00:00 UTC, and requests fail with an error past a limit. Opening a WebSocket is
  one request; outgoing messages and protocol pings are free; objects that can
  hibernate are not billed for duration (V1).
- Incoming WebSocket messages are limited to 32 MiB; the CPU limit is 30 s per request;
  the soft limit is 1,000 requests a second per object (V2).
- The runtime answers pings without waking the object. Attachments hold up to 16,384
  bytes and are lost when the socket closes. A forced code update closes sockets;
  hibernated ones stay connected (V3).
- An object can hold 32,768 hibernatable sockets. Auto-response request and response
  are each limited to 2,048 characters (V4).
- An object hibernates after 10 s without events; its memory is dropped and its
  constructor runs again. Objects shut down now and then, and their sockets close (V5).
- An object is created near the first request and does not move (V6).
- Workers on the free plan: 100,000 requests a day per account, 10 ms of CPU, error
  1027 past the limit (V7). A WebSocket is one Worker request, and messages through the Worker are
  not requests. "Only requests that hit a Worker" count (V8).
- The Rate Limiting binding allows 10 s or 60 s periods, and its counts are per
  location and eventually consistent (V9).
- WAF on the free plan: 5 custom rules, no regular expressions (V10), and 1 rate rule
  by IP with 10 s periods (V11). Security Events on the free plan show sampled logs,
  kept up to 31 days (V14).
- In Workers, `Date.now()` stands still during execution and moves on after I/O (V15).
- Crockford's alphabet, its aliases, hyphens, and its mod-37 check symbols (V16).
- RFC 9382 is Informational (September 2023) with key confirmation, and SPAKE2 was not
  selected by the CFRG (V17). CPace is at draft-21, with the RFC Editor (V18).
- The crates: `spake2` 0.4.0 (unaudited, older draft, probably not constant-time, key
  confirmation left to us) (V19); `pake-cpace` 0.1.8 (ISC, one maintainer) (V20);
  `chacha20poly1305` 0.11.0, `hkdf` 0.13.0, `tokio-tungstenite` 0.30.0 and `proptest`
  1.12.0 with their licences (V21).
- magic-wormhole: SPAKE2, one guess per code, including by a malicious server (V22).
- WebKitGTK builds WebRTC only with its experimental features (V23).
- Local facts: `games` allows `two_player` with any JSON setup (migration 0001). rustls
  0.23, tokio-rustls and webpki-roots are already in `Cargo.lock`. The two-player
  branch's `clock.ts` follows the rules [§6](#6-who-keeps-time) builds on.

**Inferred from two pages:**

- **A3.** Firewall blocks happen before the Worker runs, so they are not counted: WAF
  phases come before Snippets (V12), Snippets before Workers (V13), and only requests
  that reach a Worker are billed (V8). The live test checks it.

**Assumed (to check):**

| # | Assumption | How it gets checked |
|---|---|---|
| A1 | Whether the 20:1 message counting applies on the free plan; the note is attached to the Paid column only | ask Cloudflare (decision 7); until then the cap assumes 1:1 |
| A2 | The Rate Limiting binding works on the free plan | it already runs in the error relay on this account; the docs do not say |
| A4 | The stamp is within a few ms of arrival | measured in the live test |
| A5 | An event costs ≤ 10 ms of duration, and hibernation works as documented | one 10-minute game's duration in the dashboard |
| A6 | 25 s pings keep Cloudflare from closing idle sockets (Cloudflare does not publish the timeout, V25) | the live test leaves a socket quiet for 10 minutes |
| A7 | About 130 messages per 15-minute game | count them in the simulation, then in real games |
| A8 | Two `tauri-driver` sessions can run side by side | prove it in the first days; fallback: the scripted peer only |
| A9 | Networks that allow only an HTTP proxy fail (`tokio-tungstenite` does not read proxy settings) | check, and add CONNECT support later if people need it |
| A10 | Workers cannot host a UDP relay (from earlier research) | not needed for this design |
| – | `wrangler dev` (workerd) hibernates sockets as production does | the conformance and live tests |
| – | Room objects that never touch storage leave no stored data (an empty SQLite database is about 12 KB, V1, but it is not said whether one is made without use) | storage metrics after the live test |

## Sources

| | Source |
|---|---|
| V1 | Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| V2 | Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/ |
| V3 | Durable Objects, WebSockets: https://developers.cloudflare.com/durable-objects/best-practices/websockets/ |
| V4 | Durable Object state API: https://developers.cloudflare.com/durable-objects/api/state/ |
| V5 | Lifecycle of a Durable Object: https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/ |
| V6 | Durable Objects data location: https://developers.cloudflare.com/durable-objects/reference/data-location/ |
| V7 | Workers limits: https://developers.cloudflare.com/workers/platform/limits/ |
| V8 | Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/ |
| V9 | Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ |
| V10 | WAF custom rules: https://developers.cloudflare.com/waf/custom-rules/ |
| V11 | WAF rate limiting rules: https://developers.cloudflare.com/waf/rate-limiting-rules/ |
| V12 | Ruleset engine phases: https://developers.cloudflare.com/ruleset-engine/reference/phases-list/ |
| V13 | Snippets and Workers: https://developers.cloudflare.com/rules/snippets/when-to-use/ |
| V14 | Security Events: https://developers.cloudflare.com/waf/analytics/security-events/ |
| V15 | Workers timers: https://developers.cloudflare.com/workers/runtime-apis/performance/ |
| V16 | Crockford's base32: https://www.crockford.com/base32.html |
| V17 | RFC 9382, SPAKE2: https://www.rfc-editor.org/rfc/rfc9382.html |
| V18 | CPace draft: https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/ |
| V19 | `spake2`: https://crates.io/crates/spake2, https://docs.rs/spake2/0.4.0/spake2/, https://github.com/RustCrypto/PAKEs |
| V20 | `pake-cpace`: https://crates.io/crates/pake-cpace, https://github.com/jedisct1/rust-cpace |
| V21 | https://crates.io/crates/chacha20poly1305, https://crates.io/crates/hkdf, https://crates.io/crates/tokio-tungstenite, https://crates.io/crates/proptest |
| V22 | magic-wormhole: https://magic-wormhole.readthedocs.io/en/latest/welcome.html |
| V23 | WebKitGTK build options: https://github.com/WebKit/WebKit/blob/main/Source/cmake/OptionsGTK.cmake |
| V24 | Workers Vitest integration: https://developers.cloudflare.com/workers/testing/vitest-integration/ |
| V25 | Cloudflare WebSockets: https://developers.cloudflare.com/network/websockets/ |
