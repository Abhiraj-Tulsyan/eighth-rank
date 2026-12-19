/**
 * Chess.com as the tests see it: a player and their games in the shapes
 * Chess.com's API gives them (https://www.chess.com/news/view/published-data-api),
 * after Rust has read them (src-tauri/src/chesscom.rs).
 */
import type {
  ChesscomGame_Serialize as ChesscomGame,
  ChesscomLookup_Serialize as ChesscomLookup,
} from "@/lib/bindings";

/** A live game's PGN as Chess.com gives it (headers, the clock after each move). */
export const SCHOLARS_MATE = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.11.20"]
[Round "-"]
[White "Erik"]
[Black "Mira"]
[Result "1-0"]
[Timezone "UTC"]
[ECO "C20"]
[ECOUrl "https://www.chess.com/openings/Kings-Pawn-Opening-Wayward-Queen-Attack"]
[UTCDate "2026.11.20"]
[UTCTime "11:49:12"]
[WhiteElo "1301"]
[BlackElo "1288"]
[TimeControl "180+2"]
[Termination "Erik won by checkmate"]
[Link "https://www.chess.com/game/live/150000001"]

1. e4 {[%clk 0:03:01.9]} 1... e5 {[%clk 0:03:01.2]} 2. Qh5 {[%clk 0:03:02.6]} 2... Nc6 {[%clk 0:03:00.1]} 3. Bc4 {[%clk 0:03:03.3]} 3... Nf6 {[%clk 0:02:58.3]} 4. Qxf7# {[%clk 0:03:03.7]} 1-0
`;

/** When that game ended: 2026-11-20 11:50:03 UTC. */
export const SCHOLARS_MATE_END = Date.UTC(2026, 10, 20, 11, 50, 3);

export function chesscomGame(over: Partial<ChesscomGame> = {}): ChesscomGame {
  return {
    url: "https://www.chess.com/game/live/150000001",
    sourceId: "live/150000001",
    pgn: SCHOLARS_MATE,
    timeControl: "180+2",
    timeClass: "blitz",
    rules: "chess",
    rated: true,
    startTime: null,
    endTime: SCHOLARS_MATE_END,
    white: { username: "Erik", rating: 1301, result: "win" },
    black: { username: "Mira", rating: 1288, result: "checkmated" },
    accuracies: { white: 91.5, black: 40.25 },
    eco: "https://www.chess.com/openings/Kings-Pawn-Opening-Wayward-Queen-Attack",
    ...over,
  };
}

/** The account "Erik" (Chess.com's player id 41474230), with that game as the latest. */
export function erikLookup(over: Partial<ChesscomLookup> = {}): ChesscomLookup {
  return {
    player: {
      accountId: "41474230",
      username: "Erik",
      name: "Erik Allebest",
      avatar: null,
      country: "US",
      title: null,
      joined: Date.UTC(2007, 4, 7),
      lastOnline: Date.UTC(2026, 11, 18),
      ratings: { rapid: 1492, blitz: 1301, bullet: null, daily: 1028 },
      status: "premium",
    },
    latest: chesscomGame(),
    recent: over.latest === null ? [] : [over.latest ?? chesscomGame()],
    ...over,
  };
}

/**
 * Erik's games on Chess.com, oldest first: the latest one when he connects (Scholar's mate, ended
 * at `first`), and two he finishes a day and two days later: a rapid game he wins with Black, and a
 * Chess960 game (8th Rank keeps standard chess only).
 */
export function chesscomArchive(first = SCHOLARS_MATE_END): ChesscomGame[] {
  const day = 86_400_000;
  return [
    chesscomGame({ endTime: first }),
    chesscomGame({
      url: "https://www.chess.com/game/live/150000002",
      sourceId: "live/150000002",
      pgn: `[Event "Live Chess"]\n[Site "Chess.com"]\n[White "Mira"]\n[Black "Erik"]\n[Result "0-1"]\n[UTCDate "2026.11.21"]\n[UTCTime "18:00:00"]\n[TimeControl "600"]\n\n1. d4 {[%clk 0:09:58]} 1... d5 {[%clk 0:09:57]} 2. c4 {[%clk 0:09:50]} 2... e6 {[%clk 0:09:49]} 0-1\n`,
      timeControl: "600",
      timeClass: "rapid",
      endTime: first + day,
      white: { username: "Mira", rating: 1450, result: "resigned" },
      black: { username: "Erik", rating: 1492, result: "win" },
      accuracies: null,
      eco: "https://www.chess.com/openings/Queens-Gambit-Declined",
    }),
    chesscomGame({
      url: "https://www.chess.com/game/live/150000003",
      sourceId: "live/150000003",
      rules: "chess960",
      endTime: first + 2 * day,
    }),
  ];
}

/**
 * A real daily game from a thematic tournament (Chess.com, erik's archive for December 2009,
 * https://www.chess.com/game/daily/29737402): it starts from a set-up position with Black to move
 * (the King's Gambit, 1. e4 e5 2. f4), and its CurrentPosition header is Chess.com's own record of
 * where it ended.
 */
export const THEMATIC_DAILY: ChesscomGame = {
  url: "https://www.chess.com/game/daily/29737402",
  sourceId: "daily/29737402",
  pgn: `[Event "Kings Gambit Thematic Tournament - Round 3"]
[Site "Chess.com"]
[Date "2009.11.29"]
[White "erik"]
[Black "Gileslewey"]
[Result "0-1"]
[SetUp "1"]
[FEN "rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR b KQkq f3 1 2"]
[CurrentPosition "rnbqk2r/ppp2p2/8/3pPnbp/3P1pp1/3Q4/PPPNB1P1/R1B2KNR w kq - 7 12"]
[ECO "C39"]
[UTCDate "2009.11.29"]
[UTCTime "01:34:38"]
[TimeControl "1/259200"]
[Termination "Gileslewey won by resignation"]

2... exf4 3. Nf3 g5 4. h4 g4 5. Ng1 d5 6. Be2 h5 7. e5 Be7 8. d4 Bxh4+ 9. Kf1 Bg5 10. Qd3 Ne7 11. Nd2 Nf5 0-1
`,
  timeControl: "1/259200",
  timeClass: "daily",
  rules: "chess",
  rated: true,
  startTime: 1_259_458_478_000,
  endTime: 1_259_824_890_000,
  white: { username: "erik", rating: 1924, result: "resigned" },
  black: { username: "Gileslewey", rating: 1921, result: "win" },
  accuracies: null,
  eco: "https://www.chess.com/openings/Kings-Gambit-Accepted-Kings-Knight-Gambit-3...g5-4.h4-g4",
};
