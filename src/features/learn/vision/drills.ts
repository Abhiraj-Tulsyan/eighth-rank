/**
 * The board-vision drills: what each one asks, how a question is made, and
 * how an answer is judged and explained in one plain sentence. Pure: a
 * question depends only on the item picked (selection.ts) and the seed.
 */
import type { Color, SquareName } from "@/features/game/game";
import {
  decodeHunt,
  type HuntMove,
  type HuntPosition,
  huntItems,
  huntPosition,
  huntResult,
  huntSentence,
  huntSets,
} from "./checksCaptures";
import {
  DIAGONALS,
  type Diagonal,
  diagonalById,
  diagonalName,
  diagonalNeighbours,
  distancesFrom,
  mirrorDiagonal,
  PIECE_LETTER,
  PIECE_NAME,
  reach,
  rotateDiagonal,
  sharedDiagonal,
  shortestRoute,
  VISION_PIECES,
  type VisionPiece,
} from "./geometry";
import type { Rng } from "./random";
import type { Pick } from "./selection";
import {
  ALL_SQUARES,
  chebyshev,
  describeMiss,
  fileOf,
  placeFrom,
  rankOf,
  rotate180,
  squareColor,
} from "./squares";

export type DrillId =
  | "find-square"
  | "name-square"
  | "light-dark"
  | "piece-move"
  | "piece-reach"
  | "diagonal-same"
  | "diagonal-pick"
  | "diagonal-name"
  | "distance"
  | "checks-captures"
  | "remember-position"
  | "moves-in-head";

/** Which pieces a piece drill uses: one of them, or any (a new one each question). */
export type PieceChoice = VisionPiece | "all";

export interface DrillMode {
  drill: DrillId;
  /** The mode's name in the drill's mode switch. */
  label: string;
  /** What to do, in one sentence. */
  how: string;
}

/** A drill as listed in Learn → Board vision; some have more than one mode. */
export interface DrillGroup {
  id: string;
  title: string;
  summary: string;
  modes: readonly DrillMode[];
  /** The drill uses a piece, chosen in the drill's settings. */
  pieces: boolean;
}

