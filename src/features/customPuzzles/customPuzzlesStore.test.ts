/** The Made by you store: the editor's draft through both steps, saving, editing, deleting, and loading. */
import { describe, expect, it } from "vitest";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { treeFromGame } from "@/features/analysis/tree";
import { newGame, playUci } from "@/features/game/game";
import { type MockCommandsHandle, mockCommands } from "@/lib/bindings";
import { BACK_RANK_FEN, madePuzzle, SCHOLAR_FEN } from "@/test/madePuzzleFixtures";
import { saveProblem, useCustomPuzzlesStore, useRoundEditor } from "./customPuzzlesStore";
import { editorFen } from "./editor";

const store = useCustomPuzzlesStore.getState;
/** The arguments of every call to `command`, oldest first. */
const argsOf = (handle: MockCommandsHandle, command: string) =>
  handle.calls.filter((c) => c.command === command).map((c) => c.args);
const draft = () => {
  const d = store().draft;
  if (!d) throw new Error("the editor is closed");
  return d;
};

/** A draft as the editor opens it, with nothing set up. */
function emptyDraft() {
  store().startNew();
  const d = draft();
  store().close();
  return d;
}

/** Sets up the Scholar's-mate position from its FEN and goes on to the solution. */
function scholarDraft() {
  store().startNew();
  expect(store().loadFen(SCHOLAR_FEN)).toBeNull();
  store().toSolution();
}

describe("setting up the position", () => {
  it("undoes setup edits one at a time in each editor without changing the other draft", () => {
    const round = useRoundEditor.getState;
    store().startNew();
    round().startNew();
    store().pick("K");
    store().place("a1");
    round().loadFen(BACK_RANK_FEN);
    round().setTurn("white");
    round().clear();
    round().clear();
    round().undoSetup();
    expect(round().draft?.setup.placement.d8).toBe("r");
    expect(round().draft?.setup.turn).toBe("white");
    round().undoSetup();
    expect(round().draft?.setup.turn).toBe("black");
    round().undoSetup();
    expect(round().draft?.setup.placement).toEqual({});
    expect(round().draft?.orientation).toBe("white");
    expect(draft().setup.placement).toEqual({ a1: "K" });
    store().undoSetup();
    expect(draft().setup.placement).toEqual({});
    round().close();
  });
  it("restores the recorded solution when undoing a changed position", () => {
    scholarDraft();
    store().play("h5f7");
    store().toPosition();
    store().clear();
    expect(draft().solution).toEqual([]);
    store().undoSetup();
    store().toSolution();
    expect(draft().solution).toEqual(["h5f7"]);
    store().takeBack();
    expect(draft().solution).toEqual([]);
  });
  it("starts on an empty board; picked pieces go on squares, and come off when clicked again", () => {
    store().startNew();
    expect(draft().setup.placement).toEqual({});
    expect(draft().stage).toBe("position");
    expect(draft().changed).toBe(false);
    store().place("e1"); // nothing picked: nothing happens
    expect(draft().setup.placement).toEqual({});
    expect(draft().changed).toBe(false);
    store().pick("K");
    store().place("e1");
    store().pick("k");
    store().place("e8");
    store().place("e8");
    expect(draft().setup.placement).toEqual({ e1: "K" });
    expect(draft().changed).toBe(true);
    store().pick("k"); // the same piece again: none picked
    expect(draft().picked).toBeNull();
  });

  it("takes the pieces the board reports (a drag), clears, and starts from the starting position", () => {
    store().startNew();
    store().setPlacement({ g1: "K", g8: "k", a1: "R" });
    expect(editorFen(draft().setup)).toBe("6k1/8/8/8/8/8/8/R5K1 w - - 0 1");
    store().clear();
    expect(draft().setup.placement).toEqual({});
    store().startFrom("start");
    expect(editorFen(draft().setup)).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  });

  it("starts from the Analysis board's position, seen from its side", () => {
    let game = newGame();
    for (const uci of ["e2e4", "c7c5", "g1f3"]) game = playUci(game, uci) ?? game;
    useAnalysisBoard.getState().load(treeFromGame(game), "black", "e2e4 c7c5 g1f3");
    store().startNew();
    store().startFrom("analysis");
    expect(editorFen(draft().setup)).toBe("rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2");
    expect(draft().orientation).toBe("black");
  });

  it("loads a FEN, or says why not and keeps the board", () => {
    store().startNew();
    store().setPlacement({ e1: "K" });
    expect(store().loadFen("nonsense")).toBe(
      "That FEN cannot be read: the pieces (its first part) cannot be read.",
    );
    expect(draft().setup.placement).toEqual({ e1: "K" });
    expect(store().loadFen(BACK_RANK_FEN)).toBeNull();
    expect(editorFen(draft().setup)).toBe(BACK_RANK_FEN);
    expect(draft().orientation).toBe("black");
  });

  it("sets the side to play, castling and en passant", () => {
    store().startNew();
    store().loadFen("r3k2r/8/8/3pP3/8/8/8/R3K2R w KQkq - 0 1");
    store().setCastling("Q", false);
    store().setEpSquare("d6");
    expect(editorFen(draft().setup)).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R w Kkq d6 0 1");
    store().setTurn("black");
    expect(editorFen(draft().setup)).toBe("r3k2r/8/8/3pP3/8/8/8/R3K2R b Kkq - 0 1");
    expect(draft().orientation).toBe("white"); // the side to play of the FEN loaded
    store().flip();
    expect(draft().orientation).toBe("black");
  });

  it("goes on to the solution only from a legal position", () => {
    store().startNew();
    store().setPlacement({ e1: "K" });
    store().toSolution();
    expect(draft().stage).toBe("position");
    store().loadFen(SCHOLAR_FEN);
    store().toSolution();
    expect(draft().stage).toBe("solution");
    expect(draft().fen).toBe(SCHOLAR_FEN);
    expect(draft().orientation).toBe("white");
  });
});

