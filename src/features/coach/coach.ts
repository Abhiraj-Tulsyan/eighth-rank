/**
 * The coach: one plain sentence saying why a move was bad (plus, at most, one
 * short supporting sentence). No language model: exact chess logic (legal
 * moves, exact exchanges, tactical patterns) checks each sentence's claim,
 * and the engine's line must agree before a sentence says material is lost.
 *
 * Sentences, highest priority first (the first whose check holds is used):
 *  1. allowsMate / allowsForcedMate: after the move the opponent can mate.
 *  2. missedMateInOne / missedMate: the mover had a forced mate and let it go.
 *  3. allowsMateThreat: the opponent's best reply threatens mate in one.
 *  4. hangs: a piece of the mover can be taken for free (an exact exchange that
 *     wins more than the move itself just took), and the engine's reply takes
 *     it or the line loses at least its value.
 *  5. leftUnprotected / exposed: as 4, for a piece that was safe before the move.
 *  6. freePiece: the engine's best move took a piece with no legal recapture.
 *  7. fork / skewer / discovered / pin / trapped: the opponent's reply makes
 *     the pattern, and their line wins 2+ points within 4 plies (new threats).
 *  8. missedThreat: as 7, but that reply was already threatened before the move.
 *  9. backRank: taking back would allow a back-rank mate, and the line wins material.
 * 10. missedTactic: the engine's best move made a pattern winning 2+ points.
 * 11. better / betterEval: the engine's best move and the winning chances lost.
 */
import { attacks } from "chessops/attacks";
import type { Chess } from "chessops/chess";
import { normalizeMove } from "chessops/chess";
import { makeSan } from "chessops/san";
import type { Color, NormalMove, Piece, Role, Square } from "chessops/types";
import { makeSquare, opposite, parseUci } from "chessops/util";
import { type Score, winningChances } from "@/engine/uciInfo";
import type { AfterMove, PositionEval } from "@/features/analysis/moveQuality";
import { materialLost } from "@/features/analysis/moveQuality";
import { positionFromFen } from "@/features/game/game";
import { type Motif, motifsOf, recapturesAllowingBackRankMate } from "./motifs";
import { capturesOn, materialBalance, nullMove, PIECE_VALUE, seeCapture, seeSquare } from "./see";
import { matesInOne } from "./threats";

export type CoachKey =
  | "allowsMate"
  | "allowsForcedMate"
  | "missedMateInOne"
  | "missedMate"
  | "allowsMateThreat"
  | "hangs"
  | "leftUnprotected"
  | "exposed"
  | "freePiece"
  | "fork"
  | "skewer"
  | "discovered"
  | "discoveredCheck"
  | "pin"
  | "trapped"
  | "missedThreat"
  | "backRank"
  | "missedTactic"
  | "better"
  | "betterEval"
  | "takesIt";

export type CoachParams = Record<string, string | number>;

/** One sentence: what it says (`text`), and how to say it again (`key` and `params`). */
export interface CoachSentence {
  key: CoachKey;
  params: CoachParams;
  text: string;
}

/** The coach's reason for a move: one sentence, and at most one supporting sentence (in `text` too). */
export interface CoachExplanation extends CoachSentence {
  /** The supporting sentence alone, when there is one (its text is already at the end of `text`). */
  support?: CoachSentence;
}

export interface CoachInput {
  /** The position before the move (FEN). */
  fenBefore: string;
  /** The move played (UCI; castling as the king's two-square move or king-takes-rook). */
  played: string;
  /** The engine's view of the position before the move: score, best move, best line. */
  before: PositionEval;
  /**
   * The engine's view after the move (the opponent to move; score from the
   * opponent's side, `line` the opponent's best line), or how the game ended there.
   */
  after: AfterMove;
}

/** Material points (pawn 1, knight 3…) the line must win for a pattern to be named. */
const MOTIF_GAIN = 2;
/** Motifs must win their material within this many plies of the line. */
const MOTIF_PLIES = 4;