export const DRILL_GROUPS: readonly DrillGroup[] = [
  {
    id: "find-square",
    title: "Find the square",
    summary: "A square is named: click it.",
    modes: [
      { drill: "find-square", label: "Find the square", how: "A square is named: click it on the board." },
    ],
    pieces: false,
  },
  {
    id: "name-square",
    title: "Name the square",
    summary: "A square lights up: pick its name.",
    modes: [
      {
        drill: "name-square",
        label: "Name the square",
        how: "One square is marked on the board: pick its name from three.",
      },
    ],
    pieces: false,
  },
  {
    id: "light-dark",
    title: "Light or dark",
    summary: "A square is named: is it light or dark?",
    modes: [
      {
        drill: "light-dark",
        label: "Light or dark",
        how: "A square is named: say whether it is light or dark without looking. The board shows it after you answer.",
      },
    ],
    pieces: false,
  },
  {
    id: "piece-moves",
    title: "Piece moves",
    summary: "Play the move that is named, or find every square a piece reaches.",
    modes: [
      {
        drill: "piece-move",
        label: "Play the move",
        how: "One piece on an empty board and a move named in words and notation: play it on the board.",
      },
      {
        drill: "piece-reach",
        label: "Every square it reaches",
        how: "Click every square the piece can move to, then Check.",
      },
    ],
    pieces: true,
  },
  {
    id: "diagonals",
    title: "Diagonals",
    summary: "Same diagonal or not, which square shares one, and naming a diagonal.",
    modes: [
      {
        drill: "diagonal-same",
        label: "Same diagonal?",
        how: "Two squares are named: are they on one diagonal?",
      },
      {
        drill: "diagonal-pick",
        label: "Which shares it?",
        how: "A square is named: which of three squares shares a diagonal with it?",
      },
      {
        drill: "diagonal-name",
        label: "Name the diagonal",
        how: "A diagonal is marked: pick its name by its two end squares.",
      },
    ],
    pieces: false,
  },
  {
    id: "distance",
    title: "Piece distance",
    summary: "How many moves a piece needs from one square to another, worked out without looking.",
    modes: [
      {
        drill: "distance",
        label: "Piece distance",
        how:
          "A piece and two squares are named and the board is covered: how many moves does it need? " +
          "The board shows the piece and one shortest route after you answer.",
      },
    ],
    pieces: true,
  },
  {
    id: "checks-captures",
    title: "Checks and captures",
    summary: "Before every move, look at all your checks, then all your captures.",
    modes: [
      {
        drill: "checks-captures",
        label: "Checks and captures",
        how:
          "A position from a real game, with the side the board is seen from to move. Play every move " +
          "that gives check, then Done; then every capture, then Done. Each move goes back once it is " +
          "counted, and the end shows what you missed.",
      },
    ],
    pieces: false,
  },
  {
    id: "remember-position",
    title: "Remember a position",
    summary: "A position is shown for a few seconds: put the pieces back from memory.",
    modes: [
      {
        drill: "remember-position",
        label: "Remember a position",
        how:
          "A position is shown for the time you choose, then hidden: put every piece back on its square " +
          "(pick a piece, then click its squares), then Check. Five positions.",
      },
    ],
    pieces: false,
  },
  {
    id: "moves-in-head",
    title: "Moves in your head",
    summary: "A few moves from the start, the board covered: then one question about the position.",
    modes: [
      {
        drill: "moves-in-head",
        label: "Moves in your head",
        how:
          "From the starting position a few moves of a real opening are shown in words, with the board " +
          "covered: answer one question about the position they lead to. It starts at 2 moves (each " +
          "side's move counts as one) and grows to 10 as you get them right.",
      },
    ],
    pieces: false,
  },
];

/** Drills played as a session of their own (memoryStore.ts), not one question at a time here. */
export const OWN_SESSION_DRILLS: readonly DrillId[] = ["remember-position", "moves-in-head"];

export function groupOf(drill: DrillId): DrillGroup {
  return DRILL_GROUPS.find((g) => g.modes.some((m) => m.drill === drill)) as DrillGroup;
}

export function modeOf(drill: DrillId): DrillMode {
  return groupOf(drill).modes.find((m) => m.drill === drill) as DrillMode;
}

/** Drills answered by a quick click, where a right answer goes on by itself. */
export function goesOnByItself(drill: DrillId): boolean {
  return drill !== "piece-reach" && drill !== "distance" && drill !== "checks-captures";
}

/**
 * What a drill covers round by round: the squares, the diagonals, or (checks
 * and captures) the positions with `side` to move.
 */
export function itemsOf(drill: DrillId, side: Color = "white"): readonly string[] {
  if (drill === "checks-captures") return huntItems(side);
  return drill === "diagonal-name" ? DIAGONALS.map((d) => d.id) : ALL_SQUARES;
}

/** The squares an item stands for on a heat map (a diagonal: all of its squares). */
export function squaresOfItem(item: string): SquareName[] {
  const diagonal = diagonalById(item);
  if (diagonal) return [...diagonal.squares];
  return ALL_SQUARES.includes(item as SquareName) ? [item as SquareName] : [];
}

/** How an item is written in lists: a square as it is, a diagonal with an en dash ("b1–h7"). */
export function itemName(item: string): string {
  return diagonalName(item);
}

export interface Choice {
  /** Compared with the answer and saved: "e4", "light", "yes", "b1-h7", "3", "never". */
  value: string;
  label: string;
  /** The key that picks it; without one, its place (1, 2, 3) does. */
  key?: string;
}

/** The key that picks a choice: its own, else its place. */
export function keyOf(choices: readonly Choice[], choice: Choice): string {
  return choice.key ?? String(choices.indexOf(choice) + 1);
}

