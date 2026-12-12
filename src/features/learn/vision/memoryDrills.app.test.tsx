/**
 * Remember a position and Moves in your head, in the whole app: the real
 * routes, stores and components, the Rust backend mocked through the
 * generated bindings (sessions kept in memory, as the database would).
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { setTransportFactory } from "@/engine/engineStore";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import type { SquareName } from "@/features/game/game";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import type {
  AppInfo_Serialize,
  VisionAnswer,
  VisionSessionInput_Deserialize,
  VisionSessionSummary_Serialize,
} from "@/lib/bindings";
import { mockAppCommands } from "@/test/appCommands";
import { renderApp } from "@/test/render";
import { currentRound, type MemorySession } from "./memorySession";
import { useMemoryStore } from "./memoryStore";
import { movesAnswer } from "./movesInHead";
import type { MovesSession } from "./movesSession";
import { pieceName, placementFen, placementFromFen } from "./positionMemory";

/**
 * chessground has no layout in jsdom: the board is replaced by a stand-in
 * that shows what the page gave it (position, marks, cover) and lets a test
 * click a square through the page's own handler, as chessground would.
 */
const board = vi.hoisted(() => ({ onSquare: null as null | ((square: string) => void) }));
vi.mock("@/features/board/Board", () => ({
  Board: (p: {
    fen: string;
    orientation: string;
    lastMove?: [string, string];
    onSquare?(square: string): void;
    squareSvgs?: readonly { square: string; svg: string }[];
    arrows?: readonly { from: string; to: string; brush: string }[];
    overlay?: ReactNode;
    footer?: ReactNode;
  }) => {
    board.onSquare = p.onSquare ?? null;
    return (
      <div
        data-testid="board"
        data-orientation={p.orientation}
        data-fen={p.fen}
        data-last-move={p.lastMove?.join("-") ?? ""}
        data-arrows={(p.arrows ?? []).map((a) => `${a.from}-${a.to}`).join(" ")}
      >
        {(p.squareSvgs ?? []).map((s) => (
          <i key={s.square} data-square={s.square} data-mark={s.svg.match(/data-mark="(\w+)"/)?.[1]} />
        ))}
        {p.overlay}
        {p.footer}
      </div>
    );
  },
}));

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 4, migratedFrom: null, backupPath: null, error: null },
};

function backend() {
  const sessions: { summary: VisionSessionSummary_Serialize; answers: VisionAnswer[] }[] = [];
  const saved: VisionSessionInput_Deserialize[] = [];
  mockAppCommands({
    appInfo: () => HEALTHY,
    settingsGetAll: () => [],
    settingsSet: () => null,
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesList: () => [],
    errorReportsPending: () => [],
    updateCheck: () => ({ kind: "upToDate", current: "0.1.0" }),
    visionSaveSession: ({ session }) => {
      saved.push(session);
      const id = `01938a6b-0000-7000-8000-${String(sessions.length + 1).padStart(12, "0")}`;
      const summary: VisionSessionSummary_Serialize = {
        id,
        drill: session.drill,
        variant: session.variant,
        side: session.side,
        coordinates: session.coordinates,
        plannedQuestions: session.plannedQuestions ?? null,
        sprintSeconds: session.sprintSeconds ?? null,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        completed: session.completed,
        answers: session.answers.length,
        correct: session.answers.filter((a) => a.correct).length,
        medianMs: 1000,
      };
      sessions.push({
        summary,
        answers: session.answers.map((a) => ({ ...a, sessionId: id, endedAt: session.endedAt })),
      });
      return summary;
    },
    visionProgress: ({ drill }) => {
      const mine = sessions.filter((s) => s.summary.drill === drill);
      return { answers: mine.flatMap((s) => s.answers), sessions: mine.map((s) => s.summary).reverse() };
    },
    visionOverview: () => sessions.map((s) => s.summary),
  });
  return { saved };
}

beforeEach(() => {
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
});

const memory = () => useMemoryStore.getState();
const position = () => memory().position as MemorySession;
const moves = () => memory().moves as MovesSession;
const boardEl = () => screen.getByTestId("board");
const marks = (kind: string) =>
  [...boardEl().querySelectorAll(`[data-mark="${kind}"]`)].map((m) => m.getAttribute("data-square"));

async function openDrill(title: string) {
  renderApp("/learn/vision"); // Board vision, a page of its own under Learn
  await userEvent.click(await screen.findByRole("button", { name: title }));
  expect(await screen.findByTestId("vision-drill")).toHaveTextContent(title);
}

async function choose(group: string, label: string) {
  await userEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByLabelText(label));
}

const click = (square: string) => act(() => board.onSquare?.(square));

