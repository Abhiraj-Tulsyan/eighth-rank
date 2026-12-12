/**
 * What the Learn sections show: the section opened last, the item picked in
 * each section, the opening being practised and the endgame being played
 * (Basics and Board vision keep their own state, in basics/basicsStore.ts and
 * vision/visionStore.ts). Kept while the app runs, so leaving a section and
 * coming back returns to it. The rules live in the pure modules
 * (openingPractice.ts, endgameSession.ts); this only holds the state.
 */
import { create } from "zustand";
import type { Color, Game, Role, SquareName } from "@/features/game/game";
import { type EndgameSession, playLearnerMove, startSession } from "./endgameSession";
import { ENDGAMES, endgameById } from "./endgames";
import { type Practice, playBookMove, startPractice, tryMove } from "./openingPractice";
import type { SwissKind } from "./rapidBlitz";

/** The Learn sections, each a page of its own under Learn in the menu (/learn/basics …). */
export type LearnSection =
  | "basics"
  | "tactics"
  | "vision"
  | "openings"
  | "endgames"
  | "draws"
  | "championships";

/** The parts of Championships: the World Championship matches, World Rapid and World Blitz. */
export type ChampionshipPart = "matches" | SwissKind;

/**
 * Where a learner is in World Rapid or World Blitz: the section open (its id,
 * "2025-rapid-open"; null: the list of editions), the round open (its index;
 * null: the section's rounds), the player filter, and the game shown (its
 * round and its place in the round).
 */
export interface SwissPlace {
  section: string | null;
  round: number | null;
  query: string;
  game: { round: number; index: number } | null;
}

export const SWISS_START: SwissPlace = { section: null, round: null, query: "", game: null };

interface LearnState {
  /** The section opened last: Learn in the menu goes back to it. */
  section: LearnSection;
  /** Openings: the search text, the family being browsed and the opening shown. */
  query: string;
  family: string | null;
  openingId: number | null;
  /** The shown opening being practised, if it is. */
  practice: Practice | null;
  /** Endgames: the position being played (null: the list). */
  endgame: EndgameSession | null;
  /** Championships: the part shown. */
  championship: ChampionshipPart;
  /** World Championship matches: the match (index in the list) and game (index in the match). */
  match: number | null;
  game: number | null;
  /** World Rapid and World Blitz, each where it was left. */
  swiss: Record<SwissKind, SwissPlace>;
}

interface LearnActions {
  showOpening(id: number | null): void;
  practise(line: Game, color: Color): void;
  stopPractice(): void;
  /** The learner's move in the practice: false if it was not played (not the book move, or illegal). */
  practiceMove(from: SquareName, to: SquareName, promotion?: Role): boolean;
  /** The book's reply in the practice, when it is due. */
  bookReply(): void;
  /** Starts an endgame position from the beginning (null: back to the list). */
  playEndgame(id: string | null): void;
  /** The position after the current one in the list, from the beginning. */
  nextEndgame(): void;
  /** The learner's move in the endgame: false if it was not played. */
  endgameMove(from: SquareName, to: SquareName, promotion?: Role): boolean;
  /** Replaces the endgame by `next` if `from` is still the one being played (for the computer's late reply). */
  advanceEndgame(from: EndgameSession, next: EndgameSession): void;
  /** Moves World Rapid or World Blitz to another place (the fields given change, the others stay). */
  swissTo(kind: SwissKind, place: Partial<SwissPlace>): void;
}

export const LEARN_START: LearnState = {
  section: "basics",
  query: "",
  family: null,
  openingId: null,
  practice: null,
  endgame: null,
  championship: "matches",
  match: null,
  game: null,
  swiss: { rapid: SWISS_START, blitz: SWISS_START },
};

export const useLearnStore = create<LearnState & LearnActions>()((set, get) => ({
  ...LEARN_START,

  showOpening(id) {
    set({ openingId: id, practice: null });
  },

  practise(line, color) {
    set({ practice: startPractice(line, color) });
  },

  stopPractice() {
    set({ practice: null });
  },

  practiceMove(from, to, promotion) {
    const { practice } = get();
    if (!practice) return false;
    const next = tryMove(practice, from, to, promotion);
    if (next !== practice) set({ practice: next });
    return next.played > practice.played;
  },

  bookReply() {
    const { practice } = get();
    if (practice) set({ practice: playBookMove(practice) });
  },

  playEndgame(id) {
    const position = id === null ? undefined : endgameById(id);
    set({ endgame: position ? startSession(position) : null });
  },

  nextEndgame() {
    const current = get().endgame?.position.id;
    const index = ENDGAMES.findIndex((e) => e.id === current);
    get().playEndgame(ENDGAMES[(index + 1) % ENDGAMES.length]?.id ?? null);
  },

  endgameMove(from, to, promotion) {
    const { endgame } = get();
    const next = endgame && playLearnerMove(endgame, from, to, promotion);
    if (!next) return false;
    set({ endgame: next });
    return true;
  },

  advanceEndgame(from, next) {
    if (get().endgame === from) set({ endgame: next });
  },

  swissTo(kind, place) {
    const { swiss } = get();
    set({ swiss: { ...swiss, [kind]: { ...swiss[kind], ...place } } });
  },
}));

/** For tests: back to the first visit. */
export function resetLearnStore(): void {
  useLearnStore.setState({ ...LEARN_START });
}
