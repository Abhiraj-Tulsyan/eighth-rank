# Architecture

## Stack

| Part | Choice | Why |
|---|---|---|
| App shell | **Tauri 2** | One codebase for Windows, macOS, Linux and Android. Installers are about 10 MB before the engine. Electron cannot build for Android. |
| Screens | **Vite + React 19 + TypeScript** | Tauri loads static files, so the server features of Next.js would go unused. Vite is fast and is Tauri's default. |
| UI kit | **Mantine 9** | 120+ components (tables, notifications, forms). Mature. En Croissant uses it. Styling is the Mantine theme plus CSS modules, without Tailwind, so there is only one styling system. |
| Routing | **TanStack Router** (file-based) | Type-safe routes. The `src/routes/` folders work like the Next.js `app/` folder. |
| State | **Zustand** | Small and well known. |
| Board | **@lichess-org/chessground** | The Lichess board, used by millions of players. Arrows, animation, premoves. |
| Chess rules | **chessops** | Legal moves, SAN, FEN and PGN. Same author as chessground. |
| UCI (engine protocol) | **@echecs/uci**, used only behind our `EngineService` | MIT licence, actively maintained, supports Tauri. Known gaps are listed below. |
| Backend | **Rust**: tokio, rusqlite, rusqlite_migration | Runs inside the app. Starts engines, stores data, makes backups. |
| Rust↔TS types | **tauri-specta** (exact version pinned, because 2.0 is still a release candidate) | Generates `src/lib/bindings.ts` from the Rust commands. A mismatch fails at compile time instead of in front of a user. |
| Tests | Vitest, React Testing Library, Playwright, `cargo test` | See [testing.md](testing.md). |
| Lint and format | Biome (TypeScript), rustfmt and clippy (Rust) | |

## Processes on the user's machine

```
User opens the app
┌─────────────── app executable (one program) ───────────────┐
│  RUST BACKEND (src-tauri/)                                 │
│   • engine sessions ──stdin/stdout──►  stockfish (separate │
│   • database (eighth-rank.db)            process; does the    │
│   • backups, files, settings          calculating)         │
│            ▲                                               │
│            │  commands + channels (in memory, no port)     │
│            ▼                                               │
│  WINDOW (WebView): React app (src/), packed in the exe     │
└────────────────────────────────────────────────────────────┘
```

- **No local server and no open port.** The frontend calls Rust *commands*,
  which play the role of API routes, through Tauri's in-memory channel. Rust
  streams engine output back on a `Channel`. A port would let other programs
  and websites send requests to the app, and it would cause port conflicts and
  firewall prompts.
- **Development only:** Vite runs a dev server on `localhost:1420` so code
  changes reload quickly. This server is not part of the shipped app.

### One copy at a time

Two copies of 8th Rank on one database would write over each other's games. So
the app holds a lock on `app.lock` in its data folder, from before the database
is opened until it closes (`src-tauri/src/one_copy.rs`, computers only: Android
has one copy anyway).

- **A second copy** on the same data folder shows a small window, "8th Rank is
  already open." (`public/already-open.html`), and nothing else: it opens no
  database, starts no engine and keeps no error reports.
- **A copy that starts while the old one is closing** (after an update, or
  closed and opened again at once) waits for it for up to 5 seconds. The app
  lets go of the lock before it starts itself again.
- **The lock ends with the app**, also after a crash or a power cut. The file
  stays behind and means nothing.
- **A folder that cannot be locked** (read-only, or a network drive without
  locks) never keeps 8th Rank from opening: it opens without the lock and says
  so in its log.
- **One copy per data folder, not per computer:** copies with their own
  `EIGHTH_RANK_DATA_DIR` run side by side (the tests, `pnpm online:local`). A
  development build uses the installed app's folder unless you set it.

`tauri-plugin-single-instance` was not used: its key is the app and not the data
folder, it needs D-Bus on Linux, and a new copy ends at once when the old one is
still closing.

## Engines

```
React UI ──► EngineService (our interface, src/engine/)
                 │  parses and sends UCI through @echecs/uci (one adapter file)
                 ▼
            Transport: moves raw text lines both ways
             ├─ TauriTransport (desktop): Rust spawns the engine and pipes lines
             └─ WasmTransport (later: web / Android): Stockfish WASM in a Web Worker
```

- **The UCI parser runs in TypeScript**, so the same code handles the native
  engine and the WASM engine. Rust does not parse UCI. It moves lines between
  the window and the engine.
- **Rust starts only registered engines.** The window sends an *engine id*,
  never a file path. Rust looks the id up in the database (or resolves the
  bundled Stockfish) and starts that program. A compromised page therefore
  cannot run arbitrary programs.
- On Windows, engines start with `CREATE_NO_WINDOW` so no console window
  appears.
- Engine processes are killed when their session ends and when the app exits.
  Ending a session writes `quit` and kills the engine if it has not exited
  within a grace (`EngineSessions::stop`). The kill is set up before `quit` is
  written, so an engine that no longer reads its input (its pipe full, where
  the write waits) is killed all the same.

### Engine-agnostic layers

Any UCI engine can play or analyse; nothing above the engine layer knows which
one it is.

```
Engine layer (src/engine/)      EngineConnection: UCI over a Transport, any engine
        │  info lines: score, depth, best move
        ▼
Analysis service (analysis.ts)  which positions to search, with the engine chosen
        │  PositionEval {score, turn, depth, best} per position         in Settings
        ▼
Move judging (moveQuality.ts)   pure functions: two evaluations and a move → a mark
        │
        ▼
Coach (src/features/coach/)     pure functions: the position, the move and the two
        │                       evaluations → one sentence (key, params, text)
        ▼
UI (move list, board badge, eval bar, engine lines, safety view)
```

