<p align="center">
  <img src="docs/assets/logo-128.png" width="96" height="96" alt="8th Rank logo: half pawn, half queen" />
</p>

<h1 align="center">8th Rank — Free, open-source chess trainer for students and teachers</h1>

<p align="center">
  Learn the rules, play Stockfish at eight levels and practise with 250,000+ puzzles offline.<br/>
  Review your games with a coach that explains mistakes in plain language.<br/>
  Teach up to 25 students in <b>Sessions</b> with a shared chessboard, private puzzles and text chat.<br/>
  No account, ads or subscription.
</p>

<p align="center">
  <a href="https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest"><b>⬇ Download 8th Rank for free</b></a><br/>
  <sub>Windows · macOS · Linux · Android</sub>
</p>

<p align="center">
  <a href="https://github.com/Abhiraj-Tulsyan/eighth-rank/actions/workflows/ci.yml"><img src="https://github.com/Abhiraj-Tulsyan/eighth-rank/actions/workflows/ci.yml/badge.svg" alt="Tests on Windows, macOS and Linux" /></a>
  <a href="https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest"><img src="https://img.shields.io/github/v/release/Abhiraj-Tulsyan/eighth-rank?include_prereleases&label=download" alt="Latest version" /></a>
  <a href="https://github.com/sponsors/Abhiraj-Tulsyan"><img src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-ea4aaa?logo=githubsponsors&logoColor=white" alt="Sponsor 8th Rank on GitHub" /></a>
  <a href="https://buymeacoffee.com/abhiraj_tulsyan"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?logo=buymeacoffee&logoColor=black" alt="Buy the maker of 8th Rank a coffee" /></a>
</p>

<p align="center">
  <a href="https://8thrank.app">Website</a> ·
  <a href="LICENSE">GPL-3.0-or-later</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="docs/architecture.md">Architecture</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshot-dark.png" />
    <img src="docs/assets/screenshot-light.png" alt="8th Rank's analysis board: after 3…Nf6?? the coach says “After Nf6, White can checkmate with Qxf7#.”, and the safety view marks the queen and pawn the knight attacks" width="820" />
  </picture>
</p>

## Why 8th Rank

- **Learning first.** For beginners and advanced players alike: lessons on the rules,
  a puzzle path, 250,000+ puzzles, a coach that explains every mistake, openings, endgames and
  championship games, all built for getting better. ([Roadmap](docs/ROADMAP.md))
- **Teach a class.** Share a session code, draw an idea in Free mode, then give White and
  Black to students in Proper mode. Set timed puzzles and decide when to share scores
  and solutions. Class chat is text only. The app keeps no permanent session history.
- **Play together.** Play up to ten friends online at once, each in a separate game
  with its own clock, chat and voice call.
- **Study offline.** Your saved games, puzzles and progress stay on your device.
  Online games and Sessions use a relay for encrypted messages. Both require the latest
  version. You can turn off the startup update check in Settings.
- **Two opponents.** Play Stockfish 19 at eight levels, or Maia, which plays like people with a
  rating you choose, from 600 to 2600. Both work offline. More engines are planned, such as Leela
  Chess Zero, and adding any UCI engine of your own.
- **Open source for good.** GPL-3.0-or-later, so it stays open source.

The logo is half a pawn and half a queen: every learner starts as a pawn.

## Play and learn on Android

Play Stockfish 19 offline, solve puzzles, work through lessons and review
saved games on your phone. Play friends online, switch between boards or join
a class by code. Both the direct download and Google Play ask whether
you are 13 or older. For younger players, a parent can enable Chat and
Talk in Settings. [Android installation and build guide](docs/android.md).

<table align="center">
  <tr>
    <td width="25%"><img src="docs/assets/phone-play.png" width="195" alt="Play on a phone: Computer, Friend, Online and Sessions above a board with the moves 1. e4 e5 2. Nf3 Nc6 3. Bb5" /></td>
    <td width="25%"><img src="docs/assets/phone-analysis.png" width="195" alt="Analysis on a phone: Nf6 is marked as a blunder and the coach says “After Nf6, White can checkmate with Qxf7#.”" /></td>
    <td width="25%"><img src="docs/assets/phone-puzzles.png" width="195" alt="Puzzles on a phone: five levels, a phase and a theme to choose, and a position to solve with Hint and Solution below it" /></td>
    <td width="25%"><img src="docs/assets/phone-learn.png" width="195" alt="Learn on a phone: Basics, Tactics and mates, Board vision, Openings, Endgames, Theoretical draws and Championships" /></td>
  </tr>
  <tr>
    <td align="center">Play</td>
    <td align="center">Analysis</td>
    <td align="center">Puzzles</td>
    <td align="center">Learn</td>
  </tr>