const MOTIF_PHRASE: Record<string, (p: CoachParams) => string> = {
  fork: (p) => `it attacks your ${target(p, "a")} and ${target(p, "b")} at once`,
  skewer: (p) => `it attacks your ${target(p, "a")} and wins your ${target(p, "b")} behind it`,
  discovered: (p) => `it uncovers an attack on your ${target(p, "a")}`,
  discoveredCheck: (p) =>
    `it uncovers a check from the ${p.slider} on ${p.sliderSquare}${p.aPiece ? ` and attacks your ${target(p, "a")}` : ""}`,
  pin: (p) => `it pins your ${target(p, "a")} to your king`,
  trapped: (p) => `it traps your ${target(p, "a")}`,
};

const MISSED_PHRASE: Record<string, (p: CoachParams) => string> = {
  fork: (p) =>
    `${p.best} would have attacked ${p.opponent}'s ${target(p, "a")} and ${target(p, "b")} at once (a fork).`,
  skewer: (p) =>
    `${p.best} would have won ${p.opponent}'s ${target(p, "b")} behind the ${target(p, "a")} (a skewer).`,
  discovered: (p) =>
    `${p.best} would have uncovered an attack on ${p.opponent}'s ${target(p, "a")} (a discovered attack).`,
  discoveredCheck: (p) =>
    `${p.best} would have uncovered a check from your ${p.slider} on ${p.sliderSquare}${p.aPiece ? ` and attacked ${p.opponent}'s ${target(p, "a")}` : ""} (a discovered attack).`,
  pin: (p) => `${p.best} would have pinned ${p.opponent}'s ${target(p, "a")} to the king.`,
  trapped: (p) => `${p.best} would have trapped ${p.opponent}'s ${target(p, "a")}.`,
};

/** "king", or "rook on a8": a target named by its params `${name}Piece` and `${name}Square`. */
function target(p: CoachParams, name: string): string {
  const piece = String(p[`${name}Piece`]);
  return piece === "king" ? "king" : `${piece} on ${p[`${name}Square`]}`;
}

const TEMPLATES: Record<CoachKey, (p: CoachParams) => string> = {
  allowsMate: (p) => `After ${p.move}, ${p.opponent} can checkmate with ${p.mate}.`,
  allowsForcedMate: (p) => `After ${p.move}, ${p.opponent} can force mate in ${p.n}.`,
  missedMateInOne: (p) => `You had checkmate in one: ${p.best}.`,
  missedMate: (p) => `You had mate in ${p.n} starting with ${p.best}.`,
  allowsMateThreat: (p) =>
    `After ${p.move}, ${p.opponent} can play ${p.reply}, threatening checkmate with ${p.mate}.`,
  hangs: (p) => `Your ${p.piece} on ${p.square} can be taken for free.`,
  leftUnprotected: (p) => `This move left your ${p.piece} on ${p.square} unprotected.`,
  exposed: (p) => `This move exposed your ${p.piece} on ${p.square}: it can now be taken for free.`,
  freePiece: (p) => `${p.opponent}'s ${p.piece} on ${p.square} was free: ${p.best} takes it.`,
  fork: (p) => `${p.reply} attacks your ${target(p, "a")} and ${target(p, "b")} at once (a fork).`,
  skewer: (p) =>
    `${p.reply} attacks your ${target(p, "a")} and wins your ${target(p, "b")} behind it (a skewer).`,
  discovered: (p) => `${p.reply} uncovers an attack on your ${target(p, "a")} (a discovered attack).`,
  discoveredCheck: (p) =>
    `${p.reply} uncovers a check from the ${p.slider} on ${p.sliderSquare}${p.aPiece ? ` and attacks your ${target(p, "a")}` : ""} (a discovered attack).`,
  pin: (p) => `${p.reply} pins your ${target(p, "a")} to your king.`,
  trapped: (p) => `${p.reply} traps your ${target(p, "a")}.`,
  missedThreat: (p) =>
    `You missed the threat ${p.reply}: ${MOTIF_PHRASE[String(p.motif)]?.(p) ?? "it wins material"}.`,
  backRank: (p) => `Your king has no escape square; a check on rank ${p.rank} would be mate.`,
  missedTactic: (p) => MISSED_PHRASE[String(p.motif)]?.(p) ?? `${p.best} would have won material.`,
  better: (p) => `${p.best} was better: your winning chances went from ${p.from}% to ${p.to}%.`,
  betterEval: (p) => `${p.best} was better: your evaluation went from ${p.from} to ${p.to}.`,
  takesIt: (p) => `${p.capture} wins it.`,
};

