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

Licence of this file: the 2026 games are an adapted copy of the lichess
broadcast and stay under **CC BY-SA 4.0** (changes: as for the other games, only
the moves and basic headers kept, and Gukesh's name as above); the
pgnmentor.com games keep their status (no licence stated, free to download,
game scores are records of fact). The app credits lichess on its Credits page
(the "Credits" link in the status bar).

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

## rapid-blitz/, rapid-blitz.json and rapid-blitz-changes.tsv

The games of the **FIDE World Rapid and World Blitz Championships of 2024 (New
York) and 2025 (Doha)**, open and women's, every board, from the official
[lichess broadcasts](https://lichess.org/broadcast) (each broadcast's PGN
export, `https://lichess.org/api/broadcast/<id>.pgn`, downloaded 2026-12-12).
One file per section, `rapid-blitz/<year>-<rapid|blitz>-<open|women>.pgn`, in
round and board order; the app loads a section only when it is opened.
`rapid-blitz.json` lists the editions, their sections (event, champion, number
of games) and each section's rounds with their number of games, in the order of
the games file.

**Licence: CC BY-SA 4.0.** Lichess releases broadcast games under the
[Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
licence ([database.lichess.org](https://database.lichess.org/#broadcasts),
"Broadcast games are released under the Creative Commons Attribution-ShareAlike
4.0 license"). These files are an adapted copy and are offered under the same
licence (section 3(b)); the app credits lichess, links the licence and says
what was changed on its Credits page (the "Credits" link in the status bar),
which CC BY-SA 4.0 §3(a)(2) allows ("by providing a URI or hyperlink to a
resource that includes the required information"). GPLv3 is a BY-SA-compatible
licence for BY-SA 4.0 material; the data stays under CC BY-SA 4.0 inside the
GPL program, as the CC0 files above keep theirs.

**What was changed** (written by `scripts/build-rapid-blitz.mjs`; every game
left out, cut or given the official result is a line of
`rapid-blitz-changes.tsv`):

- Only the moves and basic headers are kept, written the same way for every
  game of a section: Event ("FIDE World Rapid Championship 2025", "FIDE Women's
  World Blitz Championship 2024"…), Site (the city), Date (the day the round
  started, from the broadcast's round list, in the venue's time zone: a few
  games carry the date of another day), Round ("<round>.<board>"), White,
  Black, Result, and WhiteElo / BlackElo when known. Comments (clock times,
  engine evaluations), NAGs, side lines and all other headers are left out.
- **Every result is checked against the official one**: the pairings and
  results of each Swiss round on [chess-results.com](https://chess-results.com)
  (the tournaments' pairings and results site; 2025: tournaments 1313074 rapid
  open, 1313075 rapid women, 1313076 blitz open, 1313077 blitz women; 2024:
  1074690, 1074691, 1074692, 1074693), downloaded 2026-12-12. A game whose
  result is not the official one is left out unless its final position decides
  the result by the Laws (none did). Every shipped Swiss game has the official
  result. Knockout and play-off games are not on chess-results.com; their
  results are checked against FIDE's reports in `rapidBlitz.test.ts`.
- **Boards are the official ones.** The broadcasts' own board numbers are not
  always right: 2024's join two or three relay feeds that each number their
  boards from 1, and in 2025 forty boards a round carry the numbers of others
  (the broadcast's "1.85" is the official board 69). Knockout and play-off
  games are numbered in the order lichess lists them.
- Boards with **no moves** are left out: forfeits, and boards whose moves were
  not relayed (13).
- **Moves recorded after a dead position are cut** (36 games, all draws): the
  Laws (5.2.2) end the game at a dead position, and the app reads a record that
  way; most are the kings put back in the centre after the game ("Ke4", "Ke5").
- Results and moves are otherwise not changed.

The build refuses (lists every problem and writes nothing) an edition with the
same game twice, an illegal move, a game that does not start from the initial
position, a checkmate with another result, an unknown result or round name, a
player with two names, a Swiss game missing from the official pairings, a
game that goes on after a dead position with a decisive result, or more than 1%
of its games left out. So a year that needs more cleaning cannot slip in.

**Games per section** (as the build reported them on 2026-12-12):

| Section | In the broadcast | Shipped | Left out: no moves | Left out: not the official result | Cut after a dead position | Official board differs from the broadcast's | Players |
|---|---|---|---|---|---|---|---|
| 2025 rapid, open | 1,586 | 1,584 | 1 | 1 | 5 | 520 | 247 |
| 2025 rapid, women | 772 | 772 | 0 | 0 | 4 | 0 | 141 |
| 2025 blitz, open | 2,395 | 2,391 | 1 | 3 | 9 | 760 | 252 |
| 2025 blitz, women | 1,061 | 1,061 | 0 | 0 | 2 | 0 | 140 |
| 2024 rapid, open | 1,161 | 1,152 | 6 | 3 | 8 | 563 | 180 |
| 2024 rapid, women | 605 | 604 | 0 | 1 | 0 | 308 | 110 |
| 2024 blitz, open | 1,238 | 1,232 | 4 | 2 | 8 | 610 | 188 |
| 2024 blitz, women | 619 | 618 | 1 | 0 | 0 | 319 | 108 |

9,414 games: 7.49 MB of text, 2.02 MB brotli (quality 9, as Tauri compresses
the app's files) or 2.51 MB gzip -9.

Left out for their result: 2024 rapid open round 10, boards 59 and 60 (the
broadcast has the two games the other way round: official 59 Escobar Forero –
Chirila 0-1, 60 Sardana – Grebnev ½-½, while the broadcast's board 59 ends
½-½ and its board 60 0-1); 2024 rapid open round 7 board 27, 2024 blitz open
round 6 board 94 and round 10 board 46, 2025 rapid open round 5 board 87 and
2025 blitz open round 10 board 125 and round 18 board 103 (officially a
forfeit, "+ - -" or "- - +", though the broadcast has moves); 2024 women's
rapid round 6 board 14 (Zhao Xue – Sargsyan: broadcast 0-1, official 1-0);
2025 blitz open round 5 board 86 (Keymer – Khubukshanov: broadcast 0-1,
official ½-½).

**Checked against FIDE's own PGN files** (event sites, "PGN File Rapid / Blitz";
no licence, so a check, never a source): of the 9,414 games shipped, 9,413 are
in FIDE's files; none has another result except 2025 blitz open round 17 boards
121 and 122 (Ahmad – Berend, Ashwath Kaushik – Al-Kuwari), where FIDE's file
has both results the other way round and the official results
([round 17](https://s2.chess-results.com/tnr1313076.aspx?lan=1&art=2&rd=17))
agree with the broadcast; 8,705 have the same moves; 704 are shorter in FIDE's
file (its relay stopped earlier, or recorded an illegal "move" where lichess
has none: 230 of FIDE's games have one); one is longer; three have another
move: 2025 rapid open round 2 board 8 (move 21…, lichess Nfd5, FIDE Nbd5),
2024 blitz open round 9 board 4 (move 27…, lichess Rxd4, FIDE Rd6) and 2024
women's blitz round 10 board 5 (move 91, lichess Ke6, FIDE Ke4). The broadcast
is kept in those three.

**Champions** (as FIDE's reports name them; never worked out from the scores,
as play-offs and knockouts decide some):

- 2025 rapid: Magnus Carlsen; Aleksandra Goryachkina, after a play-off with Zhu
  Jiner ([FIDE](https://www.fide.com/carlsen-and-goryachkina-take-world-rapid-titles-in-doha/)).
- 2025 blitz: Magnus Carlsen; Bibisara Assaubayeva
  ([FIDE](https://www.fide.com/magnus-carlsen-and-bibisara-assaubayeva-win-world-blitz-crowns/)).
- 2024 rapid: Volodar Murzin; Humpy Koneru
  ([FIDE](https://www.fide.com/volodar-murzin-and-humpy-koneru-new-fide-world-rapid-champions/)).
- 2024 blitz: Magnus Carlsen and Ian Nepomniachtchi, a shared title; Ju Wenjun
  ([FIDE](https://www.fide.com/world-blitz-championship-carlsen-nepomniachtchi-share-gold-ju-wenjun-triumphs-in-womens-blitz/)).

FIDE's 2025 blitz report says Carlsen beat Caruana "2.5–1.5" in their
semi-final, game 4 being a draw; the broadcast and FIDE's own PGN file both have
game 4 as a win for Carlsen (38.Qxd3+, 1-0), 3–1. The tests check the final and
the other semi-final, not this score.

**Left out for now, to come later:**

- **2023** (Samarkand): FIDE's official results for every round
  ([results.fide.com](https://results.fide.com/wrbc2023/resultswrbc2023.php?section=57))
  disagree with the broadcast in 36 games (rapid open 9, rapid women 6, blitz
  open 16, blitz women 5; three of them have no result in the broadcast), two
  blitz games end in checkmate with the opposite result in their header,
  Dubov – Nepomniachtchi (blitz round 11) is the double forfeit 0-0, the first
  rapid round's relay writes 11 players' names another way and has no board
  numbers, and 22 blitz games of rounds 9 and 10 sit on other boards. The
  build refuses it as it is.
- **2022** (Almaty): 481 duplicate games (open blitz rounds 1–12 are in both the
  upper- and lower-boards broadcasts) and 180 games with an illegal move,
  measured 2026-12-12.
- **2021** (Warsaw): about 290 games missing from the broadcast, and illegal
  moves in 223.
- **2019** (Moscow): on lichess for the open sections only, one broadcast per
  round, not checked; the women's sections are not there.
- 2020 was not held; 2012–2018 have no source with clear terms.

To update, with a cache folder outside the repository (it is never committed;
the lichess and chess-results.com pages are downloaded into it the first time,
one request at a time):

```sh
node scripts/build-rapid-blitz.mjs <cache folder> [--fide <folder with FIDE's unzipped PGN files>]
```

`rapidBlitz.test.ts` checks every game again: it replays with chessops and with
the app's PGN reader, keeps only the basic headers, has the counts above, and
the champions' results add up to FIDE's reports.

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
