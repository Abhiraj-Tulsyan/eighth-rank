# Testing

Every feature ships with tests. CI runs every layer below on every pull
request and every push to main (see [Running the tests](#running-the-tests)
for which system runs what).

## Layers

| Layer | Tool | What it covers | Command |
|---|---|---|---|
| Logic and components | Vitest + React Testing Library (jsdom) | Chess logic (legal moves, SAN, game end, 300 random games), stores, engine service, UI components, settings, sounds | `pnpm test` |
| App flows | Playwright in Chromium **and** WebKit, against the Vite build with Tauri calls mocked; the phone app in Chromium (see [The phone app in the browser tests](#the-phone-app-in-the-browser-tests)) | Real clicks and drags in a real browser. **Any page error or `console.error` fails the test.** The game review's engine there counts material two plies ahead (`src/test/e2e/materialEngine.ts`), so a piece left to be taken is seen the same way every time. | `pnpm e2e` |
| Rust backend | `cargo test` | Migrations, upgrade fixtures, backups, settings, engine registry, engine sessions (fake and real Stockfish), blindfold voice (with the models and virtual sound: see [Voice](#voice)) | `pnpm test:rust` |
| IPC commands | `cargo test` on Tauri's mock runtime | Each command called through real IPC: argument names, JSON shapes, error kinds | part of `pnpm test:rust` |
| Built app | `scripts/smoke-test.mjs` (Linux, Windows and macOS; on Linux it needs a display such as `xvfb-run`) | Starts the real binary: database created, engine handshake done in the UI, neither a crash nor a quit leaves an engine running (Stockfish is found by its path, and must be found while the app runs), a second start changes nothing, a second copy on the same data does not open. See [Smoke test](#smoke-test). | `pnpm smoke` |
| Real app | Vitest + WebdriverIO through `tauri-driver` (`e2e-app/`) | The built app in its real webview (WebKitGTK on Linux, WebView2 on Windows) with the real Stockfish and a real database in a temporary folder. On Linux, also the window opening wholly on small and scaled screens (`window.test.ts`: a virtual screen of its own per test, no window manager), and the engines' threads, memory and priority read from `/proc` (`engineSizes.test.ts`: see item 10 of [Engine and UCI test plan](#engine-and-uci-test-plan)). macOS has no WebDriver for its webview. See [Real app on Windows](#real-app-on-windows). | `pnpm e2e:app` |
| Real app on macOS | Vitest + WebdriverIO through Appium's Mac2 driver (`e2e-mac/`) | The bundled `.app` in WKWebView, driven with real macOS clicks and keys through Apple's XCTest: the main flows. See [Real app on macOS](#real-app-on-macos). | `pnpm e2e:mac` (macOS) |
| Updates, end to end | `scripts/update-test.mjs` (two release builds with the `update-test` cargo feature) | A real old build, installed from one of several installers made by one build, knows its install type and updates itself to a real new one from a local server while Stockfish runs, signed with a throwaway key: only its own installer's file is fetched, the new version starts, the data and a verified backup are there, and a changed file, another key's signature or a re-labelled older file are refused; a required update is confirmed (by its verified download, or for the .deb by its signed version and a HEAD request) before it would block, a forged one is not, and it installs from the verified download. See [Update test](#update-test). | `pnpm update-test` (Linux: `xvfb-run -a pnpm update-test`) |
| Online-play relay | Vitest on a Node model of the Workers runtime, and the same scenarios in workerd through Miniflare | Every room rule, signing, the budget, the health numbers, hibernation and restarts, property tests; no Room may touch storage or write to the console. See `workers/online-relay/README.md`. | `pnpm relay:test` (its Node tests also in `pnpm test`) |
| Static checks | `tsc`, Biome, `cargo clippy -D warnings`, `cargo fmt --check`, `scripts/credits-libraries.mjs --check` | Types, lint and formatting; the Credits page's list of libraries is up to date | `pnpm check` |
| Generated files | Tests | `src/lib/bindings.ts` matches the Rust commands; every `.wav` equals what `synth.ts` produces | `pnpm test:rust`, `pnpm test` |

## Running the tests

`pnpm verify` runs the static checks, unit tests with coverage, the online
relay's tests (also in workerd), Rust tests, Playwright and the real-app tests. There are two ways to run it:

- **On your machine:** install the system packages listed in
  [CONTRIBUTING.md](../CONTRIBUTING.md#running-the-tests), then `pnpm verify`.
- **In Docker:** `pnpm verify:docker` runs the same suite in an Ubuntu 24.04
  container that has everything installed (`docker/test.Dockerfile`). Only
  Docker is needed. `pnpm verify:docker pnpm test:rust` runs one command
  instead of the whole suite.

CI (`.github/workflows/ci.yml`) runs on every pull request (including from
forks; a release branch is tested through its pull request into main), on
every push to main, and by hand (Actions → CI → Run workflow, or
`gh workflow run ci.yml --ref <branch>`) for a branch with no pull request
yet. A newer push to a pull request stops the older run; runs on main are never stopped. Only runs on main save the
large caches (Rust builds, the voice pack); every other run restores main's.
The Linux app jobs use three independent machines. One runs the desktop,
single-game and version checks. Another runs Sessions and voice calls.
The third runs the multi-board scenarios. All three must pass the required
**Real app (ubuntu-24.04)** check. The Playwright tests likewise run in three
parts on three machines (`pnpm e2e --shard=<n>/3`, a third of the tests each),
and all three must pass the required **Browser (ubuntu-24.04)** check.
`scripts/ci-workflows.test.ts` fails if a required check's name disappears
from `ci.yml`, or if one of these two checks could pass with a part not green.

Run just the multi-board suite locally with
`E2E_ONLINE_SUITE=boards pnpm virtual-audio pnpm e2e:online`.
Without that variable the local command still runs all five test files.
To investigate [#59](https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/59),
the suite checks that the pointer reaches Create game and the form closes
before waiting for a code. A stuck form reports window focus and whether
a trusted click reached the button.

| | Linux | Windows | macOS |
|---|---|---|---|
| Migrations guard, `pnpm check`, `pnpm test:coverage` | yes | yes | yes |
| Online relay in workerd (`pnpm relay:test`) | yes | | |
| Rust tests | in the coverage run | yes | yes |
| Rust coverage (with the voice pack and a virtual microphone and speaker) | yes | | |
| App build (debug) | in the real-app job | yes | yes |
| Smoke test (`pnpm smoke`) | in the real-app job | yes | yes |
| Real-app tests (`pnpm e2e:app`) | WebKitGTK | WebView2, in its own workflow (`.github/workflows/real-app-windows.yml`: pushes to `release/**`, and by hand) | Appium Mac2 instead (next row) |
| Real-app tests on macOS (`.github/workflows/real-app-macos.yml`: pushes to `release/**`, and by hand) | | | WKWebView, `pnpm e2e:mac` |
| Playwright (Chromium and WebKit; the phone app in Chromium) | yes | | |
| Update test (`.github/workflows/update-test.yml`: pushes to `feat/updates`, and by hand) | AppImage (built with the .deb and .rpm) | NSIS setup, per user (built with the .msi) | `.app` in /Applications |

On Linux the work runs as three jobs at the same time (a run takes as long
as the longest, about 10 minutes instead of 20): **test** (checks, unit
tests, Rust coverage), **real-app** (the debug build, the real-app tests and
the smoke test) and **browser** (Playwright in three parts; no Rust). Stockfish (pinned
with its checksum) is cached; Playwright downloads its browsers each run
(about 11 seconds). The real-app tests
and the smoke test run in a private D-Bus session with no services
(`e2e-app/dbus-session.conf`): on a machine with no desktop, WebKitGTK's
question to the settings portal otherwise waits 25 s for a keyring at every
app start. With `E2E_APP_TIMINGS=1` (set in CI) the real-app driver prints
how long each part of starting and stopping the app took.

One failure does not hide the next: once a job's setup (checkout, tools,
`pnpm install`, Stockfish) has succeeded, each check in it runs even if an
earlier one failed (`if: ${{ !cancelled() }}` with the steps it really needs,
such as the smoke test needing the build), and the Rust tests run with
`--no-fail-fast`, so every test target reports. The job still ends red.

When a test fails, CI keeps the Playwright report and traces, and the
real-app tests' data folders (app database and logs, and the app as the failed test
left it: a screenshot, `failed-<test name>.png`, and beside it as `.txt` the element the
test looked for last, what covers it, the page's console, errors and last presses, and
its HTML), as artefacts of the run. A case that hangs on the Android emulators is stopped
by `scripts/android-emulators.sh`, which then prints what the phone did.

### Smoke test

`pnpm smoke <app>` starts the built app on a new folder, kills it, starts it
again, starts a second copy beside it (which must not open), and closes and
opens it at once. Then it removes the folder; when a step failed, it first stops the
copies that are still open, and their Stockfish ends with them. Linux keeps the data under
`XDG_DATA_HOME`, so the app's normal way of finding its folder is tested too; Windows and macOS use the app's own switch
`EIGHTH_RANK_DATA_DIR` (Windows finds its folder through a system call that
ignores `APPDATA`), and on Windows `WEBVIEW2_USER_DATA_FOLDER` moves WebView2's
own files into the test folder too (WebView2 ignores it when the app runs as
administrator, as on CI). A crash is a kill; a quit is SIGTERM on Linux and
macOS, and on Windows `taskkill` without `/F`, which closes the window as its
close button does. Stockfish left running is looked for by its path: `ps` on
Linux and macOS, `Get-CimInstance Win32_Process` on Windows. Run it with no
other copy of the same build open. The per-system parts are in
`scripts/lib/smoke.mjs`, with their tests next to it.

### Real app on Windows

The real-app tests run on Windows in `.github/workflows/real-app-windows.yml`,
not on every push: a debug build from scratch and one app per test take long,
and releases are rare. It runs on pushes to `release/**` branches and by hand
(Actions → Real app (Windows) → Run workflow). Tests that cannot apply on
Windows skip themselves and say why (`appimage.test.ts`: the Linux AppImage;
`sound.test.ts`: records through PipeWire).

The tests must run **without administrator rights**. msedgedriver starts the
app with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, which carries its debugging
port, and since WebView2 Runtime 150 an app running elevated ignores every
`WEBVIEW2_*` variable (Microsoft's
[WebView2 security guidance](https://learn.microsoft.com/microsoft-edge/webview2/concepts/security)):
the debugging port never opens and the session times out
([tauri-apps/wry#1782](https://github.com/tauri-apps/wry/issues/1782)). GitHub's Windows
runners run as administrator, so the workflow runs the tests through
`gsudo --integrity Medium` (as WebdriverIO's own CI does) and the app itself is
unchanged. On your own Windows machine, run `pnpm e2e:app` from a terminal that
is not elevated; if a session fails in an elevated one, the driver says so.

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
  legal with chessops); the same against Maia; a bundled lichess puzzle solved with its first move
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
  screen. The "opens" test checks that the window opens wholly on it (a click
  off the screen reaches nothing, and the 1280-wide window used to open
  there 128 points off the left edge).
- **In CI:** `.github/workflows/real-app-macos.yml` on `macos-latest`, on
  pushes to release branches and by hand. It builds Mac2's XCTest runner
  first. The tests need no Accessibility permission (they never look elements
  up by DOM id or move windows). When a test fails, the run keeps the Appium
  log, a screenshot and the accessibility tree of the failed test, the whole
  screen, and the tests' data folders (database and app logs).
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
  caches), clears visible and queued notifications, Tauri IPC mocks,
  `localStorage`, `sessionStorage` and fake timers.
  - Stores are covered automatically: `__mocks__/zustand.ts` (zustand's
    documented testing setup) remembers every store as it is created.
  - Other module-level state registers its own reset with
    `onTestReset(() => …)` from `src/lib/resettable.ts`. **New module state
    (a `let` at the top of a module) must register a reset.**
  - `src/test/setup.ts` imports no app modules, so a test file can still
    replace a module's dependencies with `vi.mock`.
  - A real Stockfish (`NodeTransport` in `src/test/nodeStockfish.ts`) is
    closed by the test that starts it (`connection.close()` in a `finally` or
    in `onTestFinished`), and one a file starts in `beforeAll` by that file's
    `afterAll`. `src/test/setup.ts` checks after every test and every file: an
    engine still running is stopped, and the test or the file fails, naming
    its process. Its hooks are registered before a file's own, so they run
    after the file's `onTestFinished` and `afterAll` hooks. An engine left
    running would take processors from the tests after it. The list of
    running engines is kept on `globalThis`, so a copy of the module loaded
    again after `vi.resetModules()` adds to the same list.
    `src/test/nodeStockfish.test.ts` checks the guard: both copies see one
    list, and a test that leaves an engine running on purpose (`it.fails`)
    must fail with setup.ts's message naming it, and that engine is killed,
    so the guard's own test fails if the check after every test is taken out.
  - Each case in `src/test/isolation.test.tsx` creates its own state, runs
    `isolate()` and asserts that the state was cleared.
  - CI's Linux test job runs all of these tests a second time in a new random
    order (`vitest run --sequence.shuffle`), so a test that passes only after
    another one fails there. The log names the seed; `pnpm exec vitest run
    --sequence.shuffle --sequence.seed=<seed>` repeats that order. This is how
    a mock's late events reaching the next test's store were found
    (`src/test/e2e/onlineMock.ts`: a mock stops delivering once its test is
    over).
  - A test that starts the whole app mocks the backend with
    `mockAppCommands` (`src/test/appCommands.ts`): the commands the app sends
    by itself at start (`online_games`, `error_reports_pending`,
    `update_check`) are answered as a fresh real app answers them, under the
    test's own handlers, so the output has no "No mock handler registered"
    lines from them.
- **Browser tests (Playwright):** each test gets a new browser context (fresh
  page, storage and mocked backend). There is no `beforeAll`, no
  `describe.serial` and no shared page. The test server is never reused
  (`reuseExistingServer: false`), so a run cannot test another worktree's build.
- **Real-app tests (`e2e-app/`):** each test launches its own app on a new,
  empty data folder and closes it afterwards (`launchApp()`, `closeApp()`). A
  test that needs a game plays one itself; `restartApp()` restarts on the same
  folder within one test. A screenshot, the failure's notes and a session shutdown each
  have a ten-second limit. Delayed cleanup may stop only its own driver. Before the
  next test, cleanup waits for the driver to exit and checks that both local
  ports can be bound again. A closing socket can already refuse connections
  while still preventing a new driver from taking its port. Online tests
  wait for every seat to finish starting before cleanup, including when a
  different seat failed. A test-finished hook waits for cleanup even if the
  test timed out. The virtual audio tests watch their players and recorders
  from launch and stop any that remain before the next test. A run stopped
  part-way (Ctrl-C, a closed terminal) never reaches that cleanup, so every
  process group a test starts is also noted in a file of the run's
  (`startGroup`, `E2E_GROUPS_FILE`), and `scripts/e2e-app.mjs` stops any still
  running when the run ends, however it ends: the next run finds its ports free.
- **Real-app tests on macOS (`e2e-mac/`):** likewise, a new app on a new data
  folder per test (`launchApp()`, `closeApp()`), and the test fails if the app
  or its Stockfish is still running after it is closed.
- **Rust tests:** each uses its own temporary folder or in-memory database and
  never changes process-wide state (no `std::env::set_var`). The voice tests
  that play or record share the private sound server, so they take turns:
  each waits until the last one's sound streams have closed. A test that
  writes a script and runs it waits until it can run
  (`test_scripts::wait_until_runnable`): another thread starting a process can
  hold the new file open for a moment ("Text file busy"). A test that needs a
  connection refused uses port 1, where nothing listens, never a port it has
  just freed, which another test's server could be handed.

A test that only passes after another one, or fails after another one, is a
bug in the test setup: fix the isolation, never the order.

## Animations in the browser tests

A test clicks the moment a dialog appears. A Mantine dialog fades in and slides
for 200 ms, and on a busy machine WebKit can report its button as still while
the slide is frozen: the click lands on nothing and the test fails now and then
(#65, #72; about 115 such clicks were found in e2e/). So the browser test build
(`--mode e2e`, `VITE_E2E`) has no motion that no test checks, and the app
people use keeps all of it:

- `src/app/theme.ts` (`noMotion`): Modal, ModalRoot, Drawer, Popover (every
  Menu), Tooltip, Collapse, Accordion, SegmentedControl and Notifications open
  and close at once. A component given its own `transitionProps` is not reached
  by the theme: give it a value from `theme.ts` (as `waitingListTransition`).
- `src/test/e2e/noMotion.css`, loaded only inside `main.tsx`'s `VITE_E2E`
  block and by the phone app's test entry (`e2e/android/main.ts`): no CSS
  transitions, and no game-over card pop-in or busy loader animation. Its
  first line carries the marker `8th-rank-e2e-only`; a build
  that is not `--mode e2e` fails if its output carries it
  (`scripts/no-test-only-code.ts`).

What stays on, because tests check it: the your-move glow and the calling
phone (`Online.module.css`), the Board vision side flash
(`BoardVision.module.css`), and chessground's piece animation (a move is drawn
at once only on its animated path). So: never `animation: none` on everything,
never Playwright's `reducedMotion` for the whole run, and never Mantine's
`env="test"` (it also turns off portals).

The waits a test already has (`toHaveCSS("opacity", "1")` and others) still
pass, at once. This reaches only the browser tests. The real-app tests
(`e2e:app`, `e2e:online`, `e2e:mac`, Android) build the frontend people use,
with its motion, and keep their own waits (`e2e-app/online.ts`
`waitForOpened`).

When adding motion: a new Collapse, Accordion or a component with its own
transition goes to 0 under `noMotion`; an animation a test checks is never
named in `noMotion.css`.

## The phone app in the browser tests

Playwright's third project, `android`, runs the phone app (`src/android`) in
Chromium, which Android's WebView is built on, at a phone's size (360 × 712
CSS pixels at 2x, with touch, unless a test picks another size). The web
server builds it after the desktop test build with `e2e/android/vite.config.ts`:
the app's own Vite config with `VITE_ANDROID`, its entry swapped (as the
Android build swaps it) for `e2e/android/main.ts`, which installs the same
mocked backend first (reporting a phone with 8 threads and 4 GB) and then
starts `src/android/main.tsx`. The same preview server (port 1430, or
`E2E_PORT`) serves it under `/android/`. Only this project runs
`e2e/android/`; the desktop projects skip it. It catches what jsdom cannot
see, such as CSS-module rules and container queries: `timeUp.spec.ts` checks
the time limit's short mark on Analysis and Play, and `back.spec.ts` presses
Android's Back on every window and page, and `play.spec.ts` checks that Play is
as you left it when you come back. With `?online=…` in the address the
test plays the online friend, as in the desktop tests.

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
  chessground reports moves about 1 ms after the mouse is released. In the
  real app, a dialog slides in and fades out (200 ms), and WebView2's driver is
  fast enough to click meanwhile: use a dialog only once it is still
  (`waitUntilStill`), and the real-app `playMove` first waits until a click on
  its squares reaches the board, not a closing dialog's overlay.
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
  - the puzzles you make (`src/features/customPuzzles/*.ts`: the position editor's rules, the
    solution, the stored and portable format that lessons will load, the store) stay at 95% of
    lines, functions and statements, and 90% of branches. Their expected values come from the
    FIDE Laws (each case names its article) and the PGN standard; the same format is checked in
    Rust (`db/custom_puzzles.rs`) against the same laws, and the browser tests drag pieces from
    the palettes onto the board, off it, and around it (`e2e/customPuzzles.spec.ts`);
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
  `pipewire-bin`, `pipewire-alsa` and `wireplumber`; with `pipewire-pulse`
  installed it also starts a private PulseAudio server there, as desktops
  have, which the app's own sounds use (see below).
- **What is checked**, with expected values from what was said or played:
  the committed recording of "knight f three" played into the microphone is
  recorded from just before the speech to the quiet that ends it and heard as
  "knight f3"; a tone of known level measures that level in the room check;
  a two-tone phrase comes out of the speaker whole, in order, at its pitch
  and level, and stopping or a new phrase cuts it off; Kokoro speaks moves at
  24 kHz for as long as the words take, at a woman's pitch, with the accent
  its language setting asks for, and Cohere hears what it says; the voice
  commands do the same through IPC.
- **Timed from the sound, never from the request.** A test that stops or
  cuts off a sound, or times how long it lasts, first waits until the
  recording of the speaker holds some of it (`Recording::wait_until_heard`).
  The speaker opens a moment after it is asked to play, later on a busy
  computer, and the app's voice starts with a third of a second of silence:
  stopping the voice half a second after asking once left only 0.09 s of it
  heard (CI's coverage run).
- **The app's own sounds** (move, game over) are recorded from the real app
  by `e2e-app/sound.test.ts`, which checks that no sound loses its start. It
  too runs only inside the private PipeWire (`pnpm virtual-audio pnpm
  e2e:app`), never against the computer's own sound server: adding a speaker
  there made the real speakers thump while the tests ran. The app plays to
  the default output (the virtual speaker) through the private PulseAudio
  server, as WebKitGTK does on a desktop, and the test records that speaker;
  it fails when `pipewire-pulse` is missing. (Without a PulseAudio server
  GStreamer plays through ALSA, where the first sound after start was lost.)
  CI's real-app job does not run it yet: it runs `pnpm e2e:app` without the
  virtual audio.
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
  depth, a fresh start each time, Learn's one thread and 64 MB, so the result is the same on every
  run and every device; five positions are each judged 4 times on each of two engines, and all
  8 answers must be identical): positions shown as draws read as draws, each question's answer
  is Stockfish's, each hold step lists exactly the moves Stockfish judges to hold, and each
  quoted line ends as the text says. Moves tried on a question get the marks the theory calls
  for: 1.Kd5 Kd7 keeps the opposition and loses nothing, 1…Kf6 lets White's king reach a key
  square (a blunder), 1.Qe1+ gives the queen to the pawn (a blunder).
- **One evaluation at a time** (`learnEngine.test.ts`, fake engine): two evaluations asked for
  together send `ucinewgame`, `position`, `go` for the first and only then the same for the
  second; evaluations waiting while the phone app is hidden run in the order asked, each whole,
  when it is shown again; one that fails (the engine crashed) does not hold up the next; and a
  stop ends the search running while those waiting answer nothing and send no `go`.
- **The verdict, the wording, the practice rules and the marks of moves tried** with made-up
  evaluations (`verdict.test.ts`, `explain.test.ts`, `practice.test.ts`, `tryMoves.test.ts`,
  `drawsStore.test.ts`; each mark from the move-feedback thresholds), and **the page** with the
  test engine (`DrawsSection.test.tsx`, `e2e/draws.spec.ts`): what is asked, shown and played,
  and that no score is ever shown on a question. The real app marks moves tried with the real
  Stockfish (`e2e-app/app.test.ts`).

## Online play

Online play (`src/features/online/`, Beta) is tested in the window as follows; the Rust
side, the relay and the two-app real tests are described in
[online-testing.md](online-testing.md).

- **The game from its log** (`log.test.ts`, `onlineClock.test.ts`, `code.test.ts`): table tests
  from the FIDE Laws (6.9 at a flag, 9.1.2 offers) and from the clock formula worked out by
  hand; the flaky-connection cases (a move resent without its receipt and stamped after the
  friend's reply, a flag waiting for confirmation then cancelled or final, a stamp corrected by
  the friend's sync, equal stamps from the two senders, a negative elapsed time); every single
  typing mistake in a code, and the Rust side's fixture codes.
- **Properties** (`log.property.test.ts`, fast-check): any order of arrival, repeats and second
  stamps give the same game, clocks and result; two apps holding their own copies converge; no
  legal game is ever called illegal at any moment; an honest player is charged exactly their
  think time; a modified app gains at most 0.5 s a move and never changes the other clock.
- **Store, service and screens** (`onlineStore.test.ts`, `onlineService.test.ts`,
  `OnlineScreens.test.tsx`) drive the code through the browser build's stand-in for Rust
  (`src/test/e2e/onlineMock.ts`), which follows docs/online-bindings.md: the commands, the
  whole-log events, `settled` and `horizon`. Fake time for the flag claims.
- **Browser** (`e2e/online.spec.ts`, Chromium and WebKit): every screen and every message of
  online-play.md §10, the friend and the network played by the test through
  `window.__eighthRankE2e.online` (join, move, offer, resign, go away or quiet, drop and
  reconnect, slow receipts, a held horizon, a resent move with its first stamp, the relay not
  reached and Retry, the window closed mid-game), the clocks with `page.clock`, Games, updates
  waiting, the error-report window over the dialog, and the layout
  at 900×600 and with text ×1.3. `?onlineGate=update|manual|unreachable|failed` sets the version
  gate; `?online=saved` starts with a game to return to, `?online=running` and `?online=black` with
  one that goes on already. Stable `data-testid`s (`online-…`) are kept for the two-app real tests.
- **Notices** (`src/features/online/news.ts`): what a friend does on a board that is not on the
  screen (joins, moves, offers a draw, ends the game, asks for a rematch, calls) is told once,
  with the chime, and a press opens the board. `news.test.ts` has the rules, `onlineNews.spec.ts`
  the computer's notice, `android/onlineAlerts.spec.ts` the phone's and the mark on its Play tab.
- Coverage: `src/features/online/**` stays at 95% of lines, functions and statements, and 90% of
  branches (`pnpm test:coverage`).

The Rust side (`src-tauri/src/online/`, in `pnpm test:rust`):

- **Published vectors:** HKDF-SHA256 (RFC 5869 A.1–A.3), HMAC-SHA256 (RFC 4231 case 2),
  XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha-03 A.3.1), Luhn (the published mod-10 example);
  hand-written golden bytes for every message (`message.rs`); SPAKE2 round trips, a wrong code,
  a man in the middle with one guess.
- **Properties** (proptest): any bytes read as a frame, a body or a code never panic; seal and
  open round-trip; any bit flipped is refused; every code reads back; all 12 × 31 single typos
  are caught.
- **The simulated network** (`sim.rs`): a model of the relay as its contract says (seats, join
  attempts, stamps and floors, signed receipts and tickets, the rate bucket, its close codes) and
  seeded faults: cut and half-open lines, relay restarts with the clock set back, apps that crash
  mid-way (between sealing and saving too), sleep, duplicates and late frames. After every room
  both logs are equal, nothing is lost or doubled, stamps keep each sender's order, moves
  alternate, nothing was sent before it was saved, no honest app was rate-dropped or closed 4400,
  no error report was filed, and the diary holds no move, code, key or ticket.
  `simulated_rooms_*` plays 10,020 games (3,340 rooms of three games) on fixed seeds in ten
  tests side by side: about 23 s on 24 threads, 40 s on 4, 140 s on one. Windows and macOS
  run the first of the ten only (1,002 games; each block took about 90 s on CI's Windows):
  the simulation is the same logic on every system, and Linux runs all ten. The players chat in
  them too, and chat asks first: they invite, accept, decline, take back and end chat at any
  time (both at once too, so invitations cross), and try lines in every state (refused unless
  open; about 3 lines and 3 refusals a game: ASCII, Hindi, emoji, markup, the longest allowed).
  One chatting room in ten has an older app on the joiner's side (no marks in its hello): chat
  is open there without asking, and no invitation may ever be in either log. Each app's window
  records the friend's chat as shown: each line once with its words, in order, sent while the
  friend's chat was open, and shown while this window had been told chat is open. After the
  room the two apps agree on chat (open in the same chat, or closed on both); every line sent
  in the chat the friend is still in was shown to the friend; and no diary or session file
  holds any words. The run must have opened chats, shown and dropped lines, refused lines and
  crossed invitations. Scripted flows (`session_tests.rs`, "Chat asks first") and 150 rough
  seeds of random presses (`random_chat_on_a_rough_network…`) cover the rest. Every seed that ever failed is replayed from `sim_regressions.txt` (without
  chat, so it keeps its story); a seed replays exactly
  (`SIM_SEED=<n> [SIM_CHAT=1] cargo test --lib online::session::tests::replay_one_seed -- --ignored --nocapture`).
  A soak on fresh seeds runs by hand, e.g. 102,000 games in about 3 minutes:
  `SIM_FROM=100000 SIM_COUNT=34000 cargo test --release --lib online::session::tests::soak -- --ignored --nocapture`;
  add each failing seed to `sim_regressions.txt`.
- **Scenarios** from the reliability research, one test each: a lost sync, a flag after a sleep,
  a resend storm, two copies on one seat, a crash between sealing and saving, a half-open line,
  a late handshake frame of an ended join, equal stamps from both sides.
- **The clocks both windows draw** (docs/online-play.md §6): the relay-time estimate
  (`relay_clock.rs`: symmetric and lopsided links, a link turning slow or fast, a stall, the
  drift, a relay restarted behind, a sleep) and two simulated games where A's link changes
  speed mid-game (5 ms, 800 ms and 3 s each way, with resends and overlapping syncs) or is
  lopsided (1.5 s up, 0.1 s back). A model of the window (`Net::shown_clock`) draws both
  running clocks every 50 ms: your friend's clock agrees within 50 ms (half the asymmetry on
  a lopsided link), your own is what the relay will charge.
- **Transport** against a local WebSocket server (frames, close codes, unanswered pings, 1000 vs
  4000, an address that does not answer), **runner** with two runners through the relay model
  (a game, a restart and resume, the lock), the session file (atomic, 0600, a crash before the
  rename), and the version gate against a local `latest.json`.
- **Several games at once** (0.8.0, docs/online-testing.md §9): `manager_tests.rs` runs real
  runners and the manager through the relay model (`testkit.rs`), with faults that can be put
  on one game only (a cut, a half-open or slow line, refusals 4429 and 4500, a room's object
  restarting, frames doubled, a slow, failing or panicking disk, a full queue, a panic), mostly
  in Tokio's paused time. The isolation tests run four games and a waiting code twice, without
  and with a fault in one game: every other game must end byte for byte as without it. Also the
  limit of 10, codes, names, the files and the move from 0.7.0, the supervisor, the spacer's
  order and bounds, races and deadlocks (every async test runs under a hard time limit), and chat
  kept to its own game with the same friend. `sim_rooms.rs` runs the simulator with N rooms
  (each its own relay object and dice) through a shared door (the spacer, the relay's 30 a
  minute per address), with faults for all (a redeploy, a network change, a sleep, a crash).

### Two real apps on one computer

The pieces in `scripts/online/` put the whole of online play on this computer: the real relay,
two real apps of the `online-test` build, and a chaos proxy between each app and the relay.
Nothing reaches Cloudflare, and nothing touches the owner's data or Cloudflare login.

| Piece | What it is | Command |
|---|---|---|
| **The online-test app** | A debug build with the test-only feature `online-test` (docs/online-bindings.md, "Test builds"), in a target folder of its own (`src-tauri/target/online-test`), so the normal debug build never has it | `pnpm online:build` |
| **The relay** | `workers/online-relay` in `wrangler dev --local` (wrangler 4.172.1, a pinned devDependency: the Miniflare and workerd the relay tests use). Each relay gets random secrets in a `.dev.vars` (mode 600) next to a copy of `wrangler.toml` whose only change is an absolute `main`, in a folder of its own; wrangler runs with its own `HOME` and `XDG_CONFIG_HOME` and no `CLOUDFLARE_*` variables, so it never sees a `wrangler login` (`scripts/online/relay.mjs`) | started by the commands below |
| **The chaos proxy** | A Node TCP proxy, no dependencies (`scripts/online/chaos-proxy.mjs`): delay and jitter, bandwidth, loss (as TCP's late retransmissions), slices, drop (reset or close), a one-way blackhole, half-open, stall, random drops, offline for N seconds (reset, or silent), and a cut just after or just before the app's next sealed frame (it follows the WebSocket frames, never their contents). A connection that lost bytes stays broken, as a real one does. Control API on 127.0.0.1 | `pnpm online:chaos` |
| **A fake app** | Speaks the relay contract with filler frames (`scripts/online/fake-app.mjs`), to test the relay and the proxies without the apps | `pnpm online:integration` |

**Tests:**

- `pnpm test` runs the proxy's unit tests, one per fault (`chaos-proxy.test.ts`, real sockets on
  127.0.0.1, times checked from below), and the harness's pure parts (`harness.test.ts`: the
  codes, the chaos command line, the launcher's settings and window placement, and that wrangler
  never gets the owner's Cloudflare settings).
- `pnpm online:integration`: the real relay, two proxies and two fake apps (a game through both
  proxies with receipts and stamps, a receipt lost with its connection, offline and back with
  the original stamp, half-open, a relay restart, codes not found and busy; ports taken by another
  program). Each test starts its own relay on a free port, picked between 20000 and 32000: below
  the system's automatic ports, which wrangler's own servers and every outgoing connection draw
  from, so none of them takes it before wrangler opens it. A start that still finds a port taken
  tries again with others, and only the relay's own answer (its 404 for `/`) counts as started.
- `pnpm e2e:online` builds the online-test app and runs `e2e-app/online.test.ts` headless (Xvfb in
  the private D-Bus session, through `scripts/e2e-app.mjs`): two apps, each driven by its own
  `tauri-driver` on ports **4460/4461 (A) and 4462/4463 (B)**, never the main tests' 4444/4445
  (`e2e-app/online.ts`; `AppDriver` in `driver.ts`). Each test gets a new relay, proxies, apps and
  data folders. The flows: create, join and play ten moves; A cut just after and just before the
  relay has its move; A offline for 30 s on B's move; B closed and opened again ("Return to your
  online game"); B's window closed with its close button mid-game (Linux: the X11 message the
  button sends, `scripts/online/x11.mjs`), which asks first, Stay, then Leave and reopen; a draw offered and accepted, a rematch with the colours swapped, a resignation;
  a flag on a slow link; A's link slowed to 800 ms and then 3 s each way and back to normal
  in a 10+5 game, where both pages record when they draw each second of the clocks (to the
  millisecond) and the two apps must draw your friend's clock within 0.5 s of each other,
  your own clock as the relay will charge it (H16), and the connection line must follow
  the link (`ONLINE_CLOCK_REPORT=<file>` keeps everything drawn and measured as JSON); chat
  asking first (an invitation declined, one accepted, chat ended by either side and opened
  again); A and B chatting during the game through a cut line, then B ending it (each message
  once, in order, plain text, the game untouched; WebKitGTK's WebDriver drops emoji and other
  characters outside the Basic Multilingual Plane from what it types, so `typeInto` puts
  those in through the page's own text insertion, as an emoji picker does); a wrong code and
  a code nobody uses. After every flow both apps must
  show the same moves and the same `online_test_log` (entries and hash, settled, everything
  acknowledged), and no app or Stockfish of the build may be left running (checked by program
  path in `/proc`). `pnpm e2e:app` skips this file (it needs `E2E_APP_ONLINE=1`).
  It also runs `e2e-app/onlineBoards.test.ts`, several boards at once (docs/online-testing.md
  §6.5, flows E1 to E11, E14 and E15): three boards between A and B, two
  apps and a third (C, on **4464/4465**), one room cut by its proxy while the others play, every
  room cut at once (a network change) with a move made on each side meanwhile, chat on two
  boards at the same moment, a resignation, a draw and a rematch on three boards within
  seconds, a flag falling on a board not shown, A restarted with three boards, A's window
  closed and reopened with three boards, the board check failing on one board only, the relay
  restarted with three boards, ten boards with Add board greyed out, a code waiting through a
  restart, and a soak of three apps and ten boards with random moves and rooms cut at random
  (`E2E_SOAK_SEED`, `E2E_SOAK_STEPS`); each pair of apps' logs is compared per game. Calls
  across boards (E12, E13, and the relay restarting during a call) are in
  `e2e-app/onlineVoice.test.ts`.
- `pnpm online:soak [--minutes 10] [--seed N] [--app-a <binary> --app-b <binary>]`: two apps play
  random legal games for the given time while the proxies break their connections at random
  (seeded); after each game and at the end both apps must agree. A and B can be two different
  builds (an older and a newer protocol). Not in CI.

Only one of `pnpm e2e:online` and `pnpm online:soak` may run at a time (they share 4460–4463;
both refuse to start when a port is taken). `pnpm online:local` uses 8799 (relay), 8801 and 8802
(proxies) and 8810 (its control API), so it can run beside them.

### Try online play on this computer

For trying it by hand (the owner's morning test):

```sh
pnpm online:local            # builds the online-test app (once), starts the relay, two proxies and two windows
```

It prints a short guide. Create a game in window A (Play → Play a friend online → Create), copy
the code, then in window B: Join → paste → Join (each new window first offers the voice
download: Not now). On X11, A takes the left half of the main screen and B the right half
(`--screen 1920x1080+1920+0` picks another monitor, as `xrandr` names it); elsewhere, drag B
aside if they open on top of each other. Each
window has its own data folder in `.online-local/` (ignored by git), so your own games are never
touched.

While you play, break a connection from another terminal in the same folder:

```sh
pnpm online:chaos A drop          # cut A's connection now; it reconnects
pnpm online:chaos A offline 20    # A has no network for 20 s
pnpm online:chaos A slow 800      # A's messages take 800 ms longer each way
pnpm online:chaos A halfopen      # A's connection goes silent without closing
pnpm online:chaos A cut-after-send   # A's next move reaches the relay, its receipt is lost
pnpm online:chaos B kill          # B crashes; then: pnpm online:chaos B reopen
pnpm online:chaos both clear      # back to normal
pnpm online:chaos help            # every command
```

Ctrl-C in the first terminal stops everything it started (by process id) and removes its folder
(`--keep` keeps the logs and data). `--no-build` reuses the last build; `--app <binary>` and
`--app-b <binary>` open other builds, for example an older version as B. The relay keeps its
real limit of 30 new connections a minute per address; after many `drop`s in a row it answers
"Too many attempts"; `--connections-per-minute 300` raises it for a session.

## Voice calls

Voice calls in online games ([voice-channel-plan.md](voice-channel-plan.md)) are tested at every
layer. No test plays through the computer's speakers or listens to its microphone: Rust and the
real-app tests use test audio (a tone in, a recording out) or the private PipeWire of
`pnpm virtual-audio`; none needs Cloudflare except `pnpm voice:live`, which is opt-in.

- **The call's consent machine** (`src-tauri/src/online/call_tests.rs`): every press in every
  state, the friend's messages, the relay's answers, the voice channel's events and time (the
  30 s ring, the 25 s wait for the voice connection); stale, replayed and foreign messages; both
  pressing Talk at once; reconnecting (the schedule 2, 4, 8, 16, 16 s and the give-up at 60 s,
  back by itself, attempts that wait for the relay link, a call that never connected is never
  reconnected); the friend's voice not arriving (said after 10 s, the friend asked at most three
  times); a relay link that drops (the call goes on, `voice-*` messages wait); a friend away for a
  minute; and a property test (proptest, any sequence of inputs) that nothing joins a call without
  the person's own Talk or Accept and that the channel is open exactly while the call is.
- **Codecs** (`message.rs`, `relay.rs`, `keys.rs`, `events.rs`): golden bytes for every call
  and chat-invitation message, the `calls` and `chat` marks in `hello`, the relay's `voice-*` JSON both ways, the voice keys and
  the call tag (HKDF and SHA-256 worked out with the crates' own primitives).
- **Two runners through the relay model** (`runner_tests.rs`, fake voice channels): a whole call
  (ring, accept, keys that match on both sides, Voice off, hang up), refusals that never ring, an old
  relay or an old friend's app (no Talk, nothing voice sent), no microphone, leaving, a lost
  relay connection while ringing and during a call (both go on), lost voice replaced through the
  relay (`voice-replace`), the chosen devices reaching the channel (at the start and during a
  call), closing the window (it hangs up first), and a call that goes on through the end of a game
  and a rematch.
- **Two simulated apps through a rough network** (`src-tauri/src/online/call_sim_tests.rs`, on
  `sim.rs`): random presses by both people on a seeded network that delays, cuts, duplicates and
  reorders frames, restarts the relay and crashes the apps, and blocks either app's voice network
  for a while; afterwards the two sides are never in different calls and calls never broke the
  game. 120 seeds in every run; more with `SIM_CALL_SEEDS=20000 pnpm test:rust -- call_sim` (the
  failing seed is printed with the trace). The stand-in voice channel behaves as `talk` does: up
  once the server answered its offer, lost after 4 s of a blocked network, back only with a new
  offer. Named scenarios: lost voice coming back by itself, both sides losing it at once, voice
  that never comes back ("Voice was lost." on both sides), a network that blocks voice from the
  start (each side's notice, never reconnected, the game untouched), the relay link dropping or
  the relay restarting during a call (the call goes on; the room finds it in the ledger), a drop
  while ringing, hang up, leaving and the game ending while reconnecting, and a friend whose voice
  does not arrive being asked to connect again.
- **The relay** (`workers/online-relay`, `pnpm relay:test`): the `voice-*` signalling, consent at
  the relay, the monthly ledger (made-up limits: under, at, over, missing, invalid), leases and
  the alarm, month rollover, Cloudflare's errors and timeouts with no retries, tracks closed on
  every way a call ends, sizes and rates, `voice-replace` (old tracks and the friend's
  subscription closed, a new session, both subscribed again, no second lease), both seats
  replacing at once (one renegotiation at a time per session, as Cloudflare requires: the fake
  answers 406 otherwise), a lost connection keeping the call and the seat's part rebuilt from the
  Budget's ledger on its resume, the away seat's tracks closed by the Budget when the call ends,
  and a scan that no secret or address leaks anywhere, on the Node model and in workerd, with a
  fake Cloudflare API.
- **The `talk` crate** (`cargo test -p talk`; under `pnpm virtual-audio` its device tests run
  too): SFrame (RFC 9605 vectors, wrong keys and tampering never played), Opus, the jitter
  buffer, levels, resampling, the str0m SDP fix, and whole calls between two channels through a
  stand-in SFU on localhost (`talk::testing`) and through a seeded lossy network. Reconnecting: a
  path blocked for a few seconds mid-call is `Reconnecting`, replaced on new sessions and heard
  again both ways with no frame failing to open (threads, sockets) and the same in the seeded
  simulation; a network that blocks UDP from the start says `CannotConnect` within the connect
  timeout and never `Reconnecting`. Devices (with `TestAudio`'s plugged-in list): chosen by id,
  switched during a call (the friend hears the new microphone), a missing or unplugged one
  replaced by the default and said once, no default at all an error; under `pnpm virtual-audio`
  the real microphone and speaker, switching to the second virtual microphone (named through the
  private PulseAudio server).
- **The window** (`OnlineScreens.test.tsx`, `callStore.test.ts`, `callDevicesStore.test.ts`,
  `e2e/onlineCall.spec.ts` in Chromium and WebKit): Talk, "Your friend wants to talk." with
  Accept and Decline (also with the keyboard), who is speaking, Voice off and Voice on (the row
  never moves; "You paused this call", "On hold: your friend paused this call"), Hang up,
  "Reconnecting voice…" and "Voice was lost.", "Your friend's voice is not arriving.", both network
  notices, the microphone and speaker in Settings, Voice (the default first, a choice saved and
  passed on, a saved device not connected, a device notice during a call), "You" and "Friend" in
  full at 1440 and 1100 px, the ring (once, as the sounds are set), and every message. Several
  boards (`OnlineScreens.test.tsx`, `e2e/onlineBoards.spec.ts`): one call at a time (Talk and
  Accept greyed out elsewhere, saying which board; Voice off frees them; a paused mark on the
  small board). Rust: the call machine (sound only while both sides are on; what a call holds of
  the voice), the manager (the rule; two Accepts at the same moment; a crashed game gives the
  voice back at once), `talk` (`set_paused` silent both ways at once, `set_listening`).
- **Two real apps** (`e2e-app/onlineVoice.test.ts`, in `pnpm e2e:online`): through the local
  relay and `fake-realtime` (the talk crate's stand-in for Cloudflare's API and SFU on this
  computer). Under `pnpm virtual-audio pnpm e2e:online` each app speaks into its own virtual
  microphone at its own pitch (A 1 kHz, B 600 Hz, C 1.5 kHz) and the test speaker is recorded:
  the pitch says whose voice is played, so each direction is proven, and the speaker is silent
  after Hang up. Voice off: nobody hears anybody, then both again with no new Accept. Three
  apps (B on its own speaker): A with B, A pauses B and talks to C (B hears nothing, nobody
  hears B), then back to B (nobody hears C). Also: the stand-in's UDP blocked for a few seconds
  ("Reconnecting voice…" on both, new sessions, heard both ways again), the second virtual
  microphone chosen during a call (its tone reaches the friend at once), and an app with no
  sound device at all (`PULSE_SERVER` to nowhere and an ALSA with no card, as CI's runner had):
  "No microphone found.", "Call ended." for the friend, and the game goes on. CI runs these in the
  private sound server (`pnpm virtual-audio pnpm e2e:online`, with `pipewire-pulse`).
- **Through Cloudflare** (opt-in, never in CI): `pnpm voice:live --voice-keys <prefix>` starts the
  local relay with the Realtime app's keys (read from `<prefix>-app-id` and `<prefix>-app-secret`,
  never printed) and runs two runners that call each other on test audio (440 and 660 Hz), each
  hearing the other with no frame failing to decrypt; then one side replaces its session in the
  middle of the call (as after a lost connection) and both are heard again on Cloudflare's new
  session. About twenty seconds of two streams.

To try a call by hand on this computer: `pnpm online:local --voice-keys <prefix>` (two windows,
the local relay with the keys in its `.dev.vars`, deleted when it stops).

**Echo cancelling** (`crates/talk/src/echo_tests.rs`, `call_tests.rs`): silent and
deterministic, on a simulated room (a direct path after 40–250 ms and about 60 reflections over
200 ms, 10 dB down) with speech-like talkers made from a seed (a pulse train at a voice's pitch
through three formant resonators, in syllables and pauses). The echo is taken out by at least
20 dB once converged at every delay (ITU-T G.168); in a double talk our voice is attenuated by at
most 3 dB (ITU-T P.340, full duplex) and at most one 20 ms stretch in ten is cut by more than
10 dB; a delay change in the middle is followed; our voice alone passes within 3 dB; the
kernels of each instruction set this CPU has agree with the plain code. Through two real
channels: a friend whose microphone hears its own laptop speaker does not send our voice back
(at least 20 dB taken out). By ear (opt-in): `pnpm echo:listen --tts-data <folder>` writes WAV
files of two of the app's voices in a simulated room, before and after.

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
- **What happens during an update, in every order** (`updateOrders.test.ts`): up to two of a newer
  version found, this one taken back, a timed game or a session that starts, a game without a clock
  that is played on, and saves that end or fail, each during the download or the backup. The app closes
  only for the version shown, with nothing unsaved and nothing going on, and it never gets stuck.
  `openingGames.test.tsx` does the same for opening a saved game: every order of up to five of what can
  happen while it is read.
- **Required updates**: Rust (`src-tauri/src/updates/tests.rs`) reads `required` (true only for
  `true`, critical too), confirms a required update by downloading and verifying it (kept, so
  the install does not fetch it again; a changed file, another key, an older version, a missing
  file, a lost connection or a stalled download are not confirmed), confirms a .deb or .rpm copy
  by the release key's signature of the version and a HEAD request without downloading (another
  key, another version, an edited signature, a missing package or no server are not), and never
  stops a build from source. The store (`updates.test.ts`) and the whole app
  (`App.test.tsx`, `OnlineScreens.test.tsx`) cover every path: confirmed → blocked with no
  Later, no ×, Escape and clicks doing nothing, the keyboard kept inside and nothing of the app
  underneath; Update now with progress, a failed backup and Install without a backup, Try again,
  Quit; a .deb's download page; not confirmed (download, signature, offline) → the critical
  dialog with Later and another try at the next start; waiting during a game against the computer
  and during an online game. The browser tests (`e2e/updates.spec.ts`, `?update=required`,
  `required-manual`, `required-unconfirmed`, `required-backup-fails`) do the same in Chromium and
  WebKit.
- **The release's manifest** (`scripts/lib/updater-manifest.test.ts`): signature checks against
  a signature the Tauri CLI wrote, release file names to manifest entries, the notes, the
  `critical` flag from a `### Critical` heading and the `required` flag from a `### Required`
  heading in the version's own section (required is critical too), and the command that writes
  them.
- **The published release** (`scripts/lib/published-update.test.ts`): the check run after
  publishing, against a local server laid out like GitHub's release downloads (redirects
  included) with a key made in the test: a good release (served after a first 404), and each
  way installed copies could fail to update: no `latest.json` after the wait, another version,
  a file the app cannot read (a `critical` or `required` that is not true or false too), a
  `critical` or `required` flag that disagrees with the CHANGELOG, a missing `required`, a
  required release not marked critical, a missing platform, an entry pointing at another version's,
  repository's or platform's file, changed bytes, another key, a signature for another
  version; the phones' APK or `Android-SHA256SUMS.txt` missing, or the APK not the one listed there
  (the workflow then checks its version and who signed it);
  and the command's exit codes.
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

  Then required updates, from the old version installed again (`required`, which does what the
  window does before it blocks, then installs as Update now does): a forged `latest.json`
  marking the release required with a file whose signature does not match is not confirmed
  (nothing installed, no backup); on Linux the old .deb's own program (unpacked with
  `dpkg-deb -x`) is confirmed by the signed version and one HEAD request, without downloading
  the package, and is not with another key's signature; and the real required update is
  confirmed by its verified download, installed from it (the file is fetched once), and starts
  as the new version with the data kept and a new backup. The window's own start-up check is
  switched off by `seed` so it never races the instructions; `stay` switches it on and keeps the
  app open, to look at the window (screenshots).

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
     restart;
   - an engine that no longer reads its input: stopping it still kills it
     after its grace, although writing `quit` waits on the full pipe (Rust
     `stop_kills_an_engine_whose_input_is_full`, fake engine mode `deaf`).
7. **Real engine on all 3 OSes in CI:** handshake, setting options,
   start/stop, quit.
8. **The real Stockfish at the app's sizes:** the window's real-engine tests
   (`realEngineJudging`, `realEngineTimeLimit`, `coachRealEngine`, the review's
   and Learn's) give Stockfish the threads and memory the app gives it on the
   machine that runs them: `engineSizes` (`src/engine/resources.ts`) for this
   computer as `thisComputer()` in `src/test/nodeStockfish.ts` reads it, with
   Node's `availableParallelism()` and `totalmem()`, an approximation of what
   the app asks the system (`src-tauri/src/system.rs`). On more than one
   thread its search differs from run to run, so those tests check only what
   the chess decides by a wide margin (a queen, a mate). Learn's tests search
   on one thread and 64 MB, Learn's sizes on every device, to a fixed depth:
   the Theoretical draws judge exactly as in the app, so its answers are exact,
   and the Endgames at a fixed depth on both sides instead of the app's 300 ms
   (a fixed time plays a different defence from run to run on a busy machine).
9. **The analysis time limit** (20 s on a phone, a minute on a computer, at
   any depth). `analysis.test.ts` checks it with fake time and fake engines
   that find one depth every few seconds: a search to depth 22 or 30 still
   going after a minute (not after 15 s) is stopped, its deepest lines kept,
   with time's up and no final evaluation; 20 s on a phone; a search that ends
   in time never says time's up; each search gets its own minute; a search
   whose best line reached the depth has reached it, though its second line is
   one shallower; a search for a mark is stopped the same way, gives no mark
   from what the engine says after the stop, and a position the limit ended is
   not searched again for a mark; an engine that ignores the stop is closed
   5 s later, its lines kept, and a new one starts for what still needs a
   search, also when writing the stop never completes (while the search goes
   on, or as it ends by itself); a stop written only after its search ended by
   itself still reaches the engine before the next position, so it cannot end
   the next search; another engine chosen after such a close starts at once on
   the same position; stopping the analysis closes such an engine at once. A
   new game whose first position was just searched (or ended by the limit,
   also while its engine is still taking the stop) searches it again, without
   the last game's time's up, so 1.e4 gets its mark (on the computer's Play
   page and the phone's), while a board with its own depth (Sessions) is not
   searched again and keeps its time's up. `e2e/analysis.spec.ts` checks the
   page in both browsers with Playwright's clock and an engine that finds one
   depth every N ms (`?engine=deep&depthMs=N`): "Time's up (1 minute) · depth 13
   of 15", "Time's up: the engine found no line.", no time's up for a search
   that ends in time (at depth 25 too), and the hint, which gives the best line
   found or "Time's up: no move found.". The engine lines, the Play page, the
   phone and Sessions have their own text tests (`EngineLines.test.tsx`,
   `PlayPage.test.tsx`, `AndroidApp.test.tsx`, `SessionsPage.test.tsx`).
   A phone says it in short at the end of the first line ("Time's up · 6/9"):
   `e2e/android/timeUp.spec.ts` (the phone app, see
   [The phone app in the browser tests](#the-phone-app-in-the-browser-tests))
   checks it at 360 × 640 and 360 × 712 on Analysis (2 lines) and Play (3
   lines): the mark is seen inside the first line, the full heading is
   hidden, every line stays whole in its box, the board does not move, and a
   long line ends in "…" before the mark on one row. `e2e/timeUpInFull.spec.ts`
   checks that a computer shows the full heading and hides the mark. The
   teacher's Proper board in Sessions (`SessionsPage.test.tsx`, the real
   analysis service): with an engine that gives no line, or one that never
   answers (8 × 65 s), each position is searched once, never in turns, and
   Reset board searches them again, except the starting position when the
   board shows it at the reset: the new game starts there, and that search
   stands.
   `realEngineTimeLimit.test.ts` runs the real Stockfish at this computer's
   analysis sizes, with shorter limits so that the file takes about 20 s (the
   rule is the same at any length). A middlegame (the Queen's Gambit Declined,
   Orthodox Defence, after 6.Nf3) to depth 40 (past the setting's 28, so the
   limit always comes first) with a 5 s limit is stopped on any computer (the
   development desktop reached depth 27-31 in 5 s on analysis's 4 threads): after at least 5 s and under 10 s, `timeUp` with the
   limit and depth 40, not reached, no final evaluation, its two lines kept
   (the best at depth 10 to 39), and the engine at rest: `stop` sent after
   `go depth 40`, answered with a `bestmove`, and the engine still open for
   the next position. Mutation checks (2026-12-21): a limit that never ends, an
   engine killed at the time's up instead of stopped, and a limit a tenth as
   long each fail it. The wrong-bishop fortress to depth 22 with a 15 s limit
   ends within it with its lines and a draw score, and gives a final evaluation
   only if it reached depth 22, as 4 threads mostly do.

10. **The engines' sizes in the real app** (`e2e-app/engineSizes.test.ts`,
    Linux: it reads `/proc`). The built app's own Stockfish processes, found
    among the app's children by their program file: the analysis engine (an
    Analysis board searching), the Learn engine (a move tried in Theoretical
    draws) and the computer opponent at level 1 and then level 8 (Maximum)
    have the threads and memory of the owner's rules for this computer
    (written out in the test, not taken from `resources.ts`), and every thread
    of each runs at nice 10 (or at the app's own, if lower). Threads: the
    search threads plus Stockfish 19's own 2 (measured: `Threads 1` runs 3,
    `Threads 4` runs 6). Memory: Stockfish writes its whole table when `Hash`
    is set, so its private memory (`RssAnon`; the network is in shared
    memory) is the same Stockfish started alone at those threads with a 1 MB
    table, plus the rest of the table, within 16 MB + 3 MB per search thread
    (huge pages: a process that gets small pages instead holds up to 24 MB
    less at 8 threads, the most the app uses): Stockfish's default 16 MB, half
    the table or twice it fail even at Learn's 64 MB. Mutation checks
    (2026-12-21): analysis's sizes not sent, engines left at nice 0, and Learn
    at 128 MB each fail it.

11. **The engines' sizes and priority, below the real app.**
    - `src/engine/resources.test.ts`: the owner's rules for every use on
      whole computers and phones, and on any numbers a device reports; what a
      device sold with N GB reports (from 0.83 × N GiB); the options sent
      (only spin options named Threads and Hash, in any case, Threads first,
      within the range the engine announces); and the real Stockfish, which
      takes the biggest sizes (level 8's 8 threads, analysis's 512 MB) and
      plays at levels 1, 4 and 8 with each one's sizes, saying it uses those
      threads.
    - `src/features/play/computerOpponent.test.ts`: each level's sizes, sent
      before its `ucinewgame`, and its own strength, after it; the sizes are
      sent again only when a game's level needs others, never within a game; a new engine (the
      Engines page, or a crash) gets them at its first game, at the same level
      as the last game, so only the new engine can be why they are sent;
      sizes the engine did not confirm are sent again at the next game.
    - The phone's engines while the app is hidden (`src/android/`):
      `PhoneAnalysis.test.tsx` (the Analysis board) and
      `usePhoneOpponent.test.tsx` (the computer at level 5, playing White):
      hidden, the engine searching is closed and nothing else starts, and no
      move is played; shown again, a new engine searches the position (the
      search reaches its depth, with lines) or plays one move; leaving the
      page closes it. `PhoneLearn.test.tsx` does the same for Learn's engine.
    - Rust, `src-tauri/src/system.rs`: the threads are what
      `available_parallelism` says, and on Linux a thread allowed 1 or 2 of
      its processors counts 1 or 2 (`threads_follow_the_cpus_the_app_may_run_on`).
      The memory is the same number asked another way: glibc's `_PHYS_PAGES`
      times `PAGESIZE` (Linux), `sysctl -n hw.memsize` (macOS), and on
      Windows WMI's `(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory`
      read through PowerShell (`memory_matches_windows_inventory`: Microsoft
      documents its source as `MEMORYSTATUS`'s `dwTotalPhys`, the count the
      app reads with `GlobalMemoryStatusEx`). The app reads its own before
      and after, and WMI's must lie between the two, with no tolerance: only
      memory added to a running virtual machine changes it. It runs only on
      Windows (in CI, the Windows test job).
    - Rust, `src-tauri/src/engine/tests.rs`: the priority rules for every
      case (an engine only ever lowered, on every system the rule is built
      for; on Windows, for each priority class the app can run at), then
      engines started for real, their priority read back from the system,
      never through the app's code: on Linux and Android every thread's nice
      value, the threads Node starts before the engine's script runs too, at
      the app's own value until the engine has loaded and lowered from then on
      (`an_engine_loads_at_the_apps_priority_and_is_lowered_once_it_has_loaded`); on
      Windows the priority class and the QoS, that test in a copy of the test
      program set to normal priority (GitHub's Windows runner starts everything
      below normal, where a lowered engine looks the same as one that was
      not); on macOS only the process's
      nice value, which its threads with a QoS class (Stockfish's search
      threads) do not run by; the app keeps its own
      (`an_engine_is_set_below_the_apps_priority`).
      The real Stockfish set to 4 threads has every search thread checked
      on Linux and Android, and still finds a mate in one
      (`real_stockfish_searches_set_below_the_apps_priority`). An app at
      nice 15 keeps its engines at 15 (Linux and Android), and an app at idle
      starts them at idle with EcoQoS (Windows, in a copy of the test program).

The Android Stockfish build script's own test (`scripts/android-stockfish.test.ts`:
git finds no repository from Stockfish's sources, so 8th Rank's index is left
alone) is described in [android.md](android.md).

## Database test plan

See [database.md](database.md#upgrade-tests-ci): fresh install, upgrade from
every frozen fixture, the pre-migration backup is created and verified,
newer-than-app databases are refused, frozen migrations are checksum-locked,
and every table is STRICT.