/** The sentence for a key and its params (to show a stored explanation again). */
export function renderCoach(key: CoachKey, params: CoachParams): string {
  return TEMPLATES[key](params);
}

function sentence(key: CoachKey, params: CoachParams): CoachSentence {
  return { key, params, text: renderCoach(key, params) };
}

function explanation(main: CoachSentence, support?: CoachSentence): CoachExplanation {
  return support
    ? { ...main, text: `${main.text} ${support.text}`, support }
    : { key: main.key, params: main.params, text: main.text };
}

const colorName = (color: Color) => (color === "white" ? "White" : "Black");

function played(pos: Chess, move: NormalMove): Chess {
  const after = pos.clone();
  after.play(move);
  return after;
}

/** A UCI move as a legal chessops move in `pos` (castling normalised), or null. */
function legalMove(pos: Chess, uci: string): NormalMove | null {
  const parsed = parseUci(uci);
  if (!parsed || !("from" in parsed)) return null;
  const move = normalizeMove(pos, parsed) as NormalMove;
  return pos.isLegal(move) ? move : null;
}

/** The legal start of a line of UCI moves. */
function legalLine(pos: Chess, ucis: readonly string[]): NormalMove[] {
  const line: NormalMove[] = [];
  const at = pos.clone();
  for (const uci of ucis) {
    const move = legalMove(at, uci);
    if (!move) break;
    line.push(move);
    at.play(move);
  }
  return line;
}

const sameMove = (a: NormalMove, b: NormalMove) =>
  a.from === b.from && a.to === b.to && (a.promotion ?? null) === (b.promotion ?? null);

/**
 * The most material `side` is ahead, compared with `start`, after the line's
 * replies (every second ply, or at the line's end), within `plies` plies.
 */
export function lineGain(
  start: Chess,
  line: readonly NormalMove[],
  side: Color,
  plies = MOTIF_PLIES,
): number {
  const base = materialBalance(start, side);
  const pos = start.clone();
  let best = Number.NEGATIVE_INFINITY;
  const n = Math.min(plies, line.length);
  for (let k = 1; k <= n; k++) {
    pos.play(line[k - 1] as NormalMove);
    if (k % 2 === 0 || k === n) best = Math.max(best, materialBalance(pos, side) - base);
  }
  return best === Number.NEGATIVE_INFINITY ? 0 : best;
}

/** The piece that would be captured by `move` (en passant included): its square, or undefined. */
function capturedSquare(pos: Chess, move: NormalMove): Square | undefined {
  // Castling is written as the king moving onto its own rook: nothing is taken.
  if (pos.board[opposite(pos.turn)].has(move.to)) return move.to;
  if (pos.board.getRole(move.from) === "pawn" && move.to === pos.epSquare) {
    return move.to + (pos.turn === "white" ? -8 : 8);
  }
  return undefined;
}

function targetParams(pos: Chess, squares: readonly Square[]): CoachParams {
  const params: CoachParams = {};
  squares.slice(0, 2).forEach((square, i) => {
    const name = i === 0 ? "a" : "b";
    params[`${name}Piece`] = pos.board.getRole(square) as Role;
    params[`${name}Square`] = makeSquare(square);
  });
  return params;
}

/** The pieces (not pawns or the king) the piece on `square` attacks, most valuable first. */
function attackedByMoved(pos: Chess, square: Square): Square[] {
  const piece = pos.board.get(square) as Piece; // the piece that just moved there
  return [...attacks(piece, square, pos.board.occupied).intersect(pos.board[opposite(piece.color)])]
    .filter((s) => {
      const role = pos.board.getRole(s);
      return role !== undefined && role !== "pawn" && role !== "king";
    })
    .sort((a, b) => PIECE_VALUE[pos.board.getRole(b) as Role] - PIECE_VALUE[pos.board.getRole(a) as Role])
    .slice(0, 1);
}

