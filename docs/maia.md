# Maia, the human-like opponent

Maia-3 is a small neural network by the Computational Social Science Lab (CSSLab) of the
University of Toronto, trained on games people played on Lichess. For a position and a rating it
says how likely a player of that rating is to choose each move, and who usually wins from there.
It does not calculate moves ahead, so it cannot say which move is good. Stockfish does that:

| | Stockfish | Maia |
|---|---|---|
| The opponent's moves | Level 1 to 8 | A rating, 600 to 2600 in steps of 200 |
| Eval bar, engine lines, hints, move feedback, reviews | Always | Never |
| Analysis | Always | "What players play", off until switched on |

The two never stand in for each other. If Maia cannot answer, the game stays and the page says why.

## The file

| | |
|---|---|
| Network | Maia-3 5M: 11 MB on disk, about 32 MB of memory while loaded |
| Shipped as | `src-tauri/resources/maia3-5m.onnx`, SHA-256 `92b3634b7f5a045942deb04292ba7ccc48ccc72ad1e161014b700e37162b6f0c` |
| Made from | `maia3-5m.pt`, SHA-256 `ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f`, from [Hugging Face](https://huggingface.co/UofTCSSLab/Maia3-5M) at `b6559de2398d7140b985f28fd2c19fb5e47ddabe` |
| Its code | [CSSLab/maia3](https://github.com/CSSLab/maia3) at `1e13597c42d4858b7cfd7cfdae01e297263364b2` |
| Licence | AGPL-3.0, code and weights (its text ships beside the network) |

`scripts/maia/export.py` makes the file, always byte for byte the same. The network is unchanged:
it is written in the ONNX format with 16-bit numbers, which halves it. On the test positions the
largest change of a move's chance is 0.0006 and no first choice changes. 8-bit numbers would halve
it again, but they change moves.

**With every release**, attach the official `maia3-5m.pt` beside Stockfish's source: together with
`scripts/maia` it is the source the licence asks for.

## How it runs

`src-tauri/src/maia.rs` runs the network with `rten`, which is pure Rust: the same code on
Windows, both kinds of Mac, Linux and Android, with no library to ship and no need for AVX2. It
uses one thread and is loaded at its first use. `src/features/play/maia.ts` knows the rules of
chess: it sends the last eight positions and the legal moves, and draws the move.

- **Input:** 64 squares, 8 positions (the oldest first; the first one repeats while the game is
  shorter), 12 kinds of piece. Each position is seen by the side to move in it.
- **Output:** a score for each of 4,352 moves, turned into chances over the legal ones, and the
  chances of a loss, a draw and a win.
- `src-tauri/tests/fixtures/maia/reference.json` holds 20 positions answered by the original
  Python code (`scripts/maia/reference.py`). The Rust tests compare the chances with it, and the
  window's tests compare the positions and the legal moves sent.

## Choices, and what they rest on

Measured on 2026-12-27 with the original network.

- **Moves are drawn by their chances.** Always taking the likeliest move is about 300 Elo
  stronger, makes the ratings much alike, and repeats moves into draws.
- **The rating means "plays like people with this rating".** It is not a measured strength. Each
  step of 200 scored 63% to 75% against the one below it up to 1400 and from 1600 to 2000, 51%
  from 1400 to 1600, and 54% to 57% above 2000.
- **Weak at simple endings, as people are.** At 600 it mated with king and queen against king in 2
  of 20 games, at 2000 in 20 of 20.
- **It sees the past positions.** Its authors measured that it then predicts people's moves better
  (55.4% against 54.0%). It repeats the opponent's move about 7% of the time at ratings 600 to 1000
  with them, and 6% without.
- **The small network.** The larger ones (23M and 79M) scored 45% to 69% against it at the same
  rating, for four and fifteen times the size.
- **It waits 0.7 seconds** before it moves. The answer itself takes a few milliseconds.

## A newer Maia

Put its file through a script like `export.py`, make the reference table again with
`reference.py`, change the name and the hashes here and in `scripts/check-android.py`, and run the
tests. Saved games keep `"maia": <rating>` and the network's name in their setup, so old games
still open.
