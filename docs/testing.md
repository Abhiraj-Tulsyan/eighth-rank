# Testing

Every feature ships with tests. CI runs every layer below on every push and
pull request (see [Running the tests](#running-the-tests) for which system
runs what).

## Layers

| Layer | Tool | What it covers | Command |
|---|---|---|---|
| Logic and components | Vitest + React Testing Library (jsdom) | Chess logic (legal moves, SAN, game end, 300 random games), stores, engine service, UI components, settings, sounds | `pnpm test` |
| App flows | Playwright in Chromium **and** WebKit, against the Vite build with Tauri calls mocked | Real clicks and drags in a real browser. **Any page error or `console.error` fails the test.** The game review's engine there counts material two plies ahead (`src/test/e2e/materialEngine.ts`), so a piece left to be taken is seen the same way every time. | `pnpm e2e` |
| Rust backend | `cargo test` | Migrations, upgrade fixtures, backups, settings, engine registry, engine sessions (fake and real Stockfish), blindfold voice (with the models and virtual sound: see [Voice](#voice)) | `pnpm test:rust` |
| IPC commands | `cargo test` on Tauri's mock runtime | Each command called through real IPC: argument names, JSON shapes, error kinds | part of `pnpm test:rust` |
| Built app | `scripts/smoke-test.mjs` (Linux, needs a display such as `xvfb-run`) | Starts the real binary: database created, engine handshake done in the UI, a crash leaves no engine running, a second start changes nothing | `pnpm smoke` |
| Real app | Vitest + WebdriverIO through `tauri-driver` (`e2e-app/`) | The built app in its real webview (WebKitGTK on Linux, WebView2 on Windows) with the real Stockfish and a real database in a temporary folder. On Linux, also the window opening wholly on small and scaled screens (`window.test.ts`: a virtual screen of its own per test, no window manager). macOS has no WebDriver for its webview: see the next row. | `pnpm e2e:app` |
| Real app on macOS | Vitest + WebdriverIO through Appium's Mac2 driver (`e2e-mac/`) | The bundled `.app` in WKWebView, driven with real macOS clicks and keys through Apple's XCTest: the main flows. See [Real app on macOS](#real-app-on-macos). | `pnpm e2e:mac` (macOS) |
| Updates, end to end | `scripts/update-test.mjs` (two release builds with the `update-test` cargo feature) | A real old build, installed from one of several installers made by one build, knows its install type and updates itself to a real new one from a local server while Stockfish runs, signed with a throwaway key: only its own installer's file is fetched, the new version starts, the data and a verified backup are there, and a changed file, another key's signature or a re-labelled older file are refused. See [Update test](#update-test). | `pnpm update-test` (Linux: `xvfb-run -a pnpm update-test`) |
| Static checks | `tsc`, Biome, `cargo clippy -D warnings`, `cargo fmt --check` | Types, lint and formatting | `pnpm check` |
| Generated files | Tests | `src/lib/bindings.ts` matches the Rust commands; every `.wav` equals what `synth.ts` produces | `pnpm test:rust`, `pnpm test` |

## Running the tests

`pnpm verify` runs the static checks, unit tests with coverage, Rust tests,
Playwright and the real-app tests. There are two ways to run it:

- **On your machine:** install the system packages listed in
  [CONTRIBUTING.md](../CONTRIBUTING.md#running-the-tests), then `pnpm verify`.
- **In Docker:** `pnpm verify:docker` runs the same suite in an Ubuntu 24.04
  container that has everything installed (`docker/test.Dockerfile`). Only
  Docker is needed. `pnpm verify:docker pnpm test:rust` runs one command
  instead of the whole suite.

CI (`.github/workflows/ci.yml`) runs on every push and pull request:

| | Linux | Windows | macOS |
|---|---|---|---|
| Migrations guard, `pnpm check`, `pnpm test:coverage` | yes | yes | yes |
| Rust tests | in the coverage run | yes | yes |
| Rust coverage (with the voice pack and a virtual microphone and speaker) | yes | | |
| App build (debug) | in the real-app job | yes | yes |
| Real-app tests (`pnpm e2e:app`) and the smoke test | WebKitGTK | WebView2 (switched off: see CLAUDE.md) | Appium Mac2 instead (next row) |
| Real-app tests on macOS (`.github/workflows/real-app-macos.yml`: pushes to `release/**`, and by hand) | | | WKWebView, `pnpm e2e:mac` |
| Playwright (Chromium and WebKit) | yes | | |
| Update test (`.github/workflows/update-test.yml`: pushes to `feat/updates`, and by hand) | AppImage (built with the .deb and .rpm) | NSIS setup, per user (built with the .msi) | `.app` in /Applications |

On Linux the work runs as three jobs at the same time (a run takes as long
as the longest, about 10 minutes instead of 20): **test** (checks, unit
tests, Rust coverage), **real-app** (the debug build, the real-app tests and
the smoke test) and **browser** (Playwright; no Rust). Stockfish (pinned
with its checksum) and Playwright's browsers are cached. The real-app tests
and the smoke test run in a private D-Bus session with no services
(`e2e-app/dbus-session.conf`): on a machine with no desktop, WebKitGTK's
question to the settings portal otherwise waits 25 s for a keyring at every
app start. With `E2E_APP_TIMINGS=1` (set in CI) the real-app driver prints
how long each part of starting and stopping the app took.

When a test fails, CI keeps the Playwright report and traces, and the
real-app tests' data folders (app database and logs), as artefacts of the run.

## Real app on macOS

`e2e-mac/` drives the bundled `8th Rank.app` (debug build) on macOS: its
WKWebView, the bundled Stockfish and a real database in a temporary folder.
tauri-driver has no macOS support and Apple ships no WebDriver for an app's
WKWebView, so it uses [Appium](https://appium.io)'s Mac2 driver, which works
through Apple's XCTest: the clicks and keys are real macOS events on the real
app, unchanged.

- **What it covers** (`e2e-mac/app.test.ts`): the app opens (window, sidebar,
  engine ready, version); a game against the computer at level 1, a move made
  with two clicks and Stockfish's answer read from the move list (checked as
  legal with chessops); a bundled lichess puzzle solved with its first move
  (read from the puzzle set by the id the app shows); Learn → Basics, the first
  step done on the board; Settings and its tabs (About shows the test's own
  data folder); ⌘Q quits the app and its Stockfish stops with it.
- **How it reads the app:** WebKit shows web content to XCTest only through
  macOS's accessibility tree, without ids. The tests read that tree whole (the
  page source) and find elements by the names a person sees or a screen reader
  says (`e2e-mac/screen.ts`): button and link texts, and `aria-label`s such as
  the navigation's "Main" and the board's "Chess board". A click goes to the
  element's centre on the screen. WebKit builds the tree lazily, so every step
  waits for what it expects, with a time limit and the screen's text in the
  failure message.
- **Every test stands alone:** each launches the app on a new, empty data folder
  (`EIGHTH_RANK_DATA_DIR` and `EIGHTH_RANK_NO_UPDATE_CHECK` through XCTest's
  launch environment), quits it afterwards, and fails if the app or its
  Stockfish is still running then (found by path with `ps`). WebKit's own
  caches in `~/Library` are shared; the app keeps nothing there.
- **Running it:** on a Mac with Xcode, install the versions CI pins (Appium
  3.9.1 and Mac2 4.6.1, in the workflow:
  `npm install --global appium@3.9.1 && appium driver install mac2@4.6.1`),
  then `pnpm e2e:mac` (it builds the `.app`, starts Appium and runs the tests;
  `--no-build` uses the last build). The first run may ask for your password
  to allow UI automation.
- **The window on small screens:** GitHub's macOS machines have a 1024×768
  screen, and the app's window (1280 wide, centred) opens there 128 points off
  the left edge, with the sidebar cut off. Each test first moves a window that
  is partly off the screen wholly onto it (Mac2's `macos: adjustWindow`), as a
  person would; that needs the Accessibility permission for Mac2's runner.
- **In CI:** `.github/workflows/real-app-macos.yml` on `macos-latest`, on
  pushes to release branches and by hand. It builds Mac2's XCTest runner
  first and trusts it for Accessibility, as Mac2's own CI does. When a test
  fails, the run keeps the Appium log, a screenshot and the accessibility tree
  of the failed test, the whole screen, and the tests' data folders (database
  and app logs).
- **Versions:** Appium 3 with Mac2 4.6.1, the last driver for Appium 3: it finds
  WKWebView content (4.2.0) and works with Xcode 27.2 (4.6.1). Mac2 5.x needs
  Appium 4 (November 2026); move to both together once Appium 4 has settled.

## Every test stands alone

No test may pass or fail because of another test: each one starts from a
fresh app and cleans up after itself, at every layer. This is enforced, not
left to each test file:

- **Unit tests (Vitest):** `src/test/setup.ts` runs `isolate()` before *and*
  after every test in every file. It unmounts what was rendered, puts every
  zustand store back to the state it was created with, puts every swappable
  module part back (engine transport, sound, speech, listening backends,
  caches), clears the Tauri IPC mocks, `localStorage`, `sessionStorage` and
  fake timers.
  - Stores are covered automatically: `__mocks__/zustand.ts` (zustand's
    documented testing setup) remembers every store as it is created.
  - Other module-level state registers its own reset with
    `onTestReset(() => …)` from `src/lib/resettable.ts`. **New module state
    (a `let` at the top of a module) must register a reset.**
  - `src/test/setup.ts` imports no app modules, so a test file can still
    replace a module's dependencies with `vi.mock`.
  - `src/test/isolation.test.tsx` guards all of this: its first test leaves a
    mess everywhere, its second fails if anything is left.
- **Browser tests (Playwright):** each test gets a new browser context (fresh
  page, storage and mocked backend). There is no `beforeAll`, no
  `describe.serial` and no shared page. The test server is never reused
  (`reuseExistingServer: false`), so a run cannot test another worktree's build.
- **Real-app tests (`e2e-app/`):** each test launches its own app on a new,
  empty data folder and closes it afterwards (`launchApp()`, `closeApp()`). A
  test that needs a game plays one itself; `restartApp()` restarts on the same
  folder within one test.
- **Real-app tests on macOS (`e2e-mac/`):** likewise, a new app on a new data
  folder per test (`launchApp()`, `closeApp()`), and the test fails if the app
  or its Stockfish is still running after it is closed.
- **Rust tests:** each uses its own temporary folder or in-memory database and
  never changes process-wide state (no `std::env::set_var`). The voice tests
  that play or record share the private sound server, so they take turns:
  each waits until the last one's sound streams have closed.

A test that only passes after another one, or fails after another one, is a
bug in the test setup: fix the isolation, never the order.

## Rules

- **Each test creates its own throwaway database** (in memory or in a temp
  folder). There is no shared test database and nothing to set up or clean up.
- **Tests never touch the real user data folder.**
- **A bug fix starts with a failing test** that reproduces the bug.
- **Clocks are tested with fake time, never by waiting:** Vitest's fake timers in unit and app
  tests, and Playwright's `page.clock` in the browser (stopped with `pauseAt`, then moved on with
  `fastForward`, so every clock shows exactly what the rules say).
- **End-to-end tests act like a person.** Use `playMoves` for move sequences:
  it waits until each move is recorded before making the next.
  chessground reports moves about 1 ms after the mouse is released.
- **Coverage gates (enforced in CI):**
  - the frontend engine layer (`src/engine/**`) stays at 100% of lines,
    functions and statements, and 95% of branches (`pnpm test:coverage`);
  - the analysis (`src/features/analysis/**`), Learn → Basics
    (`src/features/learn/basics/**`) and Learn → Tactics and mates
    (`src/features/learn/tactics/**`) stay at 95% of lines, functions and
    statements, and 90% of branches. Every Basics position, every move a
    lesson calls legal or illegal, and every step's solution is checked with
    chessops against the FIDE Laws (`lessons.test.ts`); every Tactics and
    mates example is legal and shows its tactic or mate (`topics.test.ts`);
  - Learn → Theoretical draws (`src/features/learn/draws/**`) likewise. Every
    lesson position, question, set of holding moves and quoted line is checked
    with the real Stockfish as the app asks it (see [Theoretical draws](#theoretical-draws));
  - the Rust backend stays at 90% of lines or more (`pnpm coverage:rust`,
    needs `cargo-llvm-cov`), every file counted, the voice code included. CI
    runs it with the voice pack and the virtual microphone and speaker (see
    [Voice](#voice)), so the recording, playback and model code is tested for
    real. Startup code (`lib.rs`, `main.rs`) is covered by the smoke test
    instead. To get CI's figure on your machine (Linux with PipeWire):
    `EIGHTH_RANK_COHERE_DATA=<folder> EIGHTH_RANK_TTS_DATA=<folder> pnpm virtual-audio pnpm coverage:rust`,
    with `<folder>` a data folder holding the voice pack. Without them the
    voice tests return early and the figure is lower.

## Voice

Blindfold voice is tested with the real models and real sound, in Rust
(`src-tauri/src/voice/`, `commands.rs`), on CI's Linux runner:

- **The models.** `pnpm voice-pack` downloads the voice pack (Cohere
  Transcribe for listening, Kokoro and its Heart voice for speaking; about
  1.2 GB) into the data folder `EIGHTH_RANK_VOICE_PACK`, with the app's own
  downloader: each file must match the size and SHA-256 it is pinned to.
  `src-tauri/voice-pack.lock` lists the pins (a test keeps it equal to the
  code), and CI caches the pack under that file's hash, so it downloads again
  only when a pin changes. The tests read the pack from
  `EIGHTH_RANK_COHERE_DATA` (listening) and `EIGHTH_RANK_TTS_DATA` (speaking);
  each test links the files into a data folder of its own and never writes to
  the given one.
- **The microphone and speaker.** `pnpm virtual-audio <command>`
  (`scripts/virtual-audio.mjs`) runs the command with a private PipeWire and
  WirePlumber on a new runtime folder, with null devices only: a virtual
  speaker (the default output), and a virtual microphone (the default input)
  that hears whatever is played into its feed. No sound card is opened, the
  computer's own sound server and settings are never touched, nothing is
  audible, and both programs are stopped by their process ids afterwards. It
  sets `EIGHTH_RANK_VIRTUAL_AUDIO`; a test plays or records only when that
  is set and its checks pass (this process talks to the private folder only,
  and the defaults there are the virtual devices). It needs `pipewire`,
  `pipewire-bin`, `pipewire-alsa` and `wireplumber`.
- **What is checked**, with expected values from what was said or played:
  the committed recording of "knight f three" played into the microphone is
  recorded from just before the speech to the quiet that ends it and heard as
  "knight f3"; a tone of known level measures that level in the room check;
  a two-tone phrase comes out of the speaker whole, in order, at its pitch
  and level, and stopping or a new phrase cuts it off; Kokoro speaks moves at
  24 kHz for as long as the words take, at a woman's pitch, with the accent
  its language setting asks for, and Cohere hears what it says; the voice
  commands do the same through IPC.
- **The app's own sounds** (move, game over) are recorded from the real app
  by `e2e-app/sound.test.ts`, which checks that no sound loses its start. It
  too runs only inside the private PipeWire (`pnpm virtual-audio pnpm
  e2e:app`), never against the computer's own sound server: adding a speaker
  there made the real speakers thump while the tests ran.
- Without the models or the virtual audio (other systems, `pnpm test:rust`)
  these tests return early. When a variable is set but its setup is broken,
  they fail instead, so a broken CI setup cannot pass as skipped tests.
- Hand-run tools (voice comparisons, fixture writers, the microphone levels,
  the pack download) are `#[ignore]` tests compiled only with the `dev-tools`
  feature, so test and coverage runs leave them out:
  `cargo test --manifest-path src-tauri/Cargo.toml --features dev-tools -- --ignored <name>`.

## Theoretical draws

Theoretical draws judges a defending move by Stockfish's evaluation at depth 16 (at most 1.5 pawns
for the side trying to win, and no forced mate, is still a draw). Its tests:

- **By the rules** (`lessons.test.ts`, no engine): every position legal, every move a lesson
  names legal, every quoted line playable, and what the rules decide by themselves (a dead
  position, stalemate, a mate in a line) as the lesson says.
- **With the real Stockfish** (`realEngineDraws.test.ts`, skipped when it is not downloaded; CI
  has it): every lesson judged exactly as the app judges (`LearnEngine.evaluate` at the same
  depth, a fresh start each time, one thread, so the result is the same on every run): positions
  shown as draws read as draws, each question's answer is Stockfish's, each hold step lists
  exactly the moves Stockfish judges to hold, and each quoted line ends as the text says.
- **The verdict, the wording and the practice rules** with made-up evaluations (`verdict.test.ts`,
  `explain.test.ts`, `practice.test.ts`, `drawsStore.test.ts`), and **the page** with the test
  engine (`DrawsSection.test.tsx`, `e2e/draws.spec.ts`): what is asked, shown and played.

## Update test

In-app updates are tested at every layer:

- **Rust** (`src-tauri/src/updates/tests.rs`): which install types update themselves, and
  where (a read-only disk, a folder that cannot be written, probed by writing in it); the
  pre-update backup (verified, named by versions, the last three kept); the order download →
  backup → install, and that nothing is installed after a failed download, signature check or
  backup, unless the person then chooses to install without a backup (the backup is still tried,
  the signature check never skipped, and a database that could not be opened counts as a failed
  backup); real checks and downloads through tauri-plugin-updater against a local server with
  keys made in the test (newer, same, older, offline, error pages, a broken file, no build for
  this computer, a changed file, another key, an older file announced as newer, a download that
  stops mid-file and is given up, then tried again; a server address that does not answer
  is left for the next); no engine starting while the new version is
  put in place; the commands through IPC; and the shipped configuration (the release key, HTTPS,
  passive per-user Windows setup, the window's permissions, the link scope checked as matched on
  Linux and macOS and as on Windows, no `update-test` feature in the release workflow, test tags
  always pre-releases).
- **Frontend** (`src/app/App.test.tsx`, `src/features/updates/updates.test.ts`,
  `src/lib/links.test.ts`) and **browser** (`e2e/updates.spec.ts`, Chromium and WebKit) with
  the updater mocked at its boundary: every state of Settings → Updates, the start-up check (once,
  only when on, nothing when offline, silent unless a newer version exists, the notice), the
  start-up dialog (what is new, Later remembered for that version, Update now running the usual
  install, a critical release at every start, waiting during a game against the computer and
  its review, not needed on Settings → Updates, a .deb install sent to the release page;
  `?update=critical` and `?updateCheck=held` in the browser build), a failed backup, and links
  that open only the allowed pages. Rust reads `critical` from `latest.json` (true only for
  `true`; a critical release is verified and backed up like any other).
- **The release's manifest** (`scripts/lib/updater-manifest.test.ts`): signature checks against
  a signature the Tauri CLI wrote, release file names to manifest entries, the notes, the
  `critical` flag from a `### Critical` heading in the version's own section (and the command
  that writes it).
- **The published release** (`scripts/lib/published-update.test.ts`): the check run after
  publishing, against a local server laid out like GitHub's release downloads (redirects
  included) with a key made in the test: a good release (served after a first 404), and each
  way installed copies could fail to update: no `latest.json` after the wait, another version,
  a file the app cannot read (a `critical` that is not true or false too), a `critical` flag
  that disagrees with the CHANGELOG, a missing platform, an entry pointing at another version's,
  repository's or platform's file, changed bytes, another key, a signature for another
  version; and the command's exit codes.
- **End to end** (`scripts/update-test.mjs`, in CI on all three systems): builds an "old" and a
  "new" app (the repository's version and the next patch version) with the test-only cargo
  feature `update-test` and a throwaway key pair, serves the new one and `latest.json` from
  `127.0.0.1`, installs the old one (Linux: the AppImage file; macOS: the `.app` copied to
  `/Applications` on CI, as a person would, and removed afterwards, or to the work folder
  elsewhere, so a Mac's own copy is never touched; Windows: the NSIS setup, silently, per user)
  and drives it through instructions in its test folder (fixed at build time, because the
  restarted app does not inherit the test's environment). Each run's events are JSON lines in
  `<work folder>/app/events.jsonl`, uploaded when the job fails.

  Each build makes every installer the release makes on that system from one build (Linux:
  AppImage, .deb and .rpm; Windows: setup.exe and .msi). The bundler writes the install type
  into each installer's copy of the program, and the app picks its update file by it, so the old
  app must say it was installed from the AppImage, the macOS app or the NSIS setup (not just that
  it can update). The served `latest.json` has every entry a release's has; the entries of the
  other installers, systems and processors (such as `windows-x86_64-msi`) name a file that is
  never served, and the test fails if one is asked for. Before installing, the old app starts
  the bundled Stockfish as a game does and leaves it running: on Windows the app must stop it
  before the installer replaces `stockfish.exe` (a locked file stops the passive installer at a
  question, and the new version never opens). The test checks that the engine was running when
  the install began, that it stopped, and that the new version's own Stockfish starts.

  The `update-test` feature is never on in a release: the release workflow builds without
  features, and a Rust test fails if it ever mentions one.

Real-app tests and the smoke test set `EIGHTH_RANK_NO_UPDATE_CHECK=1`: the app then never asks
GitHub, so tests stay off the network and screenshots never show an update notice.

## Engine and UCI test plan

The tests check behaviour, not which library does the parsing. They will keep
working if the UCI library is ever replaced.

1. **Whole protocol:** every `info` field, `cp` and `mate` scores with
   bounds, every option type (spin, check, combo, button, string), and
   `bestmove` with and without `ponder`.
2. **Recorded output from real engines:** each test replays a recording and
   checks the parsed result. Stockfish 19 is recorded in M1. Other engines
   (Lc0, Berserk and so on) are added when we support them.
3. **Every move must be legal:** run real Stockfish on 1,000+ positions and
   check that every move in every line is legal in chessops and converts to
   SAN. Added in M3.
4. **Random and broken input:** property tests (fast-check) send thousands of
   random or garbled lines, and nothing may crash.
5. **Second opinion:** feed the same recordings to a second parser
   (vampirc-uci) and compare the results. Added in M3.
6. **Named regression tests for known chess-app bugs:**
   - score perspective: UCI scores are from the side to move, so they must be
     flipped to White's view;
   - stale lines from a previous search arriving after a new position;
   - MultiPV lines arriving in mixed order or half-finished;
   - `\r\n` line endings and lines split across chunks;
   - promotions (`e7e8q`), Chess960 castling, and `bestmove (none)` when the
     game is over;
   - the engine crashing or hanging mid-search: the session reports it and can
     restart.
7. **Real engine on all 3 OSes in CI:** handshake, setting options,
   start/stop, quit.

## Database test plan

See [database.md](database.md#upgrade-tests-ci): fresh install, upgrade from
every frozen fixture, the pre-migration backup is created and verified,
newer-than-app databases are refused, frozen migrations are checksum-locked,
and every table is STRICT.