/** The motif as sentence params (the pieces it hits named in `pos`, after the motif move). */
function motifParams(motif: Motif, pos: Chess): { key: CoachKey; params: CoachParams } {
  switch (motif.kind) {
    case "fork":
      return { key: "fork", params: targetParams(pos, motif.targets) };
    case "skewer":
      return { key: "skewer", params: targetParams(pos, [motif.front, motif.behind]) };
    case "discovered":
      return motif.check
        ? {
            key: "discoveredCheck",
            params: {
              slider: pos.board.getRole(motif.slider) as Role,
              sliderSquare: makeSquare(motif.slider),
              ...targetParams(pos, attackedByMoved(pos, motif.moved)),
            },
          }
        : { key: "discovered", params: targetParams(pos, [motif.target]) };
    case "pin":
      return { key: "pin", params: targetParams(pos, [motif.pinned]) };
    case "trapped":
      return { key: "trapped", params: targetParams(pos, [motif.square]) };
  }
}

interface Facts {
  fenBefore: string;
  played: string;
  pos: Chess;
  us: Color;
  them: Color;
  move: NormalMove;
  san: string;
  after: Chess;
  before: PositionEval;
  afterEval: AfterMove;
  /** The opponent's best line after the move (legal moves only). */
  reply: NormalMove[];
  /** The mover's best line before the move. */
  best: NormalMove[];
}

/** Our score after the move (the engine scored it for the opponent). */
function ourScoreAfter(afterEval: AfterMove): Score | null {
  if (afterEval === "checkmate") return null;
  if (afterEval === "draw") return { kind: "cp", value: 0 };
  return { kind: afterEval.score.kind, value: -afterEval.score.value };
}

function mateSentences(f: Facts): CoachExplanation | null {
  // 1. The opponent can mate now.
  const mates = matesInOne(f.after);
  const engineMate = mates.find((m) => f.reply[0] && sameMove(m, f.reply[0])) ?? mates[0];
  if (engineMate) {
    return explanation(
      sentence("allowsMate", {
        move: f.san,
        opponent: colorName(f.them),
        mate: makeSan(f.after, engineMate),
      }),
    );
  }
  const theirScore = typeof f.afterEval === "string" ? null : f.afterEval.score;
  const wasMated = f.before.score.kind === "mate" && f.before.score.value < 0;
  if (theirScore?.kind === "mate" && theirScore.value > 1 && !wasMated) {
    return explanation(
      sentence("allowsForcedMate", { move: f.san, opponent: colorName(f.them), n: theirScore.value }),
    );
  }
  // 2. We had a mate and let it go.
  const ours = matesInOne(f.pos);
  if (ours.length > 0) {
    const best = ours.find((m) => f.best[0] && sameMove(m, f.best[0])) ?? (ours[0] as NormalMove);
    return explanation(sentence("missedMateInOne", { best: makeSan(f.pos, best) }));
  }
  const ourScore = ourScoreAfter(f.afterEval);
  const stillMating = ourScore?.kind === "mate" && ourScore.value > 0;
  if (f.before.score.kind === "mate" && f.before.score.value > 1 && !stillMating && f.best[0]) {
    return explanation(sentence("missedMate", { n: f.before.score.value, best: makeSan(f.pos, f.best[0]) }));
  }
  return null;
}

/** 3. The opponent's best reply threatens mate in one (and is not simply a winning capture). */
function mateThreatSentence(f: Facts): CoachExplanation | null {
  const reply = f.reply[0];
  if (!reply) return null;
  if (capturedSquare(f.after, reply) !== undefined && seeCapture(f.after, reply) > 0) return null;
  const replied = played(f.after, reply);
  const passed = nullMove(replied);
  if (!passed) return null;
  const mate = matesInOne(passed)[0];
  if (!mate) return null;
  if (lineGain(f.after, f.reply, f.them) < MOTIF_GAIN) return null;
  return explanation(
    sentence("allowsMateThreat", {
      move: f.san,
      opponent: colorName(f.them),
      reply: makeSan(f.after, reply),
      mate: makeSan(passed, mate),
    }),
  );
}