/** The choice a key picks (ignoring case). */
export function choiceForKey(choices: readonly Choice[], key: string): Choice | undefined {
  return choices.find((c) => keyOf(choices, c) === key.toLowerCase());
}

interface Common {
  drill: DrillId;
  /** The item asked about (selection.ts): a square or a diagonal id. */
  target: string;
  review: boolean;
  /** The question in short form, saved with the answer: "e4", "Nb1-c3", "b2 f6", "Na1-b2". */
  code: string;
}

export type Question = Common &
  (
    | { kind: "find"; square: SquareName }
    | { kind: "name"; square: SquareName; choices: Choice[] }
    | { kind: "color"; square: SquareName; choices: Choice[] }
    | { kind: "move"; piece: VisionPiece; from: SquareName; to: SquareName }
    | { kind: "reach"; piece: VisionPiece; from: SquareName; squares: SquareName[] }
    | { kind: "same-diagonal"; a: SquareName; b: SquareName; choices: Choice[] }
    | { kind: "pick-diagonal"; anchor: SquareName; choices: Choice[] }
    | { kind: "name-diagonal"; diagonal: Diagonal; choices: Choice[] }
    | {
        kind: "distance";
        piece: VisionPiece;
        from: SquareName;
        to: SquareName;
        choices: Choice[];
        /** One shortest route, both ends included; null when the piece can never get there. */
        route: SquareName[] | null;
      }
    | {
        kind: "checks-captures";
        position: HuntPosition;
        /** Every legal move, one per from-to pair; then those that give check, and the captures. */
        moves: HuntMove[];
        checks: HuntMove[];
        captures: HuntMove[];
      }
  );

export type ChoiceQuestion = Extract<Question, { choices: Choice[] }>;

export function hasChoices(q: Question): q is ChoiceQuestion {
  return "choices" in q;
}

/** "Nc3": the move as notation (one piece on the board, so never ambiguous). */
export function moveSan(piece: VisionPiece, to: SquareName): string {
  return `${PIECE_LETTER[piece]}${to}`;
}

/** "Knight to c3". */
export function moveWords(piece: VisionPiece, to: SquareName): string {
  return `${PIECE_NAME[piece]} to ${to}`;
}

/** For the yes/no questions: how many of each were asked this session, to keep them close to even. */
export interface YesNoCount {
  yes: number;
  no: number;
}

export interface AskContext {
  rng: Rng;
  pieces: PieceChoice;
  yesNo: YesNoCount;
}

const sameColorNeighbours = (sq: SquareName): SquareName[] =>
  ALL_SQUARES.filter((x) => x !== sq && chebyshev(x, sq) === 1 && squareColor(x) === squareColor(sq));

/** Three names for a marked square: its own, the square turned round, and a near neighbour of its colour. */
export function nameChoices(rng: Rng, square: SquareName): SquareName[] {
  const turned = rotate180(square);
  let near = sameColorNeighbours(square).filter((x) => x !== turned);
  if (near.length === 0) {
    near = ALL_SQUARES.filter(
      (x) => x !== turned && squareColor(x) === squareColor(square) && chebyshev(x, square) === 2,
    );
  }
  return rng.shuffle([square, turned, rng.pick(near)]);
}

/** Squares two files and ranks off one another by different amounts, never on one file or rank. */
function offDiagonal(a: SquareName, b: SquareName): boolean {
  const df = Math.abs(fileOf(a) - fileOf(b));
  const dr = Math.abs(rankOf(a) - rankOf(b));
  return df !== 0 && dr !== 0 && df !== dr;
}

/** Near misses: the same colour, off the diagonal by one step (file and rank distances differ by two). */
export function nearMisses(square: SquareName): SquareName[] {
  return ALL_SQUARES.filter((x) => {
    if (!offDiagonal(square, x)) return false;
    const df = Math.abs(fileOf(square) - fileOf(x));
    const dr = Math.abs(rankOf(square) - rankOf(x));
    return Math.abs(df - dr) === 2;
  });
}

