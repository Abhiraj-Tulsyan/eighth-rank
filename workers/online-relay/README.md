# Online-play relay

A Cloudflare Worker that passes sealed messages between two copies of 8th Rank
playing each other online, stamps each one with the relay's time and signs a
receipt for it, so both apps keep the same clocks. It cannot read the moves:
they are encrypted end to end. The design is
[docs/online-play.md](../../docs/online-play.md) §5; the exact contract with the
app is [docs/online-relay-protocol.md](../../docs/online-relay-protocol.md); the
daily health numbers it keeps are in
[docs/online-relay-stats.md](../../docs/online-relay-stats.md).

- `src/index.ts`: the Worker: checks each connection (path, method, upgrade,
  per-address limits: `/resume` and joins to a class already found have their
  own, protocol version, subprotocol), `GET /v1/stats`.
- `src/room.ts`: the `Room` Durable Object, one per room: seats, code life, join
  attempts, frame sizes and rate, stamps, receipts, tickets, resume. No storage,
  no alarms: everything lives in the WebSockets' attachments (hibernation API).
- `src/budget.ts`: the `Budget` Durable Object: one row per UTC day (games, the
  measured request budget, the health numbers), kept 90 days.
- `src/signing.ts`: receipts, tickets and stamp floors (HMAC-SHA256).
- `src/voice.ts`, `src/realtime.ts`: voice calls (protocol §11): the settings,
  the monthly voice budget's numbers, and the Cloudflare Realtime SFU API calls
  (publish, subscribe, renegotiate, forced close). The audio itself never passes
  the relay.
- `src/stats.ts`: the names of the health numbers (nothing else can be stored).

## Teaching sessions

