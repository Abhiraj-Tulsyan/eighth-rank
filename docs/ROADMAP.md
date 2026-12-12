# Roadmap

> **Name.** The project is called **8th Rank**: the rank where a pawn becomes a queen, which
> is also what the logo shows. Code identifiers can't start with a digit, so in code it is
> `eighth-rank` (repository, package, binary) and the app identifier is `org.eighthrank.chess`.
> The identifier decides where user data is stored, so it must never change after the first
> public release.

## Goal

The best open-source chess learning app: play, analyse and learn on your own
computer, with no account and no server.

## Principles

1. **Offline first.** Everything runs on the user's machine. There is no
   telemetry. If any is ever added, it must be opt-in.
2. **Any engine.** Stockfish ships with the app, and any UCI engine can be added.
3. **User data is never lost.** Upgrades, migrations and crashes must not
   destroy games or progress. See [database.md](database.md).
4. **Every feature ships with tests.** See [testing.md](testing.md).
5. **Desktop first** (Windows, macOS, Linux), then Android. iOS is undecided.

## Version 1

Each milestone ends with a working app and its own tests.

| Milestone | Contents | Status |
|---|---|---|
| **M1 Skeleton** | Repo, app shell, two-player board, Stockfish handshake, database with migration system and upgrade safety, all test layers, CI. See [milestones/M1.md](milestones/M1.md). | Done |
| **M2 Play the computer** | 8 strength levels, colour choice, take-back, resign, draws by rule, game-over card. Two-step hints, eval bar, engine lines (1–5, depth 5–40) with a line preview, move feedback (best to blunder). Autosave and resume, saved games list, retention in years. Free board, step through moves. Sounds for moves, captures, castling, check and mate. Real-app tests (WebKitGTK, WebView2), Docker test image. | Done |
| **M3 Game** | Move tree with side lines, PGN import, start from FEN, translation setup (i18n, English first) | Planned |
| **M4 Analysis** | Analysis board page, review a saved game with feedback for every move, best-move arrows, coach mode | Planned |
| **M5 Data** | Scheduled backups with rotation and restore | Planned |
| **M6 Polish** | Focus / full-screen board, themes and piece sets, keyboard shortcuts, installers, auto-update, a download website (GitHub Pages) with the latest release | Planned |

## After version 1 (order not decided)

- **Human-like opponents (Maia).** There are 9 levels from 1100 to 1900, each
  about 1.3 MB, under GPL-3.0. They run on the Lc0 engine. Lc0 publishes
  builds for Windows and (since v0.32.0) a universal macOS binary, but none for
  Linux, so CI would have to build it there. This would be an optional in-app
  download.
- **Leela (Lc0) at full strength.** An optional download for users with a GPU.
  Its networks are large and it is slow on a CPU.
- **Game review.** Inaccuracy, mistake and blunder labels, plus an accuracy
  score.