/** Chance of a "yes" question: one half, leaning back towards even when one answer has come up more. */
export function yesChance(count: YesNoCount): number {
  return Math.min(0.9, Math.max(0.1, 0.5 - 0.2 * (count.yes - count.no)));
}

/** The same-length diagonals offered as names for `d`: always its turned-round twin when that differs. */
export function diagonalChoices(rng: Rng, d: Diagonal): Diagonal[] {
  const turned = rotateDiagonal(d);
  const mirrored = mirrorDiagonal(d);
  let others: Diagonal[];
  if (turned.id !== d.id) {
    others = [turned, rng.pick([mirrored, rotateDiagonal(mirrored)])];
  } else {
    // The two long diagonals: the other long one, and a seven-square neighbour.
    const neighbours = DIAGONALS.filter(
      (x) => x.direction === d.direction && x.squares.length === d.squares.length - 1,
    );
    others = [mirrored, rng.pick(neighbours)];
  }
  return rng.shuffle([d, ...others]);
}

/** Which answers a distance question offers, in order (the answer among them). */
export function distanceChoices(rng: Rng, piece: VisionPiece, answer: number | null): (number | null)[] {
  if (piece === "bishop") return [1, 2, null];
  if (piece === "rook" || piece === "queen") return [1, 2, 3];
  const most = piece === "knight" ? 6 : 7;
  const d = answer ?? 1;
  const lowest = Math.max(1, d - 2);
  const highest = Math.min(d, most - 2);
  const start = lowest + rng.int(highest - lowest + 1);
  return [start, start + 1, start + 2];
}

const countValue = (n: number | null): string => (n === null ? "never" : String(n));
const countLabel = (n: number | null): string => (n === null ? "Never" : String(n));

const YES_NO: Choice[] = [
  { value: "yes", label: "Yes", key: "y" },
  { value: "no", label: "No", key: "n" },
];
const LIGHT_DARK: Choice[] = [
  { value: "light", label: "Light", key: "l" },
  { value: "dark", label: "Dark", key: "d" },
];

const squareChoices = (squares: readonly SquareName[]): Choice[] =>
  squares.map((sq) => ({ value: sq, label: sq }));

function pieceFor(ctx: AskContext): VisionPiece {
  return ctx.pieces === "all" ? ctx.rng.pick(VISION_PIECES) : ctx.pieces;
}

