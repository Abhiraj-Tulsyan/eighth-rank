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
   browser tests in Chromium and WebKit, and the real-app tests). CI also runs
   two checks `pnpm verify` does not: run them before pushing,
   `pnpm coverage:rust` (90% of Rust lines) and
   `xvfb-run -a pnpm smoke src-tauri/target/debug/eighth-rank` (with no other
   copy of the app running: it checks Stockfish processes by path; CI runs it on
   Linux, Windows and macOS). A result that was not run is not reported as
   passing. Report failures with their output.
3. **Test where the app really runs.** The desktop app renders with WebKitGTK on
   Linux, WebView2 on Windows and WKWebView on macOS, none of which Playwright
   covers. `pnpm e2e:app` drives the built app itself through `tauri-driver`
   (Linux locally and in CI). On Windows the same suite runs in
   `real-app-windows.yml` (release branches and by hand), without admin rights:
   GitHub's runner is elevated, and an elevated app ignores the settings
   msedgedriver starts WebView2 with. macOS is covered by Playwright's WebKit
   and by a real-app suite through Appium Mac2 (`e2e-mac/`, in
   `real-app-macos.yml`: release branches and by hand). The Android app is driven
   on emulators by `scripts/android-ui.mjs` (`android.yml`; `docs/android.md`).
4. **Look at the real app after any visual change.** Take a screenshot of the
   running desktop app (see "Headless checks" below) and look at it before
   handing over.
5. **Expected values come from the rules of chess or a published reference
   (FIDE Laws, perft tables), never from what the code happens to output.** If a
   test and the code disagree, find out which one is wrong before changing
   either. For voice, the reference is what the owner actually said.
6. **Tests are silent:** the e2e build records sounds instead of playing them;
   audio tests use null sinks, never the speakers.
7. **Every test stands alone.** Each test starts from a fresh app and cleans up
   after itself; no test may depend on, or be broken by, another. Global hooks
   reset everything before and after every test (`src/test/setup.ts`; the
   real-app tests launch a new app on a new data folder per test). New
   module-level state registers a reset with `onTestReset`. Details in
   `docs/testing.md`, "Every test stands alone".
8. **Paths work on every system.** Windows writes a joined path with `\`, so
   a test that expects `"/home/a/b"` passes on Linux and fails on Windows.
   Build an expected path the way the code does (`Path::join`, `path.join`),
   never as a `/` string. `pnpm check` (`scripts/check-paths.mjs`) refuses a
   Unix-style path in the Rust code unless a `// path-ok: <reason>` comment
   says why it is fine there (an input, a file only Linux reads, text).
9. **A test that fails now and then has a cause; find it.** Repeat it
   (`--repeat-each`), read its trace, fix the cause (a layout jump, a race, a
   port still taken), and prove it with many runs. Never just retry.

## Git and GitHub

- **Never use `git stash`.** Save work with checkpoint commits on the feature
  branch instead; the history is squashed before it is published.
- Commit author: Abhiraj Tulsyan <31121715+Abhiraj-Tulsyan@users.noreply.github.com>
  (GitHub links this address to the `Abhiraj-Tulsyan` account; the gmail address
  belongs to a suspended account, so commits made with it show no contributor).
- Push only when the owner says so, as the GitHub account `Abhiraj-Tulsyan`.
- Database migrations are frozen once merged into `main` (`migrations.lock`).
  Never edit one; add a new migration.

## Releases

1. Squash the work into a few clear commits on `release/vX.Y.Z` on top of
   `main` (each commit's files equal a state that passed the full suite), bump
   the version (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`
   and `Cargo.lock`) and date the CHANGELOG section.
2. Push the branch and open a pull request from it into `main`: CI and Android
   run on the pull request (a push to a release branch alone runs no CI) and
   must pass on Linux, Windows and macOS (re-run macOS if it only lacked a
   runner). The release workflow does not check them: tag only after they pass. If the update path changed, run the Update test
   workflow on the branch too (Actions → Update test → Run workflow).
3. Fast-forward `main` to it, push, then push the tag `vX.Y.Z`: the release
   workflow builds every installer into a draft (a tag with a `-`, such as
   `v0.4.0-rc.1`, is always a pre-release, which installed copies never get).
4. Check every file is there: Windows `-setup.exe` and `.msi`, macOS
   Apple-silicon and Intel `.dmg` and `.app.tar.gz`, Linux `.deb`, `.rpm` and
   `.AppImage`, a `.sig` next to each update file (`-setup.exe`, `.msi`,
   `.app.tar.gz`, `.AppImage`), `latest.json` and `SHA256SUMS.txt`, and with them the Android APK,
   Stockfish's and Maia's source archives (`docs/maia.md`) and their checksums. Then
   publish it as a full release marked Latest: the README links to
   `/releases/latest`, and every installed copy checks its `latest.json`.
5. After publishing, the Published update check workflow must pass: it reads
   `latest.json` from `/releases/latest` as installed copies do and checks
   every file against its signature, and the phones' APK against
   `Android-SHA256SUMS.txt`. If it fails, installed copies cannot
   update: fix it at once.

## Processes

- Stop only processes you started, by their process id. Never `pkill -f` (or
  `pgrep -f … | kill`) with a pattern: it matches your own command line too.
  Find the app with `pgrep -x eighth-rank` (exact program name).
- Before opening the app for the owner, rebuild it
  (`pnpm tauri build --debug --no-bundle`) and check the binary is newer than
  the last change. A failed `pnpm verify` may stop before the build step.
  Close older copies first, so only one app runs.
- Test data never goes in the owner's real folder
  (`~/.local/share/org.eighthrank.chess`): run the app with
  `EIGHTH_RANK_DATA_DIR=<scratch folder>`.
- One test run per machine at a time uses fixed ports: Playwright `1430`
  (another checkout sets `E2E_PORT`), `tauri-driver` `4444` and its native
  driver `4445`. Never run two `pnpm e2e:app` at once.

## Headless checks (Linux)

- `Xvfb :99 -ac -screen 0 1600x1000x24 &`, then run the app with `DISPLAY=:99`
  and `XDG_DATA_HOME` and `EIGHTH_RANK_DATA_DIR` pointing at a scratch folder.
- Screenshot: `DISPLAY=:99 ffmpeg -loglevel error -y -f x11grab -video_size 1600x1000 -i :99 -frames:v 1 shot.png`.
- To click through the real app headless, drive it with the real-app driver
  (`e2e-app/driver.ts`: `launchApp`, then `app.takeScreenshot()`), as
  `e2e-app/zz-docs-images.test.ts` does.
- Xvfb renders in software; a real screen renders with the GPU. A drawing bug
  can show only on the real screen, so ask the owner to confirm visual fixes.
