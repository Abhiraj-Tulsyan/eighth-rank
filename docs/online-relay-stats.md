# Online relay: health numbers

The online-play relay (`workers/online-relay/`) keeps **daily totals** so the
relay can be debugged and improved (owner, 2026-12-12). This page lists every
number it keeps, how they are counted, and how to read them.

## What is kept, and what never is

- **Kept:** one row per UTC day in the Budget object's SQLite storage: the
  budget's own numbers, the counters listed below (fixed names, whole numbers),
  and how many games had a player from each country. Rows older than **90 days**
  are deleted.
- **Never kept:** addresses, rooms, codes, tickets, receipts, frames, times of
  single events, or anything about one player or one game. The relay checks every
  incoming count against the fixed list of names (`src/stats.ts`) and drops
  anything else, and a test checks that a stored row holds only the date and
  numbers.
- **Per country:** "how many games had a player from each country, per day, as
  totals". The country is Cloudflare's 2-letter code for the connection
  (`request.cf.country`; `XX` when unknown, `T1` for Tor). It is held only in the
  socket's attachment while the connection is open, and counted once at the start
  of a game: a game with two players from India adds 1 to `IN`; a game between
  India and France adds 1 to each.

## How it is counted (no extra requests)

- A room adds its counts to the attachment of a socket that stays (which survives
  hibernation) and sends them with the reports it already makes to the Budget
  object: at the start of a game, every 30 minutes while it runs, and when its last
  socket leaves. Counting costs **no extra Durable Object requests**.
- The Worker keeps the counts of what it refuses itself (an old protocol version,
  too many connections from one address, a missing setting) in memory, and hands
  them to the next room it forwards a connection to, in an internal header. A room
  with no socket to keep a refusal's count hands it back the same way.
- **What can be lost:** if Cloudflare restarts a room's object, what that room had
  not reported yet (at most 30 minutes of its counts); if Cloudflare recycles a
  Worker, the counts waiting there. Totals are therefore a little low, never high.
  The budget's own numbers (games, measured requests) are counted the same way.

## The numbers (one row per UTC day)