/** The question for the item picked. */
export function makeQuestion(drill: DrillId, pick: Pick, ctx: AskContext): Question {
  const { rng } = ctx;
  const common = { drill, target: pick.target, review: pick.review };
  const square = pick.target as SquareName;
  switch (drill) {
    case "remember-position":
    case "moves-in-head":
      throw new Error(`${drill} has its own session (memoryStore.ts)`);
    case "find-square":
      return { ...common, code: square, kind: "find", square };
    case "name-square":
      return {
        ...common,
        code: square,
        kind: "name",
        square,
        choices: squareChoices(nameChoices(rng, square)),
      };
    case "light-dark":
      return { ...common, code: square, kind: "color", square, choices: LIGHT_DARK };
    case "piece-move": {
      // The target is where the piece goes; it starts on a square it can come from.
      const piece = pieceFor(ctx);
      const from = rng.pick(reach(piece, square));
      return {
        ...common,
        code: `${PIECE_LETTER[piece]}${from}-${square}`,
        kind: "move",
        piece,
        from,
        to: square,
      };
    }
    case "piece-reach": {
      const piece = pieceFor(ctx);
      return {
        ...common,
        code: `${PIECE_LETTER[piece]}${square}`,
        kind: "reach",
        piece,
        from: square,
        squares: reach(piece, square),
      };
    }
    case "diagonal-same": {
      const yes = rng.next() < yesChance(ctx.yesNo);
      let other: SquareName;
      if (yes) {
        other = rng.pick(diagonalNeighbours(square));
      } else if (rng.next() < 2 / 3) {
        other = rng.pick(nearMisses(square)); // same colour, so the colour gives nothing away
      } else {
        other = rng.pick(
          ALL_SQUARES.filter((x) => offDiagonal(square, x) && squareColor(x) !== squareColor(square)),
        );
      }
      const [a, b] = rng.next() < 0.5 ? [square, other] : [other, square];
      return { ...common, code: `${a} ${b}`, kind: "same-diagonal", a, b, choices: YES_NO };
    }
    case "diagonal-pick": {
      const answer = rng.pick(diagonalNeighbours(square));
      const misses = rng.shuffle(nearMisses(square)).slice(0, 2);
      return {
        ...common,
        code: `${square} ${answer}`,
        kind: "pick-diagonal",
        anchor: square,
        choices: squareChoices(rng.shuffle([answer, ...misses])),
      };
    }
    case "diagonal-name": {
      const diagonal = diagonalById(pick.target) as Diagonal;
      return {
        ...common,
        code: diagonal.id,
        kind: "name-diagonal",
        diagonal,
        choices: diagonalChoices(rng, diagonal).map((d) => ({ value: d.id, label: diagonalName(d) })),
      };
    }
    case "distance": {
      // Spread the answers: first how many moves, then a square that far.
      const piece = pieceFor(ctx);
      const byDistance = new Map<number | null, SquareName[]>();
      for (const [sq, n] of distancesFrom(piece, square)) {
        if (n === 0) continue;
        byDistance.set(n, [...(byDistance.get(n) ?? []), sq]);
      }
      const answer = rng.pick([...byDistance.keys()].sort((x, y) => (x ?? 99) - (y ?? 99)));
      const to = rng.pick(byDistance.get(answer) ?? []);
      return {
        ...common,
        code: `${PIECE_LETTER[piece]}${square}-${to}`,
        kind: "distance",
        piece,
        from: square,
        to,
        // The number keys pick the number itself (3 for "3"), N picks Never.
        choices: distanceChoices(rng, piece, answer).map((n) => ({
          value: countValue(n),
          label: countLabel(n),
          key: n === null ? "n" : String(n),
        })),
        route: shortestRoute(piece, square, to),
      };
    }
    case "checks-captures": {
      const position = huntPosition(pick.target) as HuntPosition;
      const { moves, checks, captures } = huntSets(position.fen);
      return { ...common, code: position.id, kind: "checks-captures", position, moves, checks, captures };
    }
  }
}

/** The right answer, as a choice's value (for a reach question: the squares, a1 first, space-separated). */
export function answerOf(q: Question): string {
  switch (q.kind) {
    case "find":
    case "name":
      return q.square;
    case "color":
      return squareColor(q.square);
    case "move":
      return q.to;
    case "reach":
      return q.squares.join(" ");
    case "same-diagonal":
      return sharedDiagonal(q.a, q.b) ? "yes" : "no";
    case "pick-diagonal":
      return q.choices.find((c) => sharedDiagonal(q.anchor, c.value as SquareName))?.value ?? "";
    case "name-diagonal":
      return q.diagonal.id;
    case "distance": {
      return countValue(q.route ? q.route.length - 1 : null);
    }
    case "checks-captures":
      return `${q.checks.length} checks, ${q.captures.length} captures`;
  }
}

/** The result of the squares clicked in a reach question. */
export interface ReachResult {
  found: SquareName[];
  missed: SquareName[];
  /** Clicked, but the piece cannot go there. */
  extra: SquareName[];
}

export function reachResult(
  q: Extract<Question, { kind: "reach" }>,
  clicked: readonly SquareName[],
): ReachResult {
  const picked = new Set(clicked);
  return {
    found: q.squares.filter((sq) => picked.has(sq)),
    missed: q.squares.filter((sq) => !picked.has(sq)),
    extra: ALL_SQUARES.filter((sq) => picked.has(sq) && !q.squares.includes(sq)),
  };
}

