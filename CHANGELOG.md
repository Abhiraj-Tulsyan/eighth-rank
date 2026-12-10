# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org).

## [Unreleased]

### Added (milestone M2: play the computer)

- **Play Stockfish** at eight levels, as White, Black or a random colour. Take back, resign,
  draws by threefold repetition and the 50-move rule, and a card over the board saying who won.
- **A free board** as the start screen: move any piece for either side.
- **Learning tools in games:**
  - a two-step hint (which piece, then where);
  - an eval bar;
  - engine lines (1–5 lines, depth 5–40), each of which can be played through on a greyed board;
  - step back and forward through the moves.
- **Move feedback:** your moves are marked best, excellent, good, inaccuracy, mistake or blunder
  by how much they change your winning chances (chess.com's bands, lichess's curve and mate
  rules). Each move is judged once, at depth 14, so marks never flicker.
- **Saved games:** autosave, the unfinished game resumes at startup, and a Games page to
  continue, copy as PGN or delete. Finished games can be kept for 1–10 years or forever.
- **Sounds** for moves, captures, castling, check and checkmate.
- **Tests:**
  - perft reference counts and FIDE rule edge cases;
  - real-app tests that drive the built app in WebKitGTK and WebView2 with real Stockfish;
  - CI on every push and pull request;
  - `pnpm verify:docker` runs the whole suite in a container.

### Changed

- The synthesized sound effects from M1 were replaced by recorded sounds.

### Added (milestone M1: skeleton)

- **Board for two players:**
  - clicking or dragging, with only legal moves allowed;
  - castling, en passant, and promotion with a piece picker;
  - check, checkmate, stalemate and insufficient-material detection;
  - a move list in standard notation;
  - flip board and new game.
- **Stockfish 19 bundled.** It is downloaded with checksum verification, started by the Rust
  backend and connected over UCI. The Engines page lists the engine's options and a live log.
- **Local SQLite database** with forward-only, checksum-locked migrations, a verified backup
  before any migration, and refusal to open data from a newer version.
- **Settings** for the colour scheme (system, light or dark), board coordinates and sound, all
  stored in the database.
- **Original sound effects** synthesized from code (move, capture, castle, check, promotion and
  game end), with volume control and previews.
- **The 8th Rank logo** (half pawn, half queen) and app icons for every platform.
- **Tests and CI:**
  - frontend tests with coverage gates;
  - Rust tests, including upgrades from every released schema and IPC-level command tests;
  - end-to-end tests in Chromium and WebKit;
  - a smoke test of the built app;
  - CI on Windows, macOS and Linux, plus release builds from tags.
