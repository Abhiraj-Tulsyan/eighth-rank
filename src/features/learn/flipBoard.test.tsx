/**
 * Flip board in Learn (#106), on a computer and on a phone: every lesson board
 * starts with the learner's own side at the bottom, turns round and back, and
 * counts moves and progress as before. The own side comes from the position:
 * the side to move, or for an opening the side whose move it is named after.
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { AnalysisTab } from "@/features/analysis/openInAnalysis";
import { mockCommands } from "@/lib/bindings";
import { roundFrom, TACTICS_TEST_PUZZLES } from "@/test/e2e/tacticsPuzzles";
import { renderWithMantine } from "@/test/render";
import { LearnPage } from "./LearnPage";
import { TouchLessons } from "./LearnShell";
import type { LearnSection } from "./learnStore";

// chessground has no layout in jsdom: a stand-in keeps what the page gives the board.
const board = vi.hoisted(() => ({ onMove: null as null | ((from: string, to: string) => void) }));
vi.mock("@/features/board/Board", () => ({
  Board: (p: { fen: string; orientation: string; onMove(from: string, to: string): void }) => {
    board.onMove = p.onMove;
    return <div data-testid="board" data-orientation={p.orientation} data-fen={p.fen} />;
  },
}));

const saved: { key: string; valueJson: string }[] = [];

beforeEach(() => {
  saved.length = 0;
  setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
  mockCommands({
    settingsGetAll: () => [],
    settingsSet: (s) => {
      saved.push(s);
      return null;
    },
    puzzlesRound: ({ filter }) => roundFrom(TACTICS_TEST_PUZZLES, filter),
    visionOverview: () => [],
  });
});

function open(section: LearnSection, touch = false) {
  renderWithMantine(
    <TouchLessons.Provider value={touch}>
      <AnalysisTab.Provider value={() => undefined}>
        <LearnPage section={section} />
      </AnalysisTab.Provider>
    </TouchLessons.Provider>,
  );
}

const press = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole("button", { name }, { timeout: 5_000 }));
const flipButton = () => screen.getByRole("button", { name: "Flip board" });
const bottom = () => screen.getByTestId("board").getAttribute("data-orientation");
const fen = () => screen.getByTestId("board").getAttribute("data-fen");

async function openOpening(name: string) {
  await userEvent.type(await screen.findByLabelText("Search openings"), name.slice(4));
  await press(name);
}

const BOARDS: [string, LearnSection, () => Promise<void>, "white" | "black"][] = [
  ["a Basics step", "basics", () => press("The rook"), "white"],
  ["a tactic's example", "tactics", () => press("Mate in 1"), "white"],
  [
    "a tactic's puzzle",
    "tactics",
    async () => {
      await press("Mate in 1");
      await press("Solve 10 puzzles");
      await screen.findByTestId("tactics-counter");
    },
    "white",
  ],
  ["an opening for White", "openings", () => openOpening("C60 Ruy Lopez"), "white"],
  ["an opening for Black", "openings", () => openOpening("B20 Sicilian Defense"), "black"],
  [
    "an opening practised as White",
    "openings",
    async () => {
      await openOpening("B20 Sicilian Defense");
      await press("Practise as White");
    },
    "white",
  ],
  ["an endgame", "endgames", () => press("Queen checkmate"), "white"],
  // 8/4k3/8/3K4/4P3/8/8/8 b: Black holds the draw.
  [
    "a draw to hold",
    "draws",
    async () => {
      await press("King and pawn against king");
      await press("Step 4");
    },
    "black",
  ],
  // 8/8/4k3/8/3KP3/8/8/8 b, against the computer.
  [
    "a draw practised",
    "draws",
    async () => {
      await press("King and pawn against king");
      await press("Step 6");
    },
    "black",
  ],
  // 8/4k3/8/4K3/4P3/8/8/8 w: a question, with moves to try.
  [
    "a draw question",
    "draws",
    async () => {
      await press("King and pawn against king");
      await press("Step 2");
    },
    "white",
  ],
];

describe.each([
  ["a computer", false],
  ["a phone", true],
])("Flip board in Learn on %s", (_, touch) => {
  it.each(BOARDS)(
    "%s starts with the learner's side at the bottom, turns round and back",
    async (_name, section, go, own) => {
      open(section, touch);
      await go();
      const position = fen();
      expect(bottom()).toBe(own);
      await userEvent.click(flipButton());
      expect(bottom()).toBe(own === "white" ? "black" : "white");
      expect(fen()).toBe(position);
      await userEvent.click(flipButton());
      expect(bottom()).toBe(own);
    },
  );

  it("a flipped step is answered and saved as before; the next one starts from the learner's side", async () => {
    open("basics", touch);
    await press("The rook");
    await userEvent.click(flipButton());
    act(() => board.onMove?.("c2", "c7"));
    expect(await screen.findByTestId("basics-feedback")).toHaveAttribute("data-correct", "true");
    expect(bottom()).toBe("black");
    await waitFor(() => expect(saved.map((s) => s.key)).toContain("learn.basics"));
    await press("Next step");
    expect(bottom()).toBe("white");
  });

  it("a step about sitting on one side keeps its board", async () => {
    open("basics", touch);
    await press("The board");
    await press("Step 5"); // "You sit on White's side"
    expect(flipButton()).toBeDisabled();
    await press("Step 6"); // "Now you sit on Black's side"
    expect(bottom()).toBe("black");
    expect(flipButton()).toBeDisabled();
    await press("Step 1");
    expect(flipButton()).toBeEnabled();
  });
});

it("the side at the bottom goes along to Analysis", async () => {
  open("openings");
  await openOpening("B20 Sicilian Defense");
  await press("Analyse");
  expect(useAnalysisBoard.getState().orientation).toBe("black");
  await userEvent.click(flipButton());
  await press("Analyse");
  expect(useAnalysisBoard.getState().orientation).toBe("white");
});

it("Board vision keeps its own choice of side: no button that would give an answer away", async () => {
  open("vision");
  await press("Find the square");
  expect(screen.getByRole("radiogroup", { name: "Board seen from" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Flip board" })).toBeNull();
});
