# lichess-2013-01-analysed.ndjson.gz

All 518 games with Stockfish analysis among the 121,332 rated standard games of
January 2013 in the [lichess open database](https://database.lichess.org/)
(`lichess_db_standard_rated_2013-01.pgn.zst`), released under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/). They were downloaded
again on 2026-12-10 from the lichess API as JSON with lichess's analysis
(`POST /api/games/export/_ids?evals=true`, `Accept: application/x-ndjson`).

Each game's `analysis` has one entry per move: the evaluation after it (`eval`
in centipawns or `mate`, from White's side) and, when lichess's engine preferred
another move, that move (`best`), its line (`variation`) and, if the move lost
enough, lichess's mark (`judgment`: Inaccuracy, Mistake or Blunder). Lichess
judges a move only when it has such a better line
([lila Analysis.scala](https://github.com/lichess-org/lila/blob/master/modules/tree/src/main/Analysis.scala):
`info.hasVariation.so(Advice(prev, info))`).

Used by `../lichessDataset.test.ts` to check our move feedback against lichess's.
