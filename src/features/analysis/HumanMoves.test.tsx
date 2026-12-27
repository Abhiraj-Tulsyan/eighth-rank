import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Game, newGame, playUci } from "@/features/game/game";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import { renderWithMantine } from "@/test/render";
import { HumanMoves } from "./HumanMoves";

const play = (moves: string[], from: Game = newGame()) => moves.reduce((g, m) => playUci(g, m) as Game, from);
const update = vi.fn();
beforeEach(() => {
  update.mockReset();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, humanMovesRating: 800 }, update });
});

/** 3. Qh5: what players rated 800 answer: 63, 12, 11, … 0.2 of 100. */
const QH5 = play(["e2e4", "e7e5", "f1c4", "b8c6", "d1h5"]);
const CHANCES: Record<string, number> = { g7g6: 0.63, g8f6: 0.12, g8h6: 0.11, d8e7: 0.06, a7a6: 0.002 };
const maia = () =>
  mockCommands({
    maiaAnswer: ({ moves }) => ({ moves: moves.map((m) => CHANCES[m] ?? 0), win: 0, draw: 0, loss: 1 }),
  });
const shown = () => screen.queryAllByTestId("human-move").map((e) => e.textContent);

describe("what players play here", () => {
  it("the three likeliest moves with their shares; the move played is marked", async () => {
    const { calls } = maia();
    renderWithMantine(<HumanMoves game={QH5} next="g8f6" onPlay={vi.fn()} />);
    await waitFor(() => expect(shown()).toEqual(["g663%", "Nf612%played", "Nh611%"]));
    expect(screen.getByRole("combobox", { name: "Players rated" })).toHaveValue("800");
    expect(screen.getByText("Maia's estimate")).toBeInTheDocument();
    // The game's own last eight positions and this rating.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toMatchObject({
      rating: 800,
      fens: [QH5.startFen, ...QH5.moves.map((m) => m.fenAfter)],
    });
    const bars = screen
      .getAllByTestId("human-move")
      .map((e) => within(e).getByText("", { selector: "[style]" }));
    expect(bars.map((b) => b.style.width)).toEqual(["63%", "12%", "11%"]);
  });

  it("a rarer move that was played takes the last row; almost nobody's is <1%", async () => {
    maia();
    const { rerender } = renderWithMantine(<HumanMoves game={QH5} next="a7a6" onPlay={vi.fn()} />);
    await waitFor(() => expect(shown()).toEqual(["g663%", "Nf612%", "a6<1%played"]));
    rerender(<HumanMoves game={QH5} next={undefined} onPlay={vi.fn()} />);
    expect(shown()).toEqual(["g663%", "Nf612%", "Nh611%"]);
  });

  it("a click plays the move on the board", async () => {
    maia();
    const onPlay = vi.fn();
    renderWithMantine(<HumanMoves game={QH5} next={undefined} onPlay={onPlay} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Nf6/ }));
    expect(onPlay).toHaveBeenCalledExactlyOnceWith("g8f6");
  });

  it("another rating is remembered and asked for", async () => {
    const { calls } = maia();
    renderWithMantine(<HumanMoves game={QH5} next={undefined} onPlay={vi.fn()} />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    fireEvent.click(screen.getByRole("combobox", { name: "Players rated" }));
    const options = await screen.findAllByRole("option", { hidden: true });
    expect(options.map((o) => o.textContent)).toHaveLength(11);
    fireEvent.click(options.at(-1) as HTMLElement);
    expect(update).toHaveBeenCalledExactlyOnceWith("humanMovesRating", 2600);
    act(() => useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, humanMovesRating: 2600 } }));
    expect(shown()).toEqual([]); // not the 800s' moves under 2600
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(calls.at(-1)?.args).toMatchObject({ rating: 2600 });
  });

  it("never shows another position's moves: a late answer is dropped, quick steps are not asked", async () => {
    const asked: { fens: string[]; answer(): void }[] = [];
    mockCommands({
      maiaAnswer: ({ fens, moves }) =>
        new Promise((resolve) => {
          const answer = () =>
            resolve({ moves: moves.map((_, i) => (i === 0 ? 1 : 0)), win: 0, draw: 0, loss: 1 });
          asked.push({ fens, answer });
        }),
    });
    const at = (n: number) => (
      <HumanMoves game={{ ...QH5, moves: QH5.moves.slice(0, n) }} next={undefined} onPlay={vi.fn()} />
    );
    const { rerender } = renderWithMantine(at(1));
    await waitFor(() => expect(asked).toHaveLength(1));
    rerender(at(2));
    rerender(at(3));
    rerender(at(4));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.fens).toHaveLength(5); // only where it stopped
    await act(async () => asked[0]?.answer());
    expect(shown()).toEqual([]);
    await act(async () => asked[1]?.answer());
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(shown()[0]).toMatch(/^\S+100%$/);
  });

  it("two answers in the wrong order: the newer position's moves stay", async () => {
    const asked: { answer(): void }[] = [];
    mockCommands({
      maiaAnswer: ({ moves }) =>
        new Promise((resolve) => {
          asked.push({
            answer: () =>
              resolve({ moves: moves.map((_, i) => (i === 0 ? 1 : 0)), win: 0, draw: 0, loss: 1 }),
          });
        }),
    });
    const at = (rating: number) =>
      act(() => useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, humanMovesRating: rating } }));
    const { rerender } = renderWithMantine(<HumanMoves game={QH5} next={undefined} onPlay={vi.fn()} />);
    await waitFor(() => expect(asked).toHaveLength(1));
    rerender(<HumanMoves game={play(["e2e4"])} next={undefined} onPlay={vi.fn()} />);
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => asked[1]?.answer());
    const newer = shown();
    expect(newer).toHaveLength(3);
    await act(async () => asked[0]?.answer());
    expect(shown()).toEqual(newer);
    // Two ratings of one position, too.
    at(1000);
    await waitFor(() => expect(asked).toHaveLength(3));
    at(1200);
    await waitFor(() => expect(asked).toHaveLength(4));
    await act(async () => asked[3]?.answer());
    expect(shown()).toHaveLength(3);
    await act(async () => asked[2]?.answer());
    expect(shown()).toHaveLength(3);
  });

  it("two start positions without moves: never the first one's moves under the second", async () => {
    const asked: { answer(): void }[] = [];
    mockCommands({
      maiaAnswer: ({ moves }) =>
        new Promise((resolve) => {
          asked.push({ answer: () => resolve({ moves: moves.map(() => 0.2), win: 0, draw: 0, loss: 1 }) });
        }),
    });
    const at = (fen: string) => <HumanMoves game={newGame(fen)} next={undefined} onPlay={vi.fn()} />;
    const { rerender } = renderWithMantine(at("4k3/8/8/8/8/8/8/4K2R w K - 0 1"));
    await waitFor(() => expect(asked).toHaveLength(1));
    await act(async () => asked[0]?.answer());
    expect(shown()).toHaveLength(3);
    rerender(at("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1"));
    expect(shown()).toEqual([]);
  });

  it.each([
    // Black castles long: e8 to c8.
    ["r3k3/8/8/8/8/8/8/4K3 b q - 0 1", "e8c8", "O-O-O"],
    // Black takes on a1 and becomes a knight.
    ["4k3/8/8/8/8/8/1p6/R3K3 b - - 0 1", "b2a1n", "bxa1=N"],
  ])(
    "Black's special move from %s, though rare, is shown as played and can be clicked",
    async (fen, uci, san) => {
      mockCommands({
        maiaAnswer: ({ moves }) => {
          expect(moves).toContain(uci);
          return { moves: moves.map((m) => (m === uci ? 0.01 : 0.2)), win: 0, draw: 0, loss: 1 };
        },
      });
      const onPlay = vi.fn();
      renderWithMantine(<HumanMoves game={newGame(fen)} next={uci} onPlay={onPlay} />);
      await waitFor(() => expect(shown()[2]).toBe(`${san}1%played`));
      fireEvent.click(screen.getAllByTestId("human-move")[2] as HTMLElement);
      expect(onPlay).toHaveBeenCalledExactlyOnceWith(uci);
    },
  );

  it.each([
    // FIDE Laws 9.2: a third repetition is a draw only if a player claims it.
    ["a third", 2],
    // 9.6.1 ends a game at the fifth, but recorded games went on (Zukertort-Steinitz 1886, game 11).
    ["a fifth", 4],
  ])("%s repetition is not the end of the line: its moves are shown", async (_, times) => {
    maia();
    const back = ["g1f3", "g8f6", "f3g1", "f6g8"];
    const line = Array(times)
      .fill(back)
      .flat()
      .reduce((g, m) => playUci(g, m, "record") as Game, newGame());
    renderWithMantine(<HumanMoves game={line} next={undefined} onPlay={vi.fn()} />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(screen.queryByText(/game is over/)).toBeNull();
  });

  it("75 moves without a capture or a pawn move end the game, as on the board", () => {
    maia();
    const over = newGame("4k3/8/8/8/8/8/8/4K2R w - - 150 120");
    renderWithMantine(<HumanMoves game={over} next={undefined} onPlay={vi.fn()} />);
    expect(screen.getByText("No moves: the game is over.")).toBeInTheDocument();
  });

  it("fewer than three legal moves: only those", async () => {
    mockCommands({ maiaAnswer: ({ moves }) => ({ moves: moves.map(() => 1), win: 0, draw: 0, loss: 1 }) });
    const one = newGame("7k/8/8/8/8/8/4q3/7K w - - 0 1");
    renderWithMantine(<HumanMoves game={one} next={undefined} onPlay={vi.fn()} />);
    await waitFor(() => expect(shown()).toEqual(["Kg1100%"]));
  });

  it("a finished game asks nothing", async () => {
    const { calls } = maia();
    const mate = play(["f2f3", "e7e5", "g2g4", "d8h4"]);
    renderWithMantine(<HumanMoves game={mate} next={undefined} onPlay={vi.fn()} />);
    expect(screen.getByText("No moves: the game is over.")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toEqual([]);
  });

  it("says when Maia cannot answer, and tries again on the next position", async () => {
    let broken = true;
    mockCommands({
      maiaAnswer: ({ moves }) => {
        if (broken) throw new Error("Maia could not answer: the file is damaged");
        return { moves: moves.map(() => 0.05), win: 0, draw: 0, loss: 1 };
      },
    });
    const { rerender } = renderWithMantine(<HumanMoves game={QH5} next={undefined} onPlay={vi.fn()} />);
    expect(await screen.findByText("Maia could not answer: the file is damaged")).toBeInTheDocument();
    broken = false;
    rerender(<HumanMoves game={play(["e2e4"])} next={undefined} onPlay={vi.fn()} />);
    expect(screen.queryByText(/could not answer/)).toBeNull();
    await waitFor(() => expect(shown()).toHaveLength(3));
  });
});
