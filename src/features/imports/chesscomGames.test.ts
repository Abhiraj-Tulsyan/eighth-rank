import { describe, expect, it } from "vitest";
import { newGame } from "@/features/game/game";
import { gameFromPgn } from "@/features/game/pgn";
import { chesscomGame, SCHOLARS_MATE, SCHOLARS_MATE_END, THEMATIC_DAILY } from "@/test/chesscomFixtures";
import {
  chesscomDetails,
  chesscomResult,
  convertGames,
  outcomeFor,
  startOf,
  toImportedGame,
} from "./chesscomGames";

const END = SCHOLARS_MATE_END;

describe("a Chess.com game as 8th Rank keeps it", () => {
  it("is a finished game for analysis with its moves, result, ending and what Chess.com says", () => {
    const imported = toImportedGame(chesscomGame(), "erik");
    expect(imported).toEqual({
      input: {
        id: null,
        status: "finished",
        mode: "analysis",
        white: "Erik",
        black: "Mira",
        engineSetupJson: expect.any(String),
        startFen: null,
        pgn: SCHOLARS_MATE,
        result: "1-0",
        termination: "Checkmate — White wins",
        plyCount: 7,
      },
      sourceId: "live/150000001",
      startTime: Date.UTC(2026, 10, 20, 11, 49, 12),
      endTime: END,
    });
    expect(chesscomDetails(imported?.input.engineSetupJson)).toEqual({
      source: "chesscom",
      url: "https://www.chess.com/game/live/150000001",
      playerColor: "white",
      timeClass: "blitz",
      timeControl: "180+2",
      rated: true,
      whiteRating: 1301,
      blackRating: 1288,
      accuracies: { white: 91.5, black: 40.25 },
      opening: null,
    });
  });

  it("names its opening with the namer it is given", () => {
    const imported = toImportedGame(
      chesscomGame(),
      "erik",
      (game) => `opening after ${game.moves.length} plies`,
    );
    expect(chesscomDetails(imported?.input.engineSetupJson)?.opening).toBe("opening after 7 plies");
  });

  it("knows which side the account played, in any case, and neither when the names differ", () => {
    const side = (username: string) =>
      chesscomDetails(toImportedGame(chesscomGame(), username)?.input.engineSetupJson)?.playerColor;
    expect(side("ERIK")).toBe("white");
    expect(side("mira")).toBe("black");
    expect(side("someone_else")).toBeNull();
  });

  it("keeps a game from a set-up position with its start", () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const pgn = `[SetUp "1"]\n[FEN "${fen}"]\n[Result "1/2-1/2"]\n\n1. Kd2 Kd8 1/2-1/2\n`;
    const imported = toImportedGame(
      chesscomGame({
        pgn,
        white: { username: "Erik", rating: null, result: "agreed" },
        black: { username: "Mira", rating: null, result: "agreed" },
      }),
      "erik",
    );
    expect(imported?.input.startFen).toBe(fen);
    expect(imported?.input.plyCount).toBe(2);
  });

  it("leaves out variants, moves it cannot read and results it does not know", () => {
    expect(toImportedGame(chesscomGame({ rules: "chess960" }), "erik")).toBeNull();
    expect(toImportedGame(chesscomGame({ rules: "crazyhouse" }), "erik")).toBeNull();
    expect(toImportedGame(chesscomGame({ pgn: "1. e4 e5 2. Ke3 *" }), "erik")).toBeNull();
    expect(
      toImportedGame(
        chesscomGame({
          white: { username: "Erik", rating: 1, result: "agreed" },
          black: { username: "Mira", rating: 1, result: "repetition" },
        }),
        "erik",
      ),
    ).toBeNull();
  });
});