</table>

## Teach a live chess lesson

1. Install the [latest version](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest)
   on each device. On desktop, open **Sessions → Start session** and share the code privately.
   Students enter it under **Join session** on desktop or **Play → Sessions** on Android.
2. In **Free mode**, move pieces without turn restrictions. Right-drag for an arrow or
   right-click for a circle. Students see the demonstration and can look back at either board.
3. In **Proper mode**, use the pawn buttons beside a student's name to assign White,
   Black or both. You can always play either colour. Students can see the move list.
   Share evaluation and move badges separately. The top three suggestions stay private.

<p align="center">
  <img src="docs/assets/session-access-teacher.png" width="820" alt="The teacher Asha's screen in Proper mode: Ravi plays White and Meera plays Black on the shared board, Kabir watches; the last move has a star, the evaluation bar is on the left and three suggested moves are below the board" />
</p>

4. In **Puzzles**, use a puzzle you made or create one during class. Set a timer for
   1, 3, 5 or 10 minutes. Each student works privately. A solve earns 10 points and
   each hint used costs one point, including on unfinished attempts.
5. Reveal the solution, step through the moves and draw on the board. Publish scores
   independently, even for earlier rounds. Save exercises you want to reuse before
   ending the session. See [what the class can see](docs/online-privacy.md#sessions).

<table align="center">
  <tr>
    <td width="50%"><img src="docs/assets/session-puzzle-teacher.png" width="400" alt="The teacher's screen during a puzzle: 1 of 3 solved, the time left, and each student's attempts, mistakes and hints" /></td>
    <td width="50%"><img src="docs/assets/session-puzzle-annotations.png" width="400" alt="A student's screen after the puzzle: Solved, 10 points, and the teacher's arrow down the d-file with a circle around the king" /></td>
  </tr>
  <tr>
    <td align="center">The teacher follows every student's progress</td>
    <td align="center">A student sees the solution with the teacher's arrow</td>
  </tr>
</table>

## Features

- **Play the computer:** Stockfish 19 at eight levels, or Maia at a rating from 600 to 2600, as
  White, Black or a random colour. Take back, resign, and draws by repetition and the 50-move rule. A card over the board tells you who
  won.
- **Learn while you play:**
  - a two-step **hint** (first which piece, then where it goes);
  - an **eval bar**;
  - **engine lines** (1–3 lines, depth 5–28 on desktop or 5–15 on Android). Select a line to explore it.
    Move feedback requires depth 7 or higher.
- **Move feedback:** your moves are marked Best ★, Excellent !, Good ✓, Inaccuracy ?!, Mistake ?
  or Blunder ??, by how much they change your winning chances.
- **A coach in plain words:** after a mistake, one sentence says why ("Your knight on f6 can be
  taken for free. Bxf6 wins it.", "White can now win your bishop on g4: 9. Nxf6+ Qxf6 10. Qxg4."),
  worked out by exact chess logic and checked against the engine, not guessed.
- **Safety view** (one click, next to the board): your pieces that can be taken for free are
  marked, and the opponent's threats are drawn as arrows.
- **Your games, kept:** every game is saved automatically, an unfinished game resumes when you
  reopen the app, and the Games page lets you search, continue, copy as PGN or delete. You choose
  how many years to keep finished games.
- **Play a friend here:** two people on one computer with a chess clock (3+2 to 30+0, your own
  time, or none), draws offered and accepted on the same screen, resign, loss on time (a draw when
  the other side cannot mate). No engine help; analyse the game afterwards.
- **Play online chess with up to ten friends at once:** make a game, send your friend its code,
  and play with a clock; press **+ Add board** to play more friends at the same time, one game
  with each. You play one game in the middle, and the others stay in view on the right, live,
  with a green ring that glows wherever it is your move; or see every game side by side in
  **Parallel view**, each a board you can play on. Each
  game has its own chat (by invitation, never saved) and its own voice call; you talk to one
  friend at a time, and **Voice off** pauses a call without hanging up. Draw offers, resign,
  rematch, and a line that says how the connection is doing. Moves, messages and voice are
  encrypted on your computer and opened only on your friend's; the small relay that passes them
  along keeps the time and stores nothing about you, and your friend never sees your IP address.
  Both of you need the newest version. What happens to your data:
  [docs/online-privacy.md](docs/online-privacy.md).

<p align="center">
  <img src="docs/assets/screenshot-online-friends.png" alt="Six online games with three friends: the game with Ravi in the middle with its clocks, moves and chat, and the other five on the right, each with its name, whose move it is and both clocks; three have a green ring because it is your move" width="820" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-online-parallel.png" alt="Parallel view: the same six games side by side, each a board you can play on with its own clocks, Moves, Chat and Talk" width="640" />
</p>

- **A free board** for trying ideas: move any piece for either side.
- **Analysis board:** move both sides, see the engine's lines, keep side lines, load a FEN or PGN,
  or open a saved game.
- **Puzzles:** 250,000+ chess puzzles at five levels, by game phase and theme, with a hint in
  two steps, the solution, and "solve again later".
- **Make your own puzzles:** set up any position, play the solution with Stockfish's help, name
  it and save it; it waits in **Puzzles → Made by you**.
- **Your mistakes become your puzzles:** after a game against the computer, a review shows the
  2–3 moments that cost you most and why; the ones you pick come back in **My puzzles** after
  1, 3, 7, 16 and 35 days until you have learned them.
- **Blindfold:** play the computer without seeing the pieces. On Android, tap the squares or drag
  and enable optional spoken moves in Computer settings. On desktop, type moves or say them (press
  I), and hear the computer's. Speech runs on your computer from a one-time voice pack (offered at
  first start, or in Settings → Voice); your voice is never sent anywhere. Misheard words are
  matched by sound to the legal moves, and you are asked when in doubt. (Saying moves is not
  available on Intel Macs yet; typing works on all desktop platforms.)
- **Learn:**
  - **The basics:** the rules of chess in 16 short lessons, every step done on the board, every
    mistake explained with its rule;
  - **Tactics and mates:** a puzzle path for beginners (mate in 1, hanging pieces, forks, pins,
    skewers, discovered attacks, mate in 2) and 10 checkmate patterns, in rounds of 10 puzzles;
  - **Board vision** drills: find a square, name a square, light or dark, piece moves,
    diagonals, piece distance, and every check and capture in a real position, with your
    progress and a map of your weak squares; remember a position and put its pieces back;
    follow moves in your head with the board covered;
  - 3,865 **opening** lines to browse and practise;
  - 14 **endgame** positions to play out against Stockfish;
  - **Theoretical draws:** 10 lessons on the endings that hold, then hold them yourself against
    the computer, every move judged by Stockfish's evaluation;
  - **Championships:** 1,175 **World Championship** match games, 1886 to 2026, and **World Rapid**
    and **World Blitz** 2024 and 2025, open and women's, every board (9,414 games): browse by
    round, find a player's games, replay any game.

<table align="center">
  <tr>
    <td width="50%"><img src="docs/assets/screenshot-learn-basics.png" width="400" alt="Learn → Basics: the knight lesson, “Move it to the star”, with its seven steps and the Learn sections in the menu" /></td>
    <td width="50%"><img src="docs/assets/screenshot-puzzles.png" width="400" alt="Puzzles: five levels, a phase and a theme to choose, the opponent's last move shown by an arrow, and Hint, Solution and Skip" /></td>
  </tr>
  <tr>
    <td align="center">Learn: the knight's first lesson</td>
    <td align="center">Puzzles: find the best move</td>
  </tr>
</table>

- **Engines:** Stockfish 19 is included (adding your own UCI engine comes in a later version).
  The Engines page shows its options and a live engine log.
- Light and dark themes, board coordinates, sounds for moves, captures, castling, check and mate.
- **Updates from inside the app** (see below), with a backup of your data before each one.
- A local database with safe upgrades (see below).

## Download and install

Get the installer for your system from the
**[latest release](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest)**:

| System                                     | File to download                                  |
| ------------------------------------------ | ------------------------------------------------- |
| Android 10+, 64-bit ARM or x86             | the signed `…android.apk`                         |
| Windows 10 and 11                          | the `…x64-setup.exe` (or the `.msi`)              |
| macOS with Apple silicon (M1 and later)    | the `…aarch64.dmg`                                |
| macOS with an Intel processor              | the `…x64.dmg`                                    |
| Linux: Ubuntu 24.04+, Debian 13+, Mint 22+ | the `.deb`                                        |
| Linux: Fedora, openSUSE                    | the `.rpm`                                        |
| Linux: any other                           | the `.AppImage` (make it executable, then run it) |

Stockfish 19 is included; nothing else to install.

**The Windows and macOS installers lack paid certificates** (signing needs paid certificates; see
[docs/signing.md](docs/signing.md)), so your system warns you the first time you open the app:

- **Windows 10 and 11:** "Windows protected your PC" → **More info** → **Run anyway**.
  If Windows 11's Smart App Control is on, it blocks apps that are not signed.
- **macOS 15 Sequoia and later:** open the app once (macOS blocks it), then go to
  **System Settings → Privacy & Security**, scroll down, click **Open Anyway** and then **Open**.
- **macOS 14 and earlier:** Control-click the app → **Open** → **Open**.
- **Linux:** no warning.

**Check your download (optional).** The desktop release includes `SHA256SUMS.txt`. For the APK and the
Stockfish and Maia source archives, use `Android-SHA256SUMS.txt`. Compare it with `sha256sum <file>` (Linux), `shasum -a 256 <file>` (macOS) or
`Get-FileHash <file>` (Windows PowerShell). With the [GitHub CLI](https://cli.github.com) you
can also confirm that a desktop file was built by this repository's release workflow:

```bash
gh attestation verify <file> --repo Abhiraj-Tulsyan/eighth-rank
```

Your games and settings stay on your device, in one database file. Updating keeps them (a
verified backup is taken before any upgrade changes your data).

### Updates

From version 0.3.0, 8th Rank updates itself. When it starts (and you are online) it asks
GitHub whether a newer version is out; if one is, a dialog shows what is new with **Update
now** and **Later** (from 0.5.0; it waits until a game against the computer is over), and a
small notice stays at the bottom of the window. After **Later** that version is not offered in a
dialog again, except an update marked important, which fixes a serious problem: it is offered
at every start until you install it. **Settings → Updates** shows the same, and **Update now**
(or **Download and install** there) does the rest: the download is checked against 8th Rank's signature (anything that does not match is
refused), a verified backup of your data is made, the new version is installed, and **Restart
now** opens it. On Windows the app closes and reopens by itself. Installed with the
`-setup.exe` (for your user), nothing asks for an administrator password; installed with the
`.msi` (for all users), Windows asks for permission.

- **Linux:** the AppImage updates itself. The `.deb` and `.rpm` are updated by your system's
  package manager, which needs your administrator password, so for those the app shows the
  release page: download the new package and open it.
- **macOS:** move 8th Rank to Applications first; a copy opened from the disk image or straight
  from Downloads cannot replace itself (the app tells you).
- **Android:** the app from GitHub updates itself from version 0.9.9: press **Update**, and Android
  installs it (the first time it asks for your permission). The app from Google Play is updated by
  Google Play. The F-Droid build opens its F-Droid page for updates.
- **Coming from 0.1.0:** download the latest version once (above); after that, updates come
  from inside the app.
- **Privacy:** the check fetches one file, `latest.json`, from GitHub's release page. Nothing
  about you or your games is sent; GitHub sees the request like any web page visit. Switch off
  **Check for updates when 8th Rank starts** and 8th Rank never goes online by itself (you can
  still press **Check for updates**).

## Error reports

Every program has bugs, however carefully it is made and tested. When something goes wrong,
8th Rank shows you a report of the error and asks whether to send it; nothing is sent unless
you agree (each time, or once with "Send error reports automatically" in Settings). A report
becomes a public [issue labelled `error report`](https://github.com/Abhiraj-Tulsyan/eighth-rank/issues?q=label%3A%22error+report%22)
so it can be fixed. It holds only the error, the app's version and the kind of computer:
never your name, games, files or address, and no tracking of any kind. You see exactly what
is sent before it goes. [What a report holds and how it travels](docs/error-reports.md); the
relay that files it is open source too ([`workers/error-reports`](workers/error-reports)).

To tell us about a problem yourself, press **Report an issue** at the bottom of the menu: write
a title and what happened, and press Send. No GitHub account is needed. It becomes a public
[issue labelled `user report`](https://github.com/Abhiraj-Tulsyan/eighth-rank/issues?q=label%3A%22user+report%22)
holding your words, the app's version, your system and its processor type, nothing else (so
please write no personal details). Your address is never stored: to allow 3 reports a day from
one computer, the relay keeps a one-way code made from it for two days. To add screenshots,
**Open it on GitHub instead** opens GitHub's form with your words filled in (this needs a GitHub
account). [Details](docs/error-reports.md#report-an-issue).

Have an idea? **Request a feature**, just below, works the same way: write your idea and what it
would help you do, and press Send. It becomes a public issue labelled `user report` and
`enhancement`, with the same three facts about the app and nothing else, and counts towards the
same 3 a day. [Details](docs/error-reports.md#request-a-feature).

## Support 8th Rank

[Sponsor 8th Rank on GitHub](https://github.com/sponsors/Abhiraj-Tulsyan) with a one-time or
monthly contribution, or [buy me a coffee](https://buymeacoffee.com/abhiraj_tulsyan). Your
support helps cover the cost of running online games and live classes and keeps the chess
trainer free for students and teachers.

## Build from source

Requirements: [Node.js 24](https://nodejs.org) (see `.nvmrc`), [Rust](https://rustup.rs) (the version
is pinned in `rust-toolchain.toml`), and on Linux the
[Tauri system libraries](https://v2.tauri.app/start/prerequisites/).

```bash
corepack enable pnpm   # once
pnpm install
pnpm fetch-engines     # downloads Stockfish 19 (~81 MB) and verifies its checksum
pnpm tauri dev         # runs the app, reloading as you edit
pnpm tauri build       # builds an installer for your system
```

Linux: if `pnpm tauri dev` reports _"OS file watch limit reached"_, raise the limit once:
`echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-inotify.conf && sudo sysctl --system`

## Quality

Every change is tested on Windows, macOS and Linux ([CI](.github/workflows/ci.yml)):

| Command            | What it checks                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `pnpm test`        | Frontend: chess rules (including random legal games), engine layer, UI, settings, sounds                         |
| `pnpm test:rust`   | Backend: database, migrations, upgrades from every released version, backups, engine processes, IPC commands     |
| `pnpm e2e`         | The real UI in Chromium and WebKit, failing on any page error                                                    |
| `pnpm e2e:app`     | The built desktop app itself, in its real webview (WebKitGTK on Linux, WebView2 on Windows), with real Stockfish |
| `pnpm smoke`       | Starts the built app and checks database, engine and crash cleanup                                               |
| `pnpm update-test` | An old build updates itself to a new one (Windows, macOS, Linux): data kept, backup made, tampered files refused |
| `pnpm check`       | TypeScript, Biome, rustfmt, clippy                                                                               |

Coverage gates: the frontend engine layer stays at 100%, analysis and move feedback at 95%, and the
Rust backend at 90% or more. Chess rules are checked against published perft counts. `pnpm verify`
runs everything; `pnpm verify:docker` runs it all in a container with every tool installed.
Details: [docs/testing.md](docs/testing.md).

## Your data is safe across updates

All data lives in one SQLite file in your user folder. Updates never lose it:

- migrations only add, and released ones are checksum-locked;
- a verified backup is taken before any migration, and before an update is installed from
  inside the app;
- a failed migration rolls back completely;
- CI upgrades a saved database from every past version on every change, and checks on Windows,
  macOS and Linux that an update from inside the app installs, keeps your data and refuses a
  download that is not signed by 8th Rank.

### If a new version gives you trouble

Only the latest version is offered for download. If it gives you trouble, send an error report
or **Report an issue** from the app, or [open an issue](https://github.com/Abhiraj-Tulsyan/eighth-rank/issues): a fix
comes as an update. Your data is safe either way: a verified backup is taken before every update,
in the `backups` folder of your data folder (shown in **Settings → About**), named
`pre-update-<old>-to-<new>-<time>.db`. Every earlier version can still be built from its tag
(see [Build from source](#build-from-source)); an earlier version cannot open data saved by a
newer one, so put that backup back first: move `eighth-rank.db` (and `eighth-rank.db-wal` and
`eighth-rank.db-shm` if they are there) somewhere safe, then copy the backup to
`eighth-rank.db`. Games played after the update are only in the files you moved aside.

A Backups screen that does this for you is planned. Details:
[docs/database.md](docs/database.md).

## Built with

[Tauri 2](https://tauri.app) · [React](https://react.dev) · [Mantine](https://mantine.dev) ·
[chessground](https://github.com/lichess-org/chessground) and
[chessops](https://github.com/niklasf/chessops) from Lichess ·
[Stockfish](https://stockfishchess.org) · [SQLite](https://sqlite.org)

## Contributing

Contributions are welcome: code, testing, translations later, and chess knowledge for the lessons.
Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md).
To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

[GPL-3.0-or-later](LICENSE). Stockfish, chessground and chessops are GPL-3.0 as well. The
Maia-3 network is [AGPL-3.0](src-tauri/resources/maia3-5m-LICENSE.txt)
([how it was made](docs/maia.md)). The bundled data has its own licences: the lichess puzzles and opening names are CC0; the championship
games from the lichess broadcasts (the 2026 World Championship match, World Rapid and World Blitz
2024 and 2025) are [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and so is our
adapted copy of them ([src/features/learn/data/README.md](src/features/learn/data/README.md)). The
app lists everything it ships, with sources and licences, on its **Credits** page (the link in the
status bar).
