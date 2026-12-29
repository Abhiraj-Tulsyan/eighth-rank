/**
 * The phone's Learn: the Stockfish of Theoretical draws and Endgames is
 * closed while the app is hidden (a phone in a pocket runs no search) and
 * goes on when the app is shown again, as the phone's Analysis and Play do.
 * The board is a stand-in (chessground cannot be dragged in jsdom); a test
 * moves by calling the page's own move handler, as chessground would.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { BoardBadge } from "@/features/board/Board";
import { useLearnStore } from "@/features/learn/learnStore";
import { mockCommands } from "@/lib/bindings";
import { renderWithMantine } from "@/test/render";
import { PhoneLearn } from "./PhoneLearn";

const board = vi.hoisted(() => ({
  onMove: null as null | ((from: string, to: string) => void),
  badges: [] as readonly BoardBadge[],
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: { onMove(from: string, to: string): void; badges?: readonly BoardBadge[] }) => {
    board.onMove = p.onMove;
    board.badges = p.badges ?? [];
    return <div data-testid="board" />;
  },
}));

const stockfish = {
  id: 1,
  name: "Stockfish 19",
  path: "bundled:stockfish",
  isBundled: true,
  optionsJson: "{}",
};

/** The phone's app hidden (or shown), as Android tells the page. */
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}
afterEach(() => {
  // Back to jsdom's own (always shown).
  delete (document as { hidden?: boolean }).hidden;
});

/** Every Stockfish the page starts: the first thinks for a minute (it is still searching when hidden). */
function engines(): FakeEngineTransport[] {
  const started: FakeEngineTransport[] = [];
  setTransportFactory(() => {
    const t = new FakeEngineTransport({ name: "Stockfish 19", thinkMs: started.length === 0 ? 60_000 : 1 });
    started.push(t);
    return t;
  });
  return started;
}
const searches = (t: FakeEngineTransport | undefined) => (t?.sent ?? []).filter((l) => l.startsWith("go "));

describe("the phone's Learn engine while the app is hidden", () => {
  it("Theoretical draws: a move being judged when hidden is judged when shown again, by a new engine", async () => {
    mockCommands({ enginesList: () => [stockfish], settingsGetAll: () => [], settingsSet: () => null });
    const started = engines();
    renderWithMantine(<PhoneLearn />);
    fireEvent.click(screen.getByRole("button", { name: "Theoretical draws" }));
    fireEvent.click(await screen.findByRole("button", { name: "Queen against a pawn on the seventh" }));
    fireEvent.click(screen.getByRole("button", { name: "Step 2" }));
    // White: Kh8, Qh1; Black: Ke2, Pd2. 1.Qe1+?? is tried on the question's board.
    act(() => board.onMove?.("h1", "e1"));
    await waitFor(() => expect(searches(started[0])).toEqual(["go depth 16"]));

    setHidden(true);
    await waitFor(() => expect(started[0]?.stopped).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toHaveLength(1); // nothing searches while hidden
    expect(board.badges).toEqual([]);

    setHidden(false);
    await waitFor(() =>
      expect(board.badges).toEqual([expect.objectContaining({ square: "e1", name: "blunder" })]),
    );
    expect(started).toHaveLength(2);
    expect(searches(started[1])).toContain("go depth 16");
    // Learn's one thread on the new engine too.
    expect(started[1]?.options.get("Threads")).toBe("1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Endgames: the computer's move being found when hidden is found when shown again", async () => {
    mockCommands({ enginesList: () => [stockfish], settingsGetAll: () => [], settingsSet: () => null });
    const started = engines();
    renderWithMantine(<PhoneLearn />);
    fireEvent.click(screen.getByRole("button", { name: "Endgames" }));
    // White: Ke3, Qe1; Black: Kd6. The learner plays White.
    fireEvent.click(await screen.findByRole("button", { name: "Queen checkmate" }));
    act(() => board.onMove?.("e1", "d2"));
    // The computer (Black) is asked for its reply.
    await waitFor(() => expect(searches(started[0])).toHaveLength(1));
    expect(screen.getByText("Computer is thinking…")).toBeVisible();

    setHidden(true);
    await waitFor(() => expect(started[0]?.stopped).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toHaveLength(1);
    expect(useLearnStore.getState().endgame?.game.moves).toHaveLength(1);

    setHidden(false);
    await waitFor(() => expect(useLearnStore.getState().endgame?.game.moves).toHaveLength(2));
    expect(started).toHaveLength(2);
    expect(searches(started[1])).toHaveLength(1);
    // The move is in the game first; the page is drawn a moment later.
    await waitFor(() => expect(screen.queryByText("Computer is thinking…")).toBeNull());
    expect(screen.queryByText(/The computer could not move/)).toBeNull();
  });

  it("an engine left idle is closed while hidden and started again when shown", async () => {
    mockCommands({ enginesList: () => [stockfish], settingsGetAll: () => [], settingsSet: () => null });
    const started: FakeEngineTransport[] = [];
    setTransportFactory(() => {
      const t = new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 });
      started.push(t);
      return t;
    });
    renderWithMantine(<PhoneLearn />);
    fireEvent.click(screen.getByRole("button", { name: "Theoretical draws" }));
    fireEvent.click(await screen.findByRole("button", { name: "Queen against a pawn on the seventh" }));
    fireEvent.click(screen.getByRole("button", { name: "Step 2" }));
    act(() => board.onMove?.("h1", "e1"));
    await waitFor(() => expect(board.badges).toHaveLength(1));
    setHidden(true);
    await waitFor(() => expect(started[0]?.stopped).toBe(true));
    setHidden(false);
    await waitFor(() => expect(started).toHaveLength(2));
    expect(started[1]?.stopped).toBe(false);
    // Leaving the lesson list closes it.
    fireEvent.click(screen.getByRole("button", { name: "Back to Learn" }));
    await waitFor(() => expect(started[1]?.stopped).toBe(true));
  });
});