Sessions use separate create and join routes for a teacher and up to 25
students (`STUDENTS` in `src/classroom.ts`; ten before 2026-12-20). The
teacher's app asks for its class size when it creates the session
(`/v2/create/session/<room>?students=25`); a create without it, as from 0.9.5,
holds ten. A class's room takes 2 × its size + 10 join attempts a minute (60
for 25), and one address can use them all: after the first join's lookup, the
joins to a class count on a limit of their own, `SESSION_LIMITER` (60 a minute
per address and class), and the address's limit of games stays 30
([class size and join limits](../../docs/online-relay-protocol.md#class-size-and-join-limits)).
Each teacher–student channel carries encrypted messages with the
same 512-byte body as Online. The teacher's app checks moves and puzzle
answers. The relay manages room membership, join limits and the shared
request budget. [Session protocol](../../docs/online-relay-protocol.md#55-teaching-sessions)

For a local class, run `pnpm online:local --sessions` from the repository
root. The launcher opens three independent profiles and a local relay.
No production credentials are needed.

## Test

```sh
pnpm relay:test        # everything below, with coverage of src/ (also in pnpm verify and CI on Linux)
pnpm exec vitest run workers/online-relay   # the Node tests only (they are also part of pnpm test)
pnpm check:relay       # types: the Worker (Web APIs only) and its tests
pnpm exec biome check workers
```

- **On a Node model of the runtime** (`test/runtime.ts`, `test/fakes.ts`): every
  room rule, the Worker, the budget on real SQLite (`node:sqlite`), the health
  numbers, hibernation after every event, restarts, and property tests
  (`test/properties.test.ts`). A Room that touches storage, a console call, or an
  error thrown to the runtime fails the test.
- **In workerd**, the runtime Cloudflare runs, through Miniflare 5.20261207.1 (the
  version wrangler 4.172.1 itself uses), started by the tests on a free port with
  the settings of `wrangler.toml` (`test/workerd/`). The same conformance
  scenarios run on both (`test/scenarios.ts`), so the model cannot drift from the
  runtime; workerd also shows real hibernation (an idle object is rebuilt after
  about 10 s), the Rate Limiting binding and SQLite. Nothing reaches Cloudflare.
- `test/client.ts` is a small fake app that speaks the contract; the Rust client
  can be checked against the same scenarios.
- **Isolation between rooms** (several games at once, 0.8.0): `test/isolation.ts`
  (on the model and in workerd, names starting `isolation:`) and
  `test/isolation-model.test.ts` inject one problem into ONE room (a dead or slow
  socket, a restart, an unexpected error, a race for a seat, a close) or into
  what rooms share (the Budget, the per-address limits, the Worker) and check
  that every other room carries on exactly. The problems come from what others
  hit in the field: [docs/online-testing.md](../../docs/online-testing.md) §8.

Why Miniflare and not `@cloudflare/vitest-pool-workers`: the pool's newest version
(0.23.0) needs Vitest 4, while this repository runs Vitest 5, and it bundles an
older Miniflare. Miniflare is driven from the repository's own Vitest instead.

## Deploy (owner)

Needs: the `8thrank.app` zone in the same Cloudflare account (it is), and the
account's `wrangler login` on this computer (done for the error relay). Wrangler
is run through `npx` at a fixed version, as for the error relay (it is not a
dependency of the project):

```sh
cd workers/online-relay
export CLOUDFLARE_ACCOUNT_ID=<the account id>
WRANGLER_SEND_METRICS=false npx wrangler@4.172.1 deploy --dry-run   # bundles only, to check
openssl rand -hex 32 | npx wrangler@4.172.1 secret put RELAY_SECRET
openssl rand -hex 32 | npx wrangler@4.172.1 secret put RATE_SALT
openssl rand -hex 32 | npx wrangler@4.172.1 secret put STATS_TOKEN
WRANGLER_SEND_METRICS=false npx wrangler@4.172.1 deploy
```

- The first `secret put` creates the Worker if it does not exist yet; or deploy
  first, then put the secrets (until then the relay refuses everything with 4500
  `not-configured`).
- `deploy` makes the Custom Domain `relay.8thrank.app` (its DNS record and
  certificate) and leaves `workers.dev` and preview URLs off (`wrangler.toml`).
- Keep `STATS_TOKEN` (the relay's stats key: maintainer only) in the password
  manager and in a file only you can read, `~/.secrets/eighth-rank/online-relay-stats-token`;
  read the numbers with `pnpm relay:stats` (`scripts/relay-stats.mjs`; `--help`).
  Without the key the relay answers "not found" (404), as for any unknown address.
- Firewall (design §5.5, by hand in the dashboard, zone `8thrank.app` → Security):
  a custom rule that blocks requests to `relay.8thrank.app` that are not `GET`
  or whose path does not start with `/v` (keep `/v1/stats` reachable), and one
  rate rule per IP (10 s period, generous: many people share an address).
- **Voice calls** (protocol §11; off until these are set). The SFU app comes
  from the dashboard (Realtime → Serverless SFU → Create; use a separate app for
  production). Put its id and secret, piped from files that only you can read,
  never typed into a chat or a file in the repository, and the monthly limit:

  ```sh
  npx wrangler@4.172.1 secret put REALTIME_APP_ID     < ~/.secrets/eighth-rank/realtime-app-id
  npx wrangler@4.172.1 secret put REALTIME_APP_SECRET < ~/.secrets/eighth-rank/realtime-app-secret
  printf '%s' "$LIMIT_GB" | npx wrangler@4.172.1 secret put VOICE_MONTHLY_LIMIT_GB   # the limit you chose, in GB
  ```

  Optional, also as secrets: `VOICE_MAX_CALL_MINUTES` (5–240, 120),
  `VOICE_ESTIMATE_KBITS` (48–200, 80), `VOICE_PERIOD_START_DAY` (1–28, 1). A
  setting missing or not exactly valid turns voice off (never unlimited); never
  put any of them in `wrangler.toml`'s `[vars]`: a variable of the same name
  replaces the secret at the next deploy. The month's numbers are in
  `GET /v1/stats` (`voice.*`).
- **Cloudflare's own measure of the voice egress** (optional; protocol §11.5,
  `src/usage.ts`): with both secrets set, the Budget asks Cloudflare's GraphQL
  Analytics API every 5 minutes and a new call fits only if Cloudflare's figure
  (plus what it cannot show yet) leaves room too. Without them the relay's own
  meter decides alone. The token needs only Account Analytics: Read:

  ```sh
  npx wrangler@4.172.1 secret put CF_ACCOUNT_ID       < ~/.secrets/eighth-rank/cf-account-id
  npx wrangler@4.172.1 secret put CF_ANALYTICS_TOKEN  < ~/.secrets/eighth-rank/cf-analytics-token
  pnpm relay:usage-live   # the same question once, read-only, from those files: totals only, never the token
  ```
- **Deploys and running games.** Durable Objects take new code with the default
  _deferred_ update: an object that hibernates (a room between moves) picks it
  up at its next event and its WebSockets stay open; one still busy after 5
  minutes is updated then, which closes its sockets. Keep that default (no
  `immediate` code-update strategy, no `--durable-objects-code-update-mode`):
  apps treat any close code they do not know (Cloudflare documents none for
  this) as a lost connection and resume with their tickets. Old and new code
  run side by side for a while (Cloudflare rolls code out gradually), so what
  the Worker, the rooms and the Budget send each other must stay readable by
  both versions across one deploy.
- **Classes of 25 students.** Deploy the relay before releasing the app that
  asks for 25 (`SESSION_LIMITER` comes in the same deploy). A relay from before
  ignores the size: it holds a class to ten and gives the teacher's socket the
  allowance for ten, below what the new app sends at once. 0.9.5 apps ask for
  no size and keep ten on either relay, and classes created before the deploy
  keep ten. Once an app that asks for 25 is published, never roll the relay
  back to a version from before this one.
- **Protocol versions.** The relay serves protocol 2 only (0.7.0 and later):
  any other version, 0.6.0's protocol 1 too, is refused with 4426, which 0.6.0
  shows as "Update to play online" (counted as `versions.refused`, 0.6.0's alone
  as `versions.old`). There is no setting for it; a `PROTOCOL_1_UNTIL` left on
  Cloudflare from an earlier plan does nothing (delete it). 0.6.0 games still
  running at the first deploy of this relay end with that message.
- Changing `RELAY_SECRET`: put the old value as `RELAY_SECRET_OLD` first, then a
  new `RELAY_SECRET`; after 12 hours (the longest room life) delete
  `RELAY_SECRET_OLD`. Running games keep their tickets and receipts.
- A new `RATE_SALT` only restarts the per-address counts.
- **Per-address limits** (`[[ratelimits]]` in `wrangler.toml`, nothing to create
  on Cloudflare: a `namespace_id` is any number not used by another rate limit
  in the account): `RATE_LIMITER` (namespace 1002) allows 30 new connections a
  minute per address to `/create` and `/join` (a teacher's create too, and,
  on a key of their own, joins that look up a class), `RESUME_LIMITER` (1003)
  120 to `/resume`, `SESSION_LIMITER` (1004) 60 joins a minute per address to
  one class the Worker already found. The error relay uses 1001; keep each
  number to one binding (bindings that share a namespace share their counters).
  Deploy the relay with `RESUME_LIMITER` before an app that plays several games
  at once (older apps are not affected). `closes.4429.resume` in the daily
  numbers shows whether the `/resume` limit is ever reached;
  `errors.noResumeLimiter` that the binding is missing (resumes then use
  `RATE_LIMITER`'s limit, on a key of their own); `errors.noSessionLimiter`
  that `SESSION_LIMITER` is missing (joins to a class then use `RATE_LIMITER`'s
  30, on the class's key).
- Limits: the request budget is `[vars]` in `wrangler.toml` (no cap on the number
  of games since 2026-12-15); with `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN` set,
  Cloudflare's own count of the day's requests is checked too (the larger decides;
  `pnpm relay:usage-live` asks Cloudflare the same questions by hand).
  The account is on Workers Paid since 2026-12-15, where 20 incoming WebSocket
  messages count as one request: `MESSAGES_PER_REQUEST = "20"`, and
  `GAME_REQUEST_ESTIMATE` is the measured requests per game (about 14 then).
- Then set the relay's address in the app (the Rust client's base URL).
