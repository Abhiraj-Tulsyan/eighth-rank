import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { describe, expect, it } from "vitest";
import { OWNER_NXE4_MOVES, SOUND_POSITIONS } from "./__fixtures__/soundCases";
import sounds from "./__fixtures__/sounds.json";
import {
  decideBySound,
  matchBySound,
  movePhrases,
  moveVocabulary,
  phraseKey,
  type SoundVerdict,
  soundDistance,
  soundScore,
  soundUnits,
} from "./soundMatch";
import { legalMoveInfos, type SpokenMoveInfo } from "./spokenMoves";

/** The sounds the app's own eSpeak NG gives (src-tauri voice::sounds, written by its fixture tool). */
const soundsOf = (phrase: string): string => {
  const found = (sounds as Record<string, string>)[phrase];
  if (found === undefined) throw new Error(`no sounds for "${phrase}": regenerate __fixtures__/sounds.json`);
  return found;
};

const decide = (position: keyof typeof SOUND_POSITIONS, heard: string): SoundVerdict =>
  decideBySound(heard, legalMoveInfos(SOUND_POSITIONS[position]), soundsOf);

const san = (v: SoundVerdict) => (v.kind === "move" ? v.move.san : v.kind);
const options = (v: SoundVerdict) => (v.kind === "ask" ? v.options.map((m: SpokenMoveInfo) => m.san) : []);

describe("speech sounds", () => {
  it("splits sounds, keeping affricates and diphthongs whole", () => {
    expect(soundUnits("ɹʊkeɪtʃeɪt")).toEqual(["ɹ", "ʊ", "k", "eɪ", "tʃ", "eɪ", "t"]);
    expect(soundUnits("dʒifɔɹ")).toEqual(["dʒ", "i", "f", "ɔ", "ɹ"]);
    expect(soundUnits("")).toEqual([]);
  });

  it("counts a blurred vowel as a smaller slip than a changed consonant", () => {
    expect(soundDistance("ɹʊkeɪt", "ɹʊkeɪt")).toBe(0);
    expect(soundDistance("ɹʊk", "ɹɔk")).toBe(0.4); // a vowel heard as another
    expect(soundDistance("ɹʊk", "ɹʊt")).toBe(1); // a different consonant
    expect(soundDistance("ab", "ba")).toBe(soundDistance("ba", "ab")); // symmetric
    expect(soundScore("ɹʊkeɪtʃeɪt", "ɹʊkeɪtʃeɪt")).toBe(0);
    expect(soundScore("ɹʊk", "")).toBe(1);
  });
});

describe("how moves are said", () => {
  const start = legalMoveInfos(SOUND_POSITIONS.start);
  const find = (moves: SpokenMoveInfo[], s: string) => moves.find((m) => m.san === s) as SpokenMoveInfo;

  it("pawn moves with or without 'pawn', knight moves as said", () => {
    expect(movePhrases(find(start, "e4"))).toEqual(
      expect.arrayContaining(["e 4", "pawn e 4", "pawn to e 4"]),
    );
    expect(movePhrases(find(start, "Nf3"))).toEqual(["knight f 3"]);
  });

  it("captures with and without 'takes', checks with and without 'check', castling every way", () => {
    const capture = legalMoveInfos("4k3/8/8/4p3/8/5N2/8/4K3 w - - 0 1").find(
      (m) => m.san === "Nxe5",
    ) as SpokenMoveInfo;
    expect(movePhrases(capture)).toEqual(expect.arrayContaining(["knight takes e 5", "knight e 5"]));
    const check = legalMoveInfos("4k3/8/8/8/8/8/8/3QK3 w - - 0 1").find(
      (m) => m.san === "Qd8+",
    ) as SpokenMoveInfo;
    expect(movePhrases(check)).toEqual(expect.arrayContaining(["queen d 8", "queen d 8, check"]));
    const castle = legalMoveInfos(SOUND_POSITIONS.rookH8).find((m) => m.san === "O-O") as SpokenMoveInfo;
    expect(movePhrases(castle)).toEqual(
      expect.arrayContaining(["short castle", "castles short", "castle kingside"]),
    );
  });

  it("the vocabulary has every piece on every square (moving and taking), pawn moves and pawn captures", () => {
    const vocab = moveVocabulary();
    // 2 castles + 64 squares × (5 pieces × moving or taking + a pawn) + 84 pawn captures (14 file pairs × ranks 2–7)
    expect(vocab).toHaveLength(2 + 64 * 11 + 84);
    expect(vocab).toEqual(
      expect.arrayContaining([
        "rook h 8",
        "king a 1",
        "knight takes e 5",
        "e 4",
        "e takes d 5",
        "a takes b 7",
      ]),
    );
    expect(vocab).not.toContain("a takes b 1"); // a pawn never captures onto the first rank
  });

  it("a vocabulary phrase means a piece and a square, and whether it takes", () => {
    expect(phraseKey("rook h 8")).toBe("rh8");
    expect(phraseKey("knight takes e 5")).toBe("nxe5");
    expect(phraseKey("e takes d 5")).toBe("pexd5");
    expect(phraseKey("e 4")).toBe("pe4");
    expect(phraseKey("short castle")).toBe("O-O");
  });
});

/**
 * The truth is what the owner said. A verdict may be that move, or a question
 * that includes it, or "say again" — but never a different move.
 */
