/**
 * What Learn → Tactics and mates shows: the list (puzzle path or checkmate
 * patterns), a topic's explanation and example, its round of puzzles, and
 * the round's score. Kept while the app runs, so leaving the page and coming
 * back returns to it. The rules live in progress.ts; progress is saved in
 * the settings (`learn.tactics`) after every puzzle, so a round carries on
 * where it was left, even after a restart.
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { commands, type Puzzle } from "@/lib/bindings";
import { progressOf, ROUND_SIZE, withResult } from "./progress";
import { type Part, type Topic, topicById } from "./topics";

export type View = "intro" | "puzzles" | "result";

export interface Round {
  topic: string;
  /** Which round of the topic (see progress.ts). */
  round: number;
  puzzles: Puzzle[];
}

interface TacticsState {
  part: Part;
  /** The topic open (null: the list). */
  topic: string | null;
  view: View;
  /** The example: how many of its moves are played on the board. */
  ply: number;
  round: Round | null;
  /** The puzzle being played: its place in the round. */
  index: number;
  /** How the round's puzzles went so far (on the score page: the whole finished round). */
  results: boolean[];
  /** The puzzle at `index` is over and counted; the next one waits for a click. */
  counted: boolean;
  /** The finished round, for the score page. */
  last: { score: number; passed: boolean } | null;
  loading: boolean;
  error: string | null;
  saveError: string | null;
  /** Counts the rounds asked for, so a late answer for an earlier one is dropped. */
  request: number;
}

interface TacticsActions {
  setPart(part: Part): void;
  /** Opens a topic's explanation (null: back to the list). */
  open(id: string | null): void;
  setPly(ply: number): void;
  /** Starts the topic's round, or carries on with it where it was left. */
  startPuzzles(): Promise<void>;
  /** The puzzle being played is over: `firstTry` when solved at the first try, `solved` when solved at all. */
  finishPuzzle(puzzleId: string, firstTry: boolean, solved: boolean): Promise<void>;
  /** The next puzzle of the round, or the score after the last one. */
  nextPuzzle(): void;
  backToIntro(): void;
}

export const TACTICS_START: TacticsState = {
  part: "path",
  topic: null,
  view: "intro",
  ply: 0,
  round: null,
  index: 0,
  results: [],
  counted: false,
  last: null,
  loading: false,
  error: null,
  saveError: null,
  request: 0,
};

/** Where the example starts: before the move to find, or at the mate. */
export const firstPly = (topic: Topic) => (topic.example.show === "end" ? topic.example.line.length : 0);

function message(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

export const useTacticsStore = create<TacticsState & TacticsActions>()((set, get) => ({
  ...TACTICS_START,

  setPart(part) {
    set({ part, topic: null, view: "intro", round: null, error: null });
  },

  open(id) {
    const found = id === null ? undefined : topicById(id);
    if (!found) {
      set({
        topic: null,
        view: "intro",
        round: null,
        error: null,
        loading: false,
        request: get().request + 1,
      });
      return;
    }
    set({
      part: found.part,
      topic: found.topic.id,
      view: "intro",
      ply: firstPly(found.topic),
      round: null,
      error: null,
      loading: false,
      last: null,
      request: get().request + 1,
    });
  },

  setPly(ply) {
    set({ ply });
  },

  async startPuzzles() {
    const id = get().topic;
    const found = id === null ? undefined : topicById(id);
    if (!found) return;
    const { topic } = found;
    const request = get().request + 1;
    const at = progressOf(useSettingsStore.getState().settings.tacticsProgress, topic.id);
    set({ loading: true, error: null, request });
    try {
      const { puzzles } = await commands.puzzlesRound({
        themes: [...topic.puzzles.themes],
        without: [...topic.puzzles.without],
        maxRating: topic.puzzles.maxRating,
        round: at.round,
        size: ROUND_SIZE,
      });
      if (get().request !== request) return;
      if (puzzles.length < ROUND_SIZE) {
        set({
          loading: false,
          error: `Only ${puzzles.length} puzzles of this kind were found: a round needs ${ROUND_SIZE}.`,
        });
        return;
      }
      set({
        loading: false,
        view: "puzzles",
        round: { topic: topic.id, round: at.round, puzzles },
        index: at.results.length,
        results: [...at.results],
        counted: false,
        last: null,
      });
    } catch (err) {
      if (get().request === request)
        set({ loading: false, error: `Could not load the puzzles: ${message(err)}` });
    }
  },

  async finishPuzzle(puzzleId, firstTry, solved) {
    const { round, index, counted, view } = get();
    if (view !== "puzzles" || !round || counted || round.puzzles[index]?.id !== puzzleId) return;
    const settings = useSettingsStore.getState();
    const { progress, finished } = withResult(settings.settings.tacticsProgress, round.topic, firstTry);
    set({
      counted: true,
      results: finished ? finished.results : [...get().results, firstTry],
      last: finished ? { score: finished.score, passed: finished.passed } : null,
    });
    // As in Puzzles → Lichess puzzles: solved there too (a hint is allowed there).
    void commands.puzzlesRecord(puzzleId, solved).catch(() => undefined);
    const saved = await settings.update("tacticsProgress", progress);
    set({ saveError: saved ? null : (useSettingsStore.getState().saveError ?? "unknown error") });
  },

  nextPuzzle() {
    const { round, index, counted } = get();
    if (!round || !counted) return;
    if (index + 1 >= round.puzzles.length) set({ view: "result" });
    else set({ index: index + 1, counted: false });
  },

  backToIntro() {
    const id = get().topic;
    const found = id === null ? undefined : topicById(id);
    set({
      view: "intro",
      round: null,
      loading: false,
      error: null,
      ply: found ? firstPly(found.topic) : 0,
      request: get().request + 1,
    });
  },
}));