export interface Verdict {
  correct: boolean;
  /** What was answered, saved as given ("d4", "light", "a3 c3", "2"). */
  given: string;
  /** The right answer, as shown ("e4", "Light", "b1–h7", "4"). */
  answer: string;
  /** One plain sentence about the answer (on a wrong answer, about the mistake). */
  sentence: string;
}

/** "one file", "three files". */
function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function apart(a: SquareName, b: SquareName): string {
  const df = Math.abs(fileOf(a) - fileOf(b));
  const dr = Math.abs(rankOf(a) - rankOf(b));
  return `${plural(df, "file")} and ${plural(dr, "rank")} apart`;
}

function list(squares: readonly string[]): string {
  if (squares.length <= 1) return squares.join("");
  return `${squares.slice(0, -1).join(", ")} and ${squares.at(-1)}`;
}

/** Why a square is light or dark, by the file number and rank (FIDE Art. 2.1: a1 dark, h1 light). */
export function colorReason(square: SquareName): string {
  const f = fileOf(square);
  const r = rankOf(square);
  const sum = f + r;
  return (
    `${square} is ${squareColor(square)}: ${square[0]} is file ${f}, and ${f} + ${r} = ${sum} is ` +
    `${sum % 2 === 0 ? "even" : "odd"} (even sums are dark like a1, odd sums light like h1).`
  );
}

/** Why two squares are or are not on one diagonal. */
export function diagonalReason(a: SquareName, b: SquareName): string {
  const shared = sharedDiagonal(a, b);
  if (shared) return `${a} and ${b} are on the ${diagonalName(shared)} diagonal, ${apart(a, b)}.`;
  if (squareColor(a) !== squareColor(b)) {
    return `${a} is ${squareColor(a)} and ${b} is ${squareColor(b)}, and a diagonal never changes colour.`;
  }
  return `${a} and ${b} are ${apart(a, b)}; squares on one diagonal are as many files apart as ranks.`;
}

/** Why the piece needs that many moves (one sentence; the route is drawn on the board). */
export function distanceReason(q: Extract<Question, { kind: "distance" }>): string {
  const { piece, from, to, route } = q;
  const n = route ? route.length - 1 : null;
  const via = route?.[1] ?? "";
  switch (piece) {
    case "knight": {
      const same = squareColor(from) === squareColor(to);
      return (
        `${from} and ${to} are ${same ? "the same colour" : "different colours"}, and a knight changes ` +
        `colour on every move, so it needs an ${same ? "even" : "odd"} number of moves: ${n}.`
      );
    }
    case "bishop":
      if (n === null) {
        return `${from} is ${squareColor(from)} and ${to} is ${squareColor(to)}: a bishop never leaves its colour.`;
      }
      return n === 1
        ? `${from} and ${to} are on one diagonal.`
        : `${from} and ${to} are the same colour but not on one diagonal, so the bishop goes by way of ${via}.`;
    case "rook":
      if (n === 1)
        return `${from} and ${to} are on the same ${fileOf(from) === fileOf(to) ? "file" : "rank"}.`;
      return `${from} and ${to} share no file or rank, so the rook turns once, at ${via}.`;
    case "queen":
      if (n === 1) return `${from} and ${to} are on one file, rank or diagonal.`;
      return `${from} and ${to} share no file, rank or diagonal, so the queen turns once, at ${via}.`;
    case "king": {
      const df = Math.abs(fileOf(from) - fileOf(to));
      const dr = Math.abs(rankOf(from) - rankOf(to));
      return (
        `A king needs as many moves as the larger of the two distances: ${plural(df, "file")} and ` +
        `${plural(dr, "rank")}, so ${n}.`
      );
    }
  }
}