describe("Remember a position", () => {
  it("is listed with the other drills, with its settings: how long, how many pieces, the side", async () => {
    backend();
    await openDrill("Remember a position");
    expect(screen.getByTestId("vision-how")).toHaveTextContent("put every piece back on its square");
    const options = (group: string) =>
      within(screen.getByRole("radiogroup", { name: group }))
        .getAllByRole("radio")
        .map((r) => r.closest("div")?.textContent);
    expect(options("Shown for")).toEqual(["5 s", "10 s", "20 s", "30 s"]);
    expect(options("Pieces")).toEqual(["5 pieces", "8 pieces", "12 pieces", "From real games"]);
    expect(options("Board seen from")).toEqual(["White", "Black", "Random"]);
    expect(screen.getByTestId("vision-summary")).toHaveTextContent("Do a session to see your progress here.");
    await userEvent.click(screen.getByRole("button", { name: "Back to the drills" }));
    expect(await screen.findByRole("button", { name: "Moves in your head" })).toBeInTheDocument();
  });

  it("shows the position with a countdown, hides it, takes the pieces back from the palette, and marks every square", async () => {
    const { saved } = backend();
    await openDrill("Remember a position");
    await choose("Shown for", "5 s");
    await choose("Board seen from", "Black");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText("Remember where every piece stands.");
    const real = currentRound(position()).position.placement;
    expect(boardEl()).toHaveAttribute("data-fen", placementFen(real));
    expect(boardEl()).toHaveAttribute("data-orientation", "black");
    expect(screen.getByTestId("vision-side-tag")).toHaveTextContent("Seen from Black");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(/^0:0[45]$/);
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 5");
    // The time runs out: the position is hidden.
    act(() => memory().tick(Date.now() + 5000));
    expect(boardEl()).toHaveAttribute("data-fen", "8/8/8/8/8/8/8/8");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("0 / 5");

    // Put back every piece but the first; that square gets a piece of the other colour.
    const squares = Object.keys(real) as SquareName[];
    const [first, ...rest] = squares;
    for (const sq of rest) {
      await userEvent.click(
        screen.getByRole("button", { name: new RegExp(`^${pieceName(real[sq] as never)}$`, "i") }),
      );
      click(sq);
    }
    const firstCode = real[first as SquareName] as string;
    const swapped = firstCode === firstCode.toUpperCase() ? firstCode.toLowerCase() : firstCode.toUpperCase();
    await userEvent.keyboard(swapped === swapped.toUpperCase() ? `{Shift>}${swapped}{/Shift}` : swapped);
    expect(
      screen.getByRole("button", { name: new RegExp(`^${pieceName(swapped as never)}$`, "i") }),
    ).toHaveAttribute("aria-pressed", "true");
    click(first as string);
    // And a black pawn on an empty square, then taken off again: a placed piece comes off when clicked.
    const empty = ["a2", "b3", "c4", "d5", "e6"].find((sq) => !real[sq as SquareName]) as string;
    await userEvent.click(screen.getByRole("button", { name: "Black pawn" }));
    click(empty);
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("6 / 5");
    click(empty);
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("5 / 5");

    await userEvent.click(screen.getByRole("button", { name: "Check" }));
    const feedback = screen.getByTestId("vision-feedback");
    expect(feedback).toHaveAttribute("data-correct", "false");
    expect(screen.getByTestId("memory-score")).toHaveTextContent("4 of 5 placed right");
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(
      `${first}: a ${pieceName(swapped as never)} instead of a ${pieceName(firstCode as never)}.`,
    );
    expect(marks("wrong")).toEqual([first]);
    expect(marks("right").sort()).toEqual([...rest].sort());
    expect(boardEl()).toHaveAttribute("data-fen", placementFen(real)); // the real position
    await choose("The board shows", "Your pieces");
    expect(placementFromFen(boardEl().getAttribute("data-fen") ?? "")[first as SquareName]).toBe(swapped);

    // Enter goes on; the next four: hidden at once, checked with nothing placed.
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("2 / 5");
    for (let i = 2; i <= 5; i++) {
      await userEvent.keyboard("{Enter}"); // hide it now
      await userEvent.keyboard("{Enter}"); // check
      expect(marks("missed")).toHaveLength(5);
      expect(screen.getByTestId("memory-score")).toHaveTextContent("0 of 5 placed right");
      await userEvent.keyboard("{Enter}"); // next, or the results
    }
    expect(await screen.findByTestId("vision-results")).toBeInTheDocument();
    expect(screen.getByTestId("vision-result-score")).toHaveTextContent("4 / 25");
    expect(screen.getByTestId("memory-result-perfect")).toHaveTextContent("0 / 5");
    expect(await screen.findByTestId("vision-saved")).toBeInTheDocument();
    expect(saved[0]).toMatchObject({ drill: "remember-position", variant: "five-five", side: "black" });
    expect(saved[0]?.answers).toHaveLength(25);

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByTestId("vision-summary")).toHaveTextContent(
      "Your last 1 session: 16% of the squares right",
    );
    expect(screen.getByRole("list", { name: "Last sessions" })).toHaveTextContent(
      "Black · 5 pieces, 5 s4/25",
    );
    await userEvent.click(screen.getByRole("button", { name: "Back to the drills" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Remember a position" })).toHaveTextContent("4/25"),
    );
  });

  it("positions from real games say which game they come from", async () => {
    backend();
    await openDrill("Remember a position");
    await choose("Pieces", "From real games");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText("Remember where every piece stands.");
    await userEvent.click(screen.getByRole("button", { name: /Hide it now/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Check/ }));
    expect(screen.getByTestId("memory-source")).toHaveTextContent(
      /^From .+ – .+, \d{4}, after \d+\.(\.\.)? \S+\.$/,
    );
  });

  it("stopping before a Check goes back to the drill page; after one, to the results", async () => {
    backend();
    await openDrill("Remember a position");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText("Remember where every piece stands.");
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByText("Remember where every piece stands.");
    await userEvent.keyboard("{Enter}{Enter}");
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(screen.getByTestId("vision-results")).toHaveTextContent("Stopped early");
    await userEvent.click(screen.getByRole("button", { name: "Again" }));
    await screen.findByText("Remember where every piece stands.");
  });
});

describe("Moves in your head", () => {
  /** The keys 1–3 pick the choices; this presses the right one, or a wrong one. */
  async function answer(right: boolean) {
    const q = moves().question;
    const value = right ? movesAnswer(q) : q.choices.find((c) => c.value !== movesAnswer(q))?.value;
    const place = q.choices.findIndex((c) => c.value === value) + 1;
    await userEvent.keyboard(String(place));
  }

  it("shows the moves in notation and words with the board covered; a question with three choices", async () => {
    backend();
    await openDrill("Moves in your head");
    expect(screen.getByTestId("moves-start-level")).toHaveTextContent("You start at level 2");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const line = await screen.findByTestId("moves-line");
    const q = moves().question;
    expect(q.line.moves).toHaveLength(2);
    // "1." then White's move in notation and in words, then Black's.
    const [white, black] = q.line.moves;
    expect(line).toHaveTextContent(`1.${white?.san}${white?.words}${black?.san}${black?.words}`);
    expect(screen.getByTestId("vision-cover")).toHaveTextContent("Answer from memory");
    expect(screen.getByTestId("moves-level")).toHaveTextContent("Level 2");
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 10");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(q.target);
    expect(q.choices).toHaveLength(3);
    for (const [i, c] of q.choices.entries()) {
      expect(screen.getByRole("button", { name: c.label })).toHaveAttribute(
        "aria-keyshortcuts",
        String(i + 1),
      );
    }
  });

  it("two right answers take the level up, a miss down; the board is shown after each answer; ten, then saved", async () => {
    const { saved } = backend();
    await openDrill("Moves in your head");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await screen.findByTestId("moves-line");

    await answer(true);
    expect(screen.getByTestId("vision-feedback")).toHaveAttribute("data-correct", "true");
    expect(screen.queryByTestId("vision-cover")).toBeNull();
    const q = moves().question;
    const last = q.line.moves.at(-1);
    expect(boardEl()).toHaveAttribute("data-fen", (q.line.fens.at(-1) as string).split(" ")[0]);
    expect(boardEl()).toHaveAttribute("data-last-move", `${last?.from}-${last?.to}`);
    expect(screen.getByTestId("moves-level")).toHaveTextContent("Level 2");
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("2 / 10");
    await answer(true);
    expect(screen.getByTestId("moves-level")).toHaveTextContent("Level 3"); // the next question's
    await userEvent.keyboard("{Enter}");
    expect(moves().question.line.moves).toHaveLength(3);
    expect(screen.getByTestId("moves-level")).toHaveTextContent("Level 3");

    await answer(false);
    expect(screen.getByTestId("vision-feedback")).toHaveAttribute("data-correct", "false");
    expect(screen.getByTestId("vision-feedback")).toHaveTextContent("The answer:");
    expect(screen.getByTestId("vision-sentence").textContent).toMatch(/\.$/);
    expect(screen.getByTestId("moves-level")).toHaveTextContent("Level 2");
    await userEvent.click(screen.getByRole("button", { name: /^Next/ }));

    for (let i = 4; i <= 10; i++) {
      expect(screen.getByTestId("vision-counter")).toHaveTextContent(`${i} / 10`);
      await answer(true);
      await userEvent.keyboard("{Enter}");
    }
    expect(await screen.findByTestId("vision-results")).toBeInTheDocument();
    expect(screen.getByTestId("vision-result-score")).toHaveTextContent("9 / 10");
    // From 2: right, right (3), miss (2), then seven right: 3, 4, 5 and one more.
    expect(screen.getByTestId("moves-result-level")).toHaveTextContent("5");
    expect(await screen.findByTestId("vision-saved")).toBeInTheDocument();
    expect(saved[0]).toMatchObject({ drill: "moves-in-head", plannedQuestions: 10, completed: true });
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByTestId("moves-start-level")).toHaveTextContent("You start at level 5");
    expect(screen.getByTestId("vision-summary")).toHaveTextContent("90% right first time");
  });
});