describe("playing the solution", () => {
  it("plays legal moves, takes back, starts again", () => {
    store().startNew();
    store().loadFen(BACK_RANK_FEN);
    store().toSolution();
    expect(store().play("d8d1")).toBe(true);
    expect(store().play("g1f1")).toBe(false); // illegal: the king cannot step into the rook's line
    expect(store().play("e3e1")).toBe(true);
    expect(store().play("d1e1")).toBe(true);
    expect(draft().solution).toEqual(["d8d1", "e3e1", "d1e1"]);
    store().takeBack();
    expect(draft().solution).toEqual(["d8d1", "e3e1"]);
    store().restart();
    expect(draft().solution).toEqual([]);
  });

  it("keeps the solution when the position is unchanged, and clears it (saying so) when it changes", () => {
    store().startNew();
    store().loadFen(BACK_RANK_FEN);
    store().toSolution();
    store().play("d8d1");
    store().toPosition();
    store().toSolution();
    expect(draft().solution).toEqual(["d8d1"]);
    store().toPosition();
    store().setPlacement({ ...draft().setup.placement, a2: "P" });
    expect(draft().solution).toEqual([]);
    expect(draft().solutionCleared).toBe(true);
    store().toSolution();
    expect(draft().solutionCleared).toBe(false);
  });
});

describe("saving", () => {
  it("says what is missing: the solution, its last move, the name", () => {
    scholarDraft();
    expect(saveProblem(draft())).toBe("Play the solution on the board, starting with White's move.");
    store().play("h5f7");
    expect(saveProblem(draft())).toBe("Give the puzzle a name.");
    store().setName("x".repeat(61));
    expect(saveProblem(draft())).toBe("A name is at most 60 characters.");
    store().setName("Mate");
    store().setNote("y".repeat(201));
    expect(saveProblem(draft())).toBe("A note is at most 200 characters.");
    store().setNote("");
    expect(saveProblem(draft())).toBeNull();
  });

  it("does not save before it can, and shows why", async () => {
    const calls = mockCommands({ customPuzzlesCreate: () => madePuzzle() });
    scholarDraft();
    expect(await store().save()).toBe(false);
    expect(draft().error).toBe("Play the solution on the board, starting with White's move.");
    expect(argsOf(calls, "customPuzzlesCreate")).toEqual([]);
  });

  it("creates a new puzzle in the stored format; then the editor closes and the puzzle is open to solve", async () => {
    const saved = madePuzzle({ id: "new" });
    const calls = mockCommands({ customPuzzlesCreate: () => saved, customPuzzlesList: () => [saved] });
    scholarDraft();
    store().play("h5f7");
    store().setName("  Mate on f7 ");
    store().setNote(" Scholar's mate ");
    expect(await store().save()).toBe(true);
    expect(argsOf(calls, "customPuzzlesCreate")).toEqual([
      {
        puzzle: {
          name: "Mate on f7",
          note: "Scholar's mate",
          fen: SCHOLAR_FEN,
          solution: { v: 1, line: ["h5f7"] },
        },
      },
    ]);
    expect(store().draft).toBeNull();
    expect(store().trying).toBe("new");
    expect(store().view).toBe("solve");
    expect(store().saved).toBe("new");
    expect(store().puzzles).toEqual([saved]);
  });

  it("edits a puzzle: it opens at its solution, and saving replaces it", async () => {
    const puzzle = madePuzzle();
    const calls = mockCommands({
      customPuzzlesUpdate: ({ puzzle: p }) => ({ ...puzzle, name: p.name, note: p.note ?? null }),
      customPuzzlesList: () => [puzzle],
    });
    store().edit(puzzle);
    expect(draft()).toMatchObject({
      id: puzzle.id,
      stage: "solution",
      fen: SCHOLAR_FEN,
      solution: ["h5f7"],
      name: "Mate on f7",
      note: puzzle.note,
      changed: false,
    });
    store().setName("Renamed");
    store().setNote("");
    expect(await store().save()).toBe(true);
    expect(argsOf(calls, "customPuzzlesUpdate")).toEqual([
      {
        id: puzzle.id,
        puzzle: { name: "Renamed", note: null, fen: SCHOLAR_FEN, solution: { v: 1, line: ["h5f7"] } },
      },
    ]);
  });

  it("keeps the draft and says why when the backend refuses", async () => {
    mockCommands({
      customPuzzlesCreate: () => {
        throw { kind: "database", message: "database error: disk full" };
      },
    });
    scholarDraft();
    store().play("h5f7");
    store().setName("Mate");
    expect(await store().save()).toBe(false);
    expect(draft().error).toBe("The puzzle could not be saved: database error: disk full");
    expect(draft().saving).toBe(false);
    expect(draft().solution).toEqual(["h5f7"]);
  });

  it("closes the editor without saving, back where it was opened", () => {
    store().startNew();
    store().close();
    expect(store().draft).toBeNull();
    expect(store().view).toBe("list");
    store().open("a");
    store().edit(madePuzzle({ id: "a" }));
    store().close();
    expect(store().view).toBe("solve");
    expect(store().trying).toBe("a");
  });
});