function neverAnotherMove(v: SoundVerdict, truth: string): void {
  if (v.kind === "move") expect(v.move.san.replace(/[+#]$/, "")).toBe(truth);
  if (v.kind === "ask") expect(options(v).map((o) => o.replace(/[+#]$/, ""))).toContain(truth);
}

describe("what the owner said, as speech models wrote it (live page, 2026-12-10)", () => {
  it("'Rook etched.' fits rook h8 and rook h2 alike: when h2 is not possible, rook h8 is offered, not played", () => {
    // The player may have said the impossible h2 (2026-12-11: a move that is
    // not legal is never swapped for one that is).
    const v = decide("rookH5", "Rook etched.");
    expect(v.kind).toBe("ask");
    expect(options(v)).toEqual(["Rh8+"]);
  });

  it("…and a question when the rook could go to h2 as well: the trailing 't' fits 'eight' and 'two' alike", () => {
    const v = decide("rookH8", "Rook etched.");
    expect(v.kind).toBe("ask");
    expect(options(v)).toContain("Rh8+");
  });

  it("'Look a chair!' (rook h8) never becomes another move", () => {
    neverAnotherMove(decide("rookH5", "Look a chair!"), "Rh8");
    neverAnotherMove(decide("rookH8", "Look a chair!"), "Rh8");
  });

  it("'Night be did two.', 'Knight BD2.', 'Night V D 2.' are knight b d2, not knight f d2", () => {
    for (const heard of ["Night be did two.", "Knight BD2.", "Night V D 2."]) {
      expect(san(decide("knightBd2", heard)), heard).toBe("Nbd2");
    }
  });

  it("'C three.' is c3", () => {
    expect(san(decide("start", "C three."))).toBe("c3");
  });

  it("'Paul to GF.' and 'Font to G font.' (g4), 'Group A one.' (rook a1), 'Queen Elizabeth.' (queen e7) never become another move", () => {
    neverAnotherMove(decide("start", "Paul to GF."), "g4");
    neverAnotherMove(decide("start", "Font to G font."), "g4");
    neverAnotherMove(decide("rookA1", "Group A one."), "Ra1");
    neverAnotherMove(decide("queenE7", "Queen Elizabeth."), "Qe7");
  });

  it("words that are not moves are not turned into one", () => {
    for (const heard of ["Excellent.", "Victory.", "See you today."]) {
      expect(decide("start", heard).kind, heard).not.toBe("move");
    }
  });
});

describe("what the owner said in a game (2026-12-11): heard right, but not legal", () => {
  it("the position is the one in their game", () => {
    const pos = Chess.default();
    for (const san of OWNER_NXE4_MOVES) {
      const move = parseSan(pos, san);
      if (!move) throw new Error(`not legal: ${san}`);
      pos.play(move);
    }
    expect(makeFen(pos.toSetup())).toBe(SOUND_POSITIONS.ownerNxe4);
  });

  it("'Knight takes e five.' is reported as not legal, and knight takes e4 is only offered", () => {
    // It used to be played as knight takes e4: "knight takes e 5" was missing
    // from the vocabulary, so the nearest legal move won.
    const v = decide("ownerNxe4", "Knight takes e five.");
    expect(v.kind).toBe("illegal");
    if (v.kind !== "illegal") return;
    expect(v.phrase).toBe("knight takes e 5");
    expect(v.nearest?.san).toBe("Nxe4");
  });

  it("cut short ('Knight takes e.'), it fits e4 and the illegal e5 alike: asked, not played", () => {
    const v = decide("ownerNxe4", "Knight takes e.");
    expect(v.kind).toBe("ask");
    expect(options(v)).toEqual(["Nxe4"]);
  });

  it("a move that is not legal, heard a little closer than a legal one, is asked about, not played", () => {
    // "a 4" and "e 4" differ by one vowel: too little to call it illegal, too much to play e4.
    const v = decide("ownerNxe4", "knight takes a 4");
    expect(v.kind).toBe("ask");
    expect(options(v)).toEqual(["Nxe4"]);
  });

  it("the legal capture said plainly is still played", () => {
    expect(san(decide("ownerNxe4", "knight takes e 4"))).toBe("Nxe4");
    expect(san(decide("ownerNxe4", "f takes e 4"))).toBe("fxe4");
  });
});

describe("safety", () => {
  it("a move that is not legal here is reported, not 'corrected' to a legal one", () => {
    // In the Italian game no rook can reach h8.
    const v = decide("italian", "Rook h8");
    expect(v).toEqual({ kind: "illegal", phrase: "rook h 8" });
  });

  it("an impossible square is never played", () => {
    expect(decide("rookH8", "Rook h 9").kind).not.toBe("move");
  });

  it("two moves that sound alike are asked about, not guessed", () => {
    // Both knights can reach d2: "knight d 2" fits both equally.
    const v = decideBySound("knight d 2", legalMoveInfos(SOUND_POSITIONS.knightBd2), (p) =>
      p === "knight d 2" ? "naɪtditu" : soundsOf(p),
    );
    expect(v.kind).toBe("ask");
    expect(options(v).sort()).toEqual(["Nbd2", "Nfd2"]);
  });

  it("nothing heard is nothing played", () => {
    expect(decideBySound("", legalMoveInfos(SOUND_POSITIONS.start), () => "").kind).toBe("none");
  });
});

describe("fetching sounds", () => {
  it("asks the app once for everything new, and remembers it for the next move", async () => {
    const asked: string[][] = [];
    const fetch = async (texts: string[]) => {
      asked.push(texts);
      return texts.map(soundsOf);
    };
    const legal = legalMoveInfos(SOUND_POSITIONS.rookH5);
    expect(options(await matchBySound("Rook etched.", legal, fetch))).toEqual(["Rh8+"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Rook etched.");
    expect(asked[0]).toContain("rook h 8");
    expect(new Set(asked[0]).size).toBe(asked[0]?.length); // each phrase once
    await matchBySound("C three.", legal, fetch);
    expect(asked[1]).toEqual(["C three."]); // only what is new
  });
});
