import { notifications } from "@mantine/notifications";
import { act, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { type Game, newGame, playUci } from "@/features/game/game";
import { renderWithMantine } from "@/test/render";
import { announcement, MoveSpeech } from "./MoveSpeech";

const play = (game: Game, ...line: string[]) =>
  line.reduce((g, u) => {
    const next = playUci(g, u);
    if (!next) throw new Error(u);
    return next;
  }, game);
it("describes both colours, captures, castling, promotion, check and mate", () => {
  expect(announcement(newGame())).toBe("");
  expect(announcement(play(newGame(), "e2e4"))).toBe("White e 4");
  expect(announcement(play(newGame(), "e2e4", "d7d5", "e4d5"))).toBe("White e takes d 5");
  expect(announcement(play(newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), "e1g1", "e8c8"))).toBe(
    "Black long castle",
  );
  expect(announcement(play(newGame("k7/4P3/8/8/8/8/8/K7 w - - 0 1"), "e7e8q"))).toBe(
    "White e 8 promotes to queen, check",
  );
  expect(announcement(play(newGame(), "f2f3", "e7e5", "g2g4", "d8h4"))).toBe("Black queen h 4, mate");
});
it("announces each new ply once, does not repeat on take-back, stops on exit", async () => {
  const say = vi.fn().mockResolvedValue(undefined);
  const stop = vi.fn();
  const show = (game: Game) => <MoveSpeech game={game} say={say} stop={stop} />;
  const app = renderWithMantine(show(newGame()));
  const one = play(newGame(), "e2e4");
  app.rerender(show(one));
  app.rerender(show({ ...one }));
  app.rerender(show(play(one, "g8f6")));
  await waitFor(() =>
    expect(say.mock.calls.map(([text]) => text)).toEqual(["White e 4", "Black knight f 6"]),
  );
  app.rerender(show(one));
  expect(say).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
  app.unmount();
  expect(stop).toHaveBeenCalled();
});
it("does not speak old moves on enable and handles an unavailable offline voice once", async () => {
  const say = vi.fn().mockRejectedValue(new Error("unavailable"));
  const stop = vi.fn();
  const game = play(newGame(), "e2e4");
  const app = renderWithMantine(<MoveSpeech game={game} say={say} stop={stop} />);
  expect(say).not.toHaveBeenCalled();
  await act(async () => app.rerender(<MoveSpeech game={play(game, "c7c5")} say={say} stop={stop} />));
  await act(async () => app.rerender(<MoveSpeech game={play(game, "c7c5", "g1f3")} say={say} stop={stop} />));
  expect(say).toHaveBeenCalledOnce();
});
it("restarts speech on the next move after an Android timeout", async () => {
  const say = vi.fn().mockRejectedValueOnce("timeout").mockResolvedValue(undefined);
  const stop = vi.fn();
  const show = (game: Game) => <MoveSpeech game={game} say={say} stop={stop} />;
  const app = renderWithMantine(show(newGame()));
  const one = play(newGame(), "e2e4");
  await act(async () => app.rerender(show(one)));
  await act(async () => app.rerender(show(play(one, "e7e5"))));
  expect(say.mock.calls.map(([text]) => text)).toEqual(["White e 4", "Black e 5"]);
});
it("warns once when several moves time out and still tries the next move", async () => {
  const notice = vi.spyOn(notifications, "show").mockReturnValue("offline-voice");
  try {
    const say = vi
      .fn()
      .mockRejectedValueOnce("timeout")
      .mockRejectedValueOnce("timeout")
      .mockResolvedValue(undefined);
    const stop = vi.fn();
    const show = (game: Game) => <MoveSpeech game={game} say={say} stop={stop} />;
    let game = newGame();
    const app = renderWithMantine(show(game));
    for (const move of ["e2e4", "e7e5", "g1f3"]) {
      game = play(game, move);
      await act(async () => app.rerender(show(game)));
    }
    expect(say).toHaveBeenCalledTimes(3);
    expect(notice).toHaveBeenCalledOnce();
  } finally {
    notice.mockRestore();
  }
});
