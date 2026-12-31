/**
 * Phone and online games: the result window that was closed stays closed when you leave the page and
 * come back (#175). Play on a computer shows it again: only there it leads to "Review this game".
 */
import { create } from "zustand";
import { onTestReset } from "@/lib/resettable";

const useClosed = create<{ games: readonly unknown[] }>(() => ({ games: [] }));
onTestReset(() => useClosed.setState({ games: [] }));

/**
 * Whether the result window of `game` (any value that is one game's own) is closed, and closing or opening
 * it. While something new is asked in it (`asked`, a value of its own) it is open again; closed with that,
 * it stays closed when the question goes.
 */
export function useClosedResult(game: unknown, asked = game): [boolean, (closed: boolean) => void] {
  return [
    useClosed((s) => s.games.includes(asked)),
    (closed) =>
      useClosed.setState(({ games }) => {
        const others = games.filter((g) => g !== game && g !== asked).slice(-20);
        return { games: closed ? [...others, game, asked] : others };
      }),
  ];
}
