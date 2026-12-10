/**
 * Matching what the speech model heard to a legal move BY SOUND.
 *
 * Speech models spell chess badly ("Rook etched." for "rook h8", "Night be
 * did two." for "knight b d2"), but the sounds are close. So every legal move
 * is written out the ways it is said ("rook h 8", "rook takes h 8"…), both
 * sides are turned into speech sounds (IPA phonemes, from eSpeak NG in the
 * Rust side), and the closest legal move wins — only when it is clearly
 * closer than the next one; otherwise the player is asked. Vowels count for
 * less than consonants: speech models blur vowels, while consonants carry
 * the square ("aitch" ends in "ch", "gee" starts with "j").
 *
 * The whole chess vocabulary is compared too, so a move that is clearly
 * illegal here is reported as illegal instead of being "corrected" to a
 * legal one that sounds a bit like it; and when an illegal move sounds about
 * as close as the best legal one, the player is asked ("Did you mean…?"),
 * never answered with a move they may not have said.
 */
import { onTestReset } from "@/lib/resettable";
import { type SpokenMoveInfo, spokenMove } from "./spokenMoves";

const VOWELS = new Set("aeiouæɐɑɒɔəɚɛɜɪʊʌᵻɘɵøœy");
/** Two letters, one sound: affricates and diphthongs. */
const PAIRS = ["tʃ", "dʒ", "eɪ", "aɪ", "ɔɪ", "aʊ", "oʊ", "ɪə", "ɛə", "ʊə", "ɝ"];

/** The sounds of an IPA string, one per unit: "ɹʊkeɪtʃ" → ["ɹ","ʊ","k","eɪ","tʃ"]. */
export function soundUnits(ipa: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < ipa.length; ) {
    const two = ipa.slice(i, i + 2);
    if (PAIRS.includes(two) && two.length === 2) {
      out.push(two);
      i += 2;
    } else {
      out.push(ipa[i] as string);
      i += 1;
    }
  }
  return out;
}

const isVowel = (unit: string) => VOWELS.has(unit[0] as string);
const indelCost = (unit: string) => (isVowel(unit) ? 0.5 : 1);
const subCost = (a: string, b: string) => {
  if (a === b) return 0;
  if (isVowel(a) && isVowel(b)) return 0.4; // one vowel heard as another: a small slip
  return 1;
};

/** Weighted edit distance between two sound strings (vowels count less). */
export function soundDistance(a: string, b: string): number {
  const x = soundUnits(a);
  const y = soundUnits(b);
  let prev = [0];
  for (const unit of y) prev.push((prev.at(-1) as number) + indelCost(unit));
  for (const ux of x) {
    const cur = [(prev[0] as number) + indelCost(ux)];
    y.forEach((uy, j) => {
      cur.push(
        Math.min(
          (prev[j + 1] as number) + indelCost(ux),
          (cur[j] as number) + indelCost(uy),
          (prev[j] as number) + subCost(ux, uy),
        ),
      );
    });
    prev = cur;
  }
  return prev.at(-1) as number;
}

/** 0 = the same sounds; about 1 = nothing in common. */
export function soundScore(heard: string, phrase: string): number {
  const weight = (s: string) => soundUnits(s).reduce((sum, u) => sum + indelCost(u), 0);
  const total = Math.max(weight(heard), weight(phrase), 1);
  return soundDistance(heard, phrase) / total;
}