describe("the result and ending from Chess.com's result codes", () => {
  const game = gameFromPgn("1. e4 e5 *");
  it.each([
    ["win", "checkmated", "1-0", "Checkmate — White wins"],
    ["resigned", "win", "0-1", "White resigned — Black wins"],
    ["timeout", "win", "0-1", "White ran out of time — Black wins"],
    ["win", "timeout", "1-0", "Black ran out of time — White wins"],
    ["abandoned", "win", "0-1", "White abandoned the game — Black wins"],
    ["win", "kingofthehill", "1-0", "White wins"],
    ["agreed", "agreed", "1/2-1/2", "Draw agreed"],
    ["repetition", "repetition", "1/2-1/2", "Threefold repetition — draw"],
    ["stalemate", "stalemate", "1/2-1/2", "Stalemate — draw"],
    ["insufficient", "insufficient", "1/2-1/2", "Insufficient material — draw"],
    ["50move", "50move", "1/2-1/2", "50-move rule — draw"],
  ])("%s / %s: %s, %s", (white, black, result, termination) => {
    expect(chesscomResult(white, black, game)).toEqual({ result, termination });
  });

  it("a draw on time against too little material: the side to move ran out (FIDE 6.9)", () => {
    // White (king and rook) to move, and out of time; Black has a bare king and cannot checkmate.
    const whiteFlags = gameFromPgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/R7/4K3 w - - 0 1"]\n\n*');
    expect(chesscomResult("timevsinsufficient", "timevsinsufficient", whiteFlags)).toEqual({
      result: "1/2-1/2",
      termination: "White ran out of time, but Black cannot checkmate — draw",
    });
    // The same with colours swapped: Black to move with king and rook, White a bare king.
    const blackFlags = gameFromPgn('[SetUp "1"]\n[FEN "4K3/8/8/8/8/8/r7/4k3 b - - 0 1"]\n\n*');
    expect(chesscomResult("timevsinsufficient", "timevsinsufficient", blackFlags)?.termination).toBe(
      "Black ran out of time, but White cannot checkmate — draw",
    );
  });

  it("no result for codes that say none, or that contradict each other", () => {
    expect(chesscomResult("lose", "lose", newGame())).toBeNull();
    expect(chesscomResult("agreed", "stalemate", newGame())).toBeNull();
    expect(chesscomResult("", "", newGame())).toBeNull();
    expect(chesscomResult("win", "win", newGame()), "both won").toBeNull();
    expect(chesscomResult("win", "agreed", newGame()), "a win against a draw").toBeNull();
    expect(chesscomResult("repetition", "win", newGame())).toBeNull();
    // Names an object has by itself are no result codes.
    expect(chesscomResult("toString", "toString", newGame())).toBeNull();
    expect(chesscomResult("win", "constructor", newGame())?.termination).toBe("White wins");
    // A game Chess.com aborted has no result (its PGN says "*"): it is left out.
    expect(chesscomResult("aborted", "aborted", newGame())).toBeNull();
  });
});

describe("a real game from a set-up position", () => {
  it("starts where Chess.com says, ends where Chess.com says, with its result", () => {
    const imported = toImportedGame(THEMATIC_DAILY, "erik");
    // The FEN header (Black to move after 1. e4 e5 2. f4) and 19 plies, 2... exf4 to 11... Nf5.
    // The header names f3 for en passant after any two-square move; no black pawn can take there,
    // so it is the same position without it (FIDE Laws 9.2.2.2), which is how 8th Rank writes it.
    expect(imported?.input.startFen).toBe("rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR b KQkq - 1 2");
    expect(imported?.input.plyCount).toBe(19);
    expect(imported?.input).toMatchObject({ result: "0-1", termination: "White resigned — Black wins" });
    expect(chesscomDetails(imported?.input.engineSetupJson)?.playerColor).toBe("white");
    // Chess.com's own record of the final position (its CurrentPosition header): the same pieces,
    // side to move, castling and en passant.
    const header = /\[CurrentPosition "([^"]+)"\]/.exec(THEMATIC_DAILY.pgn)?.[1] ?? "";
    const end = gameFromPgn(THEMATIC_DAILY.pgn).moves.at(-1)?.fenAfter ?? "";
    const position = (fen: string) => fen.split(" ").slice(0, 4).join(" ");
    expect(position(end)).toBe(position(header));
    // Its half-move counter says 7; by the rule (plies since the last capture or pawn move, PGN
    // standard 16.1.3.5) it is 6: 8... Bxh4+ took, then 9. Kf1 Bg5 10. Qd3 Ne7 11. Nd2 Nf5.
    expect(end.split(" ").slice(4)).toEqual(["6", "12"]);
    expect(imported?.startTime).toBe(THEMATIC_DAILY.startTime);
  });
});

