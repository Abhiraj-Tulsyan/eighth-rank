# Learn data

## openings.tsv

The opening names, ECO codes and moves from lichess's
[chess-openings](https://github.com/lichess-org/chess-openings) repository
(files `a.tsv` … `e.tsv`, downloaded 2026-12-10), joined into one file with a
single header line. Columns: `eco`, `name`, `pgn`.

Licence: **CC0 1.0** (public domain dedication) by the lichess contributors.
No changes besides joining the five files.

To update: download `a.tsv` … `e.tsv` from the repository, then

```sh
(head -1 a.tsv; tail -qn +2 a.tsv b.tsv c.tsv d.tsv e.tsv) > openings.tsv
```

`openings.test.ts` checks every line replays legally from the starting
position.

## world-championships.pgn and world-championships.json

The games of the World Chess Championship matches from 1886 to 2026, the split
PCA and FIDE title matches of 1993–1996, and the title tournaments of 1948,
2005 and 2007, from the event files of [pgnmentor.com](https://www.pgnmentor.com/files.html)
("Events" → "World Championships", downloaded 2026-12-10).

pgnmentor.com has no file for the 2026 match (Sindarov – Gukesh, Geneva,
24 November to 10 December 2026) yet. Its 13 games come from the PGN export
of the official lichess broadcast, [FIDE World Chess Championship 2026](https://lichess.org/broadcast/fide-world-chess-championship-2026/qfkdt8mn)
(<https://lichess.org/api/broadcast/qfkdt8mn.pgn>, downloaded 2026-12-12),
saved as `WorldChamp2026-lichess.pgn` next to the pgnmentor.com files. Lichess
releases broadcast games under the [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
licence ([database.lichess.org](https://database.lichess.org/#broadcasts)),
which may be used in GPLv3 work. The broadcast spells Gukesh's name as on the
FIDE rating list, "Gukesh D"; it is written "Gukesh,D" as in the 2024 file,
so both matches name him the same way.

**Only the moves and basic headers are kept**: Event, Site, Date, Round,
White, Black, Result, and WhiteElo / BlackElo when known. Comments,
annotations, side lines and all other headers are left out. Game scores are
records of fact.

Two games that were never played are left out: 1972 game 2 (Fischer
forfeited) and 2006 game 5 (Kramnik forfeited).

`world-championships.json` lists the matches in the same order as the games
in the PGN file: year, title (the winner first; for a drawn match, or the
1984 match that ended without a result, the champion who kept the title
first) and number of games.

Both files are written by `scripts/build-wcc-games.mjs`, which replays every
game with chessops and refuses illegal moves:

```sh
node scripts/build-wcc-games.mjs <folder with the downloaded .pgn files>
```

`championships.test.ts` checks every game again with the app's PGN reader and
compares match scores with the published results (for 2026, also each game's
date, colours and result with FIDE's game reports on fide.com).

## checks-captures.tsv

The positions of the Board vision drill "Checks and captures": 500 starting
positions of lichess puzzles (the position after the opponent's first move,
so the side to move is the one solving), taken from the puzzle set the app
ships (`src-tauri/resources/puzzles.tsv.gz`, from the
[lichess puzzle database](https://database.lichess.org/#puzzles)). Columns:
`id` (the lichess puzzle id), `fen`, and `last` (the opponent's move just
played, in UCI, shown as the last move on the board).

Licence: **CC0 1.0** (public domain dedication) by lichess.org.

Kept: the side to move is not in check, it has 2 to 6 moves that give check
and 2 to 8 captures (a move counted once per from-to pair), 250 positions
with White to move and 250 with Black to move, each 20% opening, 50%
middlegame and 30% endgame puzzles, never the same placement twice, picked
by a fixed hash of the id. Written by

```sh
node scripts/select-checks-captures.mjs
```

`vision/checksCaptures.test.ts` checks every position again with the app's
own rules.