| Name | Counts |
|---|---|
| `games`, `ended` | games started; rooms whose last seat left (the budget's estimate of running games) |
| `connections`, `messages`, `calls`, `measured` | Durable Object requests as the relay counts them itself: WebSocket connections, incoming messages, calls to the Budget object and runs of its alarm (each itself a request, counted from 2026-12-15); `measured` in requests |
| `cloudflare`, `cloudflareAt` | Cloudflare's last measure of the day's Durable Object requests (the whole account's, as it bills them; `null` when not measured), and when it was taken: asked every 5 minutes while games run when `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` are set ([online-relay-protocol.md](online-relay-protocol.md) §6) |
| `share` | the share of `allowance` used, by the larger of `measured` and `cloudflare` |
| `cap`, `allowance` | the day's game cap (0 from 2026-12-15: games are not capped) and request allowance, as set that day |
| `countries` | `{ "IN": 12, "FR": 3, "XX": 1 }`: games with a player from each country |
| **Codes and joins** | |
| `codes.created` | codes made (create accepted) |
| `codes.expired` | codes that reached 30 minutes unused |
| `codes.cancelled` | codes the creator cancelled |
| `codes.burned` | codes burned by a wrong secret (`failed`) |
| `codes.usedUp` | codes closed after their third join attempt |
| `joins.accepted` | join attempts let in |
| `joins.succeeded` | joins that became a game (same as `games.started`) |
| `joins.notFound` | joins to a room with nobody waiting (4404) |
| `joins.thirdSeat` | a third person refused (4423 busy, 4424 started) |
| `joins.overLimit` | join attempts over the limit of 3 |
| **Games** | |
| `games.started` | games started |
| `games.ended.left` | the last seat closed normally (1000) |
| `games.ended.expired` | the room's 12 hours ran out |
| `games.ended.error` | the relay closed the last seat for an error |
| `games.suspended` | the last seat's connection was lost (the game may still resume and end later) |
| `games.rematches` | a higher game number in a room (rematches) |
| `games.minutes.under5`, `games.minutes.5to15`, `games.minutes.15to30`, `games.minutes.30to60`, `games.minutes.60plus` | how long ended games lasted, in minutes |
| `games.reconnects.0`, `games.reconnects.1to2`, `games.reconnects.3to5`, `games.reconnects.6plus` | resumes per ended game |
| `rooms.peak` | the most rooms with a game at once that day (approximate: from starts and ends) |
| **Connection health** | |
| `resumes.ok`, `resumes.expired`, `resumes.invalid`, `resumes.inUse`, `resumes.notYet` | resumes that worked; refused as expired (4410), as not valid (4403, or no ticket first), as another session (4409), or told to come again because the room was empty after a restart (4408 `not-yet`) |
| `resumes.replaced` | old connections replaced by a resume (4001) |
| `closes.1000`, `closes.1001`, `closes.1005`, `closes.1006`, `closes.other` | sockets closed by the app or the network, by code (1000 also when the relay closes after `cancel` or `failed`) |
| `closes.4001`, `closes.4400`, `closes.4401`, `closes.4402`, `closes.4403`, `closes.4404`, `closes.4408`, `closes.4409`, `closes.4410`, `closes.4423`, `closes.4424`, `closes.4426`, `closes.4429`, `closes.4500`, `closes.4503` | sockets the relay closed or refused, by code (the table in docs/online-relay-protocol.md §7) |
| `closes.4429.create`, `closes.4429.join`, `closes.4429.resume`, `closes.4429.other` | of `closes.4429`, by the endpoint the per-address limit refused: `/create` and `/join` share a limit of 30 a minute, `/resume` has its own of 120 (so reconnects of several games at once are not refused); `other` is any other path (on the limit of create and join). A join to a class that the Worker refuses for its address counts as `join` too; a refusal by the class's own limit of join attempts is not counted ([online-relay-protocol.md](online-relay-protocol.md#class-size-and-join-limits)). They add up to `closes.4429`; days before this split was deployed have only the total. A `closes.4429.resume` above 0 means some network reconnected more than 120 times in a minute. |
| **Frames** | |
| `frames.handshake` | handshake frames forwarded |
| `frames.late` | a creator's handshake frames, `start` or `failed` for a join attempt that had just ended (dropped quietly) |
| `frames.forwarded` | sealed frames forwarded to the other seat |
| `frames.peerAway` | sealed frames receipted with `peer: away` (not delivered) |
| `frames.resent` | resends with a valid receipt (each a recovery after a drop) |
| `frames.restamped` | resends whose receipt did not verify (stamped again) |
| `frames.syncs` | seq-0 syncs |
| `frames.rateDropped`, `frames.tooFast` | messages dropped over the rate; sockets closed after 50 drops in a row |
| `frames.rejected.size`, `frames.rejected.version`, `frames.rejected.kind`, `frames.rejected.sender` | binary frames refused (4400): wrong size, protocol version, kind (or reserved byte) for the moment, or sender byte |
| `frames.rejected.json`, `frames.rejected.notAllowed`, `frames.rejected.first` | text refused (4400): not a control message, one not allowed at that moment, or a first message on /resume that is not `resume` |
| **Versions** | |
| `versions.refused` | connections refused for a protocol version other than 2 (4426): how many old apps still try |
| `versions.old` | of those, the connections of protocol 1: how many 0.6.0 apps still try to play online |
| **Budget** | |
| `budget.refusedRequests` | new games refused because the day's requests were used up (at create or at start) |
| `budget.refusedCap` | new games refused because the day's number of games reached the cap (until 2026-12-15; older days still have it) |
| `budget.usage.measured`, `budget.usage.higher` | answers read from Cloudflare's GraphQL Analytics API about the day's requests; checks of a new game where Cloudflare's count (plus what the relay counted since) was above the relay's own, so it decided |
| **Voice calls** ([online-relay-protocol.md](online-relay-protocol.md) §11) | |
| `voice.checks` | `voice-check`s answered (a call about to ring) |
| `voice.calls` | calls that started (a lease of the monthly voice budget was taken) |
| `voice.refused.month`, `voice.refused.off`, `voice.refused.service` | voice refused: the month's limit reached, voice off (a setting missing or not valid), or Cloudflare's API failed |
| `voice.ended.hangup`, `voice.ended.left`, `voice.ended.maxLength`, `voice.ended.expired`, `voice.ended.error`, `voice.ended.replaced` | calls ended: hung up, a seat left the room (closed by its app or the relay; a lost connection keeps the call), the longest call reached, a lease nobody renewed (the Budget's alarm), an API failure, or a new call in the room |
| `voice.replaced` | a seat's lost voice connection replaced by a new session (`voice-replace`) |
| `voice.rebuilt` | a seat back on a new connection that found its part of the room's call in the Budget's ledger |
| `voice.listenerMinutes` | minutes of calls, counted once per listener (a 1-to-1 call of 10 minutes adds 20) |
| `voice.usage.measured`, `voice.usage.higher` | answers read from Cloudflare's GraphQL Analytics API (its measure of the voice egress, every 5 minutes when `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` are set); voice checks and starts where that measure (plus what it cannot show yet) was above the relay's own meter, so it decided |
| **Errors** | |
| `errors.exception.worker`, `errors.exception.connect`, `errors.exception.message`, `errors.exception.close`, `errors.exception.voice`, `errors.exception.budget` | an unexpected error, by where it happened: the Worker itself; a room's new connection (refused 4500), message (that socket closed 4500), or close; its side lane: a voice request or a call's end (the call ends `error`, or the seat gets `voice-unavailable service`), a report or a renewal. Never with data: only which entry point. |
| `errors.exception` | the single counter of unexpected errors before 2026-12-13 (older days still have it) |
| `errors.budget`, `errors.notConfigured` | internal errors (4500) by kind: the Budget object unreachable (or it answered an error), a missing setting. Never with data. |
| `errors.budgetTimeout` | a room's call to the Budget object that gave up after 3 s (counted apart from `errors.budget`) |
| `errors.realtime`, `errors.realtimeTimeout` | a call to Cloudflare's Realtime API that failed (an HTTP error, a broken answer, no connection), or gave up after 3 s |
| `errors.analytics`, `errors.analyticsTimeout` | Cloudflare's GraphQL Analytics API refused a question or gave an answer that is not the totals (errors, another shape), or gave none in 10 s; counted per question (two at each measure: the voice egress and the day's requests): the relay's own counts decide until a fresh measure |
| `errors.badSetting` | only one of `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` is set, or one is not valid (counted at each 5-minute measure; the meter alone decides) |
| `errors.noResumeLimiter` | a resume checked against `RATE_LIMITER` (under a key of its own) because the `RESUME_LIMITER` binding is missing: games in play still come back, at that limit; add the binding (`wrangler.toml`) |
| `errors.noSessionLimiter` | a join to a class the Worker already found checked against `RATE_LIMITER` (30 a minute, under the class's key) because the `SESSION_LIMITER` binding is missing: one address then gets about 31 join attempts a minute to a class (a lookup and 30 more), fewer than the 60 a class of 25 takes; add the binding (`wrangler.toml`) |

## Reading them

For the relay's maintainer only: reading them needs the relay's stats key (the
Worker secret `STATS_TOKEN`), which only the maintainer holds. Without it the
relay refuses: it answers "not found" (404), as for an address that does not
exist.

```sh
pnpm relay:stats                                   # the last 7 days, today included
pnpm relay:stats --from 2026-12-01 --to 2026-12-12
```

`scripts/relay-stats.mjs` reads the key from a file of the maintainer's own
(default `~/.secrets/eighth-rank/online-relay-stats-token`, or `--key-file`),
never contains or prints one, and prints one line per UTC day (games, ended,
connections, messages, calls, measured requests, share of the allowance), then
each day's closes by code and errors by kind (`--help` for the rest). A close
code counted by endpoint too shows its split after it, as in
`4429×3 (create×1 join×1 resume×1)`. The raw answer:

```sh
curl -H "Authorization: Bearer $STATS_TOKEN" \
  "https://relay.8thrank.app/v1/stats?from=2026-12-01&to=2026-12-12"
```

- Answers `{"days":[{"day":"2026-12-12","games":…,"stats":{…},"countries":{…},…}]}`,
  oldest first; at most 90 days per request.
- `STATS_TOKEN` is a Worker secret (`wrangler secret put STATS_TOKEN`), compared
  in constant time. Without it, with a wrong one, when the secret is not set, or
  after more than 30 tries a minute from one address, the answer is the same
  `404 {"error":"not found"}` as for any unknown address.
- Each read is one request to the Budget object (counted in `calls`).
