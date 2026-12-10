# Testing

Every feature ships with tests. CI runs every layer below on every push and
pull request (see [Running the tests](#running-the-tests) for which system
runs what).

## Layers

| Layer | Tool | What it covers | Command |
|---|---|---|---|
| Logic and components | Vitest + React Testing Library (jsdom) | Chess logic (legal moves, SAN, game end, 300 random games), stores, engine service, UI components, settings, sounds | `pnpm test` |
| App flows | Playwright in Chromium **and** WebKit, against the Vite build with Tauri calls mocked | Real clicks and drags in a real browser. **Any page error or `console.error` fails the test.** | `pnpm e2e` |
| Rust backend | `cargo test` | Migrations, upgrade fixtures, backups, settings, engine registry, engine sessions (fake and real Stockfish) | `pnpm test:rust` |
| IPC commands | `cargo test` on Tauri's mock runtime | Each command called through real IPC: argument names, JSON shapes, error kinds | part of `pnpm test:rust` |
| Built app | `scripts/smoke-test.mjs` (Linux, needs a display such as `xvfb-run`) | Starts the real binary: database created, engine handshake done in the UI, a crash leaves no engine running, a second start changes nothing | `pnpm smoke` |
| Real app | Vitest + WebdriverIO through `tauri-driver` (`e2e-app/`) | The built app in its real webview (WebKitGTK on Linux, WebView2 on Windows) with the real Stockfish and a real database in a temporary folder. macOS has no WebDriver for its webview. | `pnpm e2e:app` |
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
| Migrations guard, `pnpm check`, `pnpm test:coverage`, `pnpm test:rust`, app build | yes | yes | yes |
| Rust coverage, smoke test, Playwright | yes | | |
| Real-app tests (`pnpm e2e:app`) | WebKitGTK | WebView2 | not possible |

When a test fails, CI keeps the Playwright report and traces, and the
real-app tests' data folders (app database and logs), as artefacts of the run.

## Rules

- **Each test creates its own throwaway database** (in memory or in a temp
  folder). There is no shared test database and nothing to set up or clean up.
- **Tests never touch the real user data folder.**
- **A bug fix starts with a failing test** that reproduces the bug.
- **End-to-end tests act like a person.** Use `playMoves` for move sequences:
  it waits until each move is recorded before making the next.
  chessground reports moves about 1 ms after the mouse is released.
- **Coverage gates (enforced in CI):**
  - the frontend engine layer (`src/engine/**`) stays at 100% of lines,
    functions and statements, and 95% of branches (`pnpm test:coverage`);
  - the Rust backend stays at 90% of lines or more (`pnpm coverage:rust`,
    needs `cargo-llvm-cov`). Startup code (`lib.rs`, `main.rs`) is covered by
    the smoke test instead.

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
