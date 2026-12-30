/**
 * The games whose result window was closed. It stays closed for that game when you leave the page and
 * come back (#175); a page forgets its own state when it is left.
 */
import { create } from "zustand";
import { onTestReset } from "@/lib/resettable";

const useClosed = create<{ games: readonly unknown[] }>(() => ({ games: [] }));
onTestReset(() => useClosed.setState({ games: [] }));

/** Whether the result window of `game` (any value that is one game's own) is closed, and closing or opening it. */
export function useClosedResult(game: unknown): [boolean, (closed: boolean) => void] {
  return [
    useClosed((s) => s.games.includes(game)),
    (closed) =>
      useClosed.setState(({ games }) => {
        const others = games.filter((g) => g !== game).slice(-20);
        return { games: closed ? [...others, game] : others };
      }),
  ];
}
