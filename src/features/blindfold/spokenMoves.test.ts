/**
 * Ported from the owner's Board Vision Trainer (tests/units.mjs): every
 * phrasing it was tested with, in the same positions.
 */
import { describe, expect, it } from "vitest";
import { INITIAL_FEN, newGame, playUci } from "@/features/game/game";
import {
  legalMoveInfos,
  moveNamed,
  namedMoveSaid,
  normalise,
  normaliseVariants,
  parseSpokenMove,
  parseVoiceCommand,
  routePhrase,
  type SpokenMoveInfo,
  spokenMove,
} from "./spokenMoves";

const START = INITIAL_FEN;
const said = (fen: string, phrase: string) => {
  const res = parseSpokenMove(legalMoveInfos(fen), phrase);
  return res.move ? res.move.san.replace(/[+#]/g, "") : res.status;
};
const cases = (fen: string, list: [phrase: string, want: string][]) =>
  it.each(list)(`"%s" → %s`, (phrase, want) => expect(said(fen, phrase)).toBe(want));

describe("spoken move parsing", () => {
  describe("pawn moves, however they come out of a microphone", () => {
    cases(START, [
      ["e4", "e4"],
      ["e four", "e4"],
      ["eat four", "e4"],
      ["ee for", "e4"],
      ["eva four", "e4"],
      ["echo four", "e4"],
      ["pawn e four", "e4"],
      ["e two e four", "e4"],
      ["e two to e four", "e4"],
      ["d four please", "d4"],
      ["bella four", "b4"],
      ["before", "b4"],
      ["gee three", "g3"],
      ["aitch four", "h4"],
    ]);
  });

  describe("pieces", () => {
    cases(START, [
      ["knight f three", "Nf3"],
      ["night f three", "Nf3"],
      ["horse f three", "Nf3"],
      ["knight to f three", "Nf3"],
      ["knight g one f three", "Nf3"],
      ["n f three", "Nf3"],
      ["knight felix three", "Nf3"],
    ]);
  });

  describe("captures", () => {
    const CAP = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    cases(CAP, [
      ["knight takes e five", "Nxe5"],
      ["night takes e5", "Nxe5"],
      ["knight captures e five", "Nxe5"],
      ["knight times eva five", "Nxe5"],
      ["knight x e five", "Nxe5"],
      ["knight takes e five check", "Nxe5"],
      ["knight takes on e five", "Nxe5"],
      ["knight captures the pawn on e five", "Nxe5"],
      ["knight takes pawn", "Nxe5"],
    ]);
    const PC = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2";
    cases(PC, [
      ["e takes d five", "exd5"],
      ["pawn takes d five", "exd5"],
      ["eva takes david five", "exd5"],
      ["e four takes d five", "exd5"],
    ]);
    const BXN = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 5 4";
    cases(BXN, [
      ["bishop takes f seven", "Bxf7"],
      ["knight takes e five", "Nxe5"],
      ["knight takes pawn", "Nxe5"],
    ]);
  });

  describe("castling, including the German words used in blind play", () => {
    const CASTLE = "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5";
    cases(
      CASTLE,
      ["castles short", "short castle", "kingside castle", "castle", "o o", "kurze rochade"].map((p) => [
        p,
        "O-O",
      ]),
    );
    const CASTLEQ = "r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 10 9";
    cases(
      CASTLEQ,
      ["castles long", "queenside castle", "lange rochade", "o o o"].map((p) => [p, "O-O-O"]),
    );
  });

  describe("promotion must name the piece", () => {
    // (The old project's position had the black king on d8, in check from the e7 pawn
    // with White to move: impossible by FIDE 3.9. The king is on a8 here.)
    const PROM = "k7/4P3/8/8/8/8/8/4K3 w - - 0 1";
    cases(PROM, [
      ["e eight queen", "e8=Q"],
      ["e eight promotes to queen", "e8=Q"],
      ["promote to knight on e eight", "e8=N"],
      ["e8 equals queen", "e8=Q"],
      ["e eight rook", "e8=R"],
      ["e eight bishop", "e8=B"],
      ["e eight knight", "e8=N"],
      ["e eight becomes a queen", "e8=Q"],
      ["promote to rook e eight", "e8=R"],
    ]);
  });

  describe("ambiguity is reported, never guessed", () => {
    const AMB = "r1bqkbnr/pppppppp/2n5/8/8/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 1";
    cases(AMB, [
      ["knight d two", "ambiguous"],
      ["knight b one d two", "Nbd2"],
      ["knight b d two", "Nbd2"],
      ["knight f three d two", "Nfd2"],
      ["knight f d two", "Nfd2"],
    ]);
  });

  describe("more phrasings", () => {
    cases(START, [
      ["and f three", "Nf3"], // what recognition usually hears for "knight"
      ["pawn to e four", "e4"],
      ["move e four", "e4"],
      ["i play e four", "e4"],
      ["e4 please", "e4"],
      ["knight c three please", "Nc3"],
      ["anna three", "a3"],
      ["hector three", "h3"],
      ["charlie four", "c4"],
      ["delta four", "d4"],
      ["foxtrot four", "f4"],
      ["golf three", "g3"],
      ["e three", "e3"],
      ["be three", "b3"],
      ["see four", "c4"],
      ["dee four", "d4"],
    ]);
  });

  describe("rooks, kings, queens", () => {
    const ENDGAME = "4k3/8/8/8/8/8/4P3/R3K2R w KQ - 0 1";
    cases(ENDGAME, [
      ["rook a five", "Ra5"],
      ["rook a one a five", "Ra5"],
      ["rook h five", "Rh5"],
      ["king d two", "Kd2"],
      ["king takes e two", "unknown"], // own pawn
      ["rook a eight check", "Ra8"],
      ["castles short", "O-O"],
      ["castles long", "O-O-O"],
    ]);
    const QUEEN = "4k3/8/8/8/8/8/8/3QK3 w - - 0 1";
    cases(QUEEN, [
      ["queen d eight check", "Qd8"],
      ["queen h five", "Qh5"],
      ["queen takes d eight", "unknown"], // nothing to take
    ]);
  });

  describe("en passant, said both ways", () => {
    const EP = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3";
    cases(EP, [
      ["e takes f six", "exf6"],
      ["e five takes f six", "exf6"],
      ["pawn takes f six en passant", "exf6"],
    ]);
  });

  describe("things that must be refused rather than guessed at", () => {
    cases(START, [
      ["blah blah", "unknown"],
      ["", "unknown"],
      ["queen takes h seven", "unknown"],
      ["king e two", "unknown"],
      ["e nine", "unknown"],
      ["z four", "unknown"],
      ["knight k three", "unknown"],
      ["rook a five", "unknown"], // the rook is boxed in at the start
      ["hello there", "unknown"],
      ["take that", "unknown"],
      ["e", "unknown"],
      ["four", "unknown"],
      // a near-miss must not turn into a different piece's move
      ["bishop c four", "unknown"], // Bc4 is blocked; b4 is not the answer
      ["rook a four", "unknown"], // Ra4 is blocked; a4 is not the answer
      ["knight a three", "Na3"], // the knight really can
    ]);
    const OPEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    cases(OPEN, [["bishop c five", "Bc5"]]); // and when it can, it plays
    // A slip is forgiven only when the square heard is the square played. After 1.e4 Nf6
    // the king's one move is Ke2: "king e five" is one letter from it, but it is a
    // different square, so it is offered back, never played.
    const KING = "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2";
    cases(KING, [
      ["king e five", "unknown"],
      ["king e two", "Ke2"],
    ]);
    it("offers the nearly-heard move back instead of playing it", () => {
      const heard = routePhrase(legalMoveInfos(KING), "king e five");
      expect(heard).toMatchObject({ kind: "unknown", suggestion: { san: "Ke2" } });
      expect(routePhrase(legalMoveInfos(START), "blah blah")).toEqual({ kind: "unknown", text: "blah blah" });
    });
  });

  describe("how Whisper writes moves", () => {
    it("reads its spellings", () => {
      expect(normalise("Rook at 1.")).toBe("Ra1"); // "rook a one"
      expect(normalise("knight at f3")).toBe("Nf3"); // "at" before a square is just a word
      expect(normalise("Pong to g4.", { toIsDigit: false })).toBe("Pg4");
      expect(normalise("Knight bd2")).toBe("Nbd2");
      expect(normalise("queen d8, check.")).toBe("Qd8");
      expect(normalise("If for.")).toBe("e4"); // the owner's "e four", as Cohere wrote it
    });
  });

  describe("phrases that only make sense as sound, not as spelling", () => {
    const SOUND = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2";
    cases(SOUND, [
      ["queen ache five", "Qh5"],
      ["queen h five", "Qh5"],
      ["bishop see for", "Bc4"],
      ["night f three", "Nf3"],
      ["queen aych five", "Qh5"],
      ["queen itch five", "Qh5"],
      ["queen ache nine", "unknown"],
      ["rook ache five", "unknown"],
    ]);
  });

  it('"to" is read both ways, and filler words are dropped', () => {
    expect(normaliseVariants("knight to f three")).toHaveLength(2);
    expect(normalise("please play knight f three")).toBe("Nf3");
  });
});

describe("voice commands", () => {
  it.each([
    ["take it back", "take-back"],
    ["undo", "take-back"],
    ["new game please", "new-game"],
    ["start again", "new-game"],
    ["i resign", "resign"],
    ["I give up", "resign"],
    ["show me the board", "reveal"],
    ["hide", "hide"],
    ["say that again", "repeat"],
    ["knight f three", null],
  ])("%s → %s", (phrase, command) => {
    expect(parseVoiceCommand(phrase)).toBe(command);
  });

  it("routes a phrase to a command, a move, a question or nothing", () => {
    const moves = legalMoveInfos(START);
    expect(routePhrase(moves, "repeat please")).toMatchObject({ kind: "command", command: "repeat" });
    expect(routePhrase(moves, "knight f three")).toMatchObject({ kind: "move", move: { san: "Nf3" } });
    const amb = legalMoveInfos("r1bqkbnr/pppppppp/2n5/8/8/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 1");
    expect(routePhrase(amb, "knight d two")).toMatchObject({ kind: "ambiguous" });
    expect(routePhrase(moves, "hello")).toMatchObject({ kind: "unknown" });
  });
});

describe("words that name a whole move, legal or not", () => {
  it("reads every word as chess: piece, file, rank, takes, promotion, castling", () => {
    // What the owner said in a game (2026-12-11), where it was not legal.
    expect(moveNamed("Knight takes e five.")).toBe("Nxe5");
    expect(moveNamed("e takes d five")).toBe("exd5");
    expect(moveNamed("Knight BD2.")).toBe("Nbd2");
    expect(moveNamed("C three.")).toBe("c3");
    expect(moveNamed("e eight promotes to queen")).toBe("e8=q");
    expect(moveNamed("e eight queen")).toBe("e8Q");
    expect(moveNamed("castles short")).toBe("O-O");
    expect(moveNamed("castle queenside")).toBe("O-O-O");
  });

  it("'to' is a word, not a rank, when that reads as a move", () => {
    expect(moveNamed("rook to h eight")).toBe("Rh8");
  });

  it("is null when a word is not chess: those are left to sound matching", () => {
    // What speech models wrote for the owner's moves (live page, 2026-12-10).
    for (const heard of [
      "Rook etched.",
      "Night V D 2.",
      "Paul to GF.",
      "Queen Elizabeth.",
      "Group A one.",
      "Excellent.",
    ]) {
      expect(moveNamed(heard), heard).toBeNull();
    }
    expect(moveNamed("Rook h 9")).toBeNull(); // no ninth rank
    expect(moveNamed("Knight takes e.")).toBeNull(); // no rank
    expect(moveNamed("")).toBeNull();
  });

  it("says a named move back in words, squares spaced for the voice", () => {
    expect(namedMoveSaid("Nxe5")).toBe("knight takes e 5");
    expect(namedMoveSaid("exd5")).toBe("e takes d 5");
    expect(namedMoveSaid("Nbd2")).toBe("knight b d 2");
    expect(namedMoveSaid("R1a3")).toBe("rook 1 a 3");
    expect(namedMoveSaid("Pe4")).toBe("pawn e 4");
    expect(namedMoveSaid("e8=q")).toBe("e 8 promotes to queen");
    expect(namedMoveSaid("e8Q")).toBe("e 8 promotes to queen");
    expect(namedMoveSaid("O-O")).toBe("short castle");
    expect(namedMoveSaid("O-O-O")).toBe("long castle");
    expect(namedMoveSaid("zz")).toBe("zz");
  });
});

describe("spoken move announcements", () => {
  const say = (fen: string, san: string, opts?: Parameters<typeof spokenMove>[1]) =>
    spokenMove(
      legalMoveInfos(fen).find((m) => m.san === san),
      opts,
    );
  it("says moves the blind-chess way", () => {
    expect(say(START, "e4")).toBe("e 4");
    expect(say(START, "Nf3")).toBe("knight f 3");
    expect(say(START, "Nf3", { alphabet: "anna" })).toBe("knight Felix 3");
    expect(say(START, "Nf3", { alphabet: "nato" })).toBe("knight Foxtrot 3");
    expect(say("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", "Nxe5")).toBe(
      "knight takes e 5",
    );
    expect(say("rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2", "exd5")).toBe("e takes d 5");
    expect(say("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5", "O-O")).toBe(
      "short castle",
    );
    expect(say("r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 10 9", "O-O-O")).toBe(
      "long castle",
    );
    expect(say("k7/4P3/8/8/8/8/8/4K3 w - - 0 1", "e8=Q+")).toBe("e 8 promotes to queen, check");
    expect(say("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "Ra8#")).toBe("rook a 8, mate");
    expect(say("r1bqkbnr/pppppppp/2n5/8/8/5N2/PPP1PPPP/RNBQKB1R w KQkq - 0 1", "Nbd2")).toBe(
      "knight b 1 d 2",
    );
  });

  it("every announcement parses back into the move (or asks which one), for 40 moves of a game", () => {
    let game = newGame();
    let unreadable = 0;
    for (let round = 0; round < 40; round++) {
      const fen = game.moves.at(-1)?.fenAfter ?? game.startFen;
      const moves: SpokenMoveInfo[] = legalMoveInfos(fen);
      if (moves.length === 0) break;
      for (const move of moves) {
        const back = parseSpokenMove(moves, spokenMove(move));
        if (back.status === "unknown" || (back.status === "ok" && back.move?.san !== move.san)) unreadable++;
      }
      const next = moves[Math.floor(moves.length / 2)] as SpokenMoveInfo;
      game = playUci(game, next.uci, "fide") ?? game;
    }
    expect(unreadable).toBe(0);
  });
});

describe("legal moves with what is needed to say them", () => {
  it("lists every legal move once, with captures, en passant and promotions", () => {
    expect(legalMoveInfos(START)).toHaveLength(20);
    const ep = legalMoveInfos("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3").find(
      (m) => m.san === "exf6",
    );
    expect(ep).toMatchObject({ piece: "p", captured: "p", uci: "e5f6" });
    const promos = legalMoveInfos("k7/4P3/8/8/8/8/8/4K3 w - - 0 1").filter(
      (m) => m.from === "e7" && m.to === "e8",
    );
    expect(promos.map((m) => m.promotion).sort()).toEqual(["b", "n", "q", "r"]);
    const castles = legalMoveInfos(
      "r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 10 9",
    ).filter((m) => m.san.startsWith("O-O"));
    expect(castles.map((m) => m.san).sort()).toEqual(["O-O", "O-O-O"]); // once each
  });
});