- **Puzzles.** The Lichess puzzle database (CC0, public domain), stored in a
  separate read-only `content/puzzles.db`. Attempts, puzzle rating and spaced
  repetition are stored in the user database. Puzzles from books can be
  shipped only if the book is in the public domain. Otherwise users import
  their own copies. Book collections are protected by copyright. *Shipped in
  0.3.0:* about 290,000 lichess puzzles by level, phase and theme; progress
  per level. *Shipped in 0.4.0:* your mistakes become your puzzles (the review
  after a game against the computer, puzzles from its turning points with the
  coach's reason, spaced repetition in Puzzles → My puzzles). Puzzle rating is
  still to come.
- **Learn section.** Basics, tactics by theme, checkmate patterns, openings
  (repertoire plus spaced repetition), endgames (practice against Stockfish),
  strategy. *Shipped in 0.3.0:* Board vision drills (squares, colours, piece
  moves, diagonals, piece distance) with saved progress, the lichess opening
  list (browse, search, practise a line), 14 standard endgame positions to
  play out against Stockfish, and the World Championship games from 1886 to
  2024. Next for Board vision: attack maps with blockers, the knight tour,
  checks and captures, the square of the pawn. *Done for the next release:*
  remember a position (put the pieces back from memory) and moves in your head
  (questions after opening moves read with the board covered, the number of
  moves growing as you get them right). *Shipped in 0.4.0:* Learn the basics, 16 interactive
  lessons on the rules (each piece, capturing, check, mate, castling, en
  passant, promotion, stalemate, draws), every step done on the board and
  every mistake explained with its FIDE article; progress kept in a setting.
  *Done for the next release:* the 2026 World Championship match (Sindarov – Gukesh, 13 games),
  so the World Championship games now run from 1886 to 2026; Learn → Championships with World
  Rapid and World Blitz 2024 and 2025 (every board, each result checked against the official one;
  2023 and earlier later, see src/features/learn/data/README.md); a Credits page in the status bar.
- **Safety view and a coach in plain words.** *Shipped in 0.4.0:* a switch next to the
  board marks your pieces that can be taken for free and draws the opponent's threats; after an
  inaccuracy or worse, one sentence says why (mate allowed or missed, a piece left hanging, a
  free piece not taken, a fork, pin, skewer, discovered attack or trapped piece, the back rank),
  from exact chess logic checked against the engine's line (`src/features/coach/`), also in the
  game review and My puzzles. Next: the threats confirmed by a short engine search.
- **Voice.** *Shipped in 0.3.0:* blindfold play by voice with local models on
  ONNX Runtime: Kokoro speaks, Cohere Transcribe 2.0 Nano listens, and
  misheard words are matched to the legal moves by sound. Still to come:
  listening on Intel Macs.
- **Several online games at once.** Planned, after the work on making online play robust: up
  to five live games at a time, a **Live games** list showing for each game whose move it is
  and both clocks, display names sent inside the encryption, and one voice call at a time.
- **Android.** Stockfish runs as a native library or WASM, behind the same
  engine interface.
- **Public website.** Next.js. It can reuse the app's design.

## Before the first public release

- [x] Final public name and app identifier: 8th Rank, `org.eighthrank.chess` (the identifier can never change afterwards).
- [x] Own app icon: half pawn, half queen (`src/assets/logo.svg`).
- [ ] A conduct contact address in CODE_OF_CONDUCT.md, and GitHub's social preview image set to `docs/assets/social-preview.png`.
- [ ] Third-party notices shipped in the app: Stockfish (GPL-3.0, with a link to
      the exact source we ship, as the GPL requires), chessground and chessops
      (GPL-3.0), the cburnett piece set (GPL-2.0-or-later), and Mantine, React
      and the other MIT/BSD libraries.
- [x] The GPL licence text inside the Linux packages (done in M1).
- [x] Checksums, GitHub build attestations and an ad-hoc macOS signature for every release.
- [ ] Code signing: an Apple Developer ID (macOS) and a Windows certificate
      (owner's steps in docs/signing.md).
- [x] Auto-update (Tauri updater plugin with a signing key): in 0.3.0, with a verified backup
  before each update and an end-to-end update test on all three systems.

## Decided against (for now)

- **Syzygy endgame tablebases.** Too large to download. Stockfish is
  strong enough for endgame practice. Decided 2026-12-10, and again for
  Learn → Theoretical draws (0.4.1): its moves are judged by Stockfish's
  evaluation, as the eval bar shows it, not by the 38.8 MB of tables its
  lessons would need.
- **Local HTTP server.** Security risks, port conflicts, problems on Android.
  The app uses Tauri's in-process channel instead. See
  [architecture.md](architecture.md).
- **Telemetry on by default.**

## Engine sizes (checked 2026-12-10)

| Engine | Size | Licence | Notes |
|---|---|---|---|
| Stockfish 19 | 81 MB download, 103 MB installed (the neural network is inside the binary) | GPL-3.0 | Bundled. Official builds for Windows, macOS, Linux and Android. |
| Stockfish.js lite (WASM) | about 1.7 MB | GPL-3.0 | Weaker. A possible fallback for web and Android. |
| Lc0 v0.32.1 | 23–32 MB (Windows CPU), up to 581 MB with CUDA DLLs. Android APK 39 MB. | GPL-3.0 | No official Linux build. v0.32.0 and v0.33.0-rc0 have a universal macOS binary (5.2 MB) |
| Maia 1 (1100–1900) | about 1.3 MB per level | GPL-3.0 | Needs Lc0 |
| Maia-2 / Maia-3 | – | MIT / AGPL-3.0 | Python. Maia-3 has a UCI wrapper but needs PyTorch. |