/** 4 and 5. A piece of ours can be won now, and the engine's line takes it. */
function hangingSentence(f: Facts): CoachExplanation | null {
  const reply = f.reply[0];
  const replyTakes = reply ? capturedSquare(f.after, reply) : undefined;
  const lost = typeof f.afterEval === "string" ? 0 : materialLost(f.fenBefore, f.played, f.afterEval.line);
  // What the move itself took counts: a piece taken back after a fair swap was not free.
  const took = capturedSquare(f.pos, f.move);
  const tookValue = took === undefined ? 0 : PIECE_VALUE[f.pos.board.getRole(took) as Role];
  const candidates: { square: Square; role: Role; capture: NormalMove }[] = [];
  for (const square of f.after.board[f.us]) {
    const role = f.after.board.getRole(square);
    if (!role || role === "king") continue;
    const exchange = seeSquare(f.after, square);
    if (!exchange || exchange.gain <= (square === f.move.to ? tookValue : 0)) continue;
    const agreed = replyTakes === square || lost >= PIECE_VALUE[role];
    if (agreed) candidates.push({ square, role, capture: exchange.move });
  }
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      Number(b.square === replyTakes) - Number(a.square === replyTakes) ||
      PIECE_VALUE[b.role] - PIECE_VALUE[a.role],
  );
  const pick = candidates[0] as (typeof candidates)[number];
  const capture = reply && replyTakes === pick.square ? reply : pick.capture;
  const support = sentence("takesIt", { capture: makeSan(f.after, capture) });
  const params = { piece: pick.role, square: makeSquare(pick.square) };
  if (pick.square === f.move.to) return explanation(sentence("hangs", params), support);
  // Was it safe before the move? (Asked with the opponent to move: a pass, impossible when we were in check.)
  const passed = nullMove(f.pos);
  const beforeExchange = passed ? seeSquare(passed, pick.square) : null;
  if (!passed || (beforeExchange && beforeExchange.gain > 0)) {
    return explanation(sentence("hangs", params), support);
  }
  // The moved piece defended it before (it attacked the square), or the move opened a line to it.
  const defended = f.pos.kingAttackers(pick.square, f.us, f.pos.board.occupied).has(f.move.from);
  return explanation(sentence(defended ? "leftUnprotected" : "exposed", params), support);
}

/** 6. The engine's best move took a piece that nothing could take back. */
function freePieceSentence(f: Facts): CoachExplanation | null {
  const best = f.best[0];
  if (!best) return null;
  const takes = capturedSquare(f.pos, best);
  if (takes === undefined) return null;
  const role = f.pos.board.getRole(takes) as Role;
  const ourTakes = capturedSquare(f.pos, f.move);
  if (ourTakes === takes) return null; // we took it too (with another piece)
  const after = played(f.pos, best);
  if (capturesOn(after, best.to).length > 0) return null;
  return explanation(
    sentence("freePiece", {
      opponent: colorName(f.them),
      piece: role,
      square: makeSquare(takes),
      best: makeSan(f.pos, best),
    }),
  );
}

/** 7 and 8. The opponent's reply makes a winning pattern (new, or a threat we ignored). */
function motifSentence(f: Facts): CoachExplanation | null {
  const reply = f.reply[0];
  if (!reply) return null;
  if (lineGain(f.after, f.reply, f.them) < MOTIF_GAIN) return null;
  const replied = played(f.after, reply);
  for (const motif of motifsOf(f.after, reply)) {
    const described = motifParams(motif, replied);
    const san = makeSan(f.after, reply);
    // Was the same move, with the same pattern, already there before our move?
    const passed = nullMove(f.pos);
    const before = passed?.isLegal(reply) ? motifsOf(passed, reply) : [];
    const threatened = before.some((m) => m.kind === motif.kind);
    if (threatened) {
      return explanation(sentence("missedThreat", { reply: san, motif: described.key, ...described.params }));
    }
    return explanation(sentence(described.key, { reply: san, ...described.params }));
  }
  return null;
}