describe("with the editor closed", () => {
  it("every editing action does nothing", async () => {
    const calls = mockCommands({});
    store().pick("K");
    store().place("e1");
    store().setPlacement({ e1: "K" });
    store().toSolution();
    store().toPosition();
    store().setName("x");
    expect(store().play("e2e4")).toBe(false);
    expect(await store().save()).toBe(false);
    expect(store().draft).toBeNull();
    expect(calls.calls).toEqual([]);
    expect(saveProblem(emptyDraft())).toBe("Set up the position first.");
  });

  it("a second save while one is running does nothing; an error that is not an object is still said", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const calls = mockCommands({
      customPuzzlesCreate: () =>
        new Promise((_, reject) => {
          finish = reject;
        }),
    });
    scholarDraft();
    store().play("h5f7");
    store().setName("Mate");
    const first = store().save();
    expect(draft().saving).toBe(true);
    expect(await store().save()).toBe(false);
    finish("the disk is full");
    expect(await first).toBe(false);
    expect(draft().error).toBe("The puzzle could not be saved: the disk is full");
    expect(argsOf(calls, "customPuzzlesCreate")).toHaveLength(1);
  });
});

describe("the list", () => {
  it("loads the puzzles with the newest on the board; one opened stays, one gone is replaced by the newest, in the list", async () => {
    const puzzles = [madePuzzle({ id: "newest" }), madePuzzle({ id: "older" })];
    mockCommands({ customPuzzlesList: () => puzzles });
    expect(store().view).toBe("list");
    await store().load();
    expect(store().puzzles).toEqual(puzzles);
    expect(store().trying).toBe("newest");
    expect(store().view).toBe("list");
    store().open("older");
    expect(store().view).toBe("solve");
    await store().load();
    expect(store().trying).toBe("older");
    expect(store().view).toBe("solve");
    store().open("gone");
    await store().load();
    expect(store().trying).toBe("newest");
    expect(store().view).toBe("list");
    mockCommands({ customPuzzlesList: () => [] });
    await store().load();
    expect(store().trying).toBeNull();
  });

  it("goes back to the list with the puzzle still on the board; the word after a save goes", () => {
    useCustomPuzzlesStore.setState({ trying: "a", view: "solve", saved: "a" });
    store().showList();
    expect(store()).toMatchObject({ trying: "a", view: "list", saved: null });
    store().open("b");
    expect(store()).toMatchObject({ trying: "b", view: "solve", saved: null });
  });

  it("says when the puzzles cannot be loaded", async () => {
    mockCommands({
      customPuzzlesList: () => {
        throw { kind: "databaseTooNew", message: "this data was saved by a newer version" };
      },
    });
    await store().load();
    expect(store().puzzles).toEqual([]);
    expect(store().loadError).toBe(
      "Your puzzles could not be loaded: this data was saved by a newer version",
    );
  });

  it("deletes a puzzle (it leaves the board, back to the list), or says why not", async () => {
    const puzzle = madePuzzle();
    const other = madePuzzle({ id: "other" });
    let kept = [puzzle, other];
    const calls = mockCommands({
      customPuzzlesDelete: ({ id }) => {
        kept = kept.filter((p) => p.id !== id);
        return true;
      },
      customPuzzlesList: () => kept,
    });
    await store().load();
    store().open(puzzle.id);
    // Another one deleted: the one open stays open.
    expect(await store().remove(other.id)).toBe(true);
    expect(store()).toMatchObject({ trying: puzzle.id, view: "solve" });
    expect(await store().remove(puzzle.id)).toBe(true);
    expect(argsOf(calls, "customPuzzlesDelete")).toEqual([{ id: other.id }, { id: puzzle.id }]);
    expect(store().trying).toBeNull();
    expect(store().view).toBe("list");
    expect(store().puzzles).toEqual([]);
    mockCommands({
      customPuzzlesDelete: () => {
        throw { kind: "database", message: "database error: locked" };
      },
    });
    expect(await store().remove("x")).toBe(false);
    expect(store().loadError).toBe("The puzzle could not be deleted: database error: locked");
  });
});
