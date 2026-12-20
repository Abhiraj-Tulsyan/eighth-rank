/**
 * How many of your puzzles are due today (the number next to Puzzles in the
 * menu and on the My puzzles tab), and which Puzzles tab is open.
 */
import { create } from "zustand";
import { commands } from "@/lib/bindings";
import { localDay } from "./days";

/** Puzzles (the bundled set), My puzzles (from your games), Made by you (puzzles you made). */
export type PuzzlesTab = "lichess" | "mine" | "made";

interface MyPuzzlesStore {
  /** Due today (or earlier); null until known. */
  dueCount: number | null;
  tab: PuzzlesTab;
  /** Asks the backend again (after a save, a try, a deletion, or a new day). */
  refresh(): Promise<void>;
  setTab(tab: PuzzlesTab): void;
}

export const useMyPuzzlesStore = create<MyPuzzlesStore>()((set) => ({
  dueCount: null,
  tab: "lichess",
  async refresh() {
    try {
      set({ dueCount: await commands.myPuzzlesDueCount(localDay()) });
    } catch {
      // The count is a reminder only: without it the menu shows none.
    }
  },
  setTab(tab) {
    set({ tab });
  },
}));