/** 9. Taking back on the reply's square would allow a back-rank mate, and the line wins material. */
function backRankSentence(f: Facts): CoachExplanation | null {
  const reply = f.reply[0];
  if (!reply) return null;
  if (lineGain(f.after, f.reply, f.them) < MOTIF_GAIN) return null;
  const replied = played(f.after, reply);
  const recaptures = capturesOn(replied, reply.to);
  if (recaptures.length === 0) return null;
  if (recapturesAllowingBackRankMate(replied, reply.to).length !== recaptures.length) return null;
  return explanation(sentence("backRank", { rank: f.us === "white" ? 1 : 8 }));
}

/** 10. The engine's best move made a pattern that wins material. */
function missedTacticSentence(f: Facts): CoachExplanation | null {
  const best = f.best[0];
  if (!best) return null;
  if (lineGain(f.pos, f.best, f.us) < MOTIF_GAIN) return null;
  const after = played(f.pos, best);
  for (const motif of motifsOf(f.pos, best)) {
    const described = motifParams(motif, after);
    return explanation(
      sentence("missedTactic", {
        best: makeSan(f.pos, best),
        opponent: colorName(f.them),
        motif: described.key,
        ...described.params,
      }),
    );
  }
  return null;
}

function percent(score: Score): number {
  return Math.round(50 + 50 * winningChances(score, Number.POSITIVE_INFINITY));
}

/**
 * A score from our side as people write it: "+1.5", "-0.3", "#3" (we mate in
 * 3), "#-2" (we are mated in 2). `afterOurMove`: the score is of the position
 * after our move, so a mate of ours counts that move too (mate in 2 before
 * the move and mate in 1 after it are the same mate).
 */
function formatOurs(score: Score, afterOurMove = false): string {
  if (score.kind === "mate") return `#${score.value > 0 && afterOurMove ? score.value + 1 : score.value}`;
  const pawns = score.value / 100;
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

/** 11. The engine's move, and what this one cost. */
function betterSentence(f: Facts): CoachExplanation | null {
  const best = f.best[0];
  const ours = ourScoreAfter(f.afterEval);
  if (!best || !ours) return null;
  const from = percent(f.before.score);
  const to = percent(ours);
  const san = makeSan(f.pos, best);
  if (from > to) return explanation(sentence("better", { best: san, from, to }));
  const a = formatOurs(f.before.score);
  const b = formatOurs(ours, true);
  if (a === b) return null;
  return explanation(sentence("betterEval", { best: san, from: a, to: b }));
}

/**
 * Why the move was bad, in one sentence (and at most one supporting one), or
 * null when there is nothing to say: the move was the engine's own choice,
 * it mated, or it was not legal here.
 *
 * Meant for moves judged an inaccuracy or worse (moveQuality's judgeMove);
 * for a move that lost nothing it may still name the better move. The result
 * can be stored: `renderCoach(key, params)` gives the same main sentence again,
 * and `support` holds the supporting sentence's key and params.
 *
 * ```ts
 * const reason = explainMove({ fenBefore, played: "d4a7", before, after });
 * reason?.text; // "Your queen on a7 can be taken for free. Rxa7 wins it."
 * ```
 */
export function explainMove(input: CoachInput): CoachExplanation | null {
  let pos: Chess;
  try {
    pos = positionFromFen(input.fenBefore);
  } catch {
    return null;
  }
  const move = legalMove(pos, input.played);
  if (!move) return null;
  if (input.after === "checkmate") return null;
  const best = legalLine(pos, [input.before.best, ...(input.before.line?.slice(1) ?? [])]);
  if (best[0] && sameMove(best[0], move)) return null;
  const after = played(pos, move);
  const facts: Facts = {
    fenBefore: input.fenBefore,
    played: input.played,
    pos,
    us: pos.turn,
    them: opposite(pos.turn),
    move,
    san: makeSan(pos, move),
    after,
    before: input.before,
    afterEval: input.after,
    reply: typeof input.after === "string" ? [] : legalLine(after, input.after.line ?? [input.after.best]),
    best,
  };
  return (
    mateSentences(facts) ??
    mateThreatSentence(facts) ??
    hangingSentence(facts) ??
    freePieceSentence(facts) ??
    motifSentence(facts) ??
    backRankSentence(facts) ??
    missedTacticSentence(facts) ??
    betterSentence(facts)
  );
}