describe("when a game started", () => {
  it("is Chess.com's start time (daily games), else the PGN's UTC date and time, else its end", () => {
    expect(startOf(chesscomGame({ startTime: END - 86_400_000 }))).toBe(END - 86_400_000);
    expect(startOf(chesscomGame())).toBe(Date.UTC(2026, 10, 20, 11, 49, 12));
    expect(startOf(chesscomGame({ pgn: "1. e4 *" }))).toBe(END);
    expect(startOf(chesscomGame({ startTime: END + 1 })), "never after its end").toBe(END);
    expect(startOf(chesscomGame({ startTime: 0 }))).toBe(END);
  });
});

describe("a fetch's games", () => {
  it("keeps what 8th Rank can, counts the rest, and starts the next sync after the newest seen", () => {
    const first = chesscomGame({ sourceId: "live/1", endTime: END });
    const variant = chesscomGame({ sourceId: "live/3", endTime: END + 2000, rules: "chess960" });
    const second = chesscomGame({ sourceId: "daily/2", endTime: END + 1000 });
    const out = convertGames([first, variant, second], "erik");
    expect(out.games.map((g) => g.sourceId)).toEqual(["live/1", "daily/2"]);
    expect(out.skipped).toBe(1);
    expect(out.marker).toEqual({ endTime: END + 2000, gameId: "live/3" });
    expect(convertGames([], "erik")).toEqual({ games: [], skipped: 0, marker: null });
    // Two games ending in the same second: the next sync starts after the one whose id sorts last,
    // whatever order they came in (the order Rust and the database use too).
    const tie = (id: string) => chesscomGame({ sourceId: id, endTime: END });
    for (const games of [
      [tie("live/1"), tie("live/2")],
      [tie("live/2"), tie("live/1")],
    ]) {
      expect(convertGames(games, "erik").marker).toEqual({ endTime: END, gameId: "live/2" });
    }
    // Games Rust could not read count too, and the next sync starts after them.
    const leftOut = [{ sourceId: "live/9", endTime: END + 5000 }];
    expect(convertGames([first], "erik", undefined, leftOut)).toMatchObject({
      skipped: 1,
      marker: { endTime: END + 5000, gameId: "live/9" },
    });
  });
});

describe("a row's setup read back", () => {
  it("is Chess.com's details only for a game brought in from Chess.com", () => {
    expect(chesscomDetails(null)).toBeNull();
    expect(chesscomDetails('{"level":4,"playerColor":"white"}')).toBeNull();
    expect(chesscomDetails("{")).toBeNull();
    expect(chesscomDetails('{"source":"chesscom","timeClass":"rapid"}')?.timeClass).toBe("rapid");
  });
});

describe("how a game went for the account's player", () => {
  it.each([
    ["1-0", "white", "won"],
    ["1-0", "black", "lost"],
    ["0-1", "black", "won"],
    ["0-1", "white", "lost"],
    ["1/2-1/2", "white", "drawn"],
    ["1/2-1/2", "black", "drawn"],
    ["1-0", null, null],
    ["*", "white", null],
  ] as const)("%s for %s: %s", (result, color, outcome) => {
    expect(outcomeFor(result, color)).toBe(outcome);
  });
});
