# Online play: the app ↔ relay contract (protocol 2)

The exact wire contract between 8th Rank and the online-play relay
(`workers/online-relay/`). The design and its reasons are in
[online-play.md](online-play.md) (§3 codes, §4 handshake, §5 relay, §7 frames,
§14 budget). Where the design left a detail open, the decision is marked
**Decided:** here.

Conventions:

- All integers on the wire are **big-endian** (network order). **Decided:** this
  includes the sealed frame header of §7 (game `u32`, sequence `u64`).
- Times are **relay time**: milliseconds since the Unix epoch (UTC), from the
  relay's `Date.now()`. Every relay message that carries `now` gives the relay's
  time when it was sent, so the app can estimate relay time; just after a restart
  the room's last stamp instead, if that is later (§3.3).
- `base64url` means RFC 4648 §5 without padding.
- Roles: `creator` = 0, `joiner` = 1 (the same numbers as the frame's sender byte).
- A room is the first 5 characters of the game code, **uppercase canonical
  Crockford base32** (`0-9 A-H J K M N P-T V-Z`; the app normalises before
  connecting). The relay refuses anything else.

## 1. Addresses

```
wss://relay.8thrank.app/v2/create/<room>
wss://relay.8thrank.app/v2/join/<room>
wss://relay.8thrank.app/v2/resume/<room>
wss://relay.8thrank.app/v2/create/session/<room>[?students=<1-25>]
wss://relay.8thrank.app/v2/join/session/<room>
```

- Method `GET`, a WebSocket upgrade, offering the subprotocol **`eighth-rank.2`**
  (`Sec-WebSocket-Protocol`). The relay answers with that subprotocol.

**Versions (0.7.0, owner 2026-12-12; protocol 2 only: owner 2026-12-13).**
Protocol 2 is protocol 1 with the board check: every move and every sync
carries the fingerprint of the board ([online-play.md](online-play.md) §7, "The
board check"). It lives entirely inside the sealed frames, which the relay never
reads, so for the relay the two differ only in the version byte of every frame
(§3) and the subprotocol. The check is **compulsory**: the relay serves
**protocol 2 only**, and 0.6.0 (protocol 1, `/v1/…` with `eighth-rank.1`) cannot
play online any more:

- Every `/v1/…` connection gets the version refusal (4426), which 0.6.0 shows as
  "Update to play online: both of you need the newest version of 8th Rank."
  (`OnlineEnd::UpdateNeeded`; checked with a real 0.6.0 build,
  e2e-app/onlineVersions.test.ts). 0.6.0's own version gate (GitHub's latest
  release, asked before Create and Join) already says "Online play needs the
  newest 8th Rank" once 0.7.0 is out. Counted as `versions.refused` and
  `versions.old` ([online-relay-stats.md](online-relay-stats.md)).
- A room never holds two protocols, so there is no refusal of a "friend's
  version": both players run 0.7.0 or later.
- A 0.6.0 game still running when this relay is deployed ends: its next frame is
  refused (4400, the version byte is 1), 0.6.0 resumes once and gets 4426. A
  room also refuses with 4426 a `/v1/…` connection that the Worker of the relay
  before hands on while old and new code run side by side during the deploy.
- Tickets (§3.5) and receipts did not change with protocol 2 (a ticket's byte 0
  is the ticket format, `1`, not the protocol).
- The relay is only on `relay.8thrank.app` (custom domain; `workers.dev` is off).
  Tests use a local address; the app must take the base URL from one constant.
- No query string is needed; one is ignored, except `?students=<1-25>` on a
  session's create: the class size, 10 without it
  ([class size and join limits](#class-size-and-join-limits)).
- `GET /v1/stats` is the owner's read of the daily health numbers
  ([online-relay-stats.md](online-relay-stats.md)); the app never calls it.
- The headers `x-relay-carry` and `x-relay-country` are the relay's own (the
  Worker sets them for the room); whatever an app sends under those names is
  replaced.

**Answers before any WebSocket exists** (plain HTTP, JSON body
`{"error":"<text>"}`; these mean "not our app" or a bug):

| Status | When |
|---|---|
| 404 | path is not `/v<n>/…`, or for a served version: endpoint not `create`/`join`/`resume`, or room not 5 canonical characters |
| 405 | method is not `GET` (`Allow: GET`) |
| 426 | not a WebSocket upgrade (`Upgrade: websocket` missing) |
| 400 | a `v2` path without the subprotocol `eighth-rank.2` offered |

Everything else gets a WebSocket, and a refusal is a WebSocket close with a code
from [§7](#7-close-codes-and-errors).

**Order of checks** (the first that fails decides): path shape → method → upgrade →
**per-address limit** (4429; `/resume` has a limit of its own) → **version** (any `/v<n>/` other than `v2`, `v1`
too: close 4426; the relay echoes an offered `eighth-rank.<n>` subprotocol so
the client's handshake completes and it can read the close code) → subprotocol
(400) → endpoint and room (404) → relay configured (4500) → the room.

**Per-address limits** (0.8.0, the multi-game design §7): 30 new connections a
minute per address to `/create` and `/join` (and any other path), and **120 a
minute to `/resume`**, apart, so that a network's games that all reconnect at once
(up to 10 games each for two players behind one address, even after a failed
round) are never refused. Each is counted by a Rate Limiting binding of its own
(`RATE_LIMITER`, `RESUME_LIMITER`: its own namespace, so its own counters) under a
salted SHA-256 of the address (as the error relay does); the endpoint is read
from the path whatever its version, so an old app is limited the same way.
Without the `RESUME_LIMITER` binding, a resume is checked against `RATE_LIMITER`
under a key of its own (never refused for the missing setting) and counted
`errors.noResumeLimiter`.
A join to a class (`/v2/join/session/<room>` with 5 canonical characters,
`eighth-rank.2` offered and the relay configured) is limited apart, in place of
the per-address step above: a lookup on `RATE_LIMITER` under a key of its own,
then `SESSION_LIMITER`, 60 a minute per address and class (its own namespace),
and its room's limit ([class size and join limits](#class-size-and-join-limits));
without the `SESSION_LIMITER` binding it is checked against `RATE_LIMITER` under
the same key and counted `errors.noSessionLimiter`.
Counts are per Cloudflare location and approximate. A refusal is counted in all
(`closes.4429`) and by endpoint (`closes.4429.create`, `.join`, `.resume`,
`.other`; [online-relay-stats.md](online-relay-stats.md)). The relay keeps
nothing about players: one person's several games are several ordinary rooms,
and nothing in a room depends on another.

## 2. Messages on a socket

| Direction | WebSocket frame | What |
|---|---|---|
| app → relay | binary | a handshake frame (5–64 bytes) or a sealed frame (588 or 612 bytes) |
| app → relay | text | a control message: UTF-8 JSON object, **at most 256 bytes** (a voice message, [§11](#11-voice-calls): at most 4,096), with a string `type` |
| app → relay | text `ping` | answered `pong` by the runtime itself (see [§8](#8-pings)) |
| relay → app | binary | a forwarded handshake frame (5–64 bytes, unchanged) or a stamped sealed frame (612 bytes: receipt, then frame) |
| relay → app | text | a control message (JSON, `type` first) or `pong` |

Anything else (an empty frame, a binary frame of another size, a text frame over
256 bytes that is not a voice message, or over 4,096 bytes, text that is not a
JSON object with a known `type`, a known message in the wrong state) closes the
socket with **4400**. Exception, the **late
messages of a join**: a creator's handshake frame, `start` or `failed` for a
join attempt that has already ended (its attempt number is below the current
one, or no join is in progress and it names an attempt that was used) is dropped
quietly, with no answer: the creator sent it before it heard `peer left`. An
attempt that never began is still a breach (4400).

The app must ignore unknown fields in relay messages, and ignore relay messages of
an unknown `type` (later relays may add some). The relay ignores unknown fields in
app messages.

**Rate per connection:** a token bucket of 20, refilled at 5 a second: every
message from the app (binary or text, but not protocol pings or the text `ping`)
takes one. A message that finds the bucket empty is **dropped** (not forwarded,
not acted on) and the relay answers
`{"type":"error","code":"rate","game":g,"seq":s,"now":…}` (`game` and `seq` only
when the dropped message was a sealed frame). **The socket stays open**: `rate`
is the only `error` that is not followed by a close. The app sends that frame
again later. **50 drops in a row** (no accepted message between them) close the
socket with 4400 `too-fast`. The app keeps at most 16 frames pending and resends
at most 4 a second, so it never reaches the limit.

## 3. Frames

### 3.1 Handshake frame (app → relay → other app, unchanged)

| Bytes | Field |
|---|---|
| 0 | protocol version: `2` |
| 1 | kind: `1` (handshake) |
| 2 | sender: `0` creator, `1` joiner (must be the socket's own role) |
| 3 | the join attempt it belongs to: `1`–`3` (from `joined` / `peer joining`) |
| 4–… | payload, 1–60 bytes (a SPAKE2 message, 33 bytes; a confirmation MAC, 32 bytes) |

Total 5–64 bytes. Allowed **only while a join is in progress** (after `joined` /
`peer joining`, before the tickets). The relay checks bytes 0–3 and the size,
then forwards the frame unchanged to the other seat. No stamp, no receipt.
**Decided (2026-12-12):** byte 3 is the join attempt, so a creator's frame that
was on its way when its attempt ended is never forwarded to the next joiner:
the relay forwards a creator's frame only if it names the current attempt, drops
one of an earlier attempt quietly, and closes 4400 for any other. A joiner's
frame must name its own attempt. (Byte 3 of a sealed frame stays `0`.)

### 3.2 Sealed frame (app → relay)

Online and Sessions each use one fixed 512-byte body. The desktop pads unused
bytes with zeros. With the 40-byte header, 20 bytes of message metadata and
16-byte authentication tag, the sealed frame is always 588 bytes. The app and
Worker must change together for 0.9.0. Earlier builds expect 296 bytes and
cannot exchange these frames or resume a game with outstanding old frames.

The 588-byte frame of design §7 starts with version `2`,
kind `2`, sender, reserved `0`, game (`u32`, bytes 4–7), sequence (`u64`, bytes
8–15), nonce (16–39), ciphertext and tag (40–587). The relay checks bytes 0–3
(version 2, kind 2, the socket's own role, 0) and that the **sequence number is below 2^53** (so it fits
a JSON number), reads game and sequence for the receipt, and never looks at the
rest. Allowed only after the game started (the tickets were given).

**Sequence 0 is an unsequenced sync** (it is never acknowledged or resent by the
apps). The relay treats it like any other sealed frame: it is valid, stamped,
forwarded, and **gets a receipt** (`seq: 0`), which gives the sender a fresh
relay time and the friend's here/away state. The relay checks no order of
sequence numbers at all.

- **588 bytes:** a new frame. The relay stamps it.
- **612 bytes:** the 588-byte frame followed by its 24-byte **receipt** (a
  resend). If the receipt is valid for this frame, room and session (under
  `RELAY_SECRET` or `RELAY_SECRET_OLD`), the frame is forwarded with the
  receipt's original stamp. **Decided:** if the receipt is not valid (forged,
  another room or session, a secret changed twice since), the frame is treated
  as new: stamped now, with a new receipt. It is not a protocol error.

### 3.3 Stamped frame (relay → other app), 612 bytes

| Bytes | Field |
|---|---|
| 0–7 | stamp `T`: `u64`, relay time in ms |
| 8–23 | the receipt's MAC (16 bytes): bytes 0–23 are the frame's whole receipt ([§3.4](#34-receipt-24-bytes)) |
| 24–611 | the 588-byte sealed frame, unchanged |

So the receiver holds, for every frame, a stamp the relay can check (a stamp
floor on resume, [§5.4](#54-resume)). Note the order: **the app sends** frame
then receipt (a resend, §3.2); **the relay forwards** receipt then frame.

An app tells the two binary kinds it receives apart by size: 612 bytes is stamped
and sealed, 5–64 bytes is a handshake frame.

**Stamps:** `T = max(arrival, last + 1)`, where `arrival` is the relay's time when
the frame reached the room (`Date.now()` as its message event starts), and `last`
is the highest stamp or session time this room has given or been shown in a valid
ticket or stamp floor. A frame is stamped with its arrival and forwarded at once:
nothing the room is waiting for (the Budget object, Cloudflare's Realtime API)
delays it, because those calls wait on a lane of their own (§10, item 27); a delay
would otherwise be charged to the mover's clock.
Stamps are strictly increasing within one life of the room's object, also across
hibernation (`last` is kept in the sockets' attachments). After a restart (or
when both seats were gone, so nothing was left to rebuild from), every new stamp
is above the ticket's `issued` and every floor shown since, and no `now` is
below them either (#77), except in an `error`, which carries the clock as it is.
A stamp can equal, or be below, a stamp given before the restart to a frame that
the resuming app never saw (the relay keeps nothing): only when the new
machine's clock is behind the last one's by more than the time the app needed to
come back (#146). The clocks of Cloudflare's machines differ by milliseconds,
and coming back takes several round trips. The stamps do not begin ahead of the
clock after a restart to rule that out too: a move that came in time was then
stamped too late, and lost on time. So two frames of **different senders** may
share a stamp; the apps' order `(stamp, sender, seq)` stays total and the same
on both sides. A sender's own frames never share a stamp (its floor covers
them). A resend with a valid receipt keeps its original `T` and does not move
`last`.

### 3.4 Receipt, 24 bytes

| Bytes | Field |
|---|---|
| 0–7 | stamp `T` (`u64`, ms) |
| 8–23 | MAC: the first 16 bytes of `HMAC-SHA256(key, "eighth-rank receipt 1" ‖ room ‖ u64(session) ‖ u64(T) ‖ SHA-256(frame))` |

- `"eighth-rank receipt 1"`: those 21 ASCII bytes; `room`: the 5 ASCII bytes;
  `session`: the seat session's start time (the `started` of the tickets), 8
  bytes; `T`: 8 bytes; `SHA-256(frame)`: 32 bytes, over the 588-byte frame.
- Because the frame's header is hashed, a receipt is bound to the sender, game and
  sequence; because `session` is in it, a receipt from an earlier room with the same
  5 characters does not work.
- To the app a receipt is opaque: it keeps the 24 bytes with the frame, appends
  them when it sends the frame again, and can show it (with the frame's SHA-256)
  as a stamp floor. A receipt the app received with a forwarded frame works the
  same way: the MAC covers the frame, not who sent it.

### 3.5 Tickets, 28 bytes

| Bytes | Field |
|---|---|
| 0 | ticket format: `1` (the same in both protocols) |
| 1 | kind: `1` code ticket (before the game starts), `2` seat ticket |
| 2 | role: `0` creator, `1` joiner |
| 3 | reserved: `0` |
| 4–11 | `issued`: `u64`, relay ms |
| 12–27 | MAC: the first 16 bytes of `HMAC-SHA256(key, "eighth-rank ticket 1" ‖ room ‖ bytes 0–11)` |

- `"eighth-rank ticket 1"`: those 20 ASCII bytes; `room`: 5 ASCII bytes.
- **Code ticket** (kind 1): given to the creator in `created` (`issued` = the
  room's creation time) and to the joiner in `joined` (`issued` = the start of
  that join attempt). Valid **30 minutes** from `issued`. It lets the creator get
  back to a waiting room, and lets either side take its seat if its connection
  dropped between `start` and its `ticket` (**Decided**, so that race cannot lose
  a game).
- **Seat ticket** (kind 2): given to both at `start`. Its `issued` is the game's
  **session**: **the `issued` of the joiner's code ticket of the attempt that
  became the game** (the moment that join began; **Decided 2026-12-12**, so a
  joiner's code ticket names its game exactly, even in a room rebuilt after a
  restart). Valid **12 hours** from `issued`.
- On the wire, in JSON: base64url, 38 characters. The app stores it as given and
  sends it back in `resume`.

### 3.6 The key

`key` is the UTF-8 bytes of the secret `RELAY_SECRET`. The relay signs with
`RELAY_SECRET` and accepts a MAC under `RELAY_SECRET` or, if set,
`RELAY_SECRET_OLD` (for changing the secret without breaking running games). The
app never needs the key.

## 4. Control messages

All JSON. Times are relay ms. `ticket` and `receipt` values are base64url.

### 4.1 App → relay

| `type` | Fields | Who, when | Effect |
|---|---|---|---|
| `resume` | `ticket`: string; `floor`: string, optional (a stamp floor, below) | the **first** message on `/resume`, within 10 s | takes the seat the ticket names ([§5.4](#54-resume)) |
| `start` | `attempt`: number (the join attempt, from `peer joining`) | creator, during a join, **after** it sent its confirmation frame | the relay counts the game and gives both seats a seat ticket, or refuses with `full`; for an attempt that has ended: dropped quietly (§2) |
| `failed` | `attempt`: number | creator, during a join, when the joiner's confirmation was wrong | the joiner is closed 4401; the creator is closed 1000 (the code is burned); for an attempt that has ended: dropped quietly |
| `cancel` | – | creator, while waiting or during a join | any joiner is closed 4410 (`cancelled`); the creator is closed 1000 |
| `voice-check`, `voice-open`, `voice-answer`, `voice-close` | `call`; `sdp` for open and answer ([§11](#11-voice-calls)) | a seat of a started game, only if its relay said `voice: true` | a voice call (§11); up to 4,096 bytes |

**Stamp floor** (`floor` in `resume`): base64url (75 characters) of 56 bytes, the
24-byte receipt of a frame of this game followed by the 32-byte SHA-256 of that
588-byte frame. The app sends the one with the **highest stamp** it holds, from a
frame it sent (its `receipt`) or received (bytes 0–23 of the stamped frame). The
relay checks it exactly as it checks a receipt (§3.4) for the seat's session; if
it is valid, every stamp the room gives from then on is above it. A floor that
does not verify is ignored (the resume goes on). The ticket's own `issued` is
always a floor too. With a code ticket into a waiting room, `floor` is ignored.

### 4.2 Relay → app

| `type` | Fields | When |
|---|---|---|
| `created` | `ticket` (code ticket), `expires` (issued + 30 min), `now` | first message on `/create` |
| `joined` | `ticket` (code ticket), `expires`, `attempt` (this join attempt, 1–3), `now` | first message on `/join` |
| `peer` | `state`, `now`; with `state` `joining`: also `attempt` (1–3); with `left`: also `attempts` (join attempts used, 1–3) | see below |
| `ticket` | `role` (`"creator"`/`"joiner"`), `ticket` (seat ticket), `started` (the session), `expires` (started + 12 h), `voice` (`true`: this relay understands voice messages, §11), `now` | to both seats when the game starts; again after a code-ticket resume into a started game |
| `receipt` | `game`, `seq` (numbers, from the frame), `stamp` (T), `peer` (`"here"`/`"away"`), `receipt` (24 bytes, base64url) | to the sender, for every sealed frame |
| `resumed` | `role`, `state` (`"waiting"`/`"started"`), `peer` (`"here"`/`"away"`; `"none"` while waiting), `expires`, `voice` (`true`, §11), `now` | after a valid `resume` |
| `voice-ready`, `voice-answer`, `voice-offer`, `voice-peer`, `voice-unavailable`, `voice-closed` | `call`, and per type `sdp`, `state`, `reason` or `why`; `now` ([§11](#11-voice-calls)) | answers to voice messages, and the end of a call |
| `error` | `code` (string, [§7](#7-close-codes-and-errors)), `now`; with `full`: also `reason` (`"requests"`; `"cap"` until 2026-12-15) and `opensAt`; with `rate`: also `game` and `seq` of the dropped sealed frame | just before the relay closes a socket with a 4xxx code; or, with `code` `"rate"`, when a message over the rate was dropped (**no close**, §2) |

`peer` states:

| `state` | To | When |
|---|---|---|
| `joining` | creator | a joiner connected; the creator starts its SPAKE2 |
| `left` | creator | the joiner's socket closed before `start`; the room waits again (or, after the third attempt, is closed 4410 `used-up`) |
| `here` | a seat | the other seat came back (`resume`) |
| `away` | a seat | the other seat's socket closed |

`receipt.peer` is `here` when the frame was forwarded to the other seat and `away`
when the other seat had no socket: then the frame was **not delivered** (the relay
keeps nothing), and the app sends it again (with its receipt) when `peer here`
arrives.

Examples:

```json
{"type":"created","ticket":"<38 base64url characters>","expires":1765401800000,"now":1765400000000}
{"type":"receipt","game":1,"seq":7,"stamp":1765400012345,"peer":"here","receipt":"<32 base64url characters>"}
{"type":"error","code":"full","reason":"requests","opensAt":1765411200000,"now":1765400000000}
```

## 5. The flows

### 5.1 Create

1. The creator connects to `/v2/create/<room>`. It sends nothing first.
2. If any connection holds a seat in the room (a waiting creator or a game): close
   **4409** `in-use`; the app draws another code (silently).
3. The relay asks the budget whether a game could start today. No: `error full`,
   close **4503**.
4. Otherwise `created` with the code ticket. The room waits for 30 minutes.
5. While waiting the creator may send only `cancel`. Protocol pings keep the
   socket alive. If its connection drops, it comes back with `resume` and its
   code ticket. The room keeps the code's 30 minutes and its join attempts while
   the relay still holds the old connection (even a half-open one it has not
   noticed yet): if those attempts are **all used** (joins the creator never saw
   counted too), the resume gets `error` `used-up` and close **4410**, as when the
   third attempt's joiner leaves, and the app ends the code (offering a new one).
   Once the relay has closed or dropped the old connection (and the room has
   handled its close), the room is empty and **keeps nothing** (no storage): the resume starts the code again from its
   ticket, with no attempts used and the same 30 minutes.

### 5.2 Join and the handshake

1. The joiner connects to `/v2/join/<room>`. It sends nothing first.
2. Refusals: no creator waiting → **4404** `not-found`; the game already started
   → **4424** `started`; the code is older than 30 minutes → **4410** `expired`
   (the creator is closed 4410 `expired` too); another join in progress and less
   than 60 s old → **4423** `busy` (an older one is closed 4408 `timeout` and
   this join goes on); 3 attempts already used → **4410** `used-up`.
3. Otherwise the attempt counts (1 of 3): the joiner gets `joined` (with its code
   ticket and the attempt number), the creator gets `peer joining` (with the same
   number).
4. Handshake frames flow both ways, forwarded unchanged, each with the attempt in
   byte 3: each SPAKE2 message, then the joiner's confirmation.
5. The creator checks the joiner's confirmation.
   - **Wrong:** the creator sends `failed` (with the attempt). The joiner is closed **4401**
     `wrong-code`, the creator **1000**. The code is dead; the creator makes a new
     one.
   - **Right:** the creator sends its own confirmation **as a handshake frame
     first**, then `start` (with the attempt).
6. On `start` the relay asks the budget to count the game. Refused: both get
   `error full` and are closed **4503**. Counted: both get `ticket` (their seat
   ticket; the same `started`), and from now on only sealed frames are allowed.
   Handshake frames after `start` close the socket 4400. If one side's socket was
   already lost, the other gets `peer away` right after its `ticket`; the lost
   side takes its seat later with its code ticket (§5.4).
7. Between `start` and `ticket` neither app sends anything.
8. If the joiner's socket closes during the join, the creator gets `peer left`
   and the room waits again; after the third attempt the creator gets
   `error used-up` and is closed **4410**. If the creator's socket closes during a
   join, the joiner is closed **4402** `creator-away` (the attempt is used).

### 5.3 The game

- Each seat sends sealed frames. For each one the relay replies to the sender with
  `receipt` and forwards the stamped frame to the other seat if it is there.
- A seat whose socket closes: the other gets `peer away`. A seat that resumes: the
  other gets `peer here`.
- The room lives **12 hours** from `started`. After that any message closes both
  sockets **4410** `expired`, and seat tickets no longer work.
- **Leaving:** when the app leaves the room for good (the game is over and the
  player leaves, or no rematch), it closes the socket with **1000**. Any other
  close (or none) is a lost connection: the other seat sees `peer away` either
  way, but the relay's numbers count only a 1000 close of the last seat as a game
  that ended normally.

### 5.4 Resume

1. Connect to `/v2/resume/<room>`, then send
   `{"type":"resume","ticket":"…","floor":"…"}` (`floor` optional, §4.1) as the
   first message within 10 s (else **4408** `timeout`, checked when the next
   event reaches the room). Any other first message: **4400**.
2. A ticket that does not decode to 28 bytes, has a wrong version, kind, role or
   reserved byte, or a MAC that fails under both secrets: **4403** `bad-ticket`.
   One older than its life (30 min code / 12 h seat): **4410** `expired`.
3. **Seat ticket:** if the room holds a game with another session: **4409**
   `in-use`. Otherwise the socket takes the seat; any older socket on that seat
   is closed **4001** `replaced` (also one whose connection has closed while its
   close has not reached the room yet: its close then changes nothing, §10 item 29); the app gets `resumed` (`state: "started"`),
   the other seat gets `peer here`. This also works when the room's object was
   restarted and is empty: the ticket alone rebuilds the seat. If the room holds
   a waiting creator (it came back first after a restart, with its code ticket)
   and a **joiner's** seat ticket arrives for a game that began within that code's
   30 minutes, the waiting creator takes its seat too: it gets `ticket` (its seat
   ticket), then `peer here`. Any other waiting session: **4409**.
4. **Code ticket, creator:** if the creator is waiting in this same room session
   (or the room is empty), the socket becomes the waiting creator (`resumed`,
   `state: "waiting"`, `peer: "none"`); an older creator socket is closed 4001
   (also one whose close has not reached the room yet: the code keeps its join
   attempts, §10 item 29), and a join in progress is closed 4402. If the game already started from this
   code, the socket takes the creator's seat and gets `ticket`, then `resumed`.
   In a room rebuilt from the joiner's seat ticket (the relay no longer knows the
   code), "from this code" means the game began within the code's 30 minutes
   (after its `issued`). Otherwise **4409**.
5. **Code ticket, joiner:** if the room's game has the session equal to the
   ticket's `issued` (that very join attempt became the game), the socket takes
   the joiner's seat (`ticket`, then `resumed`), also in a room rebuilt from the
   creator's seat ticket after a restart. A join attempt cannot be resumed before
   `start`: with a creator waiting, or another game, **4410** `expired` (join
   again). With **nobody** in the room (the object may have restarted before the
   creator came back): **4408** `not-yet`: resume again with the usual backoff;
   after 5 minutes from the ticket's `issued` the answer becomes 4410.
6. **A refused resume changes nothing**: only the new socket is closed; the room
   (its seats, its waiting creator, its stamps) is as before.
7. The app then sends its pending frames again, each with its receipt if it has
   one (at most 16 pending, at most 4 a second).

### 5.5 Teaching sessions

The two `/session/` paths use the same subprotocol and five public code
symbols as games. The Worker prefixes the Room object's name with `session:`
so that the two room kinds can use the same five symbols independently. Each
session has one teacher and up to 25 student connections (owner, 2026-12-20;
ten before): the teacher's app asks for its class size when it creates the
session, and every join is limited by its address and by its room
([class size and join limits](#class-size-and-join-limits), at the end of
this section). The teacher starts with `created` and keeps the same code while
connected.

- A student gets `joined {id}` and the teacher gets `join {id}`. The teacher is
  0. Positive student numbers increase on each join, including a return.
  An occupied place is freed by leaving or failing the exchange. The room
  accepts at most 2 × its class size + 10 join attempts per minute (60 for
  25 students, 30 for ten), so a full class on one Wi-Fi can retry
  ([join limits](#class-size-and-join-limits)). It checks
  for unfinished exchanges older than a minute and sessions at least 12 hours
  old on subsequent activity.
- Each binary message starts with the student's big-endian `u32` number.
  The rest is a protocol 2 handshake (attempt 1) or sealed frame (588 bytes,
  game number equal to the student number). The relay checks direction and
  routes only between that student and the teacher. There are no receipts.
  A sealed message including its routing number is 592 bytes.
- A fresh SPAKE2 exchange uses the bytes of `8th Rank session 1`, the four
  bytes of the student number and the six secret code symbols as its password.
  Both parties use the game transcript and directional key derivation. The
  student confirms first. The teacher can send `reject {id}` to close that
  connection with `wrong-code`. An unsuccessful join leaves other connections
  and the teaching code intact.
- Each direction starts at sequence 1 and requires consecutive numbers.
  The teacher ignores an authenticated repeat of an already delivered student
  frame. Gaps, invalid authentication and repeated teacher frames still fail.
  Plaintext kind 1 carries a zero-padded JSON packet in the existing body.
  The student sends `Name` once at join. Names stay fixed until departure.
  The teacher sends the roster in individual `Member` packets. If the teacher
  has switched tabs, the joining student next receives a `Previous` snapshot
  of the other board and any marks on it. The `Board` snapshot of the current
  tab and its annotations follow. Students can view the other tab locally
  without sending messages or affecting other participants.
  Board and roster changes use `Member`, `Left`, `Board`, `Previous`, `Moves` or `Annotations`. Names,
  moves, assignments, positions and drawings stay inside encrypted packets.
- `Board` includes the `proper` and `flipped` flags. Free mode carries a
  placement in `fen`, up to two squares in `last` and `fivefold: false`.
  Proper mode carries a six-field FEN, the last UCI move (empty at the start)
  and a `fivefold` flag for the automatic draw that requires move history.
  Both the desktop and the window check `fingerprint` using the placement
  in Free mode and Online's first four FEN fields in Proper mode.
  Each snapshot uses named fields. The `bar` flag enables the evaluation bar
  on students' boards. `score` is null until shared and settled, then carries
  `kind` (cp or mate) and `value` from the side to move. The independently
  shared `quality` is null until the last move is judged. Free mode always
  has `bar` false and both values null. The teacher sends the position
  immediately and can send an updated snapshot when the engine finishes.
  Only the currently displayed line is shared. A different move after stepping
  back replaces the remaining moves in Sessions. Engine suggestions stay private.
- `Board` and `Previous` each contain a pair `[keep, position]`. Retain
  the first `keep` bytes of the last Proper line, append any preceding
  `Moves` chunks, then append `position.line` (up to 64 bytes). A new
  student's first snapshot and every Free snapshot use zero for `keep`.
  The full line uses UCI moves separated by spaces. A normal move still
  needs only one encrypted frame per student. Long jumps and late joins
  can send extra chunks in order, with no intermediate board updates.
  The receiver bounds the complete line at 128 KiB, checks the moves and
  verifies they reach the displayed position before showing them.
- Proper snapshots can include `control {white, black, revision}`. Each field
  is a `u32`. Seat 0 owns any unassigned side. Without student assignments
  and in Free mode, `control` is null. The revision advances on a move, a
  history jump, a reset or a change to the seat playing the current turn.
  Drawings, tab switches, flips and engine feedback preserve the revision.
- A student sends `Propose {uci, fingerprint, revision}` to the teacher.
  The authenticated channel identifies the seat. The teacher checks that it
  still owns the turn, the position and revision match, and the move is legal
  in the current game. There is no move deadline. A rejected proposal leaves
  the game unchanged. On acceptance the teacher sends everyone the resulting
  `Board`, including the sender. If Free is live, `Previous` carries the new
  Proper position instead. This leaves Free and the teacher's tab unchanged.
  Departing students lose their assignments. Reset clears both colours.
- Puzzle rounds reuse each student's encrypted channel. A teacher's
  `Puzzle {round, data}` starts a private game from a FEN, goal, number
  of solver moves and remaining milliseconds. A round lasts 1, 3, 5 or
  10 minutes. Only closed rounds have zero milliseconds remaining.
  Late joiners get the remaining time or a closed round. Private drafts,
  saved names and notes, library IDs and engine evaluations stay local.
  A tab change leaves the Free and Proper boards intact.
- A student's `Attempt {round, step, seq, action}` carries a UCI move or a
  request for a hint. Only the authenticated seat can advance its game.
  The teacher app ignores stale rounds, repeated sequences, mismatched
  steps and expired attempts. A student's clock starts when the round's
  message arrives, and an answer takes time to travel, so a move still counts
  for one second after the teacher's clock reaches zero. Only then does the
  round end, unless the teacher ends it sooner. A move that arrives after the
  end earns nothing, and shows as "Too late" to the teacher and to the student,
  whose app still had it waiting when the round's end arrived. A hint request
  gets no extra second. A private answer echoes the sequence and
  step and contains only the verdict and any scripted reply. The first hint
  reveals a square and the second an arrow. Each permission change advances
  the seat's grant number, invalidating outstanding hint requests.
- The teacher retains each completed solution in memory. Revealing one sends
  `Solution {fen, line, notify}` for independent replay. An explicit reveal
  sets `notify` to true. Catch-up for a new seat sets it to false.
  `Review {line, motif}` carries the displayed prefix of the current solution,
  up to 59 plies. `Drawings {ply, marks}` carries up to 12 packed `u16` marks
  using the same colour and square encoding as `Annotations` below. Only
  teacher drawings matching the current round and review step are applied.
  Changing the step clears the marks. Revealing a past solution leaves the
  active puzzle and score visibility unchanged.
- **Publish scores** sends up to ten `[seat, points]` pairs for a completed
  round, even if a newer puzzle is live. A larger class gets its rows in
  several messages of up to ten: `ScorePart` messages, then the `Results` (or
  `Recap`) that completes the round. Only the teacher keeps the class
  breakdown of results, attempts, mistakes, hints and solve times. Both
  publication and late-join messages reject rows containing extra fields.
  Names come from the roster. A late join receives a `Recap` per completed
  round with scores set to null for a private round, followed by any revealed
  solution. A seat missing from a published round gets zero for that puzzle.
  Students total the published rounds locally, counting each round once.
  Each solve earns 10 points. Unsolved puzzles earn zero. Each accepted
  hint costs one point, so scores can be negative. Granting permission is
  free. Each message fits the same 512-byte body.
- `Chat {from, to, text}` uses the existing encrypted channels. The teacher
  verifies the sender's seat. A null recipient goes to the whole group,
  including the sender. Private messages travel only between the teacher
  and one student. `Muted(true)` blocks student group posts, including
  messages still in transit. Late joiners receive the mute state. Rejections
  return `ChatMuted` or `ChatBusy` to the sender alone. The app uses Online's
  one-line limit of 100 characters or 200 UTF-8 bytes, whichever comes first,
  and one send per second. The teacher also limits incoming messages per
  student and group broadcasts across the class. No chat is replayed on join.
- The teacher sends `Annotations {board, data}` after a drawing is completed
  or erased. `board` is the position fingerprint. `data` is the complete set of
  up to 12 marks, encoded as unpadded base64url. Each mark is a big-endian
  `u16` with value `(colour << 12) | (from << 6) | to`. Colours 0–3 are green,
  red, blue and yellow. Squares run from a1 = 0 to h8 = 63, with equal squares
  for a circle. The set fits in one 512-byte body per student. An empty set
  clears the marks. A changed position or last move also clears them. Flipping
  the board preserves them. Changing modes restores the new board's marks
  after the position arrives. When two lines reach the same position with the
  same last move, the teacher explicitly clears any old marks on a jump.
  Students never send drawings.
- The teacher's socket has an allowance of 20 messages for each student its
  class can hold and regains 5 for each per second: 500 and 125 per second
  for 25 students (200 and 50 for ten). Each student socket has 20 and
  regains 5 per second. Exceeding the allowance closes that socket. The
  teacher's app uses Online's rate control for all outgoing messages,
  allowing 450 immediately and 100 per second after that (18 and 4 for each
  of 25 students). Student apps use the same rate control with 18
  immediately and 4 per second after that. One board or drawing update to
  25 students uses 25 messages.
- When a student leaves, the relay sends `left {id}` to the teacher. A new join
  gets a fresh key and the latest board. Losing the teacher closes the session.
  A student who loses the connection may join again with the same code while
  the teacher remains connected. There is no persisted board or resume ticket.

#### Class size and join limits

**Class size.** The teacher's app asks for it when it creates the session:
`/v2/create/session/<room>?students=25`. A whole number from 1 to 25 is kept
for the room's life, in the teacher's socket attachment (§9); a create without
it, or with any other value, gets 10, the size 0.9.5 apps expect. A class that
a relay from before 2026-12-20 created keeps no size and holds ten. A join to a
full class is refused with `busy` (4423). Joins carry no parameter.

**Join limits.** A join passes the address's limit (in the Worker) and then the
room's; either refuses it with `rate-limited` (4429).

- **The room's:** at most 2 × the class size + 10 join attempts a minute from
  all addresses together (60 for 25 students, 30 for ten). Every join that
  reaches the room counts, whether it gets in or is refused (`busy`,
  `rate-limited`). The minute starts at the create, and again at the first
  connection a minute or more after the last start.
- **The address's**, checked by the Worker before the room under a salted
  SHA-256 of the address (per Cloudflare location and approximate, as in §1):
  - A join to a class that this Worker has not found in the last minute is a
    *lookup*: `RATE_LIMITER`, 30 a minute, on one counter for all of the
    address's lookups, apart from its games' `/create` and `/join`. A code not
    in use (4404) is never remembered, so every try with it is a lookup.
  - A join to a class that this Worker found in the last minute (a join of it
    reached the room in the last minute, whatever the answer):
    `SESSION_LIMITER`, **60 a minute for that address and that class**, a
    binding with a namespace of its own (its own counters).
  - The teacher's create counts on the address's limit of `/create` and `/join`
    (`RATE_LIMITER`, 30 a minute, §1), as a game's does.

  Each Worker remembers up to 1,024 classes, never a code that was not found.
  When a class joins at once, other joins on that Worker wait up to a second
  for the first lookup of that class. Different Worker instances may each need
  a first lookup. These hints affect rate limiting only: only the room decides
  who may enter.

**What one address can do** (a whole class on one school Wi-Fi, one Worker):
the first join of a class is a lookup and the next ones count on
`SESSION_LIMITER`, so the room's limit decides. A class of 25: 25 students get
in and 35 more attempts may follow in the same minute (students coming back,
or retrying and told `busy` while the class is full); the 61st attempt is
refused 4429 by the room. A class of ten: 30 attempts, then the room refuses.
The address keeps its other limits untouched: 30 game connections a minute
(the teacher's create is one of them) and 30 lookups (the class's first join is
one of them). Without the `SESSION_LIMITER` binding (a setting forgotten), joins
to a found class are checked against `RATE_LIMITER` under the same key and
counted `errors.noSessionLimiter`: about 31 attempts a minute from one address
(the lookup and 30 more).

**Rollout.** Deploy the relay before releasing the app that asks for 25: a
0.9.5 teacher asks for no size and gets ten on either relay, and classes
created before the deploy keep ten. Once an app that asks for 25 is published,
never roll the relay back to a version from before this one: a relay from
before ignores the size, holds every class to ten and gives the teacher's
socket the allowance for ten, below what the new app sends at once.

## 6. The budget

Before `created` and at `start` the room asks the Budget object. A new game is
refused when the Durable Object requests used today (UTC) + the estimate for the
games still running and for this new game ≥ 85% of `DAILY_REQUEST_ALLOWANCE`
(100,000; owner, 2026-12-15). Requests are the only limit: the number of games
is not capped (owner, 2026-12-15; until then at most `DAILY_GAME_CAP`, 5,000).

At session creation the budget reserves 25 game estimates, one per possible
student, including when the teacher is alone and whatever class size the
teacher asked for: 25 × 15 = 375 requests at `GAME_REQUEST_ESTIMATE` 15 (ten
estimates, 150 requests, before 2026-12-20). As a rough estimate, 85% of
100,000 requests holds about 226 such reserves at once with no games running
and nothing used yet (about 566 at ten). The same reserve counts toward
future game and session admissions. Each reservation has a random lease ID
and expires after 12 hours. It survives UTC midnight and is released by the
teacher's final report. Reports run on the existing background queue. Session connections and messages count toward usage
while the games-started and games-ended counters remain specific to games.

"Used today" is the larger of two counts:

- **The relay's own:** the connections and incoming messages the rooms report
  (at a game's start, every 30 minutes and at its end), the calls to the Budget
  object and the runs of its alarm. It sees a game the moment it starts.
- **Cloudflare's** (with `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` set): the
  account's Durable Object requests since 00:00 UTC as Cloudflare bills them
  (`durableObjectsInvocationsAdaptiveGroups` by type; the events of hibernated
  WebSockets at `MESSAGES_PER_REQUEST` to one), asked by the Budget's alarm every
  5 minutes while games, sessions or calls run, and once after any request; with nothing
  running the alarm sleeps. Cloudflare shows a request a minute or two late and a
  WebSocket's connection only once it has closed (measured 2026-12-15), so what
  the relay counted since the measure is added to it; a measure older than 15
  minutes, or of another day, is not used.

The refusal is `{"type":"error","code":"full","reason":"requests","opensAt":<next 00:00 UTC in ms>,"now":…}`
(`"cap"` until 2026-12-15) and close **4503**. Running games are never stopped by
the budget. Details and numbers: `workers/online-relay/src/budget.ts`;
`pnpm relay:stats` shows both counts for each day.

## 7. Close codes and errors

**The app acts on the `error` message.** The close frame follows at once, but a
runtime may complete the closing handshake (and the TCP connection) later: in
workerd, a hibernatable socket that never sent a message is torn down about 10 s
after the close frame. The close frame itself arrives at once (tungstenite yields
it as it comes).

Before every close with a 4xxx code the relay sends `{"type":"error","code":…}`;
the close reason is the same `code` string (for 4400 that is the detail:
`bad-frame`, `bad-json`, …). The **close code** is authoritative. The one `error`
without a close is `rate` (§2).

| Close | `code` | To whom, when | What the app does / says |
|---|---|---|---|
| 1000 | `done` | the creator, after its `cancel` or `failed` | nothing; the room is gone |
| 4001 | `replaced` | a seat, when a newer connection took it with a ticket | stop using this connection; do not reconnect (the newer one is the app's own) |
| 4400 | `bad-frame`, `bad-json`, `not-allowed`, `bad-first`, `too-fast` | anyone who broke this contract (`too-fast`: 50 messages in a row dropped for the rate) | a bug: "Something went wrong with the online game"; may resume once with the ticket |
| 4401 | `wrong-code` | the joiner, after the creator's `failed` | "That code did not work." |
| 4402 | `creator-away` | the joiner, when the creator's socket closed during the join | "Your friend's connection dropped. Try again." (join again) |
| 4403 | `bad-ticket` | `/resume` with a ticket that is not valid | the game cannot be resumed; save it unfinished |
| 4404 | `not-found` | `/join` when no creator is waiting | "This code is not in use. Ask your friend for a new one." |
| 4408 | `timeout`, `not-yet` | `/resume` without `resume` in 10 s; a join idle for 60 s that a newer join replaced; a joiner's code ticket into an empty room (§5.4) | reconnect / join again; `not-yet`: resume again with backoff |
| 4409 | `in-use` | `/create` on a room in use; a resume into another session | create: draw another code; resume: the game cannot be resumed |
| 4410 | `expired`, `used-up`, `cancelled` | a code past 30 min; the third attempt used; the creator cancelled; a room past 12 h; an expired ticket | joiner: "This code is not in use. Ask your friend for a new one."; creator: make a new code; seat: the room's 12 hours are over |
| 4423 | `busy` | `/join` while another join is in progress | "Someone is joining this game right now." |
| 4424 | `started` | `/join` after the game started | "This game has already started." |
| 4426 | `version` | any `/v<n>/` other than `v2` (`v1`, 0.6.0's, too) | "Update to play online" |
| 4429 | `rate-limited` | more than 30 new connections a minute to `/create` and `/join`, or more than 120 to `/resume`, from the address (§1); a join to a class over its address's or its room's limit ([class size and join limits](#class-size-and-join-limits)) | "Too many attempts from your network. Try again in a minute." |
| 4500 | `relay-error`, `not-configured` | the relay failed (budget unreachable, a missing secret, an unexpected error) | "The online play server had a problem." Retry later; a game resumes, but the third 4500 within 10 minutes ends it (kept to return to later: "You can return to this game later.") |
| 4503 | `full` | `/create`, or both seats at `start`, when the budget refuses | "Online play is full for today. It opens again at 00:00 UTC (in 3 h 12 min)." from `opensAt` and `now` |

Codes the runtime may give: 1001 (going away: the relay was updated or restarted;
resume), 1006 (connection lost; resume). **Any close code the app does not know
means "resume"** (with its ticket, after its backoff). Cloudflare documents no
close code for a deploy that has to close a room's sockets (a room still busy
when the deferred update's 5 minutes run out) or for a restart of its servers:
the app must not count on 1001.

## 8. Pings

- The app sends a WebSocket **protocol ping every 25 s**. The runtime answers with
  a pong without waking the room, and pings are not billed.
- **Decided:** a text frame that is exactly `ping` is answered with the text `pong`
  by the runtime's auto-response (`setWebSocketAutoResponse`), also without
  waking the room or using the rate bucket. The app may use it if a proxy hides
  protocol pongs.
- No pong within 10 s: the app treats the connection as lost and resumes.

## 9. What the relay keeps

- Per socket, in its WebSocket attachment (lost when the socket closes): room,
  role, kind (waiting / joining / seat), the session times, join attempts, the
  rate bucket, the last stamp, and request counts not yet reported to the budget.
- In a teaching session (§5.5), the teacher's attachment also keeps the class
  size, fixed at create (a class a relay from before 2026-12-20 created has
  none and holds ten), with the class's budget lease, the next student number
  and the minute's join attempts; a student's keeps its number, its join time,
  its rate bucket and whether its exchange finished. Each is gone with its
  socket, and losing the teacher closes them all.
- Per socket also: the connection's country (2 letters, for the daily count of
  games per country) and counts not yet reported; all gone with the socket.
- Per seat in a voice call, also in its attachment: the call's tag, its SFU
  session id, the mids of its published track and of its subscription, whether it
  hears the friend, and when the call's lease is due for renewal (§11). Never an SDP.
- Nothing in Room storage, no alarms, no logs. The Budget object keeps one row per
  UTC day for 90 days: the budget's numbers and the health numbers, totals only
  ([online-relay-stats.md](online-relay-stats.md)).
- The Budget object also keeps the voice ledger (§11.5): one row per voice
  period (bytes reserved and used, calls), and one row per call in progress (its
  lease and its SFU sessions and mids), deleted when the call ends. It has one
  alarm, set to the earliest lease's end.

## 10. Decisions taken here (not in the design)

1. Big-endian integers everywhere, including the sealed header.
2. A handshake frame has the same 4-byte header as a sealed frame (kind 1; byte 3
   the join attempt since item 16) and
   1–60 payload bytes.
3. The creator sends its confirmation **before** `start`; handshake frames are
   only allowed until the tickets are given.
4. Code tickets (kind 1) for both sides, valid 30 min, so a socket lost between
   `start` and `ticket` can still take its seat; the creator also uses its code
   ticket to come back to a waiting room.
5. MACs are HMAC-SHA256 truncated to 16 bytes; the receipt also binds the session
   start, so a room name used again later cannot reuse old receipts or tickets.
6. A resend with a receipt that does not verify is stamped as a new frame, not
   refused.
7. Refusals after the upgrade are close codes (with an `error` message first), so
   the app reads one thing; only non-app requests get HTTP errors.
8. A join in progress expires after 60 s if another joiner arrives; a resume
   socket must send `resume` within 10 s. Both are checked when an event
   arrives (no alarms).
9. The budget is asked at `create` (no count) and counts at `start`. Rematches
   in the same room are not new games for the cap; their requests are measured.
10. Text `ping` → `pong` by auto-response, besides protocol pings.
11. Sequence numbers must be below 2^53, so they fit in JSON.

**Changed on 2026-12-12** (after the reliability research, `docs/online-testing.md`):

12. The relay forwards each sealed frame with its whole receipt: 320 bytes
    (stamp 8, MAC 16, frame 296) instead of 304, so receivers hold checkable
    stamps.
13. `resume` takes an optional stamp `floor` (a receipt plus its frame's
    SHA-256); a valid one keeps the room's new stamps above it, even after the
    object was restarted elsewhere. The ticket's `issued` is a floor as well.
14. Sequence 0 marks an unsequenced sync: stamped, forwarded and given a
    receipt like any sealed frame.
15. Over the rate, a message is dropped with `error` `rate` (and the frame's
    `game` and `seq`), and the socket stays open; only 50 drops in a row close
    it (4400 `too-fast`).
16. **Join attempts are numbered** (2026-12-12, after the Rust helper's
    simulation found an honest creator closed 4400): `joined` and `peer joining`
    carry `attempt` (1–3); byte 3 of every handshake frame and the `attempt`
    field of `start` and `failed` name it. A creator's message for an attempt
    that has ended is dropped quietly (not answered, not forwarded), whether the
    room is waiting again or a newer join has begun.
17. **Resuming into a room rebuilt after a restart** (2026-12-12, after the Rust
    helper's soak lost a game when the object restarted between `start` and the
    joiner's `ticket`): the game's session is the joiner's attempt (`started` =
    the joiner's code ticket's `issued`), so the joiner's code ticket is checked
    exactly, with no time window (a window would also admit an earlier failed
    attempt's ticket). A joiner's code ticket into an empty room gets 4408
    `not-yet` (resume again) for 5 minutes; a creator's code ticket into a game
    rebuilt without its code is accepted if the game began within the code's 30
    minutes; a joiner's seat ticket brings a creator that came back first with its
    code ticket into the game. A refused resume never leaves anything behind.
18. **A code's join attempts and the creator's resume** (2026-12-12, after the
    soak): a creator's code-ticket resume into a room whose join attempts are all
    used gets `used-up` 4410. The relay can only know the count while it still
    holds the creator's old connection; once the room is empty, a code-ticket
    resume starts the code again (the relay keeps nothing). A conformance model
    must forget a room's attempts when its last connection is gone.

**Voice calls (2026-12-12, milestone 1 of docs/voice-channel-plan.md):**

19. Cloudflare Realtime SFU carries the audio; the relay only signals and holds
    the SFU app's secret. Voice messages are text control messages of up to
    4,096 bytes (an SDP offer is 1–2 KB); every other type keeps 256.
20. `"voice": true` in `ticket` and `resumed` means "this relay understands voice
    messages"; an app never sends one to a relay that did not say so (an older
    relay closes 4400 on an unknown type). Whether voice is *available* is what
    `voice-check` and `voice-open` answer.
21. Consent at the relay follows from the order: a seat is subscribed to the
    other's track only once **both** seats opened the same call (each app opens
    only after its own person pressed Talk or Accept).
22. One call per room; a `voice-open` of another call ends the one still on
    (`replaced`). A seat's second `voice-open` of the same call: `busy`.
23. **A relay connection that drops keeps the call** (since voice reconnect;
    milestone 1 ended it): the media does not pass the relay, so a seat whose
    connection is only **lost** (1006, or the app's 4000 while it reconnects)
    keeps its part of the call, which waits in the Budget's ledger; the friend
    hears `peer away` only. Back with its ticket, the seat gets its part again
    (from the old connection if it is still open, 4001, else from the ledger:
    `voice.rebuilt`). A seat that **leaves** (its app closes with 1000) or that
    the relay closes ends its call (`left`); a seat that never comes back ends it
    when its friend's app gives up, or when the lease runs out (the Budget's
    alarm). §11.3 step 6.
24. Late voice messages (`voice-answer` of a call that ended, or said twice) are
    dropped quietly; `voice-close` of a call the room no longer has is answered
    `voice-closed hangup` to its sender only. Malformed ones close 4400 `bad-json`.
25. The monthly voice budget is the relay's own estimate (Cloudflare documents no
    stop past its free 1,000 GB): 80 kbit/s per listener for every second of a
    call, leases of 10 minutes renewed at messages, an alarm for leases nobody
    renews. Every voice setting is a Worker secret; missing or not valid turns
    voice off, never unlimited.
26. Every Realtime API call gives up after 3 s; its timer is cleared as soon as
    the answer is read, so the room can hibernate.
27. **Frames never wait** (2026-12-13, after the edge-case review): the room
    handles its events one at a time, in order, but nothing there waits on the
    network once a game runs. Calls to the Budget object and to Cloudflare's
    Realtime API (the 30-minute report, a call's lease renewal, every voice
    request, a call ended by a seat's leaving, a seat's part of a call after a
    resume) run on a second lane, one at a time and in the order they were
    asked for; a frame is stamped with its arrival and forwarded at once, and
    the report and the renewal come after it. A voice request is carried out as
    of when it arrived, even if its seat has left since (the leaving's end of the
    call comes after it). Every call to the Budget object gives up after 3 s
    (`errors.budgetTimeout`); `create` and `start` then refuse 4500 as before.

**Several games at once (0.8.0, 2026-12-13; the multi-game design §7 and the
isolation tests, [online-testing.md](online-testing.md) §8):**

28. **`/resume` has its own per-address limit**, 120 new connections a minute,
    apart from `/create` and `/join` (30): a reconnect of every game on one
    network never uses up the limit of new games, or the other way round.
    Refusals are counted by endpoint. The ticket comes in the first message, so
    the Worker cannot check it first; a `/resume` without one costs one room
    request and is closed within 10 s (4408), as a `/join` flood costs today.
29. **A connection that closed but whose close the room has not handled yet**
    (the runtime marks the socket closed at once, and tells the room after the
    events already on their way) is replaced by a resume of its seat, or of its
    waiting code, as an open one would be. Before, its close came next: it told
    the friend `peer away` although the seat was back (the friend's last word was
    "away"), and a code's join attempts started again from 0. Both were found by
    the isolation tests.

## 11. Voice (calls)

A 1-to-1 voice call between the two seats of a started game. The audio goes
through **Cloudflare Realtime SFU**, end-to-end encrypted by the apps (SFrame,
keys from the game's own key exchange: neither the relay nor Cloudflare can hear
a call). The relay signals: it asks Cloudflare's API to publish each seat's
microphone, to subscribe each seat to the other's track once both agreed, and to
close the tracks; it keeps the monthly voice budget. The design is
[voice-channel-plan.md](voice-channel-plan.md); what the apps send each other
(call request, accept, decline, end, mute) travels in sealed frames like any
other message and is not the relay's business.

### 11.1 The call's tag

The apps never show the relay the call's id. Each derives the same **tag**:
base64url (no padding) of the first 16 bytes of
SHA-256(`"8th Rank voice call 1"` ‖ call id) → **22 characters**,
`^[A-Za-z0-9_-]{22}$`.

### 11.2 Messages

App → relay (text, a JSON object of **at most 4,096 bytes**, one token from the
rate bucket each; allowed only on a seat of a started game, anything else 4400
`not-allowed`; unknown fields ignored):

| `type` | Fields | Meaning |
|---|---|---|
| `voice-check` | `call` | could a call start now? (asked before ringing the friend; nothing is reserved) |
| `voice-open` | `call`, `sdp` (the app's offer: one audio section to publish) | this seat joins the call: publish its microphone |
| `voice-answer` | `call`, `sdp` (the app's answer) | the answer to the relay's `voice-offer` |
| `voice-replace` | `call`, `sdp` (a new offer: one audio section to publish) | this seat's voice connection was lost: a new session replaces its old one |
| `voice-close` | `call` | hang up |

Relay → app (each also has `now`):

| `type` | Fields | When |
|---|---|---|
| `voice-ready` | `call` | `voice-check` found voice available |
| `voice-answer` | `call`, `sdp` (the SFU's answer) | the seat's track is published |
| `voice-offer` | `call`, `sdp` (the SFU's offer of the friend's track) | both seats published: answer it with `voice-answer` |
| `voice-peer` | `call`, `state`: `"on"` | Cloudflare took the seat's answer: it hears the friend |
| `voice-unavailable` | `call`, `reason`: `month`, `off`, `service`, `busy` | refused (below) |
| `voice-closed` | `call`, `why`: `hangup`, `left`, `max-length`, `expired`, `replaced`, `error` | the call ended, to both seats |

`reason`: `month` the month's voice budget is used up ("Voice is not available
this month."); `off` a voice setting is missing or not valid; `service`
Cloudflare's API or the Budget object failed; `busy` this seat already opened
this call (the last three: "Voice is not available right now.").

`why`: `hangup` a seat sent `voice-close`; `left` a seat left the room (its app
closed with 1000, or the relay closed it); `max-length` the longest call
(`VOICE_MAX_CALL_MINUTES`) was reached; `expired` the call's lease ran out with
nobody renewing it; `replaced` a new call in the room, or a new connection took
a seat; `error` Cloudflare refused a subscription or a renegotiation.

A malformed voice message (a `call` that is not a tag; `voice-open`,
`voice-answer` or `voice-replace` without an `sdp` string starting `v=0`; an
offer whose audio section has no `a=mid:`) closes **4400** `bad-json`.

### 11.3 What the room does, in order

The room carries out voice requests one at a time, in order, on its side lane
(§10, item 27), so the calls to Cloudflare for one session never overlap
(Cloudflare: "Serialize mutations that target the same SFU session"), and they
never delay a game's frames. Base `https://rtc.live.cloudflare.com/v1/apps/<REALTIME_APP_ID>/`,
header `Authorization: Bearer <REALTIME_APP_SECRET>`; a non-2xx answer or an
`errorCode` (top level or on a track) is a failure (`errors.realtime`); each call
gives up after 3 s (`errors.realtimeTimeout`).

1. **`voice-check`**: settings not valid → `voice-unavailable off`. Budget
   `POST /voice/check`: `month` → `voice-unavailable month`; unreachable →
   `service`; otherwise `voice-ready`.
2. **`voice-open`** from seat X:
   1. settings not valid → `off`; X already opened this call → `busy`;
   2. another call is on in the room → it ends (`voice-closed replaced` to both);
   3. Budget `POST /voice/start {room, call}` takes the call's lease (the second
      seat's start finds it): `month`/`off` → `voice-unavailable` with it;
      unreachable → `service`;
   4. `POST sessions/new`, then `POST sessions/<X>/tracks/new`
      `{"sessionDescription":{"type":"offer","sdp":…},"tracks":[{"location":"local","mid":<the offer's audio mid>,"trackName":"s0"|"s1"}]}`
      (`s0` creator, `s1` joiner). A failure → `voice-unavailable service`, and
      the call ends (`error`) if the other seat had published, else the lease is
      given back;
   5. X's part goes into its attachment; Budget `POST /voice/sessions` records
      the session and mid (for the alarm); `voice-answer` to X;
   6. if the other seat Y has published this call: for X then Y,
      `POST sessions/<S>/tracks/new`
      `{"tracks":[{"location":"remote","sessionId":<the other's session>,"trackName":<the other's track>}]}`
      → the SFU's offer and the new track's mid; Budget `/voice/sessions` again;
      `voice-offer` to that seat. A failure ends the call (`error`).
3. **`voice-answer`** from X, with a subscription waiting for it:
   `PUT sessions/<X>/renegotiate {"sessionDescription":{"type":"answer","sdp":…}}`
   → `voice-peer on` to X. A failure ends the call (`error`). Late or repeated:
   dropped quietly. **One offer at a time per session** (Cloudflare: "Serialize
   mutations that target the same SFU session", else 406): a subscription that
   must be made again while X's offer waits for its answer (Y replaced its track
   meanwhile) is made once this answer came: the old subscription closed
   (`force: true`), a new one to Y's new track, its offer to X.
3a. **`voice-replace`** from X (its voice connection was lost: Wi-Fi to a
   hotspot, a sleep; docs/voice-channel-plan.md §4.6):
   1. settings not valid → `off`;
   2. X holds no part of the call: if Y is in it, as `voice-open` (X's part was
      lost, the lease is found); else `voice-closed hangup` to X only;
   3. X's old tracks (its publish and its subscription) closed with
      `force: true`, and Y's subscription to X's old track (now, or once Y's
      waiting offer is answered);
   4. `POST sessions/new` and `POST sessions/<X'>/tracks/new` (local, the new
      offer's mid, the same track name); a failure → `voice-unavailable service`
      and the call ends (`error`);
   5. no new lease (the call's goes on: the ledger counts listeners, not
      sessions); Budget `/voice/sessions` records X's new session in place of
      the old; `voice-answer` to X; then each is subscribed to the other again
      as in 2.6. Counted `voice.replaced`.
4. **`voice-close`**: the call ends (`hangup`). For a call the room no longer
   has: `voice-closed hangup` to the sender only.
5. **A call ends** (any `why`): for each seat in it,
   `PUT sessions/<S>/tracks/close {"tracks":[{"mid":…}…],"force":true}` (no SDP;
   best effort: a failure changes nothing); both seats' parts are forgotten;
   Budget `POST /voice/end {room, call, closed}` (the period keeps what the call
   used; the Budget closes the tracks of any session not in `closed`, a seat
   away whose part is only in the ledger); `voice-closed` to both seats that are
   still connected.
6. **A seat leaves the room** (its app closes with 1000, or the relay closes it,
   or the room's 12 hours): its call ends (`left`). A connection that is only
   **lost** (1006, or the app's 4000 while it reconnects) keeps the call: the
   media does not go through the relay; the friend hears `peer away` only. The
   seat's part comes back with its resume: from the old connection if that is
   still open (4001: its part moves to the new connection), else from the
   Budget's ledger (`POST /voice/seat {room, seat}`; counted `voice.rebuilt`).
   A seat that never comes back: the friend's app ends the call (its friend away
   a minute), or the lease runs out (the Budget's alarm).
7. **Renewal**: at a message from either seat, when the call's lease has under 5
   minutes left: Budget `POST /voice/renew`, on the room's side lane after the
   message itself (its frame is stamped and forwarded first, so its `receipt`
   comes before any `voice-closed`). `max-length` or `expired` → the call ends
   with it; unreachable (or no answer in 3 s) → tried again 30 s later; the call
   goes on.

### 11.4 Settings (all Worker secrets, never in wrangler.toml)

A `[vars]` entry with a secret's name would replace the secret at the next
deploy, so every voice setting is a secret (`wrangler secret put`, piped, as
`RELAY_SECRET`; `workers/online-relay/README.md`). Read at every request; strict:

| Setting | Required | Valid | Missing | Not valid |
|---|---|---|---|---|
| `REALTIME_APP_ID`, `REALTIME_APP_SECRET` | yes | `^[A-Za-z0-9_-]{8,256}$` | voice off | voice off |
| `VOICE_MONTHLY_LIMIT_GB` | yes | the monthly limit, set on Cloudflare as a Worker secret (no value in the repository): `^\d{1,4}(\.\d{1,3})?$`, above 0, at most 1000 (Cloudflare's published free allowance per month) | voice off | voice off |
| `VOICE_MAX_CALL_MINUTES` | no | whole number 5–240 | 120 | voice off |
| `VOICE_ESTIMATE_KBITS` | no | whole number 48–200 | 80 | voice off |
| `VOICE_PERIOD_START_DAY` | no | whole number 1–28 | 1 | voice off |
| `REALTIME_API_BASE` | no (tests and local fakes only) | `https://…`, or `http://127.0.0.1…`/`http://localhost…`, no trailing `/` | Cloudflare's | voice off |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | no (both or neither) | the account's id, `^[0-9a-f]{32}$`; an API token with Account Analytics: Read only, `^[A-Za-z0-9_-]{20,256}$` | the meter alone decides | the meter alone decides (`errors.badSetting`) |
| `CF_GRAPHQL_URL` | no (tests and local fakes only) | as `REALTIME_API_BASE` | Cloudflare's | the meter alone decides |

### 11.5 The monthly voice budget (the Budget object)

Cloudflare documents no stop past Realtime's free 1,000 GB a month, so the relay
refuses new calls before `VOICE_MONTHLY_LIMIT_GB`, from its own estimate:

- **Rate**: `VOICE_ESTIMATE_KBITS` (80) kbit/s per listener (10,000 bytes a
  second), for every second of a call, talking or not; a call has 2 listeners.
  The trial measured 49 kbit/s talking (about 55 with speech that fills the
  codec), so 80 errs on the safe side.
- **Lease**: a call's first `voice-open` reserves 10 minutes × 2 listeners × the
  rate (12 MB at 80). The room renews it at messages when under 5 minutes are
  left: always granted (calls in progress finish), until `VOICE_MAX_CALL_MINUTES`
  from the call's start. At the end the period keeps the call's real time × 2 ×
  the rate instead of its reservation.
- **Check** (before ringing, and at the first `voice-open`): allowed only if
  max(meter, measured) + one lease ≤ `VOICE_MONTHLY_LIMIT_GB` × 10⁹ bytes, where
  the meter is reserved + used, and measured (0 without a fresh measure) is
  Cloudflare's own figure plus what it cannot show yet (below).
- **Cloudflare's measure** (when `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` are
  set; `src/usage.ts`): every 5 minutes the Budget's alarm asks Cloudflare's
  GraphQL Analytics API (`https://api.cloudflare.com/client/v4/graphql`) for
  `sum { egressBytes }` of `callsUsageAdaptiveGroups` (SFU) +
  `callsTurnUsageAdaptiveGroups` (TURN) in two windows, since the 1st of the
  month (UTC) and over the last 30 days, and keeps the larger with its time
  (`voice.usage.measured`). A check then takes that figure + every open lease's
  reservation + the calls that ended from 15 minutes before the measure on
  (Cloudflare may not show them yet; the Budget keeps ended calls' bytes and
  times for 30 minutes, nothing else). A measure older than 15 minutes is not
  used. GraphQL errors, an HTTP error, an answer of another shape
  (`errors.analytics`) or none in 10 s (`errors.analyticsTimeout`) leave the
  last measure in place (until it is 15 minutes old) and the meter decides
  after that. The question holds the account id and times only; the answer is
  four totals; the token is never in a row, a number or an error.
  `pnpm relay:usage-live` asks the same question once (read-only) with the
  maintainer's own files, to check it against the real account.
- **Period**: the calendar month in UTC (`YYYY-MM`); with
  `VOICE_PERIOD_START_DAY` d, days before the d-th belong to the previous month's
  period. A call's bytes stay in the period it started in.
- **Alarm**: set to the earliest lease's end, or Cloudflare's next measure when
  that comes first (every 5 minutes once a voice request has come, when the
  measure's settings are there). Each lease past its end (its room
  vanished, or neither seat sent anything until the lease ran out) is ended and
  its bytes counted, all leases at once; then their tracks are closed at
  Cloudflare (best effort; closing twice is harmless; without the secret nothing
  can be closed and Cloudflare's own rule ends tracks that get no media for 30 s).
  Alarms run at least once: a second run finds nothing.
- **No lost updates**: Durable Objects let another request in while one waits on
  the network, so every Budget request reads, changes and writes its rows with no
  wait in between, and calls Cloudflare only after (`/voice/end` closes a seat
  away's tracks after the lease has ended; failures are counted in the day's row,
  read again then). A renewal that arrives while the alarm waits on Cloudflare
  finds the lease ended (`expired`), never half-renewed; a lease ends once.
- **Storage**: `voice_period(period, reserved, ended, calls)` and, while a call
  lasts, `voice_lease(room, call, period, started, lease_end, reserved, rate,
  sessions)`; `voice_usage(polled_at, measured_at, bytes)` (Cloudflare's last
  measure) and `voice_recent(ended_at, bytes)` (calls ended in the last 30
  minutes). Nothing of a call stays after it ended but the period's totals and,
  for 30 minutes, its bytes and end time.
- Stats ([online-relay-stats.md](online-relay-stats.md)): `voice.checks`,
  `voice.calls`, `voice.refused.*`, `voice.ended.*`, `voice.listenerMinutes`.

Budget requests (rooms only): `POST /voice/check`, `/voice/start {room, call}`,
`/voice/sessions {room, call, seat, session, mids}`, `/voice/renew {room, call}`,
`/voice/end {room, call, closed}`, `/voice/seat {room, seat}`; answers
`{"ok":true}` (`leaseEnd` with start and renew; `call`, `session`, `mids`,
`leaseEnd` with seat) or `{"ok":false,"reason":"off"|"month"|"expired"|"max-length"|"none"}`.
