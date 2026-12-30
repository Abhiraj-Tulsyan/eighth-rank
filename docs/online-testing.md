# Online play: how it can fail, and how we test it

Status: **research and plan, 2026-12-12. Nothing here is built.** It goes with the
design, [online-play.md](online-play.md), and the relay contract
(`docs/online-relay-protocol.md` on `feat/online-relay`). It does not change either;
it recommends changes for the lead to apply.

Marks: **(V)** verified, with its source in [Sources](#sources); **(E)** checked by an
experiment on this computer ([Experiments](#experiments)); **(A)** assumed, still to
check. The project's test rules apply throughout: every test stands alone, and a
test that fails now and then has a cause that we find (CLAUDE.md rules 7 and 9).

---

## Recommended protocol changes

For the builders. Each one is explained in [§3](#3-holes-in-6-and-8-and-their-fixes)
and [§4](#4-the-backup-sync). "Contract ✓" means the relay contract already does it.

1. **A `sync` takes no sequence number** (seq 0). It is not saved, not resent, not
   buffered; each one replaces the last. (H1)
2. **A `sync` carries `sent_hi`**, the highest seq the sender has sent. The header's
   log hash covers a stated cut: the sender's frames up to `own_upto` and the
   receiver's frames up to `ack`, hashed in `(sender, seq)` order with their stamps.
   (H2)
3. **Results are final only when complete.** Rust works out `complete_until`, the
   relay time up to which this app holds every frame of the friend
   ([§4.4](#44-completeness)), and passes it to `log.ts` with the log. A flag falls
   when `complete_until ≥ D` and the side to move has no move stamped before `D`.
   Any result is final only when `complete_until` has reached the event that ended
   the game and none of the app's own stamps is unconfirmed; until then it is shown
   as waiting for confirmation. `flag-claim` becomes a sync that asks for a stamp.
   (H3)
4. **Moves are applied by their ply, never by stamp order.** Stamps only time the
   clocks and place the other events between moves. Elapsed time is clamped at 0.
   (H4)
5. **One frame, two stamps: the receiver's copy wins.** A frame is resent without
   its receipt only on a new connection. Such a frame's stamp stays *unconfirmed*
   until the friend's sync reports the stamp it holds. The app checks that stamp
   against causal bounds, and a stamp outside them is a protocol error. (H5)
6. **A stamp floor that survives eviction.** Receipts and forwarded frames carry a
   16-byte MAC over `(room, session, T)`, and `resume` may send back the highest
   such stamp. The relay never stamps below it. Low risk, low cost. (H6)
7. **Save before send, and save before ack.** Pending frames are kept as their sealed
   bytes and never sealed twice. No frame or sync carries an ack higher than what is
   saved. Fsync the file and its folder. Lock a separate `online-session.lock` with
   `File::try_lock`. (H7, H8)
8. **Never trip the relay's rate limit.** At most 16 pending frames. Resends go at
   most 4 a second, and the same frame at most once every 2 s. The app runs its own
   token bucket, the same as the relay's (20, then 5 a second), so an honest app never
   gets 4400 `too-fast`. (H9)
9. **Ack and resend timers:** the receiver sends a sync 5 s after a frame if it has
   sent nothing since. The sender resends 10 s after a `peer: here` receipt with no
   ack, then after 20 and 30 s, then every 30 s (±20%). It also resends at once on
   `peer here`, on `resumed`, and when a sync shows a gap. (H10)
10. **Finding dead connections faster.** Contract ✓: no pong within 10 s means the
    connection is lost. Add: no receipt within 5 s of sending sends a ping at once.
    A jump between the wall clock and the monotonic clock (sleep) sends a ping at
    once and marks the relay-time estimate stale. If nothing has come from the
    friend for 45 s, the app shows "Your friend's connection seems lost", even while
    the relay still says they are here. (H11)
11. **4001 `replaced` never reconnects by itself** (contract ✓). After 4400, resume
    once (contract ✓); a second 4400 in the same game ends it, saved unfinished.
12. **A rules version in `hello`.** Both apps must have the same one. Golden test
    vectors make the version go up whenever an outcome from `log.ts` or
    `onlineClock.ts` changes. (H12)
13. **Rematch races:** two crossing offers count as accepted. The accept carries the
    old game's final log hash. Frames of game n+1 wait (bounded) until the accept is
    applied. (H13)
14. **The creator's app counts join attempts itself** and burns the code at 3, so a
    relay restart cannot give a fourth guess. (H14)
15. **Connecting:** look up DNS again for every reconnect, and split the connect
    timeout across the addresses found, as the updater has done since 0.3.2. (H15)
16. **Your own clock shows the smaller of** your local time left and the relay
    deadline minus the estimated one-way delay. A slow link then never shows time you
    do not have. (H16)
17. **Hooks for testing.**
    - `transport.rs` takes a connector (tokio + rustls in the app, turmoil in tests).
    - The session gets its monotonic and wall clocks passed in.
    - A cargo feature `online-test` allows a loopback relay address and short timers.
      Like `update-test`, a test makes sure no release build ever has it on.
    - `online/` uses no `tokio::sync::Mutex`, checked by a script.

---

## 1. Words used

- **seq:** a frame's number in its direction and game, from 1. A sync has seq 0.
- **ack:** the highest seq received in order from the friend, carried by every frame.
- **receipt:** the relay's answer to a sealed frame: its stamp `T`, whether the
  friend was `here` or `away`, and a MAC.
- **pending:** one of my sequenced frames that the friend has not acked yet.
- **D:** the deadline of the side to move: `T_prev + left + LAG` (design §6).
- **`complete_until`:** the relay time up to which I hold every frame my friend had
  stamped ([§4.4](#44-completeness)).
- **unconfirmed stamp:** the stamp of one of my frames that I resent without its
  receipt, until the friend tells me which stamp it holds.

## 2. Failure catalogue

Test layers are listed in [§6.1](#61-layers):

| Code | Layer |
|---|---|
| U | units |
| S | sans-IO simulation |
| P | proptest state machine |
| T | turmoil |
| W | workerd |
| I | integration with `wrangler dev` and a chaos proxy |
| F | frontend units |
| B | browser |
| R | real app |
| N | netem by hand |
| M | manual |
| Z | fuzzing |

### 2.1 Network

| # | Failure | The app must | Proved by |
|---|---|---|---|
| N1 | Clean drop (close frame or TCP reset) | Show "Reconnecting…", resume with the ticket, and resend pending frames with their receipts. The friend sees "away". | S cut; T crash; I proxy `reset`/`close`; R proxy cut right after a move |
| N2 | **Half-open TCP**: the other end vanished, with no FIN or RST | Find it with the pong deadline: within 35 s when idle, within 15 s after sending (receipt deadline 5 s, then the pong deadline). Then reconnect. Linux keeps retransmitting for at least 924.6 s before it reports an error (V), and writes succeed meanwhile (E). | T `partition_oneway` (E); I proxy stall in both directions; N netem `loss 100%` (E) |
| N3 | NAT rebinding or an IP change | The old TCP connection is dead: handle it as N2 and resume on a new connection. The relay closes the old seat with 4001; that seat is already dead. | T partition, then a new connection; I proxy drops upstream silently; M switch Wi-Fi |
| N4 | Wi-Fi to a phone hotspot | As N3, plus fresh DNS and maybe IPv4 instead of IPv6. Look up the name again and try each address with a split timeout. | U resolver whose first address is blackholed; M |
| N5 | Captive portal (hotel, airport) | A TLS error for a certificate that does not match means "This network may need you to sign in. Open a web page, then Retry." The game keeps trying to reconnect. | I local TLS relay with a wrong certificate, and one answering HTTP 302; B the message |
| N6 | Only an HTTP proxy is allowed out | The version gate (reqwest) may pass through the proxy while the WSS connection fails (A). Say that online play cannot use a proxy yet. | I `HTTPS_PROXY` set, relay reachable only through the proxy |
| N7 | High latency and jitter (geostationary satellite: 600 ms+) | Charge `think + max(0, RTT − 0.5 s)`, exactly by the formula. No false "connection lost" (10 s ≫ RTT). Own clock as change 16. | F formula; S/T 300 ± 200 ms each way; I proxy `latency`; N netem 600 ms; M |
| N8 | Burst packet loss | TCP stalls (head-of-line) for up to seconds: "Sending your move…", then normal. Nothing applied twice. A stall over 10 s means reconnect. | N netem loss bursts; I proxy stall 2–15 s; T `hold`/`release` |
| N9 | Asymmetric link (one direction dead) | Pings unanswered, so reconnect. The friend's view uses liveness (change 10). | T `partition_oneway` each way; I proxy one-way blackhole |
| N10 | Data cut into tiny pieces | WebSocket frames are put back together (tungstenite does it). Nothing changes. | I proxy `slicer` 1 byte at a time |

### 2.2 Device

| # | Failure | The app must | Proved by |
|---|---|---|---|
| D1 | Sleep and wake | Timers do not run during sleep, and Rust's `Instant` stops on Linux and macOS (V). On wake: notice the wall/monotonic jump, ping at once, and treat the relay-time estimate as stale until a fresh stamp arrives. The floor `elapsed − LAG` charges the sleep. | S (monotonic stops, wall jumps, no timers fire); T host frozen; R `SIGSTOP`/`SIGCONT` the app (a freeze, not a sleep); M lid closed |
| D2 | Wall clock jumps (NTP, manual change, daylight saving) | Nothing changes. Game logic never uses the wall clock, and the date in the PGN comes from the relay's stamp (the time in the Games list, when the game was last saved, is this computer's). | U session with the wall clock moved ±1 h; F `Date` jumps while `performance.now` runs evenly |
| D3 | App killed or crashing mid-save | The session file is written atomically: temp file, fsync, rename, fsync of the folder. On restart: "Return to your online game". Nothing unsaved is ever sent or acked. | U failpoints: a child process killed at each step, then reopened; S crash = back to the last save; R `kill -9`, then restart on the same folder |
| D4 | Power cut after a send, and the rename lost by the disk | Fsync prevents it. If a disk lies, the friend's hash or stamps show a frame of mine I do not have: stop, saved unfinished, never loop. | S "last save lost after send" |
| D5 | Two windows, or two copies of the app, on one seat | The lock file makes the second copy say "This online game is open in another 8th Rank window" and not connect. 4001 never reconnects. After 0.9.9 a second copy does not open at all (`src-tauri/src/one_copy.rs`); this lock still keeps 0.9.9 and older out. | U two processes take the lock; R two apps on one data folder; I two clients with one ticket |
| D6 | Disk full or read-only data folder | If saving fails, the move is not sent, and the player is told so. Saving is tried again at the next action. | U fake file system with errors |
| D7 | An update during a game | Installing waits (design §11). The relay accepts the previous protocol for 12 h. | B update dialog during a game; R two builds |
| D8 | App closed mid-game | "Leave the game?" On the next start: return within the room's 12 h. | R `restartApp` |

### 2.3 Relay

| # | Failure | The app must | Proved by |
|---|---|---|---|
| R1 | Hibernation: memory dropped, sockets kept | Nothing is lost. The last stamp and the rate bucket live in the socket attachments (contract ✓). | W `evictDurableObject(stub)` after **every** message of a whole game; I real idle of 11 s (E: `wrangler dev` hibernates) |
| R2 | Eviction or restart: sockets closed (1001 or 1006) | Resume with the ticket. Resends keep their stamps through their receipts, and the floor (change 6). | W `evictDurableObject(stub, {webSockets: "close"})`; I stop and restart `wrangler dev` (E: clients see 1006); S/T relay restart |
| R3 | A deploy: old code keeps running until it hibernates, then new code reads its attachments (V) | Attachments carry a version, and both versions read each other's. | W fixtures of the last release's attachments; I restart on the next version mid-game |
| R4 | Rate limits | 4429 (per address): wait at least 60 s; a game keeps trying. 4400 `too-fast`: never from an honest app (change 8). | P send schedule within the bucket; W bucket; I 4429 |
| R5 | Daily cap or request budget reached (4503) | New games: show the message with `opensAt`. A resume is never refused by the budget. Budget unreachable: 4500 for new games only. | W cap = 1 with a game running: resume works, create gets 4503; B the message |
| R6 | Cloudflare outage, or the daily limit hit (error 1027) | Any failed connect or non-101 answer means "server unavailable". Keep reconnecting with backoff until the room's 12 h are over. Time runs and is charged to the side to move. | I proxy refuses connections for minutes, or the relay answers 500, 429 or an HTML page; S 12 h outage |
| R7 | Every close code | The contract's table (§7), plus: 1000–1015 handled by class (V: IANA list); an unknown 4xxx is an error, resumed once. | U every code → one action; W/I each code produced for real |
| R8 | The relay keeps a dead socket as "here" | Receipts say `here` but nothing arrives. The friend's liveness warning appears after 45 s, and the resend comes on `peer here` when they resume. | T, I |

### 2.4 Protocol

| # | Failure | The app must | Proved by |
|---|---|---|---|
| P1 | Duplicates (resends, two copies) | Drop by `(sender, seq)`. The same seq with different bytes is a protocol error: stop, never loop. | S; F fast-check; P |
| P2 | Frames out of order (across connections) | Buffer by seq (window of 32); apply moves by ply. | S; F |
| P3 | Replays: an old frame, or one from another room, game or direction | Decryption (AEAD) fails, or the frame is a duplicate. Receipts are bound to the session (contract ✓). | U frames; W a receipt from an earlier session |
| P4 | Gaps | A sync shows the gap and the resend comes at once. While connected, never wait longer than 10 s for one. | S drop one forward; T |
| P5 | Simultaneous actions: resign / flag / move / draw accept / abort; rematch races | Stamp order decides; the result is final only when complete (change 3). | F golden vectors for every pair, in both stamp orders; S the same races with delivery delays, and the result never flips after it is final |
| P6 | Version mismatch | The URL version gives 4426. A different protocol or rules version in `hello`: both stop before the game: "Your friend's app is a different version. The older one must update." | U; R two builds, one with the next protocol |
| P7 | **Lost receipt** | Resend without the receipt only on a new connection; the stamp stays unconfirmed until a sync confirms it; moves by ply. | S named regression: [the false "illegal move"](#h4-moves-sorted-by-stamp-can-stop-a-good-game) |
| P8 | Out-of-range numbers | The relay refuses seq ≥ 2⁵³ (contract ✓). The receiver ignores seq > ack + 32 and does not ack it. Pending ≤ 16. Plies fit `u16`. | U; Z |

### 2.5 Concurrency and deadlocks

| # | Failure | The app must | Proved by |
|---|---|---|---|
| C1 | **Both wait for each other's move** while one move is lost | Three ways out, each enough alone: the friend's sync shows the gap; the resend timer; the resend on `peer here`. | S with each one switched off in turn, then all on |
| C2 | Resend storms (both waiting on acks) | Each frame at most once every 2 s; at most 4 a second. A sync answers a sync only when there is a gap. | S messages per game have a fixed upper bound |
| C3 | Reconnect storms (the relay restarts under thousands of rooms) | Backoff with jitter ×0.5–1.5, at most 10 s apart. | U the backoff schedule over many seeds |
| C4 | A `tokio::sync::Mutex` held across `.await` | One actor task per game owns the session and both halves of the socket; no locks are shared. clippy's `await_holding_lock` (group `suspicious`, so denied by `-D warnings`) covers std and parking_lot only (V); a script refuses `tokio::sync::Mutex` in `online/`. | the check script; T a stuck writer must not delay pings, receipts or commands by more than 100 ms |
| C5 | Backpressure | The writer queue is bounded (64): full means the connection is broken, so reconnect. The Tauri channel delivers in order (V). A closed window does not stop the actor. | T small `tcp_capacity` and `hold`; U |
| C6 | Tauri commands re-entered | Commands are messages to the actor, each with an action id. A double-click makes one action. Leaving during a send, or resuming while already reconnecting, opens no second socket. | IPC tests on the mock runtime, with commands called at the same time |
| C7 | Frontend store races | The store derives everything from Rust's snapshots, each with a version number (older ones ignored), plus the player's own unsent actions. | F fast-check interleavings |
| C8 | Slow fsync (tens of ms to seconds) | Writes run in `spawn_blocking`. While one runs, pings and receipts are still handled. | T/U a fake disk that takes 2 s per write: no pong timeout |

### 2.6 Liveness

| # | Property | Why it holds | Proved by |
|---|---|---|---|
| V1 | Every game ends, or stays resumable until the room's 12 h are over | Every waiting state has a timer or a player action that leads out ([§4.2](#42-timers)). The 12 h end closes everything. | S: after a healthy final stretch, both apps are in sync; P invariants |
| V2 | Nothing loops for ever | Every repeating action has a rate limit and the 12 h bound. | S message counts; S a 12 h outage ends with "the game could not be finished" |
| V3 | A final result never changes | Change 3 | S/F record every result shown |

## 3. Holes in §6 and §8, and their fixes

Each hole has a scenario and a fix written as a change to the design.

### H1. Sequenced syncs deadlock or flood

*Scenario:* if a sync takes a seq, a sync lost with a dead connection leaves a gap.
"Frames that arrive after a gap wait until the gap is filled", so every later frame
waits for ever, unless syncs are saved and resent. If they are, a friend away for an
hour piles up about 120 pending syncs. Resent at once after the reconnect, they pass
the relay's burst of 20, the socket closes with 4400, the app resumes and sends them
again.

*Fix (§7, §8):* "`sync` has sequence number 0. It is not part of the log, not saved,
not acknowledged, not resent and not buffered. A newer sync replaces an older one."

### H2. The log hash compares different things

*Scenario:* "SHA-256 of the sender's ordered event log" covers frames the receiver
may not have yet, so the hashes differ whenever a frame is in flight. Every sync
then looks like a gap.

*Fix (§7):* "`log_hash` and `plies` cover a cut: the sender's frames `1..own_upto`
(the highest of its frames the receiver has acked, as far as the sender knows) and
the receiver's frames `1..ack`. Each event is hashed as `sender ‖ seq ‖ stamp ‖
SHA-256(plaintext)`, in `(sender, seq)` order. The receiver always holds both sets,
so it can compare. When they match, every stamp in the cut is confirmed."

### H3. A flag or abort decided before the facts are in

*Scenario (realistic):*
1. A's laptop sleeps.
2. B moves at `D − 1 s`. The receipt says `peer: away`, so the frame was not
   delivered.
3. A wakes after `D`. Its estimate says B's flag has fallen, and it sends a claim.
4. The relay stamps the claim, `T > D`, before B's resend (stamped `D − 1 s`, through
   its receipt) arrives.
5. A shows "You won on time". B's move then arrives and contradicts it.

The same happens to abort, which depends on the friend *not* having moved, and to
resign races ("who resigned first").

*Fix (§6, §8, §9):* "Rust keeps `complete_until`. It moves forward (see
[§4.4](#44-completeness)) when:

- (a) a frame or sync from the friend stamped `τ` arrives, and the app holds all
  the friend's frames up to that frame's seq or its `sent_hi`; or
- (b) a relay message stamped `τ` arrives on a socket that has been open, with no
  break, since a time already complete.

`log.ts` gets `complete_until` with the log:

- A flag falls when `complete_until ≥ D` and no move by the side to move is
  stamped before `D`.
- A result is final when `complete_until` has passed the event that ended the game
  and none of my own stamps is unconfirmed. Until then it is shown as waiting for
  confirmation."

The common case stays instant. An app that stayed connected gets (b) from every
receipt. A friend who closed the laptop and never came back still loses on time,
provided I stayed connected.

`flag-claim` is no longer needed as a log event. When my estimate passes `D` and
`complete_until < D`, I send a sync marked "deadline probe". Its receipt moves
`complete_until` past `D`.

### H4. Moves sorted by stamp can stop a good game

*Scenario:*
1. B sends its move (seq 5). The relay stamps it `T1` and forwards it.
2. B's connection drops before B gets the receipt.
3. A replies at once, stamped `T3 > T1`.
4. B reconnects and resends seq 5 without its receipt, so the relay stamps it again:
   `T2 > T3`.
5. On B's side its own move sorts after A's reply. That reply is then "a ply ahead",
   and the draft `log.ts` calls it illegal.

A carries on and B stops: the two apps now disagree about a normal game.

*Fix (§8, §9):* "Moves are applied in the order of their `ply` field; a move waits
for the plies before it. Stamps only time the clocks and place the other events
between moves. `elapsed = max(0, T_move − T_prev)`." The scenario becomes a named
regression test in `log.test.ts` and in the simulation.

### H5. Two stamps for one frame

*Scenario:* the design keeps the earlier stamp and exchanges "the last 8 frames".

- A frame can be older than 8.
- The sender cannot tell which of its stamps differ.
- The peer's word is taken without any check.

*Fix (§8):*

- "The receiver's copy wins: it is the first copy delivered, and so the earliest
  stamp.
- A frame is resent without its receipt only on a new connection. While the
  connection it went out on is alive, wait for the receipt.
- Such a frame's stamp is *unconfirmed*. A sync's `want_from` asks for the stamps
  the friend holds from that seq, and the answer comes in `stamps_from`/`stamps`
  (16 per sync).
- An adopted stamp `S` for my frame `n` must satisfy all of these:
  - `S ≤` my own receipt's stamp, if I have one;
  - `S >` the stamp of my frame `n − 1`;
  - `S >` the stamp of the friend's frame that frame `n` acknowledged.
- Anything else is a protocol error: the game is saved unfinished, with 'Your
  friend's app sent something that is not valid'."

A modified app could still report an earlier stamp within those bounds. That makes
the other player's move look faster, so it costs the liar time; this is the design's
own argument, now with bounds.

### H6. Stamps can go backwards after eviction

*Scenario:*

- Within one object's life, stamps rise by the `+1` rule, and across hibernation by
  the attachments (contract ✓).
- After an eviction, every socket is closed, so that memory is gone. A new instance,
  perhaps on another machine, may read a slightly earlier `Date.now()`.
- Elapsed time could then be negative, and events could swap order.

*Fix (§5.3):* "Receipts and forwarded frames carry `floor = T ‖ HMAC(secret, 'floor' ‖
room ‖ session ‖ T)[0..16]`. A forwarded frame becomes 8 + 16 + 588 bytes. `resume`
may carry the highest floor the app holds, and the relay raises its last stamp to it.
Elapsed time is clamped at 0." Clocks differ by milliseconds at most (A), so this is
cheap insurance, not urgent.

### H7. The session file and what was sent

*Scenarios:*

- A crash after the file is written but before the send is fine: the frame is sent
  on restart and stamped then.
- But the ack in a sent frame can be higher than what was saved. If A acks B's move
  and then crashes before saving it, B stops resending and A has lost the move. Then
  both wait for each other for ever.
- If a frame were sealed again after a restart (a new random nonce), its bytes would
  differ. The receipt then no longer matches, and the peer sees "same seq, different
  bytes" and ignores it for ever.

*Fix (§8, §12):*

- "A received frame is saved before any frame or sync acknowledges it.
- Pending frames are saved as their 588 sealed bytes and never sealed again.
- The file is written to a temporary file, fsynced, renamed over the old one, and
  then its folder is fsynced.
- The receipt is saved when it arrives. If it is lost in a crash, the frame is
  simply resent without it (H5)."

### H8. Two copies of the app on one seat

*Scenario (0.9.9 and older; since then a second copy does not open, see
[architecture.md](architecture.md#one-copy-at-a-time)):* two copies can run on one data
folder. Both resume the seat, each closes the other with 4001, and if they reconnect
on 4001 this never stops. Both also write the same file.

*Fix (§10, §12):*

- "On start, the online code takes `File::try_lock` (stable since Rust 1.89, V) on
  `online-session.lock`. It locks that separate file, not the session file: on
  Windows the lock is `LockFileEx` and would block replacing the file.
- A second copy gets `WouldBlock`, does not connect, and says the game is open in
  another window.
- 4001 never reconnects by itself (contract ✓)."

### H9. Resends against the rate limit

*Scenario:* the relay closes a socket after 20 quick messages (contract §2). An app
coming back with many pending frames loops: resend, closed, resume, resend.

*Fix (§8):*

- "At most 16 pending frames; a 17th action waits, with 'Sending…'.
- Resends are sent at most 4 a second, and the same frame at most once every 2 s.
- The app runs the relay's bucket itself (20, then 5 a second) and waits for a token
  instead of sending.
- At most one deadline probe a second, and at most 3 for each deadline."

### H10. Acks arrive late, so "delivered" is unknown

*Scenario:* acks ride on the friend's next frame. During a long think that can be
minutes, so the design resends after 35 s, and the player cannot see whether the
move arrived. The owner wants to see that nothing was missed.

*Fix (§8):* "A receiver that got a sequenced frame and has sent nothing since sends a
sync after 5 s (the *owed ack*). The sender resends the oldest unacked frame 10 s
after a `peer: here` receipt, then 20 s, then every 30 s (±20%)." This costs about one
extra incoming message for each move made after a think of more than 5 s. Measure it
in the simulation and add it to the budget's estimate (A7).

### H11. A dead friend looks alive

*Scenarios:*

- The relay learns that a socket died only when the connection closes. A friend
  whose laptop lid closed can stay `here` for minutes, and their frames go nowhere.
- After waking, the app's own timers carry on as if no time had passed, so the next
  ping is up to 25 s away.

*Fix (§5.2, §10):*

- "No receipt within 5 s of a send means ping now.
- A wall/monotonic jump of more than 2 s (checked every second) means ping now and
  treat the relay-time estimate as stale. No deadline probe is sent on a stale
  estimate.
- No frame from the friend for 45 s while the relay says `here` shows 'Your friend's
  connection seems lost (0:45)'.
- The relay-time estimate comes from the receipt with the shortest round trip among
  the last 8, the way NTP picks its best sample. It is reset after a wake."

### H12. The same protocol, but different rules code

*Scenario:* a patch release changes `log.ts`, say a fix in the flag-and-draw logic,
without changing the protocol. An old app and a new one then reach different results
from the same log. The version gate makes this rare, but a release can land between
the two friends' checks.

*Fix (§7, §11):* "`hello` carries `rules`, a number. Both apps must have the same one.
A golden-vector test (hand-written from the FIDE Laws) fails when an outcome changes
and `rules` did not go up."

### H13. Rematch races

*Scenario:* both press Rematch at the same moment, or one offers just as the other
leaves. Frames of game n+1 can also arrive before game n's last frames.

*Fix (§9):*

- "Two `rematch-offer`s with no decline between them count as accepted.
- `rematch-accept` carries the old game's final log hash, and a mismatch means no
  rematch and an error report.
- Frames of game n+1 are buffered (at most 32) until the accept is applied.
- Game n's pending frames are still resent until they are acked."

### H14. The attempt limit lives in relay memory

*Scenario:* the attempt count is kept in the creator's socket attachment. It
survives hibernation, but not an eviction or the creator's reconnect from an emptied
room ("starts again from the ticket", contract §5.1). That could allow more than
three guesses.

*Fix (§4):* "The creator's app counts `peer joining` notices in its saved state and
burns the code after 3."

### H15. The first address does not answer

*Scenario:* 0.3.2 fixed exactly this for update checks (one of GitHub's addresses
did not answer from the owner's network).

*Fix (§5.1):* "Look up the relay's name again at every reconnect, and split the
connect timeout across the addresses, as the update check does."

### H16. Your own clock can show time you do not have

*Scenario:* on a link with a round trip over 0.5 s, the relay's deadline comes before
your local clock reaches zero. You see 0.4 s left and lose on time.

*Fix (§6, display):* "Your own clock shows the smaller of your local time left and
`D − estimated one-way delay − estimated relay now`."

The one-way delay is measured for each frame against the relay-time estimate (`up`,
§6), so a link that turns slow counts from the first frame sent on it.

### Checked and fine

- **Seq overflow:** `u64` per direction and game, below 2⁵³ for the relay. At 5
  frames a second for 12 h that is 216,000. The receiver's window (H9, P8) makes a
  hostile huge seq harmless.
- **A sync sent during a reconnect** is lost harmlessly (H1). `resumed` and
  `peer here` each start a fresh sync.
- **Both apps resending at once** (after a relay restart): duplicates are dropped by
  seq, and each frame is resent at most once every 2 s, so it settles in one round.
- **Lost acknowledgements:** acks add up, every frame and sync carries one, and the
  owed-ack sync repeats it.
- **Think time during sleep:** `Instant` does not count suspend on Linux and macOS
  (V); Windows is not documented (A). Either way the formula's
  `min(elapsed, max(think, elapsed − LAG))` bounds it, and both apps compute the same.

## 4. The backup sync

The owner's request: a backup scheduler, so that on a weak connection we can still
see that nothing was missed. Two facts make it simple:

- **A move is safe once its receipt arrives.** It then has its stamp, and it will be
  resent with that stamp until the friend's app has it.
- **Nothing about the game is ever given up while the room lives.**

### 4.1 What each app keeps, per game

- **Mine:** every sequenced frame with its sealed bytes, its receipt (if any), and
  whether its stamp is confirmed.
- **The friend's:** every frame received in order up to `ack`, and a buffer for
  `ack + 1 … ack + 32`.
- `peer_ack` (the friend's ack of mine), `peer_sent_hi`, `complete_until`, and the
  relay-time estimate.

All of it is in the session file except the buffer and the estimate.

### 4.2 Timers

| Timer | Starts when | Value | When it fires | Stops when |
|---|---|---|---|---|
| Ping | connected | every 25 s | protocol ping, then the pong deadline | disconnected |
| Pong deadline | a ping is sent | 10 s | connection lost, reconnect | a pong or any message arrives |
| Receipt deadline | a sequenced frame is sent | 5 s | ping now | the receipt arrives |
| Resend | a receipt says `peer: here` | 10 s, 20 s, then 30 s, each ±20% | resend the oldest unacked frames (≤ 4 a second) | the ack covers them |
| Owed ack | a friend's frame is received and saved, and I have sent nothing since | 5 s | sync | I send anything |
| Heartbeat | I send anything | random 15–30 s | sync | – |
| Deadline probe | my estimate passes `D` + 200 ms while `complete_until < D` | then every 1 s, at most 3 | sync marked "deadline probe" | `complete_until ≥ D` |
| Reconnect | the connection is lost | 0.5, 1, 2, 4, 8, then 10 s, each ×0.5–1.5; after 4429 at least 60 s; back to the start after 30 s connected | connect, then `resume` | the room's 12 h end, or 4001, 4403, 4409, 4410 |
| Friend liveness | a frame from the friend | 45 s | "Your friend's connection seems lost" | a frame from the friend |
| Sleep check | every 1 s | wall − monotonic > 2 s | ping now; the estimate is stale | – |

These also send at once, limited to one sync every 2 s:

- **after `resumed`:** a sync, then the pending frames;
- **after `peer here`:** the pending frames, then a sync;
- **when a frame or sync shows a gap:** the missing frames, or a sync that shows the
  gap.

### 4.3 What a sync carries

**Plaintext header** (design §7): type `sync`, flags, `ack`, and `plies` and
`log_hash` over the cut (H2).

**Body:**

| Bytes | Field |
|---|---|
| 0–7 | `sent_hi`: my highest seq sent in this game (0: none) |
| 8–15 | `own_upto`: my frames `1..own_upto` are in the hash |
| 16–23 | `want_from`: "send me the stamps you hold for my frames from this seq" (0: no) |
| 24–31 | `stamps_from`: the seq of the first stamp below (0: none) |
| 32 | `n`: number of stamps, 0–16 |
| 33–160 | `n` × `u64` stamps (0 = "I do not hold that frame") |
| 161 | reason bits: 1 heartbeat, 2 owed ack, 4 gap seen, 8 after a (re)connect, 16 deadline probe |
| 162–219 | zeros |

### 4.4 Completeness

`complete_until` moves forward, never back, by two rules. Both depend on the relay
handling one event at a time, and on each socket delivering in order. The relay's
tests pin that order: `stampOrder` (workers/online-relay/test/scenarios.ts, on the
model and in workerd) checks that each seat gets the relay's messages in stamp order,
and test/order-model.test.ts runs it again with signatures finishing newest first,
which only a room handling two events at once would notice. The simulator's `late`
fault breaks the order on purpose; with it, a window can show a result as final too
early (#69). So the window-replay sample (`simTraces.test.ts`) is made without `late`,
and the Rust simulation keeps it to check that both apps still end every game with
the same game.

- **(a) From the friend's word.** A frame or sync from the friend stamped `τ` arrives,
  and I hold every friend frame up to its seq or its `sent_hi`. Then
  `complete_until = max(complete_until, τ)`. A friend frame with a higher seq was
  sent later, so it reached the relay later and has a later stamp. That holds across
  connections too: once a newer socket has resumed, the relay drops what the old one
  still carries (4001).
- **(b) From an unbroken socket.** Socket `s` was taken at relay time `R_s` (the
  `now` of `resumed`, or the game's `started`). If `complete_until ≥ R_s`, every
  relay message on `s` stamped `τ` gives `complete_until = τ`. While `s` is open,
  the relay forwards every frame it stamps from the friend to `s`, in order.

After a reconnect, (b) applies only once (a) has closed the gap. The friend's resends
come with their original stamps, then a frame stamped after `R_s`. (Built in
`Session::horizon`; until 0.7.1 it left out "once (a) has closed the gap", G2. A
rematch's frames all come after one of ours of the game before, so a socket taken
before those were stamped needs no wait: `Session::begun_after`.)

### 4.5 Gaps: found and repaired

| Seen | Done |
|---|---|
| A frame with seq > `ack + 1` | Buffer it if it is within 32; send a sync marked "gap seen" at once. |
| A frame with seq > `ack + 32` | Drop it, do not ack it; the sender will resend it. |
| `peer_sent_hi > ack` (from a sync) | A sync marked "gap seen". |
| `peer_ack` < my highest sent, and the missing frames' receipts are over 2 s old | Resend from `peer_ack + 1`, with receipts, ≤ 4 a second. |
| Hashes differ at the same cut | Set `want_from` to my lowest unconfirmed seq (or 1), and send the stamps I hold for the friend's frames from their lowest unconfirmed one. |
| Stamps all confirmed and the hashes still differ, or the same seq with other bytes | A bug: stop, save unfinished, offer an error report. |

A sync never answers a sync unless it shows a difference, and each answer removes
one. So syncs cannot ping-pong for ever.

### 4.6 Giving up

Never, while the game is on and the room lives (12 h after `started`). After that
the tickets fail (4410), and the game ends as **"could not be finished"** with its
moves saved; a result already final is kept. If the player leaves, pending frames
stay in the session file, and the next start offers to return.

### 4.7 What the player sees

| Stage | Shown |
|---|---|
| Move made, not yet stamped | The move on the board, slightly faded. After 300 ms: "Sending your move…" |
| No receipt after 5 s | "Sending your move… (slow connection)" |
| Connection lost | "Reconnecting… Your move will be sent." (or "Reconnecting…" with nothing pending) |
| Receipt | The move solid; a small "Sent" |
| Receipt says `away` | "Sent. Your friend is away; their app will get it when they are back." |
| Acked | "Your friend's app has your move" |
| Friend quiet 45 s while "here" | "Your friend's connection seems lost (0:45)" |
| Result not yet complete | "Your friend's time ran out. Waiting for their app to confirm…" (or the same for resign or abort) |
| Gap repaired | Nothing |
| Unrepairable disagreement | "The two apps disagree about this game. It has been saved unfinished." with Send report |
| Room's 12 h over | "This game could not be finished. It is saved in Games." |

### 4.8 Invariants, and why they hold

1. **No move is lost silently.**
   - A move is saved before it is sent (H7), and it stays pending until it is acked.
   - It is resent while the room lives: there is no give-up, and three independent
     triggers (C1).
   - The receiver saves before it acks.
   - So a move can be lost only when the room ends, and that ending is shown.
2. **No move is applied twice.**
   - Events are a set keyed by `(sender, seq)`.
   - Copies of a frame have identical bytes, because it is never sealed again.
   - At most one move per ply counts: the first in the log's order.
3. **Both apps reach the same log.**
   - Every frame is delivered eventually (1, with the connection back).
   - Its bytes are the same on both sides.
   - Its stamp becomes the receiver's copy on both sides (H5).
   - The order is a fixed function of the set.
   - The cut hash proves it: when the hashes match, the logs are equal up to the cut.
4. **The clocks agree.**
   - Clocks are a pure function of the log in integer milliseconds.
   - Both apps compute them with the same `log.ts`, and `rules` is checked in `hello`.
   - Equal logs give equal clocks. The displayed clocks are estimates and can differ
     slightly; decisions use only the log.
5. **A final result never changes.** It is final only when nothing earlier can still
   arrive (`complete_until`, 4.4) and none of my own stamps can still move (H5).
   Anything that arrives later is stamped later.
6. **Nothing loops.** Every repeating action has a rate limit (4.2, H9). Syncs answer
   only differences (4.5). The 12 h end stops the rest.

## 5. Test tooling

Versions from crates.io and npm on 2026-12-12 (V, S19). All are dev-only. Their
licences (MIT, Apache-2.0, ISC, NCSA) are compatible with GPL-3.0.

| Tool | Version, licence | Use? | Why |
|---|---|---|---|
| `turmoil` | 0.7.2 (2026-04-24), MIT | **Yes**, dev-dependency | Deterministic network on one thread, for the real transport code: `hold`/`release`, `partition`/`partition_oneway`, `crash`/`bounce`, latency and loss per link, `rng_seed` (V). tokio-tungstenite runs on its TCP (E2). |
| `madsim` | 0.2.34, Apache-2.0 | No | Needs `RUSTFLAGS="--cfg madsim"`, tokio renamed to `madsim-tokio`, and patched forks of getrandom and quanta (V). With a sans-IO session, turmoil plus our own simulation covers the same ground. |
| tokio `test-util` | tokio 1.54.1, MIT | **Yes** | `start_paused` for timers on in-memory `tokio::io::duplex` streams. It needs the current-thread runtime, and the clock jumps to the next timer whenever nothing is ready (V), so never combine it with real sockets. |
| `proptest` + `proptest-state-machine` | 1.12.0 and 0.9.0, MIT/Apache-2.0 | **Yes** | Random sequences of player actions and faults against an ideal-channel model, with invariants after every step. Failures shrink to the shortest sequence and are saved with their seed (V). It runs sequences only, which suits the sans-IO session. |
| `loom` | 0.7.3, MIT | Not now | It explores thread interleavings of code that uses loom's own types (V). With one actor per game there is no shared memory to explore. Use it only if `online/` ever gets its own lock or atomic structure. |
| toxiproxy | Go, MIT; a separate server with an HTTP API on port 8474 (V) | No | An outside service to install on three systems. We write its faults ourselves (below). |
| Our own chaos proxy | – | **Yes** | One for Rust tests (tokio) and one for real-app tests (`node:net`), with the same faults: latency with jitter, bandwidth, `slow_close`, `timeout`, `reset_peer`, `slicer`, `limit_data` (toxiproxy's list, V), plus stall in both directions (half-open), a one-way blackhole and refusing connections. Seeded, and controlled from the test. |
| `@cloudflare/vitest-pool-workers` | 0.23.0 (2026-10-07), MIT | **Yes, in its own package** | Its `peerDependencies` say `vitest ^4.1.0`, but the root uses Vitest 5.1.2 (V). `workers/online-relay` gets its own package with Vitest 4. It has `evictDurableObject(stub)`: hibernate, with sockets kept and memory gone. With `{webSockets: "close"}` it evicts and closes the sockets. It also has `abortAllDurableObjects` and `runInDurableObject` (V: the package's `types/cloudflare-test.d.ts`). |
| `wrangler dev` | wrangler 4.173.1 (Miniflare 5.20261208.1), MIT/Apache-2.0 | **Yes**, integration | It **does hibernate** an idle object after about 10 s: 7 s idle kept the instance; 11.5 s and 15 s ran the constructor again, memory was gone, the attachment and socket were kept (E1). Stopping it gives clients 1006 (E1). Hibernation in tests: one or two real 11 s waits; the rest through `evictDurableObject`. |
| Two apps with `tauri-driver` | the installed tauri-driver and WebKitWebDriver | **Yes** | Two drivers side by side work (E3; A8 resolved): ports 4460/4461 and 4462/4463 in the experiment, each with its own `EIGHTH_RANK_DATA_DIR` and `XDG_DATA_HOME`, in one private D-Bus session; both engines ready in 3 s. In the suite: 4460/4461 and 4462/4463 (`e2e-app/online.ts`, `AppDriver` in `driver.ts`). |
| Linux network namespaces + `tc netem` | util-linux 2.39.3, iproute2 | **By hand only** | `unshare -rn` gave a private network with `tc netem` and per-port filters, without root (E4). But this session runs under an AppArmor profile that allows user namespaces. Stock Ubuntu 24.04 puts unconfined processes under `unprivileged_userns`, which denies capabilities, so `tc` would fail. GitHub's ubuntu-24.04 runners were reported failing `unshare` (V, issue 10443, 2024). Not in CI: sudo is root. Use it by hand for real packet loss and TCP retransmission, which a proxy cannot fake. |
| `cargo-fuzz` + `libfuzzer-sys` + `arbitrary` | 0.13.2, 0.4.13 ((MIT/Apache-2.0) AND NCSA), 1.5.0 | **Yes**, weekly | Needs nightly (it uses `-Z` sanitizer flags). Runs on Linux x86-64, macOS and Windows (MSVC ASan), not on aarch64 Linux (V). Targets: `frame::open`, message decoding, control JSON, codes, tickets, `session.handle(bytes)`. A crash becomes a unit test. |

## 6. The test plan

### 6.1 Layers

| Layer | What it covers | Runs |
|---|---|---|
| **U** Rust and TS units | Codes, frames, keys, message encoding, close-code → action table, backoff schedule, lock file, save failpoints (a child process killed at each step) | `pnpm test:rust`, `pnpm test` |
| **S** sans-IO simulation | Two sessions, the Rust relay model, and a seeded network of per-connection FIFO links. Faults: delays, cuts in one or both directions, half-open, stalls, relay hibernation (memory lost) and eviction (sockets closed), app crash (back to the last save), sleep (monotonic stops, wall jumps), long outages. Random player actions from recorded games (Rust needs no chess rules), random think times. Time passed in, no sleeping. | `pnpm test:rust` |
| **P** proptest state machine | The same parts, as steps against an ideal-channel model. Invariants after every step; failures shrink to the fewest faults. | `pnpm test:rust` |
| **T** turmoil | The real `transport.rs` (tokio-tungstenite, pings, deadlines, backoff), the session, and the relay model as a host. Partitions, holds, latency curves, relay crash or bounce. | `pnpm test:rust` |
| **W** workerd | Room rules, signing, floor, budget, attachments from the last release; `evictDurableObject` after every message of a full game; each close code. | `workers/online-relay` package (Vitest 4) |
| **C** conformance | One list of scenarios run against the Worker (W) and the Rust relay model (S/T), so the model cannot drift. | both |
| **I** integration | The Rust client against `wrangler dev` (its own port and `--persist-to` folder) through the Rust chaos proxy. A real 11 s hibernation, a stop and restart (1006), TLS with a wrong certificate (captive portal), a proxy-only network. | Linux jobs |
| **F** frontend | `log.ts` golden vectors (hand-written from the FIDE Laws: 6.9 flag with no mating material, 9.1.2 offers, every race pair in both orders), `complete_until` gating, fast-check (any delivery order and duplication gives the same game), store races. | `pnpm test` |
| **B** browser | Every message in [§4.7](#47-what-the-player-sees) and design §10, mocked at the bindings. Chromium and WebKit, 900×600 and text ×1.3. | `pnpm e2e` |
| **R** real app | Two built apps, a local relay, a Node chaos proxy per app ([§6.5](#65-real-time-flows-two-real-apps)) | `pnpm e2e:app` |
| **Z** fuzzing | Parsers and `session.handle` | weekly job, by hand |
| **L** live, opt-in | The deployed relay (design §15) | `pnpm online:live` |
| **N, M** by hand | netem in a user namespace; the owner's script ([§6.6](#66-the-owners-script-two-computers)) | by hand |

### 6.2 Checked after every simulated game

1. Both logs are equal: the same `(sender, seq, bytes)` set, every stamp confirmed,
   and equal hashes at the final cut.
2. No `(sender, seq)` is applied twice, and no ply has two moves.
3. Every action the simulated player took is in both logs exactly once, or the
   player was told it came after the end of the game.
4. The same result on both sides, and no final result ever changed. Every result
   shown during the run is recorded.
5. No ack was higher than what was saved at the time. Pending frames stayed ≤ 16.
   Every connection's sends fit the relay's bucket (no `too-fast` without a hostile
   step).
6. **Liveness:** if the fault schedule ends with a healthy stretch of 2 minutes of
   simulated time, then by its end both apps are in sync (nothing pending, nothing
   unconfirmed, `complete_until` past the last stamp). The game is either over or
   waiting for a player.
7. Messages per game stay under a fixed bound (no storm). They are recorded to
   measure the budget estimate (A7).
8. No panic, every frame the right size, and nothing secret in the captured logs
   (code, keys, ticket).
9. For C1, the same games with each recovery path switched off in turn still meet 6.

### 6.3 Scale

| Where | S games | P cases | T games | Other |
|---|---|---|---|---|
| CI, every push (about 2 min for these layers together) | about 2,000 random-fault games plus every regression seed | 256 | 100 | real app: the 7 flows below |
| Nightly or by hand (soak) | 100,000+ | 10,000 | 5,000 | 1 h of two Rust clients through `wrangler dev` with random proxy faults; fuzzing 10 min per target |

The numbers are a starting point. Measure a game's cost first (A), then set the counts
so the CI layer stays near 2 minutes on CI's Linux runner.

### 6.4 Seeds

- **CI uses fixed seeds** (`1..=N` plus `src-tauri/src/online/sim/regressions.txt`).
  The same commit always runs the same games, so a pull request never fails by luck.
- **The nightly soak picks new seeds** (base = the date). Any seed that fails is added
  to the regressions file in the fix that follows. This is how new cases are found
  without making CI flaky.
- **A failure prints one line to reproduce it**, for example
  `ONLINE_SIM_SEED=0x5eed… cargo test --manifest-path src-tauri/Cargo.toml online::sim::replay -- --nocapture`.
  It also writes the whole event trace as JSON lines to the test's folder (kept as a
  CI artefact). proptest saves its shrunk case with the seed in its regressions file.
- Every simulated run owns its relay model, clocks and random number generator.
  Nothing is shared between tests, so each one stands alone.

### 6.5 Real-time flows: two real apps

**Set-up for each test** (nothing shared; stopped by process id afterwards):

- `wrangler dev` on a free port (picked below the system's automatic ports; a start that finds
  one taken tries others), with its own `--persist-to` folder and a test secret.
- Two Node chaos proxies, one per app.
- Two `tauri-driver` pairs: 4460/4461 and 4462/4463.
- Two fresh data folders, each with its own `EIGHTH_RANK_DATA_DIR` and
  `XDG_DATA_HOME`.
- A private D-Bus session.
- The app is built with `online-test`. It then accepts
  `EIGHTH_RANK_ONLINE_RELAY=ws://127.0.0.1:<proxy port>` (loopback only),
  `EIGHTH_RANK_ONLINE_SKIP_GATE=1` and `EIGHTH_RANK_WINDOW_LABEL`. Its timers stay
  real (docs/online-bindings.md, "Test builds"), so a half-open link takes the real
  pong deadline to notice.

**The seven CI flows**, each under a minute:

1. A short game played to mate on both apps. The two entries in Games are equal.
2. A's connection is reset right after A's move. A shows "Reconnecting…", then
   carries on, and B gets the move once.
3. A is half-open for 15 s (a proxy stall). A notices and resumes; nothing is lost.
4. The relay stops and restarts mid-game. Both resume, and the stamps are kept.
5. A is killed with `kill -9`, then restarted on the same folder. "Return to your
   online game" appears, and the game continues and matches B.
6. B's proxy refuses connections while B is on move with little time left. A, who
   stayed connected, gets a final "won on time".
7. A second copy of A starts on A's data folder. It says that 8th Rank is already open.

**By hand (`pnpm online:soak`, `scripts/online/soak.mjs`):** the same set-up, playing games from a PGN list
with random thinks and seeded random faults for an hour. It can also run **two
different builds**, an older and a newer protocol or rules, to check the mismatch
messages and the 12 h transition. The owner said several builds on this computer are
fine.

After every flow, both apps' saved games (PGN) are compared, and screenshots of both
windows are kept when a flow fails.

**Several boards (0.8.0, `e2e-app/onlineBoards.test.ts`; docs/online-multi-game-plan.md
§16):** E1 (A makes three boards, B joins each; moves on each in turn land on their own board
in both apps; the small boards and badges agree), E2 (three apps: A plays two boards with B
and one with C; a chat on one board never shows on another), E3 (A's connection to one room
is cut for 20 s while the others play at their usual pace: only that board shows
Reconnecting, then catches up), E4 (A's network drops every room at once for 10 s, as when
it changes; A moves on one board and B on another meanwhile: every board reconnects by
itself, both moves arrive once), E5 (A closed and opened again with three boards going on:
each reconnects by itself; moves, clocks and chat are as before), E7 (within seconds, a
resignation on one board, a draw agreed on another and a rematch on a third: each result
right on both apps and final in Games; a fourth board untouched), E8 (a one-minute board's
flag falls while the other board is the main one: its small board says so on both apps; the
main board stays), E9 (ten boards: Add board greyed out with its message; the ten keep
playing), E10 (A's window closed with its close button, three boards going: it asks for all
three; reopened, they reconnect and go on), E11 (the board check fails on one board, by the
online-test build's hook: only that board stops, on both apps, and each asks to send a report;
the others go on), E14 (the relay restarts with three boards in play: each app opens every
room again by itself; the games go on with the same clocks on both apps), E6 (chat on two
boards with the same friend at the same moment: each board's chat holds only its own lines;
ending one leaves the other open), E15 (a soak: three apps, ten boards, random legal moves,
single rooms cut at random, seeded by `E2E_SOAK_SEED` and as long as `E2E_SOAK_STEPS`; at the
end every board is the same on both of its apps, with exactly the moves played on it) and a
code waiting for its friend when the app closes (gone after the restart: the friend who types
it is told "This code is not in use", and the game goes on). Calls are in
`e2e-app/onlineVoice.test.ts`: E12 (three apps: A talks to B, pauses B, then talks to C; each
app's microphone has its own pitch, so who hears whom is measured), E13 (voice blocked for a
few seconds with two calls, one on and one on hold: both come back by themselves, the held one
still on hold, nobody accepting again) and the relay restarting during a call (the game and
the call come back by themselves, heard both ways). Boards are told apart by their
default names (the code's first group, the same on both apps), and each pair of apps' logs is
compared per game (`online_test_log` with the game's id). A third app (C) gets the driver
ports 4464/4465. E3 uses the proxy's offline for one room: `offline(seconds, {room})`
resets that room's connections and refuses its new ones (the room is read from the upgrade
request, `/v2/<way in>/<room>`), the other rooms untouched; by hand,
`pnpm online:chaos A offline 20 board 7KQ2`.

### 6.6 The owner's script (two computers)

**Equipment:** computer A, laptop B, a phone with a hotspot, and both on the newest
8th Rank.

**Write down for each step:** the time, the network, what each screen showed, and
anything odd. Take a screenshot when something looks wrong.

**After every step:** open Games on both computers. The game's moves and result must
be the same on both, and they should send the two PGNs if not.

| Step | Do | Expect |
|---|---|---|
| 1 | A creates 5+3 and sends the code by chat; B joins. Play 10 moves. | Both clocks agree to within a second; "Your friend's app has your move" appears after each move. |
| 2 | B switches Wi-Fi off **right after** making a move; on again after 30 s. | B: "Reconnecting…", then normal. A gets the move once. Both boards are the same. |
| 3 | B moves from Wi-Fi to the phone hotspot during A's think. | B reconnects within about 10–35 s. No move is missing or doubled. |
| 4 | A closes the lid for 60 s on A's own move, then opens it. | About 60 s is charged to A's clock, or A has lost on time if it ran out. Both screens agree. |
| 5 | B, on move with under a minute left, closes the lid for 2 minutes. A stays online. | A: "Your friend is away", then "You won on time" (final). B, after opening: "You lost on time". |
| 6 | Both switch Wi-Fi off for 1 minute, then on. | Both reconnect. The game carries on, or ends by the clocks, the same on both. |
| 7 | B makes a move while offline (airplane mode), then reconnects. | "Sending your move…" until back. The move counts from when the relay got it. |
| 8 | A leaves the game (closes the app) mid-game and opens it again. | "Return to your online game", and it continues. |
| 9 | On the same move, A offers a draw while B moves. Later, both press Rematch together. | The draw offer is declined by B's move (or stands, by the order the relay saw). The rematch starts once. |
| 10 | B walks away with the hotspot until the signal is weak, for 5 minutes. | Slow, maybe "Reconnecting…", never a lost or doubled move. |
| 11 | A turns a VPN on, then off, mid-game. | As step 3. |
| 12 | If there is a hotel or airport Wi-Fi with a sign-in page: try to create a game there. | "This network may need you to sign in…" |
| 13 | A opens a second copy of 8th Rank while a game is on. | The second copy says that 8th Rank is already open. |

## 7. Verified and assumed

**Verified from sources**

- turmoil's API and features (S1).
- madsim's set-up (S2).
- tokio's paused time (S3).
- proptest-state-machine (S4).
- loom's scope (S5).
- toxiproxy's toxics (S6).
- vitest-pool-workers: its eviction helpers and its peer `vitest ^4.1.0` (S7).
- Durable Object WebSockets (S8, S9):
  - pings are answered without waking the object;
  - attachments survive hibernation, but not a close;
  - forced updates disconnect sockets;
  - an old version runs until it hibernates.
- cargo-fuzz's requirements (S10).
- `File::try_lock`, stable since Rust 1.89 (S11).
- `Instant`'s clocks (S12).
- Linux `tcp_retries2`: at least 924.6 s, and keepalive after 2 h (S13).
- RFC 5382: NAT idle timeout of at least 2 h 4 min (S14).
- The WebSocket close codes (S15).
- Tauri channels are ordered (S16).
- clippy's await lints: `suspicious`; std and parking_lot only (S17).
- The runner report on `unshare` (S18).
- Versions and licences (S19).
- Local facts:
  - the root uses Vitest 5.1.2;
  - `tokio::sync::Mutex` is used in `engine/`, so a lint for the whole crate would
    not fit;
  - the app has no instance lock;
  - `driver.ts` keeps one driver.

**Checked by experiment**

- E1: `wrangler dev` hibernates, and stopping it gives clients 1006.
- E2: tokio-tungstenite on turmoil:
  - a server that only reads still answers pings;
  - a one-way partition is half-open and caught by a deadline;
  - one seed gives one trace.
- E3: two real apps at once.
- E4: netem in a user namespace, and half-open TCP.

**Assumed (to check)**

| # | Assumption | Check |
|---|---|---|
| A-a | The updater's reqwest honours proxy settings, so the gate can pass where the relay fails (N6) | the I test with `HTTPS_PROXY` |
| A-b | Windows `QueryPerformanceCounter` across sleep | harmless by the formula; R on Windows when it is back |
| A-c | Mobile carrier NAT timeouts are shorter than RFC 5382's, and 25 s pings are enough | live test: a quiet socket for 10 min on a hotspot |
| A-d | Production closes evicted sockets with 1001 or 1006 | both are handled the same; live test |
| A-e | `wrangler dev` answers protocol pings while hibernated, as production does | I: ping after 11 s idle, then check the constructor count is unchanged |
| A-f | GitHub's ubuntu-24.04 runners still restrict user namespaces | does not matter: netem stays by hand |
| A-g | Clocks of Cloudflare machines differ by milliseconds (H6) | the floor covers it for every stamp an app that is back has seen; for the others, coming back takes longer than the difference (#146) |
| A-h | Simulation speed (games per second in debug) | measure before setting the CI counts |
| A-i | What error 1027 looks like for a WebSocket upgrade | any non-101 answer is treated the same |
| A-j | Directory fsync and rename durability on Windows | the failpoint tests cover what can be tested; Windows has no folder fsync |
| A7 | Messages per game with the owed-ack syncs (about 130 + 40) | count in S, then live |

## 8. Many rooms per person: what others hit, and the relay's isolation

Added 2026-12-13 for several online games at once (0.8.0; the multi-game design,
`docs/online-multi-game-plan.md` §6, §7, §9.1, §10.3). One person on up to 10
boards is up to 10 ordinary rooms: each its own Durable Object and WebSocket. The
risk is in networking: something that happens to one room's connection must never
reach, delay or end another room. So this list collects problems other people
reported with Durable Objects, WebSockets, the Rate Limiting binding and game
relays, and says for each whether our relay can hit it with many rooms per
address or person, and which test proves it does not (or why it cannot happen).
Sources were read on 2026-12-13.

The tests are in `workers/online-relay/`:

- **isolation scenarios** (`test/isolation.ts`, names starting `isolation:`) run on
  the Node model and in workerd. Each injects one problem into ONE room, or into
  what the rooms share, and checks every other room exactly: every frame and
  receipt in its own room, unchanged; stamps rising per room; nothing else on any
  socket.
- **model-only isolation tests** (`test/isolation-model.test.ts`) cover what only
  the model can inject: an error event with no close, and a room that cannot be
  reached at all.
- The Worker's own unit tests (`src/index.test.ts`) cover the two per-address limits
  and the refusals counted by endpoint.

**Two relay bugs found and fixed** (both also in a single room; with many rooms
and reconnect storms they become likelier):

1. A seat's old connection that closed while its resume was being handled
   (the runtime marks a socket closed before its close event reaches the room)
   was not replaced. Its close came next and told the friend `peer away`,
   although the seat was back: the friend's last word was "away". Now that
   socket is replaced like an open one (4001; protocol §10, item 29).
2. In the same moment, a creator's code-ticket resume did not take the old
   connection's place. The code's join attempts started again from 0, and a
   join in progress stayed half-open until the old close arrived. Now the
   attempts are kept, and the joiner is closed 4402 at once.

### 8.1 Half-open and silently dead sockets

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F1 | A client gone without a close frame stays "open" in a hibernated object; no `webSocketClose` (fixed 2023-09) | https://github.com/cloudflare/workerd/issues/1187 | Yes, in one room at a time | isolation: "a dead socket in one room…": the relay keeps it as here; the seat comes back on a new connection, which replaces the old one (4001); the friend hears nothing; resends keep their stamps; the other rooms see nothing |
| F2 | `webSocketClose` arrives up to 17 min late, as 1006 (open) | https://github.com/cloudflare/workerd/issues/8243 | Yes | the same scenario, and "a seat's old connection drops in the same instant as its resume" (found bug 1) |
| F3 | A closed socket reports OPEN again after hibernate/wake; closing it again keeps the object awake (fixed 2026-12-12) | https://github.com/cloudflare/workerd/issues/7595 | Yes | a socket the relay closed is marked `gone` in its attachment, never closed twice, never sent to; "a dead socket…" hibernates after the replacement and checks nothing more reaches it |
| F4 | A close from the server leaves TCP open ~10 s when the client never sent a data frame | https://github.com/cloudflare/workerd/issues/7566, https://github.com/cloudflare/workerd/issues/8185 | One connection only | apps act on the close frame (protocol §7), not on TCP; no other room is involved |
| F5 | An error event without a close, or a close without an error | https://github.com/cloudflare/workerd/issues/8068 | Yes | isolation-model: "an error event instead of a close", with and without a later close: one `peer away`, the seat resumes, other rooms quiet |
| F6 | "Network connection lost" thrown when sending after an abrupt disconnect | https://github.com/cloudflare/workerd/issues/5290 | One socket | every send goes through `trySend`, which catches; room.test "the safety nets" |
| F7 | Cloudflare closes idle WebSockets and restarts servers in releases | https://developers.cloudflare.com/network/websockets/ | Yes: all of one person's rooms at once | isolation: "two players on one address… three reconnect storms" and "/resume has its own limit" |

### 8.2 A slow reader

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F8 | `send()` only queues; no backpressure, no `bufferedAmount` | https://developers.cloudflare.com/workers/runtime-apis/websockets/ | Yes | isolation: "a slow reader in one room": the friend's whole burst (20 frames) is receipted at once; the other rooms go on; the reader then gets every frame, in order, with its stamp |
| F9 | Objects in one isolate share 128 MB | https://developers.cloudflare.com/durable-objects/platform/pricing/, https://developers.cloudflare.com/workers/platform/limits/ | In principle | not tested: workerd's buffers cannot be measured. What one seat can queue for a stalled friend is bounded by its bucket: 20, then 5 frames a second (612 bytes each, about 3.1 KB/s). An honest app sends far less. A residual risk, for the owner |

### 8.3 One room's object evicted, restarting or failing

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F10 | Code updates and runtime updates reset objects (deferred by default; hibernated sockets stay) | https://developers.cloudflare.com/changelog/post/2026-10-30-durable-objects-deferred-code-updates/, https://developers.cloudflare.com/durable-objects/platform/troubleshooting | Yes, one object at a time | isolation: "one room's object restarts": workerd evicts one room (its sockets close 1006); the other rooms see nothing; it comes back from tickets and floors |
| F11 | Old and new code run side by side during a deploy | https://developers.cloudflare.com/durable-objects/platform/known-issues/ | Counts only | the new counters (`closes.4429.*`) are dropped by an old room or Budget during the deploy (a little low); `RESUME_LIMITER` ships in the same deploy as the code that reads it |
| F12 | Synchronised 1006 bursts across many objects (open) | https://github.com/cloudflare/workerd/issues/8244 | Yes | the storm and the /resume limit scenarios |
| F13 | Two instances of one object for a while | https://developers.cloudflare.com/durable-objects/platform/known-issues/ | Only inside one room | another room is another object id, so it cannot cross rooms. Inside a room the app's liveness rules and resume recover (H11). It cannot be produced in workerd |
| F14 | `ctx.abort()`, CPU or `blockConcurrencyWhile` reset an object | https://developers.cloudflare.com/durable-objects/api/state/, https://developers.cloudflare.com/durable-objects/platform/limits/ | One object | isolation: "one room's object restarts" and "one room's object fails (an unexpected error, 4500)": only its seats close; other rooms and new games go on; it resumes when fixed |
| F15 | Alarms run at least once (rarely twice) | https://developers.cloudflare.com/durable-objects/api/alarms/ | The shared Budget | isolation: "calls in five rooms that nobody renews": one run ends each lease once, a second run ends nothing, and each room hears only of its own call |
| F16 | The runtime may retry a call that already reached the object | https://developers.cloudflare.com/durable-objects/best-practices/error-handling/ | Room → Budget | not injectable. A report counted twice makes the numbers a little high, and a `/start` counted twice makes the cap stricter. It never affects another room's game |
| F17 | Object-to-object calls 3 s late (open) | https://github.com/cloudflare/workerd/issues/7607 | Room → Budget | isolation: "the Budget object stops answering": every room's frames still go at once; only a new game waits (4500 after 3 s) |

### 8.4 Hibernation and closing sockets

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F18 | The constructor runs again after hibernation; fields reset; a changed attachment is lost unless saved again | https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/, https://blog.yusukeikoma.com/posts/durable-objects-websocket-hibernation/ | Every room | the room keeps everything in attachments and writes every change through (room.test "hibernation"); "a dead socket…" hibernates mid-scenario |
| F19 | Timers or `waitUntil` keep an object awake (duration is per account) | https://developers.cloudflare.com/durable-objects/best-practices/websockets/, https://github.com/getsentry/sentry-javascript/issues/22328 | All rooms share the duration | rooms set only 3 s timers and clear them; the workerd test "hibernates an idle room" |
| F20 | `getWebSockets()` returns sockets that are closing | https://developers.cloudflare.com/durable-objects/api/state/ | Yes | **found bugs 1 and 2, fixed**: isolation "a seat's old connection drops in the same instant as its resume" and the third part of "a creator's resume racing a fresh join" |
| F21 | Who answers a close depends on the compatibility date | https://developers.cloudflare.com/changelog/post/2026-04-07-websocket-auto-reply-to-close/ | No | `compatibility_date` 2026-12-01: the runtime answers; the room's own close is harmless |

### 8.5 Limits

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F22 | Incoming messages up to 32 MiB | https://developers.cloudflare.com/durable-objects/release-notes/ | No | the size is checked before anything is parsed (protocol tests) |
| F23 | `close()` refuses 1005/1006/1015 and reasons over 123 bytes | https://developers.cloudflare.com/workers/runtime-apis/websockets/ | No | the room never echoes a peer's code; the model throws on both, so a test would fail |
| F24 | 32,768 sockets and 16 KB attachments per object | https://developers.cloudflare.com/durable-objects/api/state/ | No | one person's games are separate objects: no object grows with the number of games |

### 8.6 What the rooms share: the Budget, the limits, the Worker

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F25 | One object: about 1,000 requests a second, then overload errors | https://developers.cloudflare.com/durable-objects/platform/troubleshooting, https://github.com/openclaw/crabbox/issues/3191 | The one Budget | frames never wait on it (protocol §10, item 27); isolation: "the Budget object under twenty rooms at once" (exact totals) and "stops answering" |
| F26 | Requests interleave at every await (input gates) | https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/ | The Budget | read, change, write with no await between; "twenty rooms at once" (starts, ends, 10 calls' leases: nothing lost) |
| F27 | The Rate Limiting binding: approximate, per location; a refused call does not count; bindings that share a `namespace_id` share counters; period 10 or 60 s | https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ | Per address, across rooms | `/resume` has its own namespace and limit (config.test); isolation: "/resume has its own limit" (the 120th passes, the 121st is refused, create and join keep 30, counted by endpoint). Miniflare counts in windows that follow the wall clock: the limit tests wait for a fresh window (this fixed a test that could fail at a minute's turn) |
| F28 | One address for hundreds of users (CGNAT) | https://blog.cloudflare.com/detecting-cgn-to-reduce-collateral-damage/ | Yes | two players on one network with 10 games each fit (20 connections, 60 resumes in a minute). Many players on one address can still reach 30 creates and joins a minute: open for live lessons (relay-edge-cases C8) |
| F29 | Free plan: a request per connection and per incoming message; 20:1 is for billing | https://developers.cloudflare.com/durable-objects/platform/pricing/ | Ten games cost ten times one | the daily cap and the measured budget (protocol §6) |
| F30 | The Worker entry and its isolate's memory | (our code) | Shared | the Worker keeps only counts; a room that cannot be reached fails only its own connection (isolation-model "a room's object that cannot be reached") |

### 8.7 Game servers and relays

| # | Problem | Source | With many rooms? | Proof |
|---|---|---|---|---|
| F31 | Reconnect storm; backoff reset by a bare connect | https://news.convex.dev/how-convex-took-down-t3-chat-june-1-2025-postmortem/ | Yes | relay: the storms scenario. App: each game's backoff and the connection spacer (design §5.6); never reset the backoff before the resume is answered |
| F32 | Jittered reconnects; resume replays in order | https://docs.discord.com/developers/events/gateway | Yes | relay: resends are forwarded in the order sent, with their stamps ("a dead socket…"). App: jitter (C3) |
| F33 | Two connections race for one seat | https://phoenix.hexdocs.pm/js/, https://github.com/yetone/alma-relay/pull/30 | Yes | isolation: "a creator's resume racing a fresh join" (both orders; 4402 and the attempts kept; a third person gets 4424 in a started game) and "a seat's old connection drops…" |
| F34 | Loss and duplicates around a reconnect | https://socket.io/docs/v4/delivery-guarantees | Per room | a resend with its receipt keeps its stamp and receipt, so the app drops the duplicate ("a dead socket…") |
| F35 | A move was played but its answer was lost | https://github.com/novaua/qt-chess/pull/125 | Per room | a resend without a receipt gets a new stamp (two stamps for one frame, H5; the app keeps the first): the existing scenario "a resend with its receipt keeps its stamp" |
| F36 | A stale room or socket receives a late message | (general) | Yes | isolation: the dead socket's late frame is never delivered; "late messages of an expired or ended room go nowhere"; "another room's tickets, receipts and floors are worthless here" |
| F37 | A server restart with no visible disconnect | https://github.com/lichess-org/lila/issues/18351 | Per room | a restarted room closes both sockets (1006): the apps see it ("one room's object restarts") |
| F38 | Lag compensation per user, shared by one user's connections | https://github.com/lichess-org/lila-ws/issues/397 | Cannot happen | the relay has no notion of a user: stamps, buckets and seats are per room (design §5.7) |

**For the app** (not changed here): never reset a game's backoff on a bare
connect, only once `resumed` arrives (F31). On 4429, wait at least 60 s, for
that game only (design §5.6). `/resume` now allows 120 a minute per address;
`/create` and `/join` keep 30.

**Left as it is, for the owner:** a game whose two seats both lose their
connection is reported to the Budget as `ended` each time (`games.suspended`),
and again when it really ends. After a reconnect storm, the Budget's count of
running games (`games − ended`) is therefore too low until the day turns, so its
request estimate is a little generous. Counts only; no game is affected.

## Experiments

All ran on this computer, 2026-12-12, in
`/tmp/claude-1000/s/883277675060/scratchpad/online-experiments/` (not committed).
Everything they started was stopped by process id.

- **E1 `hibernate/`:** a Durable Object counting its constructions, run under
  `wrangler dev` 4.173.1.
  - **After 7 s idle:** the same instance.
  - **After 11.5 s and 15 s idle:** the constructor ran again, `seen` was back to 1,
    and the attachment and the socket were kept.
  - **Inside one event:** `Date.now()` gave the same value twice.
  - **When `wrangler dev` was stopped:** the client got close code 1006, with
    `wasClean` false.
- **E2 `turmoil-probe/`:** tokio-tungstenite 0.30.0 over turmoil 0.7.2, with a relay
  host that only reads.
  - Pings were answered in 49–230 ms of simulated latency.
  - After `partition_oneway("relay", "app")` at 5.8 s: no error, no pong. The 5 s
    deadline caught it at 10.8 s.
  - Seed 42 gave the same trace twice; seed 7 gave a different one.
- **E3 `two-apps/`:** two `tauri-driver` processes (4460/4461 and 4462/4463), on
  Xvfb `:117` inside the private D-Bus session of `e2e-app/dbus-session.conf`. They
  opened two sessions on the main checkout's debug build at the same time.
  - Both showed "Stockfish 19 ready" within 3 s.
  - Each had its own data folder.
  - Both screenshots showed a normal app.
- **E4 `halfopen.py`, `netns-netem.txt`:** under `unshare -rn`, with no root:
  - `tc netem` delayed port 9100 by 300 ms while another port stayed at 0 ms;
  - `netem loss 100%` let the write succeed, gave no reply for 5 s and no error from
    the kernel.

  It ran under this session's AppArmor profile (`vscode`), which allows user
  namespaces.

## 9. Several games at once: problems others hit, and the tests that answer them

Written 2026-12-13 for 0.8.0's first step (docs/online-multi-game-plan.md §11,
phases 1 and 2). One person on several boards makes **connections** the risk:
each game's end-to-end connection must be isolated, so nothing that happens to
one game's connection reaches another. Each row: a problem other people really
reported (with the source), whether this design can hit it, and the test that
injects it into **one** game and proves the other games' connections, logs
(entries and relay stamps, from which both windows draw the clocks), chat and
results are untouched. Tests are in `src-tauri/src/online/` unless named
otherwise: `manager_tests.rs` (M), `sim_rooms.rs` (R), `session_tests.rs` (S),
`spacer.rs` (Sp), `transport.rs` (Tr), `saved.rs` (F), and the window's
`onlineStore.test.ts` (W).

The exact isolation tests (M `isolated_*`) run four games and a waiting code
between two apps (the same friend in all), in paused time, twice: without the
fault and with it in one game. Every other game must end with byte-identical
delivered logs, stamps, chat, relay clock, end and task lives; the faulty game
must still end with both apps' logs equal. R does the same in the simulator
with N rooms (each its own relay object and dice).

### 9.1 Connections

| # | Reported problem | Source | Can it hit us? | Test |
|---|---|---|---|---|
| N1 | One client that stops reading (a reset HTTP/2 connection) stalled move delivery for everyone in the game; a player lost on time | chess.com, https://chess.com/blog/chesscom/update-on-server-bugs-affecting-recent-events | Only through something shared. Each game has its own socket, task and bounded queues; a full writer queue drops that game's line only | M `isolated_a_slow_stalled_line`, `a_slow_disk_and_a_slow_line_in_one_game_delay_no_other` (real time: < 100 ms for the others), `isolated_a_full_command_queue` |
| N2 | A socket pool with one live socket: another screen took the game's socket, which stayed "Reconnecting" and lost on time; chat was bound to the wrong socket | lichess mobile, https://github.com/lichess-org/mobile/issues/3935, https://github.com/lichess-org/mobile/issues/1995 | No pool: a game's socket belongs to its task only | M `starting_and_leaving_other_games_never_touches_a_games_connection` (its room opens no new connection, one live), `chat_in_one_game_never_reaches_or_changes_another_with_the_same_friend` |
| N3 | A half-open ("zombied") connection: heartbeats unanswered while TCP stays up; the client must notice and resume | Discord, https://docs.discord.com/developers/events/gateway; tokio-tungstenite, https://github.com/snapview/tokio-tungstenite/issues/241 | Yes, one game's line can go half-open. A late receipt asks for a ping; no pong in 10 s closes that line only; the game resumes | M `isolated_a_half_open_line`; Tr `a_relay_that_stops_answering_pings_is_given_up` |
| N4 | The socket stayed open but nothing arrived and no disconnect showed; the clock ran out | lichess mobile, https://github.com/lichess-org/mobile/issues/3041 | As N3 | M `isolated_a_half_open_line` |
| N5 | A move made while the player was disconnected never reached the board after the reconnect | lichess mobile, https://github.com/lichess-org/mobile/issues/2525 | No: frames are resent until acknowledged; the friend's frames held at the relay come after the resume | M `isolated_a_cut_line` (B moves while A is cut; both logs equal after) |
| N6 | After a server restart the game stayed stale, the last move lost, no "reconnecting" shown | lichess, https://github.com/lichess-org/lila/issues/18351 | A room's object can restart (evicted, moved, redeployed): that game resumes with its ticket and stamp floor | M `isolated_one_rooms_object_restarting`; R `ten_rooms_on_one_address_survive_a_redeploy_a_network_change_a_sleep_and_a_crash` |
| N7 | A deliberate-looking close after a cluster restart: clients never rejoined | Phoenix, https://github.com/phoenixframework/phoenix/issues/2251 | 1001 (a restart) and 4500 resume; only final codes end a game | M `isolated_one_rooms_object_restarting`, `isolated_relay_errors`, `isolated_the_relay_giving_up_on_one_game` (the third 4500 ends that game only, kept) |
| N8 | Messages buffered while offline sent all at once on reconnect, arriving twice | socket.io, https://github.com/socketio/socket.io/issues/3414 | The relay may forward a frame twice; duplicates are dropped by (sender, seq) | M `isolated_frames_doubled_in_one_room` |
| N9 | After reconnects the client held 2–4 live sockets, each delivering every message | socket.io, https://github.com/socketio/socket.io/issues/430 | A game drops its old link before it opens a new one | M `ten_games_reconnect_one_opening_at_a_time_games_in_play_first` (exactly one live connection per game after the storm), `starting_and_leaving_other_games_never_touches_a_games_connection` |
| N10 | Backoff reset as soon as the socket connected, with no jitter: synchronized waves kept the server down | Convex / T3 Chat, https://news.convex.dev/how-convex-took-down-t3-chat-june-1-2025-postmortem/ | The backoff resets only after a connection stayed seated 10 s, not on an open socket nor on a seat; jitter ±20 %; one opening at a time | M `a_room_that_keeps_dropping_backs_off_and_holds_back_no_other` (a room refused before its seat, then one that seats and drops at once: the backoff still grows, ≤ 10 tries a minute, the other games heal at once and play), `ten_games_reconnect_one_opening_at_a_time_games_in_play_first`; R door tests |
| N11 | The server refreshes connections every few hours; clients must survive it in the middle of anything | Slack, https://docs.slack.dev/apis/events-api/using-socket-mode | As N6/N7 | M `isolated_one_rooms_object_restarting` (two restarts), R (two redeploys) |
| N12 | Timers throttled while a laptop slept; messages sent on the dead connection after waking were lost | socket.io, https://github.com/socketio/socket.io/issues/5135 | The transport pings at once when the wall clock jumps; unacknowledged frames are resent | R `AllFault::Sleep` in the ten-room test; the transport's clock check (unchanged) |
| N13 | Reconnect storms after a network change (Wi-Fi to hotspot, VPN, sleep): many clients at once | RFC 6455 §4.1 (one CONNECTING at a time), https://www.rfc-editor.org/rfc/rfc6455.html; Discord's identify limits (N3's source) | Ten games lose their sockets together | M `ten_games_reconnect_one_opening_at_a_time_games_in_play_first` (never two openings at once; games in play first; back within 0.6 s + 10 × 0.2 s), `ten_games_are_back_within_seconds_after_15_s_without_network` (the first opening that reaches the relay tells the others the network is back: all ten within 6 s, not after their backoffs); R `ten_rooms_on_one_address_…` (both players on one address, the relay's 30/min limit on: 4429s met and waited out, no room ends) |
| N14 | One game refused at the door (4429) | design §5.6; the relay's limit, https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ | Yes. That game waits 60–70 s; a waiting code is never ended by it | M `isolated_a_4429_on_one_game`; S `a_waiting_code_refused_4429_waits_a_minute_and_is_never_ended`, `a_game_in_play_refused_4429_waits_a_minute_then_resumes`, `a_join_refused_4429_before_the_key_exchange_ends_with_try_again_in_a_minute` |
| N15 | A DNS lookup or TLS handshake that hangs in one connection | (the coordinator's list; tokio-tungstenite has no timeouts of its own, N3's source) | Yes: before this step the DNS lookup had no time limit, and with the spacer one hung lookup would hold every game's reconnect. **Fixed**: the lookup is bounded by the connect time, and the spacer gives the next game its turn after 10 s (the connect time) whatever the first is doing | M `a_hanging_handshake_in_one_game_holds_the_others_10_seconds_at_most`; Tr `an_address_that_does_not_answer_is_left_for_the_next` |
| N16 | One game's key exchange fails (a wrong code typed) | — | The joiner's exchange fails; the creator shows a new code | M `isolated_a_failed_key_exchange` |
| N17 | A resume landing on the wrong game; frames of one game shown on another board | (no such report found for lichess; the closest are N2 and LI-5, https://github.com/lichess-org/mobile/issues/640) | A game's task builds its URL from its own room; its ticket's MAC names its room; frames are sealed with the room's keys | M `frames_and_tickets_of_one_game_given_to_another_change_nothing` (the friend's game-1 frames given to game 2: dropped, one report, game 2's log unchanged; a game-1 ticket in game 2's room: 4403), `ten_games_reconnect_…` (each game reopens its own room only) |
| N18 | A shared resource as a single point: the runtime, the TLS config, the connector, a DNS cache, the spacer, the app lock, the window's channel | design §5 | The runtime: saves run on blocking threads (N19). TLS config: built per connection, nothing shared. DNS: looked up per attempt, no cache. The spacer: bounded hold (N15). The app lock: once per app (M `a_second_copy_cannot_run_a_session_that_is_running` in `runner_tests.rs`). The window: one channel per game; events of another game or an older life are dropped | W `several games in Rust, one shown here …`; M `a_slow_disk_and_a_slow_line_in_one_game_delay_no_other` (the map's lock is never held while a game waits on its disk), `taking_the_app_lock_never_holds_up_other_calls` (the OS lock taken on a blocking thread, outside the map's lock) |

### 9.2 Async Rust

| # | Reported problem | Source | Can it hit us? | Test |
|---|---|---|---|---|
| T1 | A mutex guard held across `.await`: deadlock | Tokio, https://tokio.rs/tokio/tutorial/shared-state | The manager's map, the spacer and each sink use `std::sync::Mutex` held for a few lines. `#![deny(clippy::await_holding_lock)]` in `online/`. **Found** while testing: the test disk held its own lock across a slow save (an `if let` temporary), stalling every game's save behind it; fixed in the test kit, and the same pattern looked for in the app | M `a_slow_disk_and_a_slow_line_in_one_game_delay_no_other` (real time, one thread), `returns_leaves_renames_and_panics_at_once_on_four_threads` (four threads, 20 rounds: Return, Leave, Rename, a panic and the list at once on one game; a game never runs twice, a refused Leave keeps the file); clippy in `pnpm check` |
| T2 | `select!` branches that are not cancel-safe lose data | Tokio, https://docs.rs/tokio/latest/tokio/macro.select.html; Oxide RFD 400, https://rfd.shared.oxide.computer/rfd/400 | The game loop selects only on channel receives and sleeps (cancel-safe); work happens in the branch bodies. The loop is `biased`, so a game's story depends only on what happens to it | M the `isolated_*` tests (every message exactly once on both sides), `many_commands_at_once_to_one_game_and_to_several` |
| T3 | "Futurelock": a borrowed future holding a place in a bounded queue while another branch waits on the same resource | Oxide RFD 609, https://rfd.shared.oxide.computer/rfd/609 | The connection forwarder never waits on the transport's queue (a full queue means a broken line), so no cycle of bounded queues exists; a game that stops waiting for its turn leaves the spacer's queue | Sp `one_opening_at_a_time_leaving_first_then_played_games_then_codes` (a game that stops waiting leaves the queue); M `isolated_a_full_command_queue` |
| T4 | Blocking work (file I/O) on the runtime starves other tasks | Alice Ryhl, https://ryhl.io/blog/async-what-is-blocking/ | Saves were `fsync`s inside the task. **Changed**: `spawn_blocking`, awaited by the game itself (saved before sent, exactly) | M `a_slow_disk_and_a_slow_line_in_one_game_delay_no_other`, `isolated_a_slow_disk`, `isolated_a_failing_disk` |
| T5 | Shutdown: spawned tasks dropped at their next yield; a final save may never happen; blocking tasks cannot be aborted | Tokio, https://docs.rs/tokio/latest/tokio/task/fn.spawn_blocking.html | A save in progress finishes (blocking task); a game never sends what it has not saved. Not changed: a save that hangs for ever would hold the app's exit | M `closing_the_app_during_moves_in_every_game_keeps_each_game_whole` |
| T6 | A panicked task vanishes silently (a dropped `JoinHandle`) | Tokio, https://docs.rs/tokio/latest/tokio/task/struct.JoinHandle.html | Release builds now unwind; the supervisor awaits each game's handle, restarts it from its file (life + 1) at most 3 times in 10 minutes, then stops it, keeps it and reports it | M `a_game_whose_task_panics_restarts_from_its_file_three_times_then_stops`, `panics_older_than_ten_minutes_do_not_count_toward_the_three`, `a_panic_while_saving_restarts_the_game_from_its_last_complete_file`, `a_waiting_code_whose_task_panics_has_no_file_and_is_stopped`, `isolated_a_panic` |
| T7 | A panic while a `std::sync::Mutex` is held poisons it for every later user | Rust std, https://doc.rust-lang.org/std/sync/struct.Mutex.html | Every shared lock is taken with `unwrap_or_else(PoisonError::into_inner)`. **Found and fixed**: with unwinding, the panic report's per-thread context (a game's diary) stayed set after a panic, so a later report on that thread could carry another game's diary | `error_reports/tests.rs` `a_panic_inside_a_context_takes_its_lines_off_the_thread`; M (a new game starts after four panics) |
| T8 | Suspend: monotonic clocks and timers behave differently per OS | https://github.com/tokio-rs/tokio/issues/3185 | Unchanged by this step (the transport's wall-clock check) | R `AllFault::Sleep` |
| T9 | Unbounded channels grow without limit behind a slow consumer | Tokio, https://docs.rs/tokio/latest/tokio/sync/mpsc/fn.unbounded_channel.html | **Changed**: a game's command queue (32), its connection's writer (64) and reader (64) are bounded. Still unbounded: a call's voice-channel events (voice is not part of this step) | M `isolated_a_full_command_queue` |
| T10 | Calls racing on one game from several threads (Return, Leave, Rename, a panic, the list) | the review of this step | **Found and fixed**, two causes, by the test below (2 in 320 runs under load, then 8 in 120 under 24 CPU burners): (1) a game restored from a file with its Leave in it came back as a game in play; it now goes on leaving (15 s at most while away, 3 s once seated); (2) a Leave made while the line was away was held in memory, unsaved, until the line was back, so a failed task (or the app closing) lost it and Return brought the game back as never left; it is now saved at once. The test waits on events (a task ending), never on a clock: its runtime is real, so only a deadlock fails it on time | M `returns_leaves_renames_and_panics_at_once_on_four_threads` (four threads, 20 rounds, each a new pair of apps: a game never runs twice, a refused Leave keeps the file, an answered Leave ends gone or kept with the Leave in its file), `a_leave_made_while_away_survives_a_bug_that_stops_the_game` (paused time: the friend is told, the game gone); S `a_game_restored_after_its_leave_was_saved_goes_on_leaving` |

### 9.3 Files and the database

| # | Reported problem | Source | Can it hit us? | Test |
|---|---|---|---|---|
| D1 | Zero-length files after a crash (rename without fsync) | https://bugs.launchpad.net/ubuntu/+source/linux/+bug/317781; https://lwn.net/Articles/457667/ | Each game's file: temp, fsync, folder fsync, rename, folder fsync (unchanged) | F `a_crash_before_the_rename_keeps_the_last_complete_save`, `a_move_cut_short_by_a_crash_is_finished_never_doubled` |
| D2 | fsync errors reported once ("fsyncgate") | https://wiki.postgresql.org/wiki/Fsync_Errors | A failed save sends nothing; the session saves its whole state again later (a new temporary file), never retries the old one | M `isolated_a_failing_disk` |
| D3 | Windows: rename over a file another program holds open fails ("Access is denied") | https://forum.rclone.org/t/windows-vfscache-failed-cache-rename-over-an-open-handle-returns-errc-0-success-silently-losing-atomic-temp-rename-saves/54004; https://github.com/rust-lang/rustup/issues/2441 | The app never holds a game's file open; another program could. The save then fails and is retried as D2, never reported as saved | as D2 (no Windows-only test) |
| D4 | A garbage config file crashed the app | https://github.com/sindresorhus/conf/issues/152 | A damaged game file is skipped and reported; the other games start | `runner_tests.rs` `resuming_with_nothing_saved_or_a_damaged_file_says_so`; F `a_damaged_or_newer_file_is_named_so`, `a_copied_file_or_a_file_not_named_as_a_game_is_not_a_game` |
| D5 | SQLite `SQLITE_BUSY` on read-then-write transactions in WAL; WAL growth | https://simonwillison.net/2025/Feb/17/sqlite-busy/; https://www.sqlite.org/wal.html | Not touched by this step: Games rows are written as in 0.7.0, through one connection, one at a time | — |

### 9.4 The relay (Cloudflare Durable Objects)

The relay's own isolation and tests are in §8. What the app does about
these reports:

| # | Reported problem | Source | What the app does | Test |
|---|---|---|---|---|
| C1 | Two instances of one Durable Object; duplicate or reordered frames | https://developers.cloudflare.com/durable-objects/platform/known-issues/ | Drops duplicates by (sender, seq); orders by stamp | M `isolated_frames_doubled_in_one_room` |
| C2 | A deploy or an eviction disconnects every WebSocket; in-memory state is lost on hibernation | https://developers.cloudflare.com/durable-objects/best-practices/websockets/ | Every game resumes, spaced | R `ten_rooms_on_one_address_…` (redeploys), M `isolated_one_rooms_object_restarting` |
| C3 | Close frames not answered; closes noticed late | https://github.com/cloudflare/workerd/issues/8426, https://github.com/cloudflare/workerd/issues/7566, https://github.com/cloudflare/workerd/issues/8243 | The app's transport does not wait for the relay's answer to its close; the friend's presence comes from the relay's own timestamps | (transport unchanged) |
| C4 | The Rate Limiting binding is per location and eventually consistent | https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ | The app never relies on exact counts: one opening at a time, each game's own backoff, and a 60–70 s wait after a 4429. The simulator counts a refused try toward the limit (the stricter case) | R the door tests |

### 9.5 Chess logic reports (kept where they are about delivery)

| # | Reported problem | Source | Test |
|---|---|---|---|
| L1 | Crossing rematch offers started no game | https://github.com/lichess-org/mobile/issues/4030 | 0.7.0's G3 tests; M `rematches_crossing_two_rooms_at_once_start_only_in_their_own_rooms` |
| L2 | A slow accept, retried, started several games | https://github.com/lichess-org/lila/issues/5566 | M `the_same_code_twice_and_your_own_code_are_refused_at_once` (two joins of one code at the same instant: one game) |
| L3 | A stale copy of a game shown after opening it from a notification | https://github.com/lichess-org/mobile/issues/640 | `online_resume` sends a running game as it is now (the latest of each kind of event): M `each_game_has_its_own_file_and_every_game_comes_back_by_itself_after_a_restart` |

### 9.6 Known issues, later

Found in the review of this step and left for later (each is a GitHub issue).
Where this step already changed something about one, it says so.

| Issue | What | Done in this step |
|---|---|---|
| #12 | A rename racing a reconnect rolls back a game's file. Also (found by the four-thread test): a rename that meets the end of the game's task answers "No online game is running." and the new name is only in the list until the game runs again | Partly: a rename of a game that is not running claims it first (Busy) and needs the app lock; a running game's task writes the name itself; the supervisor's stop never takes back a claim (`a_late_stop_never_takes_back_a_claim_on_the_game`) |
| #13 | A call's crash plus a stuck audio device blocks a thread | Fixed, closed 19 Dec 2026 (§9.7): a call's voice channel is dropped and joined on its own thread, and device lists are read on blocking threads, never on the runtime's |
| #14 | The replay kept for a window grows with rematches | Partly: only the latest event of each kind, and the logs of the current and previous game, are kept |
| #15 | Saved games beyond ten are ignored silently | Partly: they are reported (`too-many-saved-games`), still not started |
| #16 | A leave is told late when it waits behind the spacer | Partly: a game being left goes first, reconnects at once (no backoff), and waits 15 s at most while away, 3 s once seated |
| #17 | Small save-file items: `stop()` by path, the 0.7.0 marker, `stop()` not checking its life | Partly: `stop()` reads through the disk and checks the life; the 0.7.0 marker is not done |
| #18 | Relay statistics after reconnect storms | No (relay) |
| #19 | A stalled reader buffering at the relay | No (relay) |
| #20 | Two workerd twin tests do not reproduce the race they name | No (relay) |

Fixed after the second review (each with a test that fails without it):
a game that ends unseen keeps what its file held, holds none of the ten
places, and one left here is forgotten (M `a_game_over_unseen_waits_with_its_summary_and_holds_no_place`,
W "takes the end of a game that ended before the window looked");
a rename that finds the queue full answers busy and changes nothing
(M `a_rename_that_finds_the_queue_full_is_busy_and_changes_nothing`); a pong
that waited behind a full game queue still counts (Tr
`a_pong_that_waited_behind_a_full_queue_still_counts`: the connection loop
reads the socket first); Leave during the wait after a 4429 keeps the wait (S
`leave_during_the_wait_after_a_4429_keeps_the_wait`); an opening that outlived
its hold and failed counts as failing (Sp
`an_opening_that_outlived_its_hold_and_failed_counts_as_failing`); a game that
gives up its own opening is no network failure (`runner_tests.rs`
`a_game_that_gives_up_its_opening_is_no_network_failure`).

### 9.7 Review of the oldest known issues (19 December 2026)

The ten oldest open issues (#12 to #23) were checked against main (572be35)
twice, separately: by Codex, and by a blind review here whose claims a
referee then checked line by line against the code, together with Codex's.
This table keeps what held. "Fix" follows the triage rule: fix at once only
what can lose a game or the player's data, or shows the player something
wrong; the rest stays a known issue. Each issue has the review's comment.

| Issue | On main | What a player can see | Decision |
|---|---|---|---|
| #12 rename vs reconnect | Partly fixed. The rollback in the issue cannot happen (0.8.0: a running game is renamed by its own task; a kept game is claimed Busy first). Left: `stop()` removes a claimed board when its file cannot be read (manager.rs:507, 522-524); a rename whose save failed answers OK (runner.rs:786-790) | Only a name or a list entry, after a game task crashed four times in ten minutes or a disk read or write failed | Fix (small; Codex's pick), after the fix-now list |
| #13 stuck audio device after a crash | Fixed as filed (runner.rs:486-509) | None | Closed. The wait while a call's devices open is #76 |
| #14 history grows with rematches | Partly fixed: the window replay keeps two games' logs; memory and the save file keep every game of the room | Nothing in normal use; after about 30 games in one room, a reconnect can delay an unstamped move by seconds on the mover's clock | Known issue |
| #15 more than ten saved boards | Partly fixed: reported (`too-many-saved-games`), files kept, ten started; the cut happens before restore | Boards beyond ten are not listed (needs hand-copied files or another fault) | Known issue (Codex suggested closing; the cut before restore remains) |
| #16 a leave told late | Partly fixed: a leaving board goes first and reconnects at once | Usually seconds late; never, if Leave is pressed while that board's reconnect waits behind others for over 15 s | Known issue |
| #18 relay statistics | Still present: a game whose seats both drop is reported ended and not counted as running when it resumes; a `/start` answer lost after its 3 s timeout counts twice | None (the relay's budget estimate only, far from the 85 % stop) | Known issue, with #46 (relay deploy) |
| #19 a stalled reader | Still present: no limit on what the relay buffers for a socket that stopped reading (about 3.1 KB/s per seat with a modified app) | None for honest apps | Known issue; measure first |
| #20 workerd twin tests | Still present: two workerd scenarios accept outcomes their names overclaim; the relay is right | None | Known issue |
| #22 actions while offline | Still present: an action made while the line is down is saved only once the line returns (session.rs:2863-2868) | If the app is closed or killed first, that action is gone; the game is intact and both apps agree | Fix (small: save in `finish()` while not seated); Codex's first pick, likelier on Android |
| #23 an end missed in a reload | Still present: a reload keeps the old page's sink marked attached (runner.rs:98-101), so an end in the gap removes the game (manager.rs:416-417) | The board disappears without its end card | Fix now, with #75 (a reload while a code waits hides it; the game can then start with nothing on screen) |

Found in the independent review of #69 (the relay's message order, pinned by
`stampOrder` and test/order-model.test.ts, §4.4):

| Issue | What | Decision |
|---|---|---|
| #74 | Your own flag is final at once on your own app: a flag's proof names only the flagged side, and `endIsFinal` accepts your own seat. A friend's resignation or draw acceptance stamped before your deadline, still on its way after your line dropped, then changes the result | Fix now (shows a wrong result): a flag waits for both seats, as an abort does; the impolite players also resign on the friend's turn so the replay sample covers it |
| #149 (2) | A resend that keeps its old stamp, sent after a frame restamped on reconnect, can let the horizon pass a friend frame not yet held | Mostly closed by "a move that reached nobody goes again at once". The rest is proven, and a known issue: 15 of 30,000 simulated rooms with several times the usual faults, none of 160,000 with the usual ones. Both lines have to fail within about two seconds (a restart of the relay) while the friend has one message waiting to go again and sends a newer one, and a deadline has to fall in the moment until that is here, mostly under half a second |
| - | One of our own frames sent twice (its receipt was lost) has a second, later stamp until the friend's report comes; the friend's answer was placed after it, and the horizon with it, past a friend's move not yet here | Fixed: the horizon is the friend's own stamp (`GameLog::peer_horizon`). Most of the simulated rooms chat now, which is how it shows; three such rooms are in the replay sample |
| - | After a restart of the app, a finished game can wait for its confirmation again until the friend's next message is here (a rematch answer still on its way) | Accepted: the result shown is the same, and it is confirmed as that message comes |
| #77 | After a relay restart on a host whose clock is behind, `resumed` carries a time below stamps already given | Fixed: `resumed` is never below a stamp the room has given since the restart or been shown in a floor (one nobody has shown it yet is #146) |
| #146 | After a relay restart, a friend who was away and comes back first can get a stamp below one given before: a result that was final can change | Accepted: only with a clock behind by more than the friend needed to come back; two tests hold the result up to exactly that. Stamps that began 100 ms ahead of the clock covered more, and made a move that came in time lose the game; taken out again |
| #78 | The Rust simulation's horizon check is a no-op; only the window replay checks that a final result stays final | Fixed: in every simulated room that keeps the relay's order, a frame of the friend's that comes after a horizon was given (with a settled log) must be placed no earlier than it (`Net::check_horizon`). It found one real break, the row on a resend above |
| #131 | Two games of a room have no order between them: after a reconnect a rematch's chat line can come before the last game's Accept that opens the chat, and lose its words, or an old Invite after the new Accept, and one app shows the chat closed. In one game, a line that waits to go again can be shown after a newer one | Fixed on the sending side: what the friend still misses of an earlier game's chat goes first (`Session::before_chat`); the friend's lines are shown in the order they were sent (`GameLog::ordered`). Left: an Invite lost to a line the friend's app has just replaced (1 of 60,000 rooms); Invite again |
| #139 | A friend's line dies just before their time runs out: the win waited for the first receipt after 45 s of silence, up to 70 s | Fixed: the log goes to the window when the 45 s are over (`Session::on_tick`) |

## Sources

| | Source |
|---|---|
| S1 | turmoil 0.7.2: https://docs.rs/turmoil/0.7.2/turmoil/ (crate, `Builder`, `Sim`), https://github.com/tokio-rs/turmoil |
| S2 | madsim: https://github.com/madsim-rs/madsim |
| S3 | tokio `time::pause`: https://docs.rs/tokio/1.54.1/tokio/time/fn.pause.html |
| S4 | proptest-state-machine: https://docs.rs/proptest-state-machine/0.9.0/, https://proptest-rs.github.io/proptest/proptest/state-machine.html |
| S5 | loom: https://docs.rs/loom/0.7.3/loom/ |
| S6 | toxiproxy: https://github.com/Shopify/toxiproxy |
| S7 | Workers Vitest test APIs: https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/; package 0.23.0: https://registry.npmjs.org/@cloudflare/vitest-pool-workers (`types/cloudflare-test.d.ts`, `peerDependencies`) |
| S8 | Durable Objects WebSockets: https://developers.cloudflare.com/durable-objects/best-practices/websockets/ |
| S9 | Durable Objects known issues: https://developers.cloudflare.com/durable-objects/platform/known-issues/ |
| S10 | cargo-fuzz set-up: https://rust-fuzz.github.io/book/cargo-fuzz/setup.html |
| S11 | `File::try_lock`: https://doc.rust-lang.org/std/fs/struct.File.html#method.try_lock |
| S12 | `Instant`: https://doc.rust-lang.org/std/time/struct.Instant.html |
| S13 | Linux IP sysctl: https://docs.kernel.org/networking/ip-sysctl.html |
| S14 | RFC 5382 (NAT behaviour for TCP), REQ-5: https://www.rfc-editor.org/rfc/rfc5382.html |
| S15 | IANA WebSocket close codes: https://www.iana.org/assignments/websocket/websocket.xhtml |
| S16 | Tauri, calling the frontend (channels): https://v2.tauri.app/develop/calling-frontend/ |
| S17 | clippy await lints: https://github.com/rust-lang/rust-clippy/blob/master/clippy_lints/src/await_holding_invalid.rs |
| S18 | runner-images issue 10443 (`unshare` on ubuntu-24.04): https://github.com/actions/runner-images/issues/10443 |
| S19 | crates.io API (`/api/v1/crates/<name>`) and the npm registry, read 2026-12-12 |
