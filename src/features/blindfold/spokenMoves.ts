/**
 * Spoken (or typed) move text → a legal move, and a move → how to say it.
 * Ported from the owner's Board Vision Trainer (js/notation.js), with its tests.
 *
 * Speech recognition mangles chess badly: "b4" comes back as "before", "e4" as
 * "eat four", "Nf3" as "night f three". Two things make it workable:
 *  1. a homophone table, including the file alphabets people actually use out
 *     loud: the blind-chess standard (Anna, Bella, Cesar, David, Eva, Felix,
 *     Gustav, Hector) and NATO (alpha, bravo, charlie…);
 *  2. matching against the legal moves in the position. There are only ~30, so
 *     a mangled phrase usually has exactly one legal reading. Ambiguity is
 *     reported, never guessed.
 * Announcements follow how blind players call moves (US Blind Chess
 * Association, https://usblindchess.org/rules2/): piece then square, "takes"
 * for captures, short/long castle, the promotion piece named.
 */
import {
  currentFen,
  legalDests,
  newGame,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";

type PieceLetter = "p" | "n" | "b" | "r" | "q" | "k";

export interface SpokenMoveInfo {
  san: string;
  uci: string;
  from: SquareName;
  to: SquareName;
  piece: PieceLetter;
  captured?: PieceLetter;
  promotion?: Exclude<PieceLetter, "p" | "k">;
}

const ROLE_LETTER: Record<string, PieceLetter> = {
  pawn: "p",
  knight: "n",
  bishop: "b",
  rook: "r",
  queen: "q",
  king: "k",
};

function squareIndex(square: string): number {
  return square.charCodeAt(0) - 97 + (Number(square[1]) - 1) * 8;
}

/** Every legal move in `fen`, with what is needed to say it and to understand it. */
export function legalMoveInfos(fen: string): SpokenMoveInfo[] {
  const game = newGame(fen);
  const pos = positionFromFen(currentFen(game));
  const moves = new Map<string, SpokenMoveInfo>();
  for (const [from, tos] of legalDests(pos)) {
    const piece = pos.board.get(squareIndex(from));
    if (!piece) continue;
    const letter = ROLE_LETTER[piece.role] as PieceLetter;
    for (const to of tos) {
      const lastRank = to[1] === "8" || to[1] === "1";
      const promotions =
        letter === "p" && lastRank ? (["q", "r", "b", "n"] as const) : ([undefined] as const);
      for (const promotion of promotions) {
        const uci = `${from}${to}${promotion ?? ""}`;
        const played = playUci(game, uci, "fide")?.moves.at(-1);
        if (!played || moves.has(played.san)) continue; // castling is listed twice (king to g1 and to h1)
        const target = pos.board.get(squareIndex(to));
        const enPassant = letter === "p" && from[0] !== to[0] && !target;
        const captured =
          target && target.color !== piece.color ? ROLE_LETTER[target.role] : enPassant ? "p" : undefined;
        moves.set(played.san, {
          san: played.san,
          uci: played.uci,
          from,
          to,
          piece: letter,
          ...(captured ? { captured } : {}),
          ...(promotion ? { promotion } : {}),
        });
      }
    }
  }
  return [...moves.values()];
}

const WORDS: Record<string, string> = {
  // digits and their homophones
  one: "1",
  won: "1",
  juan: "1",
  two: "2",
  too: "2",
  to: "2",
  tu: "2",
  three: "3",
  free: "3",
  tree: "3",
  thee: "3",
  four: "4",
  for: "4",
  fore: "4",
  five: "5",
  fife: "5",
  six: "6",
  sics: "6",
  sicks: "6",
  seven: "7",
  sevin: "7",
  eight: "8",
  ate: "8",
  ait: "8",
  nine: "9", // not a rank, but better refused than misread

  // files: blind-chess alphabet
  anna: "a",
  ana: "a",
  bella: "b",
  bela: "b",
  cesar: "c",
  caesar: "c",
  ceasar: "c",
  david: "d",
  eva: "e",
  eve: "e",
  felix: "f",
  gustav: "g",
  gustaf: "g",
  hector: "h",
  // files: NATO alphabet
  alpha: "a",
  alfa: "a",
  bravo: "b",
  charlie: "c",
  delta: "d",
  echo: "e",
  foxtrot: "f",
  golf: "g",
  hotel: "h",
  // files: bare letters as heard
  ay: "a",
  eh: "a",
  ei: "a",
  bee: "b",
  be: "b",
  bea: "b",
  see: "c",
  sea: "c",
  cee: "c",
  si: "c",
  dee: "d",
  di: "d",
  ee: "e",
  eat: "e",
  if: "e", // speech models write "e four" as "If for."
  eee: "e",
  ea: "e",
  ef: "f",
  eff: "f",
  gee: "g",
  jee: "g",
  ji: "g",
  aitch: "h",
  haitch: "h",
  each: "h",
  age: "h",
  ache: "h",
  aych: "h",
  haich: "h",
  itch: "h",
  hatch: "h",
  hate: "h",
  eighth: "h",

  // pieces
  king: "K",
  kings: "K",
  queen: "Q",
  queens: "Q",
  quen: "Q",
  rook: "R",
  rooks: "R",
  ruk: "R",
  tower: "R",
  bishop: "B",
  bishops: "B",
  bishup: "B",
  knight: "N",
  knights: "N",
  night: "N",
  nights: "N",
  horse: "N",
  horsey: "N",
  horsie: "N",
  and: "N", // what recognition usually returns for a slurred "knight"
  pawn: "P",
  porn: "P",
  pon: "P",
  pong: "P", // Whisper's spelling of a quick "pawn"
  prawn: "P",

  // captures
  takes: "x",
  take: "x",
  taking: "x",
  captures: "x",
  capture: "x",
  x: "x",
  times: "x",
  eats: "x",
  kills: "x",

  // noise to drop
  moves: "",
  move: "",
  goes: "",
  go: "",
  plays: "",
  play: "",
  please: "",
  en: "",
  passant: "",
  ep: "",
  passon: "",
  the: "",
  a: "",
  an: "",
  my: "",
  i: "",
  on: "",
  at: "",
  into: "",
  onto: "",
  check: "",
  checks: "",
  mate: "",
  checkmate: "",
  hash: "",
  plus: "",
};

/** Whole words that speech recognition returns instead of a square. */
const SQUARE_WORDS: Record<string, string> = {
  before: "b4",
  befour: "b4",
  b4: "b4",
  bewon: "b1",
  beto: "b2",
  defore: "d4",
  deefore: "d4",
  eefore: "e4",
  eatfor: "e4",
  gforce: "g4",
  aged: "h8",
};

const PROMOTION_WORDS: Record<string, "q" | "r" | "b" | "n"> = {
  queen: "q",
  rook: "r",
  bishop: "b",
  knight: "n",
  night: "n",
  horse: "n",
};

const SHORT_CASTLE = [
  "oo",
  "o-o",
  "00",
  "shortcastle",
  "castleshort",
  "castleskingside",
  "kingsidecastle",
  "kurzerochade",
  "kurze",
  "ohoh",
  "zerozero",
];
const LONG_CASTLE = [
  "ooo",
  "o-o-o",
  "000",
  "longcastle",
  "castlelong",
  "castlesqueenside",
  "queensidecastle",
  "langerochade",
  "lange",
  "ohohoh",
  "zerozerozero",
];

const squish = (text: string) => text.toLowerCase().replace(/[^a-z0-9=]/g, "");

/**
 * Every plausible reading of the phrase. "to" is the troublemaker: in "knight
 * to f three" it is filler, in "e two" it is the digit 2, so both readings are
 * produced and the legal-move matcher decides which one was meant.
 */
export function normaliseVariants(text: string): string[] {
  return [
    ...new Set([normalise(text, { toIsDigit: true }), normalise(text, { toIsDigit: false })].filter(Boolean)),
  ];
}

/** A spoken phrase as a compact move key: "knight takes e five" → "Nxe5". */
export function normalise(text: string, { toIsDigit = true } = {}): string {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/[.,!?;:"']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  // Castling first: the wording has no squares in it.
  const flat = squish(cleaned);
  if (LONG_CASTLE.includes(flat) || /castl\w*(long|queen)/.test(flat) || /(long|queen\w*)castl/.test(flat))
    return "O-O-O";
  if (SHORT_CASTLE.includes(flat) || /castl\w*(short|king)/.test(flat) || /(short|king\w*)castl/.test(flat))
    return "O-O";
  if (/^castl\w*$/.test(flat)) return "O-O"; // a bare "castle" means the usual one

  // Promotion, in any of its phrasings.
  let promotion = "";
  let body = cleaned;
  const promoMatch = body.match(
    /(?:promot\w*(?:\s+(?:to|into))?|equals|becomes|makes(?:\s+it)?)\s+(?:a\s+|an\s+|the\s+)?(queen|rook|bishop|knight|night|horse)/,
  );
  if (promoMatch?.[1]) {
    promotion = PROMOTION_WORDS[promoMatch[1]] ?? "";
    body = body.replace(promoMatch[0], " ");
  }

  const tokens = body.split(/[\s-]+/).filter(Boolean);
  let out = "";
  tokens.forEach((token, i) => {
    const square = SQUARE_WORDS[token];
    if (square) {
      out += square;
      return;
    }
    // Whisper writes "a one" as "at 1": "at" before a rank is the a-file.
    if (token === "at" && /^[1-8]$/.test(tokens[i + 1] ?? "")) {
      out += "a";
      return;
    }
    if (token === "to" || token === "too") {
      if (toIsDigit) out += "2";
      return;
    }
    if (/^[a-h][1-8]$/.test(token) || /^[1-8]$/.test(token)) {
      out += token;
      return;
    }
    if (/^[kqrbnp]$/i.test(token) && i === 0) {
      out += token.toUpperCase();
      return;
    }
    if (/^[a-h]$/.test(token)) {
      out += token;
      return;
    }
    const mapped = WORDS[token];
    if (mapped !== undefined) {
      out += mapped;
      return;
    }
    // A trailing piece word after a square is a promotion ("e8 queen").
    const promo = PROMOTION_WORDS[token];
    if (promo && /[a-h][1-8]$/.test(out)) {
      promotion = promo;
      return;
    }
    out += token; // unknown word: keep it, the matcher will judge
  });

  if (promotion) out += `=${promotion}`;
  return out;
}

interface Keys {
  exact: Set<string>;
  loose: Set<string>;
}

/** Every way a legal move might be said, as compact keys. */
export function moveKeys(move: SpokenMoveInfo): Keys {
  const san = move.san.replace(/[+#]/g, "");
  const exact = new Set<string>();
  const loose = new Set<string>();
  const add = (set: Set<string>, value: string) => value && set.add(squish(value));

  if (san.startsWith("O-O")) {
    for (const key of san === "O-O" ? SHORT_CASTLE : LONG_CASTLE) add(exact, key);
    add(exact, san);
    return { exact, loose };
  }

  const piece = move.piece === "p" ? "" : move.piece.toUpperCase();
  const promo = move.promotion ? `=${move.promotion}` : "";
  const cap = move.captured ? "x" : "";

  add(exact, san); // Nxe5, exd5, Nbd2, e8=Q
  add(exact, san + promo);
  add(exact, piece + cap + move.to + promo);
  add(exact, move.from + move.to + promo);
  add(exact, move.from + cap + move.to + promo);
  add(exact, piece + move.from + cap + move.to + promo);
  if (move.piece === "p") {
    add(exact, `P${cap}${move.to}${promo}`);
    add(exact, `P${move.from[0]}${cap}${move.to}${promo}`);
  }

  // Naming the captured piece instead of the square: "bishop takes knight".
  if (move.captured) {
    add(loose, `${piece}x${move.captured.toUpperCase()}`);
    add(loose, `${piece}x${move.captured.toUpperCase()}${move.to}`);
  }

  // Without the capture marker, and piece+destination only: these may be
  // ambiguous, so they are judged separately.
  add(loose, piece + move.to + promo);
  add(loose, piece + move.from[0] + move.to + promo);
  add(loose, move.to + promo);
  if (move.piece === "p") add(loose, `P${move.to}${promo}`);

  return { exact, loose };
}

function distance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array<number>(b.length).fill(0),
  ]);
  for (let j = 0; j <= b.length; j++) (dp[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const row = dp[i] as number[];
      const up = dp[i - 1] as number[];
      row[j] = Math.min(
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (up[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return (dp[a.length] as number[])[b.length] as number;
}

export type ParseStatus = "ok" | "ambiguous" | "unknown";

export interface ParsedMove {
  move?: SpokenMoveInfo;
  key: string;
  status: ParseStatus;
  candidates: SpokenMoveInfo[];
}

/** Matches spoken text to a legal move in this position. */
export function parseSpokenMove(legalMoves: readonly SpokenMoveInfo[], text: string): ParsedMove {
  const table = legalMoves.map((move) => ({ move, ...moveKeys(move) }));
  let best: ParsedMove = { key: squish(normalise(text)), status: "unknown", candidates: [] };
  for (const variant of normaliseVariants(text)) {
    const result = matchKey(table, squish(variant));
    if (result.status === "ok") return result;
    if (result.status === "ambiguous" && best.status === "unknown") best = result;
    // A move that was nearly heard is kept as a suggestion to offer back.
    if (result.status === "unknown" && result.candidates.length > 0 && best.candidates.length === 0)
      best = result;
  }
  return best;
}

function matchKey(table: ({ move: SpokenMoveInfo } & Keys)[], key: string): ParsedMove {
  if (!key) return { key, status: "unknown", candidates: [] };
  // "Takes" has to mean a capture. Saying it when nothing is there is the kind
  // of slip that means the position is not where the player thinks it is, and
  // silently playing a quiet move would hide that.
  const claimsCapture = key.includes("x");
  const eligible = claimsCapture ? table.filter((row) => row.move.captured) : table;

  const exact = eligible.filter((row) => row.exact.has(key));
  if (exact.length === 1 && exact[0])
    return { move: exact[0].move, key, status: "ok", candidates: [exact[0].move] };
  if (exact.length > 1) return { key, status: "ambiguous", candidates: exact.map((r) => r.move) };

  const loose = eligible.filter((row) => row.loose.has(key));
  if (loose.length === 1 && loose[0])
    return { move: loose[0].move, key, status: "ok", candidates: [loose[0].move] };
  if (loose.length > 1) return { key, status: "ambiguous", candidates: loose.map((r) => r.move) };

  // Last resort: one typo away from something legal. Short keys are skipped
  // ("z4" is one edit from a4, b4, c4 …: a guess, not a reading), a typo that
  // fits several moves counts as not understood, and a rank that does not exist
  // means the transcript is wrong ("queen h nine" is refused, not read as Qh5).
  const impossibleRank = /[09]/.test(key);
  if (key.length >= 3 && !impossibleRank) {
    // A typo may not change which piece was named: "bishop c four" is one edit
    // from "b4", but a pawn move is not what was asked for.
    const namedPiece = /^[kqrbn]/.test(key) ? key[0] : null;
    const samePiece = eligible.filter((row) =>
      namedPiece ? row.move.piece === namedPiece : row.move.piece === "p",
    );
    const near = samePiece
      .map((row) => ({
        move: row.move,
        d: Math.min(...[...row.exact, ...row.loose].map((c) => distance(key, c))),
      }))
      .filter((row) => row.d === 1);
    // A slip is forgiven only when the square heard is still the square played:
    // "king e five" when only Ke2 is legal is a different move, so it is offered, not played.
    if (near.length === 1 && near[0]) {
      const move = near[0].move;
      return key.includes(move.to)
        ? { move, key, status: "ok", candidates: [move] }
        : { key, status: "unknown", candidates: [move] };
    }
  }

  return { key, status: "unknown", candidates: [] };
}

export type VoiceCommand = "take-back" | "new-game" | "resign" | "reveal" | "hide" | "repeat";

// Things people say that are not moves. Order matters: "start again" is a new
// game, "say again" is a repeat; take-back first so "undo that" is not "start again".
const COMMANDS: [VoiceCommand, RegExp][] = [
  [
    "take-back",
    /\b(take back|takeback|take it back|undo|cancel that|cancel the last|scratch that|oops|no wait|wrong move)\b/,
  ],
  ["new-game", /\b(new game|start again|restart|another game|reset)\b/],
  ["resign", /\b(resign|i give up|i lose)\b/],
  ["reveal", /\b(reveal|show me|show (the )?board|let me see|peek)\b/],
  ["hide", /\b(hide|cover|blind again|board off)\b/],
  ["repeat", /\b(repeat|say (that )?again|again please|what was that|come again|pardon)\b/],
];

export function parseVoiceCommand(text: string): VoiceCommand | null {
  const said = String(text || "").toLowerCase();
  for (const [command, pattern] of COMMANDS) if (pattern.test(said)) return command;
  return null;
}

export type Heard =
  | { kind: "command"; command: VoiceCommand; text: string }
  | { kind: "move"; move: SpokenMoveInfo; text: string }
  | { kind: "ambiguous"; candidates: SpokenMoveInfo[]; text: string }
  /** `suggestion`: the one legal move nearly heard, to offer back ("Did you mean Ke2?"). */
  | { kind: "unknown"; text: string; suggestion?: SpokenMoveInfo };

/** What a heard phrase means: a command, a move, a question to ask back, or nothing. */
export function routePhrase(legalMoves: readonly SpokenMoveInfo[], text: string): Heard {
  const command = parseVoiceCommand(text);
  if (command) return { kind: "command", command, text };
  const parsed = parseSpokenMove(legalMoves, text);
  if (parsed.status === "ok" && parsed.move) return { kind: "move", move: parsed.move, text };
  if (parsed.status === "ambiguous") return { kind: "ambiguous", candidates: parsed.candidates, text };
  const suggestion = parsed.candidates[0];
  return suggestion ? { kind: "unknown", text, suggestion } : { kind: "unknown", text };
}

const PIECE_SAID: Record<PieceLetter, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

/** One whole move in notation: every word was chess ("Nxe5", "exd5", "Nbd2", "e8=q", "e8Q", "O-O"). */
const WHOLE_MOVE = /^(?:([KQRBNP]?)([a-h]?)([1-8]?)(x?)([a-h])([1-8])(?:=?([QRBNqrbn]))?|O-O(?:-O)?)$/;

/**
 * The move the words name, legal or not, when every word is chess:
 * "Knight takes e five." → "Nxe5". Null when a word is not ("Rook etched.").
 * Words this clear are what the player said: a move that is not legal here is
 * reported, never swapped for a legal one that sounds like it.
 */
export function moveNamed(text: string): string | null {
  const readings = normaliseVariants(text).filter((key) => WHOLE_MOVE.test(key));
  // "rook to h 8" reads "R2h8" (to = 2) and "Rh8": the shorter is what was meant.
  return readings.sort((a, b) => a.length - b.length)[0] ?? null;
}

/** A move named in notation, in words: "Nxe5" → "knight takes e 5", "exd5" → "e takes d 5". */
export function namedMoveSaid(key: string): string {
  if (key === "O-O") return "short castle";
  if (key === "O-O-O") return "long castle";
  const m = WHOLE_MOVE.exec(key);
  if (!m) return key;
  const [, piece, file, rank, takes, toFile, toRank, promotion] = m;
  const name = (letter: string | undefined) =>
    letter ? PIECE_SAID[letter.toLowerCase() as PieceLetter] : "";
  return [
    name(piece),
    file,
    rank,
    takes ? "takes" : "",
    toFile,
    toRank,
    promotion ? `promotes to ${name(promotion)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export type FileAlphabet = "letters" | "anna" | "nato";

export const FILE_ALPHABETS: Record<FileAlphabet, Record<string, string>> = {
  letters: { a: "a", b: "b", c: "c", d: "d", e: "e", f: "f", g: "g", h: "h" },
  anna: { a: "Anna", b: "Bella", c: "Cesar", d: "David", e: "Eva", f: "Felix", g: "Gustav", h: "Hector" },
  nato: { a: "Alpha", b: "Bravo", c: "Charlie", d: "Delta", e: "Echo", f: "Foxtrot", g: "Golf", h: "Hotel" },
};

function saySquare(square: string, alphabet: FileAlphabet): string {
  return `${FILE_ALPHABETS[alphabet][square[0] ?? "a"]} ${square[1]}`;
}

/**
 * How the app says a move out loud: piece then square, "takes" for a capture,
 * short/long castle, promotion named, and check or mate at the end.
 */
export function spokenMove(
  move: SpokenMoveInfo | undefined,
  { alphabet = "letters" as FileAlphabet } = {},
): string {
  if (!move) return "";
  const suffix = move.san.includes("#") ? ", mate" : move.san.includes("+") ? ", check" : "";
  if (move.san.startsWith("O-O-O")) return `long castle${suffix}`;
  if (move.san.startsWith("O-O")) return `short castle${suffix}`;

  const parts: string[] = [];
  if (move.piece === "p") {
    if (move.captured) parts.push(`${FILE_ALPHABETS[alphabet][move.from[0] ?? "a"]} takes`);
  } else {
    parts.push(PIECE_SAID[move.piece]);
    // Say the starting square when the notation had to disambiguate.
    if (/^[KQRBN][a-h1-8]x?[a-h][1-8]/.test(move.san)) parts.push(saySquare(move.from, alphabet));
    if (move.captured) parts.push("takes");
  }
  parts.push(saySquare(move.to, alphabet));
  if (move.promotion) parts.push(`promotes to ${PIECE_SAID[move.promotion]}`);
  return parts.join(" ") + suffix;
}