function nameDiagonalMiss(chosen: Diagonal, right: Diagonal): string {
  const name = diagonalName(chosen);
  if (rotateDiagonal(right).id === chosen.id) {
    return `You chose ${name}: that is ${diagonalName(right)} seen with the board turned round.`;
  }
  if (chosen.squares.length !== right.squares.length) {
    return `You chose ${name}, which has ${chosen.squares.length} squares; the marked one has ${right.squares.length}.`;
  }
  return `You chose ${name}, which runs the other way: from ${chosen.squares[0]} ${
    chosen.direction === "rising" ? "up" : "down"
  } to ${chosen.squares.at(-1)}.`;
}

/**
 * Judges an answer: a square clicked or played to, a choice's value, or the
 * squares clicked in a reach question. `side` is the side the board is seen
 * from, for "to the left of" and "above".
 */
export function judge(q: Question, given: string | readonly SquareName[], side: Color): Verdict {
  const answer = answerOf(q);
  if (q.kind === "reach") {
    const clicked = typeof given === "string" ? (given.split(" ").filter(Boolean) as SquareName[]) : given;
    const r = reachResult(q, clicked);
    const correct = r.missed.length === 0 && r.extra.length === 0;
    const parts = [`You found ${r.found.length} of ${q.squares.length} squares`];
    if (r.missed.length > 0) parts.push(`missed ${list(r.missed)}`);
    if (r.extra.length > 0) {
      const piece = PIECE_NAME[q.piece].toLowerCase();
      parts.push(
        r.extra.length === 1
          ? `${list(r.extra)} is not a ${piece} move from ${q.from}`
          : `${list(r.extra)} are not ${piece} moves from ${q.from}`,
      );
    }
    return {
      correct,
      given: [...clicked].sort((x, y) => ALL_SQUARES.indexOf(x) - ALL_SQUARES.indexOf(y)).join(" "),
      answer: `${q.squares.length} squares`,
      sentence: `${parts.join("; ")}.`,
    };
  }

  if (q.kind === "checks-captures") {
    const found = decodeHunt(typeof given === "string" ? given : "");
    const result = huntResult(q, found);
    return {
      correct: result.perfect,
      given: typeof given === "string" ? given : "",
      answer: answerOf(q),
      sentence: huntSentence(result),
    };
  }

  const value = typeof given === "string" ? given : (given[0] ?? "");
  const correct = value === answer;
  const label = hasChoices(q) ? (q.choices.find((c) => c.value === answer)?.label ?? answer) : answer;
  let sentence = "";
  switch (q.kind) {
    case "find":
      if (!correct) sentence = describeMiss(value as SquareName, q.square, side, "clicked");
      break;
    case "name":
      if (correct) break;
      sentence =
        value === rotate180(q.square)
          ? `You chose ${value}: that would be this square's name with the board turned round.`
          : `You chose ${value}, which is ${placeFrom(value as SquareName, q.square, side)}.`;
      break;
    case "color":
      sentence = correct ? "" : colorReason(q.square);
      break;
    case "move": {
      if (correct) break;
      const moved = value as SquareName;
      const legal = reach(q.piece, q.from).includes(moved);
      sentence =
        `You moved to ${moved}, ${placeFrom(moved, q.to, side)}` +
        (legal ? "." : `, which a ${q.piece} on ${q.from} cannot reach in one move.`);
      break;
    }
    case "same-diagonal":
      sentence = correct ? "" : diagonalReason(q.a, q.b);
      break;
    case "pick-diagonal": {
      if (correct) break;
      const shared = sharedDiagonal(q.anchor, answer as SquareName);
      sentence =
        `You chose ${value}, ${apart(q.anchor, value as SquareName)} from ${q.anchor}; ` +
        `${answer} shares the ${shared ? diagonalName(shared) : ""} diagonal with it.`;
      break;
    }
    case "name-diagonal":
      if (!correct) sentence = nameDiagonalMiss(diagonalById(value) ?? q.diagonal, q.diagonal);
      break;
    case "distance":
      sentence = distanceReason(q);
      break;
  }
  return { correct, given: value, answer: label, sentence };
}