/** The ways a legal move is said: with and without "takes", "check", "pawn"… */
export function movePhrases(move: SpokenMoveInfo): string[] {
  const said = spokenMove(move);
  const core = said.replace(/, (check|mate)$/, "");
  const phrases = new Set([core, said]);
  const castling = move.san.startsWith("O-O-O")
    ? ["castles long", "castle long", "castle queenside"]
    : move.san.startsWith("O-O")
      ? ["castles short", "castle short", "castle kingside"]
      : [];
  for (const p of castling) phrases.add(p);
  if (move.captured) phrases.add(core.replace(" takes ", " "));
  if (move.piece === "p" && !move.captured) {
    phrases.add(`pawn ${core}`);
    phrases.add(`pawn to ${core}`);
  }
  if (move.promotion) phrases.add(core.replace(" promotes to ", " "));
  // "knight b 1 d 2" is also said "knight b d 2" (just the file the notation
  // names), or "knight 1 d 2" for a rank: how the notation itself reads.
  const named = /^[KQRBN]([a-h]?[1-8]?)x?[a-h][1-8]/.exec(move.san)?.[1];
  if (named) {
    const piece = core.split(" ")[0] as string;
    const takes = move.captured ? " takes" : "";
    phrases.add(`${piece} ${named.split("").join(" ")}${takes} ${move.to[0]} ${move.to[1]}`);
  }
  return [...phrases];
}

const PIECE_LETTER: Record<string, string> = { king: "k", queen: "q", rook: "r", bishop: "b", knight: "n" };

/**
 * What a vocabulary phrase means, as piece + square: "rook h 8" → "rh8",
 * "knight takes e 5" → "nxe5", "e takes d 5" → "pexd5".
 */
export function phraseKey(phrase: string): string {
  if (phrase === "short castle") return "O-O";
  if (phrase === "long castle") return "O-O-O";
  const words = phrase.split(" ");
  const piece = PIECE_LETTER[words[0] as string];
  if (piece && words[1] === "takes") return `${piece}x${words[2]}${words[3]}`;
  if (piece) return `${piece}${words[1]}${words[2]}`;
  if (words[1] === "takes") return `p${words[0]}x${words[2]}${words[3]}`;
  return `p${words[0]}${words[1]}`;
}

/**
 * The same keys for the legal moves, so "knight d 2" counts as legal when a
 * knight can go to d2. "Takes" counts only for a capture: "knight takes e 5"
 * is not legal when e5 is empty, even if a knight can go there.
 */
function legalKeys(legal: readonly SpokenMoveInfo[]): Set<string> {
  const keys = new Set<string>();
  for (const m of legal) {
    if (m.san.startsWith("O-O-O")) keys.add("O-O-O");
    else if (m.san.startsWith("O-O")) keys.add("O-O");
    keys.add(`${m.piece}${m.to}`);
    if (m.captured && m.piece !== "p") keys.add(`${m.piece}x${m.to}`);
    if (m.piece === "p" && m.captured) keys.add(`p${m.from[0]}x${m.to}`);
  }
  return keys;
}

const FILES = "abcdefgh";
const PIECE_WORDS = ["king", "queen", "rook", "bishop", "knight"];
let vocabulary: string[] | null = null;

/** Every move phrase chess has, legal or not (to recognise an illegal move). */
export function moveVocabulary(): string[] {
  if (vocabulary) return vocabulary;
  const out: string[] = ["short castle", "long castle"];
  for (const file of FILES) {
    for (let rank = 1; rank <= 8; rank++) {
      for (const piece of PIECE_WORDS) {
        out.push(`${piece} ${file} ${rank}`);
        out.push(`${piece} takes ${file} ${rank}`);
      }
      out.push(`${file} ${rank}`);
      for (const from of FILES) {
        if (Math.abs(from.charCodeAt(0) - file.charCodeAt(0)) === 1 && rank > 1 && rank < 8)
          out.push(`${from} takes ${file} ${rank}`);
      }
    }
  }
  vocabulary = out;
  return out;
}

export type SoundVerdict =
  | { kind: "move"; move: SpokenMoveInfo; phrase: string; score: number }
  /** "Did you mean X or Y?" for two legal moves; "Did you mean X?" for one that an illegal move sounds just as like. */
  | { kind: "ask"; options: SpokenMoveInfo[] }
  /** Not legal here; `nearest` is the one legal move close enough to offer back. */
  | { kind: "illegal"; phrase: string; nearest?: SpokenMoveInfo }
  | { kind: "none" };