- **The judging rules depend only on evaluations.** A different engine gives
  different scores and best moves, never different rules. `moveQuality.ts`
  imports no engine code (only the score type and the winning-chance curve);
  `engineBoundaries.test.ts` fails if it ever does.
- **Each engine gets threads and memory by its use** (`engine/resources.ts`),
  from what the device has, sent when the engine starts. Phones and Learn are
  in [android.md](android.md). On a computer:
  - Analysis and the My puzzles review: half of its threads, rounded down, at
    least 1 and at most 4 (as in 0.9.6), and a `Hash` of 512 MB from 8 GB of
    memory, 256 MB from 4 GB, else 128 MB. They search to a fixed depth (Analysis
    to the setting: 15 at first, 5 to 28), where
    more threads do more work for the same depth, on average no sooner, and
    can get a simple endgame stuck. Measured on 2026-12-22 (Core Ultra 9 285K,
    nine positions, depth 22, 3 lines): 0.98 s on 1 thread, 1.05 s on 2 and
    1.38 s on 4 (geometric means); the slowest position took 2.4 s, 6.5 s and
    18 s. Half also leaves the computer opponent room while both search: on 4
    threads, with 2 for analysis the opponent searched 2.7 million positions
    in its 1.5 s and analysis took 1.2 s; with 4, 2.2 million and 1.7 s.
  - Levels 1–7: 2 threads (1 if it has only 1) and 64 MB. They think for under
    a second.
  - Level 8 (Maximum): a quarter of its threads, at least 2 (never more than
    it has) and at most 8, and half of Analysis's `Hash`. It thinks for a
    fixed time, where more threads help.

  The threads are those Rust's `available_parallelism` reports
  (`src-tauri/src/system.rs`): on Linux and Android the processors the app may
  run on (its affinity, as `taskset` sets it, a container's CPU set or CPU
  quota); on Windows and macOS the computer's logical processors (on Windows
  those of one processor group, at most 64), whatever the app's affinity or
  job object allows.
