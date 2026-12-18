# Contributing to 8th Rank

Thank you for helping. This guide covers setup, the rules that keep users' data safe, and how
to get a pull request merged.

## Setup

Follow "Build from source" in the [README](README.md). Then check that everything passes before
you change anything (see [Running the tests](#running-the-tests)).

## Running the tests

`pnpm verify` runs everything: types, lint and formatting (`pnpm check`), unit tests with coverage,
Rust tests, browser tests in Chromium and WebKit (`pnpm e2e`) and tests of the real built app
(`pnpm e2e:app`). You can run it in two ways.

**On your machine.** Besides Node.js, pnpm and Rust, you need:

- **Linux (Debian, Ubuntu):**
  `sudo apt install build-essential libssl-dev libxdo-dev libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libasound2-dev webkit2gtk-driver xvfb` (libasound2-dev is the microphone for blindfold listening).
  On other distributions, install the
  [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), the WebKitGTK WebDriver
  (`WebKitWebDriver`) and Xvfb. Optional, for the voice tests with real (silent, virtual) sound:
  `sudo apt install pipewire pipewire-bin pipewire-alsa wireplumber`
  ([docs/testing.md](docs/testing.md#voice)).
- **Windows:** the Microsoft Edge WebDriver that matches your WebView2 version, on your `PATH`:
  `cargo install --git https://github.com/chippers/msedgedriver-tool`, then run `msedgedriver-tool`
  in a folder on your `PATH`.
- **Linux and Windows:** `cargo install tauri-driver --locked`.
- **All systems:** Playwright's browsers, once: `pnpm exec playwright install --with-deps chromium webkit`.

macOS has no WebDriver for its webview, so `pnpm e2e:app` cannot run there. On a Mac, run
`pnpm check && pnpm test:coverage && pnpm test:rust && pnpm e2e`, or use Docker.

**In Docker.** `pnpm verify:docker` runs `pnpm verify` in an Ubuntu 24.04 container that has all of
the above (`docker/test.Dockerfile`). You only need Docker and about 12 GB of disk (a 5 GB image
plus build caches). The first run builds the image and everything else from scratch, so it is
slow; later runs reuse the caches. To run one command instead, add it:
`pnpm verify:docker pnpm test:rust`. The container runs as your user and keeps `node_modules`,
`src-tauri/target` and its caches in Docker volumes, so it never overwrites your own builds. To free
the space, run `docker volume rm eighth-rank-node-modules eighth-rank-target eighth-rank-cache` and
`docker image rm eighth-rank-test`.

**In CI.** GitHub Actions tests pull requests and pushes to `main` and `release/**` on Linux,
Windows and macOS. To test a feature branch before opening a PR, select **Actions → CI → Run
workflow**. See [docs/testing.md](docs/testing.md#running-the-tests) for the checks on each system.
A pull request is merged only when CI passes.

## Where things are

Read [docs/architecture.md](docs/architecture.md) first. In short:

- `src/`: the screens (React + TypeScript). Chess rules are in `src/features/game/game.ts`; the
  engine layer is in `src/engine/`.
- `src-tauri/`: the backend (Rust). It handles the database, starts engines and serves the
  commands the screens call.
- `docs/`: roadmap, architecture, database rules, testing.

## How we work

1. **Open an issue first** for anything bigger than a small fix, so we can agree on the approach.
2. **Branch from `main`** and keep each pull request to one topic.
3. **Every change comes with tests.** A bug fix starts with a test that fails without the fix.
   See [docs/testing.md](docs/testing.md).
4. **`pnpm check` must pass.** It runs types, lint, formatting and clippy. `pnpm format` fixes
   formatting.
5. **Sign off your commits** (`git commit -s`). By signing off you confirm you wrote the change
   and may contribute it under the project's licence
   ([Developer Certificate of Origin](https://developercertificate.org)).

## How a change gets in

1. **Fork the repository** on GitHub (only the maintainer can push to it) and clone your fork.
2. **Make a branch from `main`** in your fork, for example `fix/clock-after-mate` or
   `feat/move-hints`, and commit your work there.
3. **Open a pull request into `main`.** Fill in the template: what and why, and how you tested it.
4. **CI runs** on Linux, Windows and macOS. For a first-time contributor it starts once the
   maintainer approves the run. All five checks must pass before it can be merged.
5. **Review.** The maintainer reads it and may ask for changes; push them to the same branch and
   the pull request updates.
6. **Merge with a merge commit by default.** This keeps each commit and its author in the
   history of `main`. Use `git log --first-parent main` for a shorter view of merged changes.
   The maintainer can still choose a squash merge when appropriate.

`main` is where all work lands. Releases are made by the maintainer only: a `release/vX.Y.Z`
branch is cut from `main`, tested on all three systems, tagged `vX.Y.Z` and published. Nobody
merges into release branches, `main` cannot be deleted or rewritten, and release tags cannot be
moved (GitHub rulesets enforce this). A fix for a released version also goes into `main` first and
ships in the next version.

## Rules that protect users' data

These are enforced by tests, and they matter more than anything else here.
[docs/database.md](docs/database.md) has the details.

- **Never edit, rename or delete a migration that is already in `main`.** Fix mistakes with a new
  migration. CI compares checksums.
- **A new migration needs:**
  - a new `src-tauri/migrations/NNNN_<what>.sql` file;
  - an entry in `MIGRATIONS` in `src-tauri/src/db/migrations.rs`;
  - `pnpm migrations:lock`;
  - a fixture for the new schema version
    (`cargo test --manifest-path src-tauri/Cargo.toml --features dev-tools -- --ignored generate_fixture`) with seed data
    in `upgrade_tests.rs`.
- **Never drop user data.** Changing a table's shape means copying every row across, in the same
  migration.
- **Settings keys are permanent.** Renaming one silently resets that setting for every user.

## Generated files

Don't edit these by hand; regenerate them instead:

| File                      | Regenerate with                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/lib/bindings.ts`     | `UPDATE_BINDINGS=1 pnpm test:rust` (or run `pnpm tauri dev`)                                                   |
| `src/routeTree.gen.ts`    | `pnpm build` (or `pnpm dev`)                                                                                   |
| `src/assets/sounds/*.wav` | `pnpm sounds` (recipes in `src/features/sound/synth.ts`)                                                       |
| `src-tauri/icons/*`       | `pnpm tauri icon src/assets/logo.svg`                                                                          |
| `docs/assets/*.png`       | `node scripts/render-logo.mjs` and `DOCS_IMAGES=1 pnpm exec playwright test zz-docs-images --project=chromium` |

## Dependencies

Before adding one, check that it is maintained, check its licence (it must be GPL-3.0 compatible:
MIT, BSD, Apache-2.0, LGPL, GPL), and see the dependency policy in
[docs/architecture.md](docs/architecture.md#dependency-policy). Pin exact versions of pre-1.0 and
release-candidate packages.

## Assets and content

Only add images, sounds, puzzles or texts that you created or that have a clearly compatible licence,
and say where they come from in the pull request. Do not copy content from other chess sites or
from books.

## Licence

By contributing you agree that your contribution is licensed under GPL-3.0-or-later.