export const SOUND_LIMITS = {
  /** Above this, nothing sounds like what was heard. */
  maxScore: 0.55,
  /** The best move must be at least this much closer than the next one, or the player is asked… */
  minGap: 0.1,
  /** …but only when the best is this close: weak guesses are not offered ("say that again" instead). */
  askMax: 0.4,
  /** An illegal phrase this close… */
  illegalMax: 0.3,
  /** …and this much closer than any legal move means "not legal here". */
  illegalMargin: 0.12,
  /** A legal move this close to an illegal one heard is offered back ("Did you mean…?"). */
  offerMax: 0.3,
};

/** Decides from sounds already known: `soundsOf` gives the sounds of any phrase. */
export function decideBySound(
  heard: string,
  legal: readonly SpokenMoveInfo[],
  soundsOf: (phrase: string) => string,
  vocab: readonly string[] = moveVocabulary(),
): SoundVerdict {
  const h = soundsOf(heard);
  if (!h) return { kind: "none" };
  const ranked = legal
    .map((move) => {
      let best = { score: Number.POSITIVE_INFINITY, phrase: "" };
      for (const phrase of movePhrases(move)) {
        const score = soundScore(h, soundsOf(phrase));
        if (score < best.score) best = { score, phrase };
      }
      return { move, ...best };
    })
    .sort((a, b) => a.score - b.score);
  const best = ranked[0];
  const second = ranked[1];

  const allowed = legalKeys(legal);
  let illegal = { score: Number.POSITIVE_INFINITY, phrase: "" };
  for (const phrase of vocab) {
    if (allowed.has(phraseKey(phrase))) continue;
    const score = soundScore(h, soundsOf(phrase));
    if (score < illegal.score) illegal = { score, phrase };
  }
  const bestLegal = best?.score ?? Number.POSITIVE_INFINITY;
  const rivalLegal = !!second && !!best && second.score - best.score < SOUND_LIMITS.minGap;
  if (illegal.score <= SOUND_LIMITS.illegalMax && illegal.score + SOUND_LIMITS.illegalMargin < bestLegal) {
    const offer = best && best.score <= SOUND_LIMITS.offerMax && !rivalLegal;
    return offer
      ? { kind: "illegal", phrase: illegal.phrase, nearest: best.move }
      : { kind: "illegal", phrase: illegal.phrase };
  }
  if (!best || best.score > SOUND_LIMITS.maxScore) return { kind: "none" };
  if (rivalLegal && second) {
    if (best.score > SOUND_LIMITS.askMax) return { kind: "none" };
    return { kind: "ask", options: [best.move, second.move] };
  }
  // A move that is not legal sounds as close or closer: the player may well
  // have said it (a slip about the position), so the legal one is offered, not
  // played. Only "as close" counts, not "nearly": the files a and e are both
  // just a vowel ("ay", "ee"), so "a 4" is always nearly "e 4".
  if (illegal.score <= best.score + 1e-9) {
    if (best.score > SOUND_LIMITS.askMax) return { kind: "none" };
    return { kind: "ask", options: [best.move] };
  }
  return { kind: "move", move: best.move, phrase: best.phrase, score: best.score };
}

/** Sounds already fetched, by phrase (the vocabulary repeats every move). */
const known = new Map<string, string>();
onTestReset(() => {
  known.clear();
  vocabulary = null;
});

/** Fetches the sounds it does not know yet in one call, then decides. */
export async function matchBySound(
  heard: string,
  legal: readonly SpokenMoveInfo[],
  fetchSounds: (texts: string[]) => Promise<string[]>,
): Promise<SoundVerdict> {
  const needed = [heard, ...legal.flatMap(movePhrases), ...moveVocabulary()].filter((t) => !known.has(t));
  const unique = [...new Set(needed)];
  if (unique.length > 0) {
    const sounds = await fetchSounds(unique);
    for (const [i, t] of unique.entries()) known.set(t, sounds[i] ?? "");
  }
  return decideBySound(heard, legal, (t) => known.get(t) ?? "");
}
