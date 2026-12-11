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

/** The Learn sections, each a page of its own under Learn in the menu (/learn/basics …). */
export type LearnSection =
  | "basics"
  | "tactics"
  | "vision"
  | "openings"
  | "endgames"
  | "draws"
  | "championships";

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
  /** World Championships: the match (index in the list) and game (index in the match). */
  match: number | null;
  game: number | null;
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
}

export const LEARN_START: LearnState = {
  section: "basics",
  query: "",
  family: null,
  openingId: null,
  practice: null,
  endgame: null,
  match: null,
  game: null,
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
}));

/** For tests: back to the first visit. */
export function resetLearnStore(): void {
  useLearnStore.setState({ ...LEARN_START });
}
