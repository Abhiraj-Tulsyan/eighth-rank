# Maia, the human-like opponent

Maia-3 is a small neural network by the Computational Social Science Lab (CSSLab) of the
University of Toronto, trained on games people played on Lichess. For a position and a rating it
says how likely a player of that rating is to choose each move, and who usually wins from there.
It does not calculate moves ahead, so it cannot say which move is good. Stockfish does that:

| | Stockfish | Maia |
|---|---|---|
| The opponent's moves | Level 1 to 8 | A rating, 600 to 2600 in steps of 200 |
| Eval bar, hints, move feedback, reviews, Analysis | Always | Never |

The two never stand in for each other. If Maia cannot answer, the game stays and the page says why.

## The file

| | |
|---|---|
| Network | Maia-3 5M: 10.4 MB on disk, about 32 MB of memory while loaded |
| Shipped as | `src-tauri/resources/maia3-5m.onnx`, SHA-256 `6e3210e236b9281a993e363a00a94abde45b4a6387d688923a7f70f09222059d` |
| Made from | `maia3-5m.pt`, SHA-256 `ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f`, from [Hugging Face](https://huggingface.co/UofTCSSLab/Maia3-5M) at `b6559de2398d7140b985f28fd2c19fb5e47ddabe` |
| Its code | [CSSLab/maia3](https://github.com/CSSLab/maia3) at `1e13597c42d4858b7cfd7cfdae01e297263364b2` |
| Licence | AGPL-3.0, code and weights (its text ships beside the network) |

`scripts/maia/export.py` makes the file, always byte for byte the same. The network keeps its shape
and is not trained further: it is written in the ONNX format, and its numbers are rounded to 16
bits, which halves it. On the test positions the
largest change of a move's chance is 0.0007 and no first choice changes. 8-bit numbers would halve
it again, but they change moves.

The app checks the file's SHA-256 before it loads it: a damaged file is refused, and the page says
to install 8th Rank again.

**With every release**, attach the source the licence asks for: the official network, its code and
our script, in one file beside Stockfish's source, with its checksum. In an empty folder:

```sh
mkdir -p maia3-5m-source
curl -fL -o maia3-5m-source/maia3-5m.pt \
  https://huggingface.co/UofTCSSLab/Maia3-5M/resolve/b6559de2398d7140b985f28fd2c19fb5e47ddabe/maia3-5m.pt
echo "ba14208b2992d85502f5fb501934abf6aaaeb355e9f3fdf90e326911f562524f  maia3-5m-source/maia3-5m.pt" | sha256sum -c
git clone https://github.com/CSSLab/maia3 code
git -C code archive --prefix=maia3-5m-source/maia3/ 1e13597c42d4858b7cfd7cfdae01e297263364b2 | tar x
cp -r <repository>/scripts/maia maia3-5m-source/eighth-rank
cp <repository>/src-tauri/resources/maia3-5m-LICENSE.txt maia3-5m-source/LICENSE.txt
tar czf 8th.Rank_<version>_Maia-3-5M-source.tar.gz maia3-5m-source
sha256sum 8th.Rank_<version>_Maia-3-5M-source.tar.gz >> <folder of the Android files>/Android-SHA256SUMS.txt
```

## How it runs

`src-tauri/src/maia.rs` runs the network with `rten`, which is pure Rust: the same code on
Windows, both kinds of Mac, Linux and Android, with no library to ship and no need for AVX2. It
uses one worker thread for all questions (`RTEN_NUM_THREADS`, set in `startup_env.rs` and
`MainActivity.kt`) and is loaded at its first use. An answer that takes longer than 20 seconds
counts as a failure. `src/features/play/maia.ts` knows the rules of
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
- **It waits 0.7 seconds** before it moves. The answer itself takes about 10 milliseconds on a computer.

## A newer Maia

Put its file through a script like `export.py`, make the reference table again with
`reference.py`, change the hashes here and in `src-tauri/src/maia.rs`, and the name wherever
`git grep -E "maia3-5m|Maia-3 5M"` finds it (the installers, saved games and Credits too), and run
the tests. Saved games keep `"maia": <rating>` and the network's name in their setup, so old games
still open.

## Going back to 0.9.8

8th Rank 0.9.8 does not know Maia. Its Games list keeps Maia's name, but a Maia game opened there is
a game against Stockfish at level 3. Going on with it, or taking a move back in a finished one,
saves it so: back in a newer version it is a Stockfish game. Finish Maia games before going back to
0.9.8, and only look at them there.
