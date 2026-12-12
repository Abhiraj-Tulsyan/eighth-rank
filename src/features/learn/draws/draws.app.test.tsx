/**
 * Learn → Theoretical draws, the board of a question: the real page, stores
 * and test engine (as DrawsSection.test.tsx), with the board replaced by a
 * stand-in. chessground cannot be dragged in jsdom (it has no layout), so a
 * test moves by calling the page's own move handler, as chessground would,
 * and reads what the page gave the board.
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetAppStore } from "@/app/appStore";
import { resetTransportFactory, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { BoardBadge } from "@/features/board/Board";
import { resetLearnStore } from "@/features/learn/learnStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { useDrawsStore } from "./drawsStore";

const board = vi.hoisted(() => ({
  onMove: null as null | ((from: string, to: string) => void),
  fen: "",
  orientation: "",
  turnColor: "",
  interactive: false,
  dests: new Map<string, string[]>(),
  badges: [] as readonly BoardBadge[],
}));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    turnColor: string;
    interactive: boolean;
    dests: Map<string, string[]>;
    badges?: readonly BoardBadge[];
    onMove(from: string, to: string): void;
    footer?: ReactNode;
  }) => {
    board.onMove = p.onMove;
    board.fen = p.fen;
    board.orientation = p.orientation;
    board.turnColor = p.turnColor;
    board.interactive = p.interactive;
    board.dests = p.dests;
    board.badges = p.badges ?? [];
    return <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen} />;
  },
}));

function playOnBoard(from: string, to: string) {
  act(() => board.onMove?.(from, to));
}

const draws = () => useDrawsStore.getState();
const tried = () => draws().trial?.game.moves.map((m) => m.san);

beforeEach(async () => {
  resetAppStore();
  await useEngineStore.getState().stop();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  resetLearnStore();
  setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
  setAudioBackend({ play: async () => undefined });
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data/org.eighthrank.chess",
      database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [],
    settingsSet: () => null,
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesList: () => [],
  });
  return () => {
    resetTransportFactory();
    setAudioBackend(undefined);
  };
});

/** Opens the Queen against a pawn lesson at its first question: White Kh8, Qh1; Black Ke2, Pd2. */
async function openQuestion() {
  renderApp("/learn/draws");
  await userEvent.click(await screen.findByRole("button", { name: "Queen against a pawn on the seventh" }));
  await userEvent.click(screen.getByRole("button", { name: "Step 2" }));
  expect(screen.getByTestId("draws-counter")).toHaveTextContent("Step 2 / 5");
}

describe("the board of a question (Learn → Theoretical draws)", () => {
  it("is free for the side to move, each side in turn, seen from the question's side", async () => {
    await openQuestion();
    expect(board).toMatchObject({
      fen: "7K/8/8/8/8/8/3pk3/7Q w - - 0 1",
      turnColor: "white",
      interactive: true,
    });
    expect([...board.dests.keys()].sort()).toEqual(["h1", "h8"]); // White's queen and king
    playOnBoard("h1", "e1");
    expect(tried()).toEqual(["Qe1+"]);
    expect(board.turnColor).toBe("black");
    // In check from the queen next to it: the king takes it, or the pawn does (FIDE 3.9).
    expect(board.dests.get("e2")).toContain("e1");
    expect(board.dests.get("d2")).toEqual(["e1"]);
    expect(board.orientation).toBe("white");
    // The mark lands on the square the move went to: here the test engine's blunder (see DrawsSection.test.tsx).
    await waitFor(() =>
      expect(board.badges).toEqual([expect.objectContaining({ square: "e1", name: "blunder", text: "??" })]),
    );
  });

  it("asks which piece a pawn becomes, and makes that one; a cancelled choice plays nothing", async () => {
    await openQuestion();
    playOnBoard("h8", "g8");
    // The pawn reaches the last rank: nothing is played until the piece is picked.
    playOnBoard("d2", "d1");
    expect(tried()).toEqual(["Kg8"]);
    expect(board.interactive).toBe(false);
    const sync = draws().sync;
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(draws().sync).toBe(sync + 1)); // the pawn is put back
    expect(tried()).toEqual(["Kg8"]);
    expect(board.interactive).toBe(true);

    playOnBoard("d2", "d1");
    await userEvent.click(await screen.findByRole("button", { name: "Promote to knight" }));
    expect(tried()).toEqual(["Kg8", "d1=N"]);
    expect(board.fen).toBe("6K1/8/8/8/8/8/4k3/3n3Q w - - 0 2");
  });

  it("a dead position gets the free board all the same; a stalemate gets the board of the step, with nothing to move", async () => {
    renderApp("/learn/draws");
    await userEvent.click(await screen.findByRole("button", { name: "Not enough to mate" }));
    await userEvent.click(screen.getByRole("button", { name: "Step 2" })); // king and bishop: a dead position (5.2.2)
    expect(board.fen).toBe("8/8/4k3/8/8/4K3/8/2B5 w - - 0 1");
    expect(board.interactive).toBe(true);
    expect([...board.dests.keys()].sort()).toEqual(["c1", "e3"]); // White's bishop and king
    expect([...(board.dests.get("c1") ?? [])].sort()).toEqual(["a3", "b2", "d2"]); // e3 (its own king) blocks the way to h6
    await userEvent.click(screen.getByRole("button", { name: "Back to the lessons" }));
    await userEvent.click(await screen.findByRole("button", { name: "Stalemate and perpetual check" }));
    expect(board.fen).toBe("4k3/4P3/4K3/8/8/8/8/8 b - - 0 1"); // Black to move is stalemated (5.2.1)
    expect(board.interactive).toBe(false);
    expect(board.dests.size).toBe(0);
  });
});
