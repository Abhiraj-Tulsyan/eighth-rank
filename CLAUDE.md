# 8th Rank: rules for working on this project

8th Rank is an offline, open-source chess learning app (Tauri 2 + React + Rust).
Design, data-safety and testing details live in `docs/` (start with
`docs/ROADMAP.md`, `docs/architecture.md`, `docs/database.md`, `docs/testing.md`).

## Tests are part of every change

1. **Every change ships with its tests, in the same change.** A new feature gets
   new tests; a changed behaviour gets its old tests updated. A UI change always
   updates the browser tests (`e2e/`) as well as the unit tests.
2. **Run the whole suite before saying something works or asking the owner to
   try it:** `pnpm verify` (types, lint, unit tests with coverage, Rust tests,
   browser tests in Chromium and WebKit, and the real-app tests). A result that
   was not run is not reported as passing. Report failures with their output.
3. **Test where the app really runs.** The desktop app renders with WebKitGTK on
   Linux, WebView2 on Windows and WKWebView on macOS, none of which Playwright
   covers. `pnpm e2e:app` drives the built app itself through `tauri-driver`
   (Linux locally and in CI; Windows in CI). macOS is covered only by
   Playwright's WebKit; Android is not built yet.
4. **Look at the real app after any visual change.** Take a screenshot of the
   running desktop app (see "Headless checks" below) and look at it before
   handing over.
5. **Expected values come from the rules of chess or a published reference
   (FIDE Laws, perft tables), never from what the code happens to output.** If a
   test and the code disagree, find out which one is wrong before changing
   either.
6. **Tests are silent:** the e2e build records sounds instead of playing them.
7. **Every test stands alone.** Each test starts from a fresh app and cleans up
   after itself; no test may depend on, or be broken by, another. Global hooks
   reset everything before and after every test (`src/test/setup.ts`; the
   real-app tests launch a new app on a new data folder per test). New
   module-level state registers a reset with `onTestReset`. Details in
   `docs/testing.md`, "Every test stands alone".

## Git

- **Never use `git stash`.** Save work with checkpoint commits on the feature
  branch instead; the history is squashed before it is published.
- Commit author: Abhiraj Tulsyan <31121715+Abhiraj-Tulsyan@users.noreply.github.com> (GitHub links this address to the `Abhiraj-Tulsyan` account; the gmail address belongs to a suspended account, so commits made with it show no contributor). Push only when the
  owner says so, as the GitHub account `Abhiraj-Tulsyan` (a repo-local credential
  helper is set up for that).
- Database migrations are frozen once merged (`migrations.lock`). Never edit
  one; add a new migration.

## Processes

- Stop only processes you started, by their process id. Never `pkill -f` (or
  `pgrep -f … | kill`) with a pattern: it matches your own command line too.
  Find the app with `pgrep -x eighth-rank` (exact program name).
- Before opening the app for the owner, rebuild it
  (`pnpm tauri build --debug --no-bundle`) and check the binary is newer than
  the last change. A failed `pnpm verify` may stop before the build step.
  Close older copies first, so only one app runs.

## Headless checks (Linux)

- `Xvfb :99 -ac -screen 0 1600x1000x24 &`, then run the app with `DISPLAY=:99`
  and `XDG_DATA_HOME` pointing at a scratch folder (never the owner's real data).
- Screenshot: `DISPLAY=:99 ffmpeg -loglevel error -y -f x11grab -video_size 1600x1000 -i :99 -frames:v 1 shot.png`.
- Xvfb renders in software; a real screen renders with the GPU. A drawing bug
  can show only on the real screen, so ask the owner to confirm visual fixes.