- **Engines run below the app** (`ENGINE_NICE` and `windows_engine_priority`
  in `src-tauri/src/engine/mod.rs`), set when an engine has loaded: at its
  `uciok`, before the app sends it anything else. It loads at the app's own
  priority: at nice 10 on two busy cores, loading took about 10 s instead of
  0.8 s, and the app gave the engine up
  ([#103](https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/103)). It gets
  `START_TIMEOUT_MS` (2 minutes) to start, then 10 s for each `isready`. An engine is
  only ever lowered: an app that already runs lower (started with
  `nice -n 15`, or at idle on Windows) gets engines at its own level, never
  above it.
  - Linux and Android: nice 10 (5 on Android), set on each thread the engine
    has when it has loaded; a thread it makes later takes its maker's. On a core both
    want, a thread at nice 0 gets about 9 times the time of one at nice 10, and
    about 3 times that of one at nice 5.
  - Windows: the below-normal priority class, which every thread follows, with
    HighQoS (execution-speed throttling off), so that Windows does not take the
    lower class as a reason to keep the engine on a hybrid processor's slow
    cores while the learner waits for its move. Under an app at idle (Task
    Manager's Efficiency mode puts it there): idle with EcoQoS, as the app.
  - macOS: the engine process's nice value is 10, but a thread with a QoS class
    runs at its class's priority, not by nice, and Stockfish's search threads
    have one (pthreads made with the default attributes: legacy, priority 31,
    the same as the app's own threads made that way). The app's main thread
    runs at user-interactive QoS (46), so it still comes first.
- **The time limit.** Every analysis search, of the position shown or in the
  background for move marks, stops after `TIME_LIMIT_MS` (`analysis.ts`):
  20 s on a phone, a minute on a computer, at any depth. A search it ends
  before the chosen depth keeps its lines: it is `finished` but not
  `reached`, and `timeUp` holds the limit and the chosen depth for the engine
  lines ("Time's up (1 minute) · depth 19 of 22" in their heading; on a
  phone "Time's up · 12/15" at the end of the first line, where the heading
  is hidden or too narrow). It gives no final evaluation, so a move is
  marked from it only if it got to the judging depth, and that position is
  not searched again for a mark (no mark rather than a wrong one), even if
  the reader moves on before the engine answers the stop. These positions,
  like the evaluations, are forgotten only when a new game starts on the
  Play page (a new board, a game against the computer or a friend, a saved
  game opened there) or the app closes: the Analysis page starts no game, so
  they hold for every line opened there until then.
  On a phone the positions (not the evaluations) are also forgotten each time
  the analysis starts (Analysis opened, the app back on the screen, the
  engine's help turned on in a game). A board with its own depth (Sessions)
  keeps none: its positions are still searched for the Analysis board's
  marks. Each game has its own search, even of the same position (unless the
  board has its own depth): a game that starts on the position just searched,
  or still being searched, searches it again with its own time limit, so its
  first move gets a mark and the last game's time's up is not shown. A hint
  shows its best line once the search has ended (a hint needs depth 12 only
  while a search runs).
  An engine that has not ended its search `STOP_GRACE_MS` (5 s) after a stop
  is closed; its lines stay, and a new engine starts when something needs one.
  One that does not answer within 10 s while its number of lines is set is
  closed too, with the error shown until the next position starts a new one.
  Stockfish's developers know searches that get stuck and advise a time limit
  ([5023](https://github.com/official-stockfish/Stockfish/issues/5023),
  [6369](https://github.com/official-stockfish/Stockfish/issues/6369),
  [7003](https://github.com/official-stockfish/Stockfish/issues/7003)).
  The next search waits until the stop is written and the search has answered,
  at most the same grace, so a stop written late cannot end the next search
  (each line is written apart) and a write that never completes holds nothing
  up longer; the closed engine is still known as the one in use, so choosing
  another starts that one at once; and stopping the analysis closes its engine
  at once.
- **The engine is a setting.** The analysis engine is stored by id
  (`analysis.engine`); `mainEngine()` is the bundled Stockfish, which also
  plays (its UCI levels give the computer's strength).
- **The Learn page's endgames use their own engine process** (the bundled
  Stockfish at full strength, `learn/learnEngine.ts`), started when the first
  computer move is needed and closed when the position is left, so the Play
  page's strength settings never change under a game in progress. Theoretical
  draws uses the same to evaluate the learner's moves at a fixed depth.
- **The rules are checked against real data:** 518 lichess games
  (`lichessDataset.test.ts`) and the real Stockfish (`realEngineJudging.test.ts`).
- **The coach claims only what it checks.** `coach/see.ts` is an exact static
  exchange over legal captures (pins, a king that may not take back onto a
  guarded square, en passant and promotion included); `coach/threats.ts` asks
  what the opponent could do with a pass (never while in check);
  `coach/motifs.ts` finds forks, pins, skewers, discovered attacks, trapped
  pieces and back-rank mates on the board. A sentence that says material is
  lost also needs the engine's line to agree. When none of these fits,
  `coach/outcome.ts` plays the engine's line on the board and counts what is
  won or lost once nothing is left to take; that is only said when the score
  fell with it, and the moves are shown ("White can now win your rook on f8:
  21. Qh8+ Kf7 22. Rh7+ Ke8 23. Qxf8+ Kxf8 24. Rxd7."). Otherwise the better move is named,
  with what it does (and the move played did not) if that can be seen on the board, and how the game stands
  in words, not percentages. `explainMove()` in
  `coach/coach.ts` is the entry point for other features (the "mistakes
  become puzzles" review); its result is `{ key, params, text }`, so it can be
  stored and said again with `renderCoach()`. The safety view
  (`coach/safetyView.ts`) uses only the exchange and the threats, no engine.

### @echecs/uci: known gaps (review at M3)

Found by reading its README (v5.0.0):

1. Its entry file imports `node:child_process`, so Vite stubs that module.
2. `InfoCommand` has no `wdl` (win/draw/loss) field. Stockfish reports WDL
   when `UCI_ShowWDL` is on, and a learning app wants it. Plan: read it from
   the raw `output` line, or contribute support upstream.
3. It keeps its own move list (`move()`). We need direct control of the
   position, so we use `position()` and `execute()` and track the position in
   our own code.
4. It does not tag `info` lines with the search they belong to. Our
   `EngineService` handles stale lines itself: send `stop`, wait for that
   search's `bestmove`, then start the next search.

Found by our tests against real Stockfish 19 output (M1):

5. **Option values come back as strings** (`"1"`, `"false"`) although its
   TypeScript types declare numbers and booleans.
6. **An option type it does not know** (e.g. an engine announcing
   `type slider`) makes it **throw inside its own event handler**, which
   surfaces as an unhandled error.

Because of 5 and 6, **we parse `option` lines ourselves** (`parseOptionLine`
in `src/engine/engineService.ts`, about 30 lines plus tests). The library still
handles the handshake, `info` and `bestmove`. Both issues are worth reporting
upstream.

If the M3 test suite shows problems that aren't fixed upstream, we patch a copy
(MIT allows this) or replace the adapter. Only one file changes.

### When the app crashes

Engines read commands from their standard input. If the app dies, even when it
is force-killed, that input closes and Stockfish quits by itself. This was
verified in M1 by killing the app with `kill -9`: Stockfish exited within a
second. On a normal exit the app also kills every engine explicitly.

## Play: two people on this computer

- **The clock is pure code.** `src/features/game/clock.ts` takes the time as an argument in every
  function (start, press after a move, time left, flag fallen, stop, resume a saved game, what the
  clock shows and when that changes), so its tests say exactly when each move was made. The
  clocks start after White's first move; each move adds the increment to the mover's clock (the
  first moves too, as FIDE's increment mode does); the time left is always worked out from when
  the running clock started, never counted tick by tick, so a window in the background, where
  timers are slowed, still shows the right time when it comes back, and the clocks keep running.
- **The end of the game is the game's.** A clock that runs out sets `flagged` on the `Game`
  (`game.ts`), and `outcomeOf` decides FIDE 6.9 from the position: a loss on time, or a draw when
  the opponent cannot checkmate (chessops' `hasInsufficientMaterial`, lichess's rule). An agreed
  draw sets `drawAgreed`. Both are written to the PGN (Termination `time forfeit`, the result) and
  read back from it.
- **The store** (`gameStore.ts`, mode `vs_friend`) presses the clock after each move, checks the
  flag before a move counts (a move made after the time ran out is refused), holds a draw offer
  until the other side answers or moves (FIDE 9.1.2), and has no take-backs. `ClockBar` draws a
  side's clock above or under the board (the `Board`'s `above` and `below` bars) and redraws only
  the running clock, exactly when what it shows changes; at zero it ends the game. While another
  page is open the autosave does that (`savedGames.ts`), so the result is saved too, and Games,
  when that is the open page, reads its list again after every save.
- **No engine runs for it:** the analysis, hints, move feedback, the safety view, the review and
  blindfold are all for games against the computer only.

## Play a friend online (Beta)

The design is [online-play.md](online-play.md); the window's commands and events are
[online-bindings.md](online-bindings.md); how it can fail and how that is tested is
[online-testing.md](online-testing.md). Rust does all the networking and cryptography; the
window (`src/features/online/`) holds the rules of chess and works the game out from the log.

- **The game is a pure function of its log** (`log.ts`). Rust sends the whole ordered log of the
  game each time it changes, with `settled` and `horizon`. Moves are taken in ply order, never in
  stamp order, so a stamp resent or corrected later can never make a good move look illegal; the
  stamps time the clocks (`onlineClock.ts`, the formula of online-play.md §6: the relay keeps the
  time, with 0.5 s for the network) and place offers, resignations, aborts and flag claims between
  the moves, by `(stamp, sender, seq)`. A flag or an abort, decided from a message not coming, is
  final only on a settled log whose horizon is past it; until then the screen says it is waiting
  for confirmation. Both apps run the same code on the same log, so they show the same game.
- **Chat** (`chat.ts`, `OnlineChat.tsx`): a chat message travels in the same log as the game
  (Rust's `chat`, type `0x60`), so it is encrypted, sequenced, acknowledged and resent like a
  move; `log.ts` leaves it out of the game. The store keeps the room's conversation in memory
  (across rematches), the friend's messages hidden while muted, and a count of what came while
  the panel was folded or the game not shown. The limits (100 characters, 200 bytes of UTF-8, one
  line, one a second) are checked in the window and again in Rust (`message.rs`, `session.rs`),
  which also refuses chat while 8 frames wait, so the game always has room. Chat is never saved:
  the session file keeps a chat entry's place, never its words (`log.rs`), and the diary notes
  only `kind=chat`.
- **Codes** (`code.ts`): what a person types is read with Crockford's rules, and the Luhn mod 32
  check symbol catches every single typing mistake before anything is sent (the same algorithm
  and fixtures as `src-tauri/src/online/code.rs`).
- **The store** (`onlineStore.ts`) follows the dialog (the version gate, Create, Join) and the
  session: the log, what this app sent and the relay has not stamped yet (shown at once), the
  connection, the friend away or lost, how far your last move got. Your own clock counts your
  think time on this computer, but never shows more than the relay will grant (the deadline less
  the one-way delay). `backend.ts` is the one place that calls the Rust commands; tests and the
  browser test build swap in a stand-in (`src/test/e2e/onlineMock.ts`).
- **In the background** (`onlineService.ts`, started with the other game services): the friend's
  flag is claimed when relay time passes their deadline, and the game is saved in Games as a
  `two_player` row with `{"opponent":"online",…}` in its setup, White and Black as "You" and
  "Friend" (no migration), keyed by the room's start (`started.startedAt`) so a game returned to
  after a restart keeps its row. The games list says which rows are online games
  (`GameSummary.online`, read by Rust from the setup); the Games page marks them Online and opens
  them in Analysis.
- **The screens** (`OnlineDialog.tsx`, `CreateGame.tsx`, `JoinGame.tsx`, `OnlineGame.tsx`,
  `OnlineStart.tsx`) reuse the Play page's time-control tiles (`TimeControlTiles.tsx`), board,
  clock bars and move list. The Play route shows the online game while one is open; leaving it
  mid-game only closes the view. Closing the window during an online game is held by Rust (the
  event `online-close-requested`); the window asks "Leave the game? Your clock keeps running."
  and, if the person agrees, calls `online_close_window` (the session stays saved, the friend
  sees you away). The update dialog and Settings → Updates wait while an online game goes on.
- **Rust** (`src-tauri/src/online/`): `code.rs` (codes and the check symbol), `pake.rs` (our
  `Pake` interface; SPAKE2 behind it), `keys.rs` (HKDF keys per game and direction, key
  confirmation), `frame.rs` (the 588-byte XChaCha20-Poly1305 frame), `message.rs` (one strict
  encoding per message), `relay.rs` (the relay's addresses, control messages and close codes),
  `log.rs` (one game's log: order, stamps, acknowledgements, the horizon), `session.rs` (the
  whole protocol as a state machine without input or output: time is passed in, actions come
  out), `runner.rs` (one task per room owns the session and its connection; nothing shared behind
  an async lock), `transport.rs` (the WebSocket), `saved.rs` (the session file: written and
  flushed before any frame leaves, outside the database so never in a backup, readable by this
  user only, one copy of the app at a time through a lock file), `gate.rs` (the version gate) and
  `diary.rs` (the connection diary for "Copy diagnostics" and error reports: labels and numbers,
  never a move, code, key or ticket). The test-only cargo feature `online-test` adds the local
  relay, the skipped gate, window titles and placement, and `online_test_log`; a release check
  keeps it out of releases.

## Teacher and student Sessions

- In `src/features/sessions/`, `sessionStore.ts` keeps Free and Proper positions
  independently. `classroom.ts` applies snapshots. The store checks proposed moves against
  the current position, assigned side and revision. The teacher's app sends the
  accepted position to the class automatically. A new continuation replaces
  the old one in Sessions. Local Analysis retains variations.
- `puzzleRoom.ts` owns the current task and the completed rounds. Students
  receive the starting position, then feedback on private attempts. Publishing
  scores and revealing a solution are independent actions. These rounds never
  enter the desktop database. An explicit puzzle save uses the existing editor.
- The teacher's engine on the Proper board (`ProperBoard.tsx`) first finishes
  the position before the last move if it has no evaluation yet, then
  searches the current one. A position whose search ends with no line (an
  engine that sends no scored line, or the time limit before its first) is
  kept in a set for the game and not searched again, so two such positions
  are never searched in turns. A new game (Reset board, a session started or
  ended) empties the evaluations, and the set with them.
- `src-tauri/src/online/classroom.rs` manages a session connection with a
  separate encrypted channel for each teacher–student pair. Each message uses
  the same 512-byte body limit as an online game. The relay enforces room
  capacity and budgets. See the [wire protocol](online-relay-protocol.md#55-teaching-sessions)
  and [session privacy](online-privacy.md#sessions).

## Learn: Basics

- **Lessons are data.** `src/features/learn/basics/lessons.ts` holds the 16 lessons; each
  step is a position and a goal (collect stars, capture everything, give check or mate,
  castle, en passant, promote, escape check a given way, try a move the rules forbid, tap
  squares, or a question). `steps.ts` is the pure step engine that judges what the learner
  did; `position.ts` says which rule (with its FIDE article) forbids an illegal move and
  which piece causes it; `stepBoard.ts` is what the board shows.
- **Two kinds of board.** With both kings it is a game position, played exactly by chessops.
  The piece lessons use practice boards (no king, or only the learner's): the same chessops
  move rules, and the other side never moves.
- **Progress** is one setting, `learn.basics` (a small JSON of finished lessons and the steps
  done in the others, by their ids), so it needs no migration.

## Learn: Tactics and mates

- **Topics are data.** `src/features/learn/tactics/topics.ts` holds the puzzle path (seven
  tactics) and the checkmate patterns (ten mates): each has its explanation, an example
  position with its moves, and which puzzles it takes (lichess themes wanted and left out,
  the highest rating). `topics.test.ts` checks every example with chessops (legal, the moves
  legal, the mates mate, and the tactic or pattern really there: the fork attacks two pieces,
  the pin pins, every escape square of a mate covered or blocked as the pattern says), and
  `topicsData.test.ts` checks each topic against the bundled puzzle set.
- **Rounds come from Rust.** `puzzles_round` (`src-tauri/src/puzzles.rs`, `round`) orders a
  topic's puzzles easiest first (rating, then id), cuts them into full rounds of 10 and
  returns the one asked for, so a round never repeats a puzzle and rounds never share one
  until the count starts again.
- **The rule and progress** are in `progress.ts`: a topic is done at 8 of a round's 10 solved
  at the first try (no wrong move, no hint, no solution). Progress is one setting,
  `learn.tactics` (topics done; per topic the round, its results so far and the best score),
  so it needs no migration and a round carries on after a restart.
- **One puzzle player.** `src/features/puzzles/PuzzlePlayer.tsx` (the board, the moves, the
  replies, the hint, the solution, the red tint on a wrong move) is shared by Puzzles →
  Puzzles, Made by you and Tactics and mates. `TacticsSection` is one of the Learn
  sections in the menu (`LEARN_SECTIONS` in `LearnPage.tsx`, the route `/learn/tactics`).
  The hint is the Play page's two-step hint (`src/features/game/hint.ts`: the piece, then the
  move as an arrow), again on every move to find. Once a puzzle is over, `PuzzleSteps` lists
  its moves with Learn's `StepControls` and `useStepKeys` and the board shows the move stepped
  to (`play.ply`); Solution leaves the board where the solution starts. My puzzles keeps
  its own session (`src/features/myPuzzles/session.ts`) but uses the same hint and `PuzzleSteps`.

## Puzzles: Made by you

- **Two steps** (`src/features/customPuzzles/`): the position (`editor.ts`: pieces put on and
  taken off, the side to play, castling only while the king and the rook stand on their first
  squares, en passant only where the capture would be legal, and what is wrong with the position
  in plain words from the FIDE Laws), then the solution played on the board (`solution.ts`) with
  the Analysis board's help: the eval bar, the engine lines and the move marks run on the shared
  analysis engine (`analysis.ts`, through its `board` and a viewer) only while one of them is on.
- **The board editor** (`EditorBoard.tsx`) is chessground in free mode: pieces dragged in from
  the palettes above and under the board (`dragNewPiece`), moved, or dragged off to remove them;
  a piece picked in a palette is put on squares by clicking (the real-app tests use that). The
  page keeps the pieces; the board only reports changes.
- **The puzzle format is reusable in Sessions.** A puzzle is its position, its solution
  (`{"v": 1, "line": […]}`), a name and a note, its shape checked in Rust on every write and
  read and its chess by chessops (the app's one chess library) before every save and whenever
  a stored one is opened, with PGN as its portable form (`puzzleFormat.ts`). Details in
  [database.md](database.md#puzzles-you-make-schema-5). Sessions can reuse this format independently of the editor.
- **Trying one** uses the shared puzzle player (`PuzzlePlayer.tsx`), started with the solver's
  move first (`startPuzzle(puzzle, "yours")`) instead of lichess's opponent move first.
- **Two views** (`CustomPuzzlesSection.tsx`, the store's `view`), as Learn goes from a list to a
  lesson: the list ("Your puzzles (N)", New puzzle, a row per puzzle with its "⋯" menu: Edit,
  Delete after asking in the menu) and one puzzle open to solve ("← Your puzzles", its menu, the
  task, Hint and Solution). The board shows the open puzzle, or in the list the one chosen
  last (the newest at first); a move on it there opens that puzzle. Saving opens the puzzle
  saved; Cancel goes back to the view the editor was opened from.

## Learn: Theoretical draws

- **Stockfish judges, as the eval bar reads.** After a defending move the page's own Stockfish
  (`learnEngine.ts`, not the Play page's) searches the position to depth 16 from a fresh start
  (`ucinewgame`, one thread and 64 MB on every device: with the bundled Stockfish the same
  position always gets the same answer, well under a second on a slow laptop). Evaluations asked
  for together (quick moves on a hold step, or those waiting while the phone app was hidden) run
  one after another, each whole, so one's fresh start never comes between another's and its
  search. The move holds when the side trying to win has no forced mate and is at most 1.5 pawns
  ahead (`verdict.ts`); the panel says it is the engine's judgement: "Stockfish: still a draw
  (+0.2)", "Stockfish: this loses (+6.3)" or "(mate in 6)". No endgame tables are shipped.
- **Lessons are data** (`src/features/learn/draws/lessons.ts`): read steps (a position and its
  idea, from the endgame books), questions ("Can White win this?"), hold steps (find a move that
  holds: the moves listed are exactly those Stockfish judges to hold at that depth) and a
  practice. Hold and question steps run on the Basics step engine (`basics/steps.ts`), so a hold
  step answers at once; Stockfish's numbers, best reply and preferred move follow.
  `realEngineDraws.test.ts` checks every lesson with the real Stockfish as the app asks it.
- **Why a move loses** (`explain.ts`): Stockfish's best reply (from the same search) and what it
  does on the board (mate, a capture, a promotion, taking the opposition in a pawn ending, each
  checked on the board), and the move Stockfish preferred (a search of the position before).
- **Holding the draw** (`practice.ts`): the computer's move is Stockfish's best reply from the
  search that judged the learner's move. After a losing move it is played and the game stops, to
  be taken back. A draw by the rules or the step's number of moves without a losing one is held.
- **Trying moves on a question** (`tryMoves.ts`): while a question is open (and after it is
  answered) the board is free for both sides in turn: legal moves only, the line ending only
  at checkmate or stalemate (the `explore` rules of `game.ts`: neither repetition nor a dead
  position ends it). Each position the line reaches is searched as the verdicts are (depth 16, a fresh
  start, one position at a time, in the order played), and each move gets the move-feedback
  mark through `moveQuality.ts`'s `newJudgements`, the engine's line counting the material it
  wins. Stockfish's answers are kept per position, so going back and trying the same move marks
  it at once. The evaluation is never shown: a 0.0 would give the answer away. Answering puts
  the board back on the lesson's position, which the explanation is about. In a dead position
  (FIDE 5.2.2: king and bishop or knight against king) the pieces move all the same, so a
  learner can see that mate never comes; no move is marked (none is better than another), and
  once a move is tried a line says it is a dead position, never before, as that is the answer.
  A question whose side to move has no legal move (stalemate) says so and has nothing to try.
- **Progress** is one setting, `learn.draws`, the same shape as Basics' (no migration).

## Learn: the side at the bottom

Every lesson board starts from the learner's own side: the side to move in Basics, the
tactics, the endgames and the draws, the side practised in an opening, and for an opening
that is only read the side that chooses it (`openingSide` in `openings.ts`: Black for the
defences and Black's gambits). **Flip board** (`useBoardSide` and `FlipButton` in
`LearnShell.tsx`) turns the board round for the exercise it shows, on a phone from the
lesson's heading; the next exercise starts from the learner's side again. It touches neither
the position nor the progress. A Basics step that is about the board's own direction
(`fixedSide`) keeps its board, and Board vision has its own choice, "Board seen from".

## Learn: after an answer

The reason and the button that goes on are in view, also on a short phone and with large text
(`useAnswerInView` in `LearnShell.tsx`). The panel scrolls, never the board: the reason is marked
`data-reason`, and the button, `data-go-on`, stays at the bottom of the panel while a long reason
is read. A new lesson step or section with answers uses the same hook and marks. In Tactics,
Openings and Endgames both have a fixed place, so nothing scrolls there.

## Learn: Board vision

- **Pure modules, one board.** `src/features/learn/vision/` holds the drills as pure,
  seedable code: geometry on an empty board (`geometry.ts`: moves from chessops' attack
  tables, fewest moves by breadth-first search, the 26 diagonals), the questions and how an
  answer is judged and explained (`drills.ts`), what comes next (`selection.ts`), a session
  (`visionSession.ts`) and what the board shows (`marks.ts`, SVG drawn on squares through the
  shared `Board`'s `squareSvgs`). Every step takes the time and a seed, so tests replay a
  session exactly. `visionStore.ts` only holds the state.
- **What comes next** is rebuilt from the saved answers each time, so a round runs across
  sessions: every square once (in a weighted order: weak squares earlier), then a short review
  of at most one square in eight, then a new round; never one of the last three. Weakness is
  smoothed (as if each square also had three quick right answers) and only a square's last
  eight answers count, so a thin history cannot skew it.
- **The side** is drawn for each question when the setting is Random (each side as likely,
  never more than three in a row), and always shown: a tag and the prompt in the side's colour,
  a strip under the board, and a one-second flash on the board when the side changes. The flash
  never blocks the board; the answer's time starts when it ends.
- **Checks and captures** (`checksCaptures.ts`) asks about positions instead of squares: 500
  lichess puzzle starts picked at build time by `scripts/select-checks-captures.mjs` (data in
  `src/features/learn/data/checks-captures.tsv`), half with each side to move; the side the
  board is seen from is the side to move. Every legal move is counted once per from-to pair
  (a promotion is a check if any piece it may become gives check), the moves are played on the
  board and put back, and a move that is not legal is explained (pinned piece, king into check).
- **Saved per answer** in the database (`vision_sessions`, `vision_answers`, migration 0003):
  the side, the item asked, the question in short form, the first answer, right or wrong, and the time.
  Accuracy, medians and heat maps are worked out from those rows, so they can be shown in
  other ways later without a migration.
- **Two drills with sessions of their own** (`memoryStore.ts`), listed and saved like the rest:
  *Remember a position* (`positionMemory.ts`: random legal positions checked with chessops'
  setup validation, or a World Championship position after moves 10 to 40; a placement scored
  square by square; `memorySession.ts`: five positions, each shown, hidden, put back and
  checked) and *Moves in your head* (`movesInHead.ts`: opening lines from the lichess list in
  notation and words, three kinds of question answered with chessops on the position they lead
  to; `movesSession.ts`: the level, 2 to 10 moves, up after two right, down after a miss).
  Remember a position saves one answer per square judged (target: the square; prompt: the
  position's number and the piece there), so its progress counts pieces; Moves in your head
  saves one per question with the level first in its prompt, from which the next session's
  level is worked out. No migration: the tables take any drill name.

## Blindfold: speaking and listening

- **Understanding a move** is one piece of frontend code for typed and spoken moves
  (`src/features/blindfold/spokenMoves.ts`): words are normalised (homophones, "Knight f3." as
  speech models write it, the blind-chess and NATO file names) and matched against the legal
  moves of the position only. Ambiguity is asked back, never guessed.
- **Words heard clearly are taken as said.** When every word is chess ("Knight takes e five.")
  but the move is not legal, the player is told so and offered the nearest legal move ("Knight
  takes e5 is not a legal move here. Did you mean knight takes e4?"); only "yes" plays it. A
  move that is not legal is never swapped for one that is.
- **Matching by sound** (`soundMatch.ts`): only when the words are not chess ("Rook etched."),
  every legal move is written out the ways it is said, both sides are turned into speech
  sounds (IPA from eSpeak NG, the `voice_sounds` command) and the closest legal move is played
  — only when it is clearly closer than the next legal move, and closer than every move that
  is not legal here (vowels weigh less than consonants). Otherwise the player is asked ("Did
  you mean rook h8 or rook h2?"; "yes" confirms a single suggestion), and a phrase that
  clearly names an illegal move is reported as illegal.
- **Speaking:** once the voice pack is downloaded, Kokoro-82M (int8, the "Heart" voice) speaks
  from Rust on every platform (`speech_say`; phrases cached). Before that, Windows and macOS
  use the webview's `speechSynthesis` and Linux `spd-say`. `speech.ts` picks the route.
- **Listening** is Rust (`src-tauri/src/voice/`): the microphone through cpal, a loudness-based
  end-pointer that stops shortly after the player stops talking, RNNoise noise removal, and
  Cohere Transcribe 2.0 Nano (Apache-2.0; fp16 encoder + fp32 decoder: the partly 8-bit decoder misheard on CPUs without VNNI) on ONNX Runtime, the
  same runtime as the Kokoro voice. Chosen in a live test of twelve models with the owner's
  voice (2026-12-10). The model is downloaded once into
  `<data>/models/` and checked against its published size and SHA-256. Nothing is sent
  anywhere while listening.
- The listening key is a setting (`blindfold.listenKey`, I by default); keys the app uses
  (arrows, Home, End, Escape, Enter, Tab, Space, Backspace) are refused.

## Updates

```
start-up (setting on, online) or "Check for updates"
  window ──update_check──► Rust: tauri-plugin-updater fetches
                           github.com/…/releases/latest/download/latest.json
         ◄── upToDate | available {version, notes, install support, critical, required} | unreachable
a required update (any check)
  window ──update_prepare──► Rust: self-updating copies download the file and check its
           signature (kept for the install); .deb/.rpm check the release key's signature of
           the version in latest.json and HEAD the package
         ◄── {version, confirmed: downloaded | published} (blocks) | error (stays usable)
"Download and install"
  the window waits for a save that is running; a game that could not be saved keeps the update
  waiting (Retry save), as do an online game, a session, a call and a game whose clock runs
  (src/features/updates/unsaved.ts; the phone's update too). At the start it waits until the online
  games are back on their boards. It looks before the download, right before the install and at
  "Restart now". Where the install closes the app (Windows), a game without a clock that was played on
  since the button was pressed stops it too: Settings → Updates says so, and the next press installs
  it (an unfinished game that is only there never does: the last one is back on the board at every
  start, also when it is read only after the button was pressed). Each step names the version whose
  button was pressed: Rust refuses any other than the one on offer (kind "superseded"), and the
  window then shows that one
  window ──update_download(version, progress channel)──► Rust:
           1. download the file for this install type, with progress (given
              up when nothing arrives for 60 s, so it never hangs; connecting
              gets 10 s split across the server's addresses, so one that does
              not answer from this network is left for the next)
           2. check its minisign signature against plugins.updater.pubkey
              (and that it was signed for the version announced); kept for the install
  window ──update_back_up(version)──► Rust:
           3. verified backup: backups/pre-update-<old>-to-<new>-<time>.db (last 3 kept)
  window ──update_install(version, without backup)──► Rust (only with that download and backup):
           4. install (no engine may start meanwhile; Windows stops them first,
              so the setup can replace Stockfish): Windows runs the per-user
              NSIS setup (passive) and the app exits, the setup reopens it;
              macOS swaps the .app in place; Linux rewrites the AppImage
"Restart now" ──tauri-plugin-process restart──► the new version
```

- **One way in.** The window has no `updater:` permission (capabilities/default.json): it can
  only call the `update_…` commands of src-tauri/src/updates.rs, so every install is
  verified and backed up first. A failed download or signature check takes no backup and installs
  nothing; a failed backup installs nothing unless the person then chooses "Install without a
  backup" (the new version still backs up before it changes the schema). Why it failed is shown at
  once, also when GitHub is asked again after it. A version that is installed and waits for "Restart
  now" is not downloaded a second time.
- **Signed by the release key.** The release workflow signs every update file with the
  update-signing key (repository secrets) and writes `latest.json` in one job after all builds,
  checking every signature against the public key in tauri.conf.json (scripts/updater-manifest.mjs).
  `requireSignedVersion` is on: a changed `latest.json` cannot pass an older release off as a
  newer version.
- **Who updates itself.** The bundler writes the install type into the program
  (`tauri::utils::platform::bundle_type`), and `latest.json` has an entry per install type
  (`windows-x86_64-msi`, `-nsis`, …), so each gets its own kind of file. NSIS and MSI (Windows),
  the `.app` (macOS, unless it runs from a read-only disk such as the disk image, or from a
  read-only translocated copy; an app in a folder that is not the user's asks for the
  administrator password) and the AppImage (when its folder can be written) update themselves.
  The folder is probed by writing a small file in it before an install is offered.
  `.deb` and `.rpm` installs get the release page instead: tauri-plugin-updater 2.14 could install
  them only through `pkexec`/`sudo` with the administrator password, which 8th Rank does not ask
  for.
- **Network.** The check is the only request the app makes by itself: once per start, in the
  background, only when `navigator.onLine`, with a 20 s limit, silent unless a newer version
  exists (then a notice in the status bar and a dialog). It is a setting (`updates.checkOnStart`, on by
  default). Tests set `EIGHTH_RANK_NO_UPDATE_CHECK` so they never ask GitHub.
- **The start-up dialog** (src/features/updates/UpdateDialog.tsx): "Update now" (the same install
  as Settings → Updates, which shows its progress) or "Later" (remembered for that version in
  `updates.laterVersion`). At most once per start; it waits while a game against the computer is
  played on the Play page and while the game review or an error report is open, and is not
  needed on Settings → Updates. A release marked critical (`"critical": true` in latest.json,
  from a `### Critical` heading in its CHANGELOG section; docs/signing.md, "Critical updates")
  says so and comes at every start until installed. latest.json is not signed, so the flag only
  changes wording and frequency, never what is installed.
- **Required updates** (src/features/updates/RequiredUpdate.tsx; docs/signing.md, "Required
  updates"): a release marked required (`"required": true`, from a `### Required` heading) is
  first confirmed genuine by `update_prepare` while the app stays usable; confirmed, AppLayout
  draws only the required-update window (no app underneath, no Later, Escape does nothing):
  Update now (the usual install, from the download already verified) or Quit; .deb and .rpm get
  the download page and Quit. It waits while a game is in progress, then blocks, but for an online
  game that comes back on its board (after the start, say) or a rematch that a friend accepts during
  the download: that is shown, and played to its end first. A later check that finds another version,
  or none, ends it; the check of online play counts too. Not confirmed (offline, a failed download,
  signature or HEAD request), it falls back to the critical dialog; a build from source is never
  blocked. `update_quit` closes the app.
- **Links.** The Releases page, a version's page and the Support page open in the browser through
  tauri-plugin-opener, scoped to exactly those addresses (src/lib/links.ts checks them too).
- **Going back** in this version is the pre-update backup plus the previous version's release page
  (README, "Going back to an earlier version"); a Backups screen comes with M5.
- **Tested end to end** on Windows, macOS and Linux (`.github/workflows/update-test.yml`, see
  [testing.md](testing.md#update-test)).

## Data

All user data is stored in one SQLite file in the OS's per-user app-data
folder. SQLite is a library inside the app, not a server. The rules for
migrations, upgrades and backups are in [database.md](database.md).

## Folder structure

```
eighth-rank/
├── src/                        FRONTEND (React + TS)
│   ├── app/                    shell, providers, Mantine theme
│   ├── routes/                 pages (TanStack Router, file-based)
│   ├── features/
│   │   ├── board/              chessground wrapper, promotion picker
│   │   ├── coach/              the coach's sentences and the safety view (exact chess logic)
│   │   ├── credits/            the Credits page (status bar): what the app ships, sources, licences
│   │   ├── customPuzzles/      Puzzles → Made by you: the position editor, the solution, the stored and portable format
│   │   ├── game/               game state, SAN move list, game-end rules
│   │   ├── learn/              the basics (basics/), board vision (vision/), openings, endgames, theoretical draws (draws/), championship games (World Championship matches, World Rapid and Blitz; each section loads when opened)
│   │   ├── online/             play a friend online: the game from its log, the clocks, codes, store, screens
│   │   │   └── data/           the bundled opening list and games (sources in its README)
│   │   ├── settings/
│   │   └── updates/            Settings → Updates: checking, installing, the notice, the start-up dialog
│   ├── engine/                 EngineService, transports, UCI adapter
│   ├── lib/bindings.ts         generated by tauri-specta (never edit by hand)
│   └── test/                   test setup and helpers
├── src-tauri/                  BACKEND (Rust)
│   ├── src/
│   │   ├── commands.rs         functions the frontend can call
│   │   ├── updates.rs          in-app updates: check, verify, back up, install
│   │   ├── one_copy.rs         one copy of the app at a time on a data folder
│   │   ├── window_fit.rs       the window fitted to its screen before it is shown
│   │   ├── engine/             engine registry and process sessions
│   │   └── db/                 connection, migrations, backups, settings
│   ├── migrations/             0001_initial.sql … (frozen once merged)
│   ├── migrations.lock         checksums of frozen migrations
│   ├── tests/fixtures/db/      saved databases from every released schema version
│   └── binaries/               Stockfish per OS (downloaded, not in git)
├── e2e/                        Playwright tests
├── scripts/                    fetch-engines and other tools
├── docs/                       these documents
└── .github/workflows/          CI on 3 OSes, release builds
```

## Licence

**GPL-3.0-or-later.**

- Anyone may use, change and sell the app. Anyone who distributes a changed
  version must publish its source under the GPL, so nobody can make a
  closed-source copy.
- It is also required: chessground and chessops are GPL-3.0, and they are
  bundled into the app.
- The project name and logo are protected by trademark, not by this licence.

## Dependency policy

- Prefer maintained libraries. Check the last release date, the number of
  maintainers and the licence before adding one.
- A dependency with a single maintainer must sit behind one of our own
  interfaces, so it can be replaced by changing one file.
- Pin exact versions of pre-1.0 and release-candidate packages, such as
  tauri-specta.
- Licences must be GPL-3.0 compatible: MIT, BSD, Apache-2.0, LGPL, GPL.
