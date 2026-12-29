# Database, migrations and backups

## The upgrade guarantee

> **Installing a new version never loses or corrupts existing user data.**

The guarantee rests on four protections. Each one is enforced by tests, not
left to good intentions:

1. **Migrations only move forward and only add.** Data from older versions is
   carried into the new shape and never dropped.
2. **A verified backup is taken before any migration runs.** If something
   still goes wrong, the previous state can be restored.
3. **Each migration runs in a transaction.** If it fails halfway, the
   database rolls back to exactly where it was, and the app reports the error
   instead of opening a half-upgraded file.
4. **Upgrade tests run on every pull request.** CI opens a saved database
   from *every* released schema version, upgrades it to the latest, and checks
   that every row is still present and correct.

## Data location

All user data is stored in the OS's per-user app-data folder, which Tauri
resolves from the app identifier:

| OS | Folder |
|---|---|
| Windows | `C:\Users\<name>\AppData\Roaming\<identifier>\` |
| macOS | `~/Library/Application Support/<identifier>/` |
| Linux | `~/.local/share/<identifier>/` |
| Android | the app's private storage |

```
<app data folder>/
├── eighth-rank.db       all user data, including settings (one file, one backup)
├── backups/          default location; the user can choose another folder
│                     (pre-migration-… and pre-update-… safety copies)
├── engines/          engines the user adds (Stockfish ships inside the app)
├── app.lock          locked while 8th Rank is open (architecture.md, "One copy at a time")
└── logs/
```

**The identifier must never change after the first public release.** If it
changes, the app looks in a new folder and the user's data appears lost.

SQLite is a library inside the app, not a server. Nothing to install and no
open port.

## Connection settings

Every time the database is opened:

```sql
PRAGMA journal_mode = WAL;     -- crash-safe; readers don't block the writer
PRAGMA synchronous = FULL;     -- every commit is fully on disk before returning
PRAGMA foreign_keys = ON;      -- relationships are enforced
PRAGMA busy_timeout = 5000;    -- wait instead of failing if briefly locked
```

All tables are `STRICT`, so SQLite rejects values of the wrong type.

## Schema version 1 (`migrations/0001_initial.sql`)

| Table | Purpose |
|---|---|
| `settings` | Key/value preferences. Values are JSON. Missing keys fall back to defaults in code, so an upgrade never needs to rewrite them. |
| `engines` | Engines the user has registered: name, path (`bundled:stockfish` for the built-in one), and only the UCI options the user changed. |
| `games` | One row per game. Its id is a UUID v7, so games stay unique when merged or synced across devices later. Moves, comments and side lines are stored as PGN. Also stores status, mode, players, engine setup, result and termination. A finished game stays as it is: take back a move after its end, and the game that goes on from there is a new row. A game between two people on this computer (0.5.0) is a `two_player` row whose `engine_setup` is `{"opponent":"friend","timeControl":{"minutes":5,"increment":3}` (or `null` for no clock)`,"turnBoard":false}`; its PGN has the `TimeControl` tag and the clock after each move as `[%clk h:mm:ss.t]` comments, so no migration was needed. Other `two_player` rows are free-board games from early versions. |

The exact SQL is in the migration file. Timestamps are integers (Unix
milliseconds, UTC).

Added since:

| Version | Migration | Tables |
|---|---|---|
| 2 | `0002_puzzle_progress.sql` | `puzzle_progress`: what you did with each puzzle you tried. |
| 3 | `0003_board_vision.sql` | `vision_sessions` (one row per Board vision session: drill, the side setting (`white`, `black`, or `random` for a side drawn per question), coordinates, length, start and end) and `vision_answers` (one row per answer: the side the board was seen from for it (`white` or `black`), what was asked, the first answer, right or wrong, the time). Progress "as White" or "as Black" counts answers by their own side. |
| 4 | `0004_my_puzzles.sql` | `personal_puzzles` (your mistakes become your puzzles: one row per puzzle made by the game review) and `personal_puzzle_reviews` (one row per try at one). See [Your puzzles](#your-puzzles-schema-4). |
| 5 | `0005_custom_puzzles.sql` | `custom_puzzles`: the puzzles you make yourself (Puzzles → Made by you). See [Puzzles you make](#puzzles-you-make-schema-5). |
| 6 | `0006_online_game_id.sql` | `games.online_game_id`: an online game's own id, the same on both players' computers; its row is found by it. `games.name` and `games.online_board`: the board it was played on and the board's name, only on this computer. See [Online games](#online-games-schema-6). |
| 7 | `0007_imported_games.sql` | `games.source`, `games.source_id`, `games.source_account`: a game brought in from another site (Chess.com first), its id there and the account it came for; `game_accounts`: the account connected for each site. See [Games from Chess.com](#games-from-chesscom-schema-7). |

### Your puzzles (schema 4)

After a game against the computer, the review (`src/features/myPuzzles/`)
finds the moves that cost you most and can save each as a puzzle:

- **`personal_puzzles`** holds everything a puzzle needs, so it **outlives
  its game**: the position (`fen`, you to move), your move in the game
  (`played`, never an answer), the kind (`win`: one winning answer, `safe`:
  any of several safe moves), the `solution` and the `accepted` first moves
  (JSON lists of UCI moves), the engine's evidence (`evals`, `wc_lost`,
  `material_lost`, `engine`, `depth`), and its explanation as a key and its
  params (`explanation_key`, `explanation_params`), plus the sentence as first
  written. Where it came from: `game_id`, `game_started_at`, `opponent`,
  `ply`. **`game_id` has no foreign key on purpose:** deleting a game (by hand
  or by the retention setting) must not touch its puzzles; the app checks
  whether the game still exists before offering "See the game". `position`
  (the FEN's first four fields) and `played` are unique together: the same
  mistake is kept once, whichever game it came from. Made again, it is due
  again today, from the start.
- **The schedule:** `stage` (solved at the first try so many times in a
  row), `due_on` (the learner's calendar day, `YYYY-MM-DD`: "due today"
  follows their own clock, wherever they are), `status` (`active`, or
  `learned` with no `due_on`) and `lapses`. A new puzzle is due the day it is
  made. Solved at the first try: back in 1, 3, 7, 16 and 35 days, then
  learned; solved with a hint: tomorrow, at the same stage; missed (a wrong
  move or the solution shown): tomorrow, from the start. The schedule is
  decided in Rust (`db/my_puzzles.rs`, `schedule`), from the day the app sends.
- **`personal_puzzle_reviews`**: one row per try at a due puzzle (the day,
  the result `first_try`, `with_hint` or `missed`, the time taken, the stage
  before and after). Deleting a puzzle deletes its tries. A puzzle practised
  before it is due records nothing.

### Teaching sessions

Sessions use the existing player name setting. Starting, joining and leaving
create no desktop database tables, columns or rows. The board, code, roster
and undo history stay in memory. The relay has its own SQLite budget ledger
with a separate [temporary reservation](online-relay-protocol.md#6-the-budget)
in `session_reserve(lease TEXT PRIMARY KEY, expires INTEGER NOT NULL)`.
The lease is a random identifier and the expiry is a UTC timestamp in milliseconds.

### Puzzles you make (schema 5)

Puzzles → Made by you → New puzzle: a position you set up, the solution
you play on it, a name. A future version of Sessions can load these puzzles onto a
shared board and send them to the students, with the solution kept on the
teacher's computer until it is revealed. So the row is the puzzle and nothing
else: no screen state (which tab, the board's side, the editor's step), no
history of tries.

| Column | What it holds |
|---|---|
| `id` | UUID v7, as games'. |
| `format` | The puzzle format: `1`. A later version that adds to a puzzle (tags, say) writes a higher number; this version then lists the puzzle as "made with a newer version of 8th Rank" and only offers to delete it, never to change it (which would lose what it cannot read). |
| `name` | 1–60 characters, trimmed, one line. Names may repeat. |
| `note` | Shown with the puzzle (a hint, where it comes from): 1–200 characters, or NULL for none. |
| `fen` | The start position. The side to move solves the puzzle. |
| `side` | `white` or `black`: the side to solve, always the FEN's side to move (a CHECK keeps them equal). Kept as a column so teaching sessions can filter without reading the FEN. |
| `solution` | JSON `{"v": 1, "line": ["h5f7", …]}`: the main line in UCI, the solver's move, the reply, the solver's…, ending with the solver's move (as lichess's puzzles end). `v` is the solution's format. A later version may add to the object (other first moves that also count, side lines) **without a migration**; `line` always stays the main line. A solution with a higher `v` is treated like a higher `format`. |
| `created_at`, `updated_at` | Unix milliseconds; an edit never sets `updated_at` before `created_at` (a clock set back). |

**Checked on the way in and on the way out**, so a damaged or hand-edited
row can never reach a board. The app has one chess library, chessops, in the
frontend: Rust checks the shape of the chess data, as it does for games and
the puzzles from your mistakes, and chessops checks the rules.

- Rust (`db/custom_puzzles.rs`, `check_shape`) on every write and every
  read, the shape only: the FEN has six fields, eight ranks, `w` or `b` to
  move, numeric move counts and at most 100 bytes (`my_puzzles::position_of`);
  `side` is the FEN's side to move; the solution is `{"v": <integer>, "line":
  [...]}` with 1 to 59 well-formed UCI moves (`e2e4`, `e7e8q`), an odd number,
  so it ends with the solver's; the name and note limits. A row that fails on
  reading is still listed, with the reason in `problem`, so it can be
  deleted.
- TypeScript (`src/features/customPuzzles/puzzleFormat.ts`, `puzzleProblem`
  and `storedProblem`, with chessops) by the rules, worded for people, before
  saving and whenever a stored puzzle is opened, played or edited: the FEN is
  a legal standard-chess position (one king each, no pawn on the first or
  last rank, the side not to move not in check, no impossible check, no more
  material than promotions allow, castling only for a king and a rook on
  their first squares, en passant only right after the opponent's pawn moved
  two squares past that square), not checkmate, stalemate or a dead
  position, every move of the line legal in turn, 1 to 59 moves, ending with
  the solver's. A stored puzzle that fails is listed, says why when it is
  opened and can be deleted; it is never played or edited.
- The table's own CHECKs (shape only, so the format can grow without a
  migration): the name and note lengths, `format >= 1`, `side` matching the
  FEN, `solution` a JSON object with an integer `v` and a non-empty `line`
  array.

**The portable form** is PGN (`puzzleToPgn` / `puzzleFromPgn` in
`puzzleFormat.ts`): the Seven Tag Roster with the name as the `Event`,
`[SetUp "1"]` and `[FEN "…"]`, the note as the comment before the moves (a
`}` cannot be in a PGN comment and is left out), and the line as the moves.
Reading takes the first game of any PGN: no FEN tag means the starting
position, the main line is the solution, and it must pass the same rules.
Sessions can use this form for sharing puzzles in a future release.

Planned for later, each added by its own migration: `puzzle_attempts`,
`puzzle_reviews`, `ratings`, `repertoires`, `repertoire_moves`,
`opening_reviews`, `lesson_progress`, `position_evals`.

### Online games (schema 6)

An online game is saved on both players' computers, each in its own Games.
It is saved again and again (after each move, after a restart, by a game
that started again after a problem), and since 0.8.0 one person plays up to
ten at once, so its row is found by something that never changes and that
both apps agree on:

- **`online_game_id`**: the game's own id, 16 bytes of HKDF output under the
  label `game <n> id` from the secret the two apps share for the room
  (docs/online-play.md §4), as 32 lowercase hex digits. The same on both
  computers, a new one for every game (a rematch too); it tells nothing about
  any key and is never sent anywhere. NULL for every game that is not online.
- **One row per game:** a unique index on the column. `games_save_online(input,
  onlineGameId, board, name)` makes the row at the first save and updates it
  after; an online game never names its row by the row's id. A save with fewer
  moves than the row, or one that would make a finished game unfinished again,
  leaves the row as it is (saves of one game can overlap after a restart). Only
  the game's end may have fewer moves: a resignation or an accepted draw that
  the relay stamped before your last move takes that move back. A save that
  changes nothing of the game itself (the same moves, status and ending: after
  a restart, or for the board's new name) keeps `updated_at`, so a game's place
  in Games and the time it says it was played never move by it.
- **`online_board` and `name`**: the board the game was played on (Rust's id
  for it, 32 lowercase hex digits, the same for a game and its rematches) and
  the board's name (the code's first group unless renamed). Only this computer
  knows them: never sent to the relay or the friend. Renaming a board
  (`online_rename`) renames every row of that board in one statement
  (`games::rename_board`), and the window saves its current game again with the
  name. NULL for every other game, and for one saved before 0.8.0.
- **The database itself keeps it true**, whatever code writes: its triggers
  refuse an online game (`engine_setup` saying `"opponent":"online"`) without
  the id, any other game with one, an id that is not 32 lowercase hex digits,
  and any change to the id once set. `games_save` refuses an online game.
- **Saved before 0.8.0:** online games had no id; the migration gives each a
  placeholder, `legacy-<row id>`, so it stays marked Online. 0.8.0 does not go
  on with a game half played in 0.7.0: it stays in Games as it was.
- `games_list` gives `online` (the column is set), `onlineGameId` and `name`.
  With `search`, only the games whose board name, game id, online game id or a
  player's name holds it (LIKE, A to Z in any case, `%` and `_` as typed, at
  most 100 characters); Games shows each id by its last 8 characters (a v7 game
  id starts with the time it was made, the same for every game of that minute).
  The optional opponent filter selects computer, local friend or online games
  before applying the page limit. Desktop startup uses `games_latest_unfinished`
  without a filter to resume the latest computer game. Android asks for a
  specific local opponent and skips games without moves. Online games use
  their own reconnection flow.

### Games from Chess.com (schema 7)

Games → Chess.com lists your games from Chess.com, to analyse them. You
connect your account in Settings → Accounts by its username; 8th Rank reads
only what Chess.com's public API gives anyone (no password, no sign-in), from
Rust (`src-tauri/src/chesscom.rs`), one request at a time (a lock shared by
every request, whatever asks), with 8th Rank's own User-Agent and contact and
nothing about you. Nothing is asked of Chess.com unless you look an account
up, connect it or press Sync.

- **"Is this you?" first:** looking a name up shows the player (picture,
  name, country, ratings) and their latest finished game, and saves nothing.
  Only "Yes, that's me" connects the account, with the last games of the newest
  month Chess.com lists (at most 30; fewer if it has fewer; never an older
  month's: one request; Rust refuses more than 30). Games 8th Rank cannot keep
  (Chess960 and other variants) do not come in, and the next sync still starts
  after the newest of them.
- **Sync:** brings the games that come after the newest one kept, from the last
  two months at most (from the same day two calendar months before the day it
  runs, UTC; a shorter month takes its last day), and never from before the
  newest game kept, so never from before connecting. When the newest kept game
  is older than that, the result says which dates were not brought in. Games
  have one order everywhere (Rust, the window and the database): by when they
  ended, then by id, since a daily and a live game can end in the same second.
  Chess.com files a game under the month it ended in its own time: its archives
  put games that ended in the first hours of a UTC month (up to 04:15 UTC seen)
  in the month before, never in a later one; so a sync starting on the first day
  of a month reads the month before too. A sync first makes a plan
  (`chesscom_sync_plan`: the account checked, the months, oldest first), then
  reads and saves one month at a time (`chesscom_month_games`, then
  `chesscom_save`): only one month is ever held, each saved month moves the
  starting point, and a sync stopped part way goes on exactly where it stopped.
  Each game is new exactly once (a game deleted since never comes back). A month
  Chess.com lists but cannot give (seen: a 404 with "An internal error has
  occurred" for one month of one account) stops the sync with a message; it is
  never passed over, and it falls out of the two months' reach in time. The
  window reads each game's moves with chessops (like any PGN) and makes the
  row; a game 8th Rank cannot keep (a variant, a game Chess.com aborted, which
  has no result, moves it cannot read, or a game Chess.com lists without
  moves) is left out and counted, and the next sync still starts after it. A
  busy month is saved in pieces of 1,000.
- **Asked past the cache:** Chess.com's lists sit behind Cloudflare, whose
  copy was served over a minute old (Cache-Control max-age=5, Age 66 to 83 s,
  19 Dec 2026): through it a game came about three minutes after it ended,
  asked past it 8 seconds. The list of months and each month's games (the two
  lists a finished game changes) are asked with a `fresh` mark no copy has
  seen, a new one each time; the profile and ratings are asked as they are.
  Still one request per list, one at a time.
- **A game just finished may not be there yet:** Chess.com says its data can
  take longer to refresh. The window says so under Sync and when a sync finds
  nothing new; the starting point stays on the newest game kept, so the next
  sync brings it.
- **Never "no games" by mistake:** a list of months, or a month the list names,
  that Chess.com cannot give now (404) stops the lookup or sync with a message;
  counting it as empty would move the next sync past its games for good. Only
  a 410 ("never again") counts as no games.
- **Saved only for the account fetched for:** a sync is a fetch, then saves.
  Each save names the account its games were fetched for; Rust refuses it (and
  saves nothing) if another account was connected, or none, meanwhile. A
  rename found by the fetch changes only that account. Settings does not let
  you change or disconnect the account while a sync runs.
- **`game_accounts`**: one row per site: the account's id there (Chess.com's
  player id, which never changes, even when the player renames), its username
  as last seen, the newest game brought in (`last_end_time`, `last_game_id`,
  which only move forward), when it was connected and last synced. Connecting
  another account replaces the row (its marker starts from that account's
  latest game; the games of the account before stay).
- **A username that changed hands, and renames:** a freed name can be taken by
  someone else, so every sync first checks the name still belongs to the
  connected player id; if not, it brings in nothing and says so. When the old
  name leads to the account (Chess.com answers with it, or sends it on with a
  301), the sync follows it, asks for the months under the new name and keeps
  the new name. When it does not, Settings → Accounts → Change username looks
  the new name up: the same player id only takes the new name. It keeps its
  games, where its sync was and when it last synced, and saves no game then (a
  game saved then and deleted before the next sync would come back); the next
  sync brings every game since, so none in between is lost.
- **One id per game:** the id comes from the game's address on Chess.com,
  `live/<number>` or `daily/<number>` (its archives use only these, 2007 to
  2026), written one way whatever the address looks like (a query, a trailing
  slash, leading zeros or a page after the number), so the same game can never
  come in twice under two ids.
- **The card says what Chess.com says:** a closed account (or one closed for
  breaking Chess.com's fair-play rules) is named so before anything is
  connected; countries are named from Chess.com's own codes (XE England, XS
  Scotland, XX International, …). The card belongs to the name looked up:
  editing the name takes it away, and an answer to a lookup given up on is
  never shown.
- **`source`, `source_id`, `source_account`** on `games`: the site
  (`'chesscom'`; `'lichess'` later), the game's id there (`live/<n>` or
  `daily/<n>`, from its address) and the account it came for. A unique index on
  (`source`, `source_id`) means the same game is never saved twice; a sync that
  overlaps the last one counts it as already there. Triggers keep the three
  together, refuse them on an online game, and refuse any change to where a
  game came from. NULL for every game played in 8th Rank.
- **The row:** a finished game for analysis (`mode` `analysis`), the players'
  Chess.com names, Chess.com's PGN as it is, the result and ending from the
  result code Chess.com gives each side (in the words 8th Rank uses for its own
  games), `created_at` and `updated_at` the game's start and end. Its setup
  JSON holds what Chess.com says about it: `{"source":"chesscom","url",
  "playerColor","timeClass","timeControl","rated","whiteRating","blackRating",
  "accuracies","opening"}`; the opening is named from the list Learn →
  Openings shows (lichess's chess-openings), by the deepest position of the game
  that ends a named line. Games shows it with the ratings, the kind of game, the
  accuracy and the opening; it can be analysed, copied and deleted, never
  continued. A deleted game is not brought back by Sync.
- **Kept until you delete them:** "Keep finished games for N years" removes
  only games played in 8th Rank. A game's time from Chess.com is when it was
  played there, and a sync never brings it back.
- **Disconnect:** removes the account; with "Also remove the games brought in
  from Chess.com" (ticked anew each time), the games with that
  `source_account` go too, nothing else.
- `games_list` takes the filters `here` (games played in 8th Rank) and
  `chesscom`, and gives `source`, `sourceId` and `sourceDetailsJson` (the
  setup) for a game from a site; its search also looks in `source_id`.

## Migration rules

1. **Numbered SQL files** in `src-tauri/migrations/`: `0001_initial.sql`,
   `0002_<what>.sql`, and so on. They run in order. The schema version is
   stored in SQLite's `PRAGMA user_version` (managed by `rusqlite_migration`).
2. **Each migration runs inside a transaction.** All of it applies or none of
   it does.
3. **A migration is frozen once it is merged into `main`.** It is never
   edited, deleted, renamed or reordered. A mistake is fixed by writing a new
   migration. While a migration is still in an unmerged pull request it can be
   edited freely.
4. **`migrations.lock`** records the SHA-256 of every frozen migration. A Rust
   test fails if any locked migration changes or disappears. To freeze a new
   migration, run `pnpm migrations:lock` and commit the updated lock.
5. **No migration drops user data.** To change a table's shape, the migration
   creates the new table, copies every row across, then swaps the tables, all
   in the same transaction. This is SQLite's recommended "12-step" pattern. A
   test checks the row counts.
6. **Backup before migrating.** If the database exists and has pending
   migrations, the app first writes
   `backups/pre-migration-v<from>-to-v<to>-<timestamp>.db` with
   `VACUUM INTO`. It then checks the copy with `PRAGMA integrity_check`, and
   only after that runs the migrations. If the backup fails, nothing is
   migrated and the app shows an error. After a successful migration only the
   newest 3 `pre-migration-*` files are kept (older ones are deleted; other
   files in the folder are never touched).
7. **Newer database, older app:** if `user_version` is higher than the app
   knows (the user installed an older version), the app refuses to touch the
   file and explains why. It never "repairs" it.
8. **After migrating,** the app runs `PRAGMA integrity_check` and
   `PRAGMA foreign_key_check`.

## Upgrade tests (CI)

- `src-tauri/tests/fixtures/db/v<N>.db` holds a database **for every
  released schema version**, filled with representative sample data: games
  with comments and side lines, settings, and a custom engine.
- **When a release includes a new schema version, its fixture is added in the
  same pull request.** The fixture is generated by a test helper and committed.
  Like migrations, fixtures are frozen once merged.
- The test opens each fixture, runs the app's normal startup path (backup and
  migrations), then checks:
  - the version is now the latest;
  - the pre-migration backup exists and passes `integrity_check`;
  - every row from the fixture is still there with the same values;
  - `integrity_check` and `foreign_key_check` both pass.
- Fresh-install test: an empty folder migrates to the latest version.
- Downgrade test: a database newer than the app is refused and left untouched
  (its file hash is unchanged).

## Before an update (0.3.0)

Installing a new version from inside the app (Settings → Updates) first
downloads it and checks its signature, then writes
`backups/pre-update-<old>-to-<new>-<timestamp>.db` with the same verified
`VACUUM INTO` backup as before a migration, and only then installs. If the
backup fails, nothing is installed and the app says why, with two choices: try
again, or **Install without a backup**. That choice tries the backup once more and
installs without it only if it fails again (for example a full disk, or a database
that could not be opened, which the new version may be the fix for). The data is
still protected where it would change: the new version takes its own pre-migration
backup before it changes the schema (rule 6). After a new verified backup, only the
newest 3 `pre-update-*` files are kept; other backups are never touched
(`src-tauri/src/updates.rs`, `db/backup.rs`).

**Going back** (until the Backups screen arrives): install the previous version
from its release page; if it refuses the data because the new version upgraded
the schema (rule 7 above), close it, move `eighth-rank.db` and its `-wal` and
`-shm` files aside, and copy the pre-update backup to `eighth-rank.db`. The
README has the steps for users.

## Backups (built in M5; the pre-migration backup is in M1)

- **Method:** `VACUUM INTO '<file>'` gives a consistent, compact copy even
  while the app is running. Each copy is checked with `integrity_check` before
  it counts as good.
- **When:** at launch, and every few hours while the app is open, if the last
  good backup is older than the chosen interval. Desktop apps aren't always
  running, so a fixed clock time would be missed.
- **Settings:**
  - how often (daily by default, weekly, or off);
  - how many to keep (default 7; older automatic backups are deleted);
  - which folder (it can be a synced folder, such as Google Drive or OneDrive).
- **Safety copies:** taken before every migration, every update installed from
  inside the app (since 0.3.0) and every restore. These are kept separately and
  never removed by the regular rotation; the last 3 of each kind are kept
  (pre-migration and pre-update copies so far).
- **Restore:** Settings → Backups → choose a backup. The current database is
  saved as a safety copy first, then the backup replaces it and the database
  reopens.
- **Corruption check:** every launch runs `PRAGMA quick_check`. If the database
  is damaged, the app offers to restore the newest good backup.
