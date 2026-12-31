# Roadmap

> **Name.** The project is called **8th Rank**: the rank where a pawn becomes a queen, which
> is also what the logo shows. Code identifiers can't start with a digit, so in code it is
> `eighth-rank` (repository, package, binary) and the app identifier is `org.eighthrank.chess`.
> The identifier decides where user data is stored, so it must never change.

## Goal

The best open-source chess learning app: play, analyse and learn on your own computer, with
no account, and play a friend online when you want to.

## Principles

1. **Offline first.** Games against the computer, analysis and practice run locally. Online games, calls and Sessions need internet access. There is no
   telemetry; error reports are sent only when you choose to.
2. **Private online play.** No accounts. Games and chat with a friend go through a small relay
   that only passes them on; calls go through Cloudflare Realtime. All of it is encrypted end
   to end, so neither can read or hear it, and nothing is recorded.
3. **Any engine.** Stockfish and Maia ship with the app; adding any UCI engine is planned.
4. **Your data is never lost.** Upgrades, migrations and crashes must not destroy games or
   progress; a backup is made before every update. See [database.md](database.md).
5. **Free.** Nothing is ever paid; donations help the project and unlock nothing.
6. **Every feature ships with its tests**, including tests of the real app on every system.
   See [testing.md](testing.md).
7. **Desktop first** (Windows, macOS, Linux), then Android.

## What 8th Rank does today

The [latest installers are on GitHub](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest). Release
details are in the [CHANGELOG](../CHANGELOG.md).

| Version | What it brought |
|---|---|
| **0.1.0** | Play Stockfish at 8 levels, a free board, two players on one board, an analysis board with engine lines and an eval bar, move feedback from best to blunder, saved games, sounds, a local database that upgrades safely. |
| **0.3.0** | Updates from inside the app, with a backup first. 250,000+ chess puzzles by level and theme. Learn: board vision drills, the opening list, endgames to play out, the World Championship games. Blindfold mode, and moves spoken and heard, with voice models that run on your computer. |
| **0.3.1, 0.3.2** | Error reports you choose to send; a faster, steadier connection for updates. |
| **0.4.0** | Learn the basics (16 lessons on the rules, done on the board). Your mistakes become your puzzles, with spaced repetition. The safety view, and a coach that says in plain words why a move was a mistake. A review offered after each game. |
| **0.4.1** | Learn in the menu: tactics and mates, checks and captures, remember a position, moves in your head, theoretical draws. |
| **0.5.0** | A clear update dialog, critical updates, and play a friend on one computer, with clocks. |
| **0.6.0** | **Play a friend online**: a code to share, end-to-end encrypted, no account; chat. Try moves on a Theoretical draws question; Report an issue. |
| **0.7.0** | **Voice calls** in online games (echo cancelling, reconnects by itself, your choice of microphone and speaker). The board checked after every online move. Create your own puzzles. The 2026 World Championship match; World Rapid and Blitz. Request a feature; required updates; a Credits page. |
| **0.8.0** | **Play online chess with up to ten friends at once**: one game with each, the others in view and live, "Next: your move", and a red phone when a friend calls in another game. **Talk to one friend at a time**, with Voice off and Voice on. Each online game has an id both computers share. Games: search by name or id. |
| **0.8.1** | **Parallel view**: every online game a board you can play on, side by side. A board waiting for your move glows until you look at it; the arrow keys step through an online game's moves. |
| **0.8.2** | Parallel view resizes the boards to fit the available space. |
| **0.8.3** | Local time for the online budget reset and a fix for the ten-game badge. |
| **0.8.4** | Optional display names in online games, game history and search. |
| **0.9.0** | Teacher-led Sessions for up to ten students. Free and Proper boards, colour assignments, private timed puzzles, a live scoreboard, group chat and teacher–student messages. |
| **0.9.2** | Android with Stockfish 19, online play and student access to Sessions. Scores survive departures for the duration of the class. |
| **0.9.6** | **Sessions for up to 25 students.** Analysis marks every move, also the ones you step past quickly. The first Puzzles tab is called Puzzles. |
| **0.9.7** | The engine fits each device: threads and memory for the computer or phone it runs on, and a time limit on every analysis search. On a computer, analysis starts at depth 15. |
| **0.9.8** | The engine starts quickly again on a busy computer. |
| **0.9.9** | **Maia**, a computer opponent that plays like people, from 600 to 2600. The Android app from GitHub updates itself. Saved games, updates and online results are safer. |
| **1.0.1** | The coach gives a reason for more mistakes, with the moves that show it. Computer levels in order, each stronger than the one below. Notices of online games on every page. Back works on Android. Analysis asks before your moves are lost. |

## Next

- **Voice for live teaching sessions.** Sessions currently use text chat.
  One-to-one voice calls are already available in Online games.
- **Your games from Chess.com and Lichess**, imported to review and turn into puzzles.
- **Leela** at full strength, as an optional download.
- **Progress**: a rating estimate, accuracy over time, your strong and weak themes, a puzzle
  rating.
- **Openings by idea**, and practising your own repertoire with spaced repetition.
- **Endgame methods**, step by step (the queen and rook mates first).
- **More ways to install**: Flathub, winget, Homebrew, AUR.

## Open items

- [ ] Signed installers: a Windows certificate (SignPath Foundation) and macOS notarization
      (owner's steps in [signing.md](signing.md)).
- [ ] A conduct contact address in CODE_OF_CONDUCT.md, and GitHub's social preview image set to
      `docs/assets/social-preview.png`.

## Decided against (for now)

- **Syzygy endgame tablebases.** Too large to download. Stockfish is strong enough for
  endgame practice, and Learn → Theoretical draws judges moves by Stockfish's evaluation.
- **A local HTTP server.** Security risks, port conflicts, problems on Android. The app uses
  Tauri's in-process channel instead. See [architecture.md](architecture.md).
- **Telemetry on by default.**
- **Peer-to-peer online play.** It would show each player's address to the other and fails
  behind many home and mobile networks; games go through the relay instead.

## Engine sizes (checked 2026-12-10)

| Engine | Size | Licence | Notes |
|---|---|---|---|
| Stockfish 19 | 81 MB download, 103 MB installed (the neural network is inside the binary) | GPL-3.0 | Bundled. Official builds for Windows, macOS, Linux and Android. |
| Stockfish.js lite (WASM) | about 1.7 MB | GPL-3.0 | Weaker. A possible fallback for web and Android. |
| Lc0 v0.32.1 | 23–32 MB (Windows CPU), up to 581 MB with CUDA DLLs. Android APK 39 MB. | GPL-3.0 | No official Linux build. v0.32.0 and v0.33.0-rc0 have a universal macOS binary (5.2 MB) |
| Maia 1 (1100–1900) | about 1.3 MB per level | GPL-3.0 | Needs Lc0 |
| Maia-3 5M | 10.4 MB, about 32 MB of memory | AGPL-3.0 | Bundled. Runs in the app itself, see [maia.md](maia.md). |
| Maia-2 | – | MIT | Python, needs PyTorch. |
