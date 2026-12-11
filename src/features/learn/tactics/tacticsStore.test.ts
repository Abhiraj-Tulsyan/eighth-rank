import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type MockCommandHandlers, mockCommands, type Puzzle } from "@/lib/bindings";
import { FORKS_ROUND, MATE_IN_1_ROUND, roundFrom, TACTICS_TEST_PUZZLES } from "@/test/e2e/tacticsPuzzles";
import type { TacticsProgress } from "./progress";
import { firstPly, TACTICS_START, useTacticsStore } from "./tacticsStore";
import { topicById } from "./topics";

const tactics = () => useTacticsStore.getState();
const progress = () => useSettingsStore.getState().settings.tacticsProgress;

function setProgress(p: TacticsProgress) {
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, tacticsProgress: p } }));
}

/** A backend with the test rounds; it keeps what is saved and recorded. */
function backend(overrides: Partial<MockCommandHandlers> = {}) {
  const saved: { key: string; valueJson: string }[] = [];
  const recorded: { puzzleId: string; solved: boolean }[] = [];
  const handle = mockCommands({
    puzzlesRound: ({ filter }) => roundFrom(TACTICS_TEST_PUZZLES, filter),
    puzzlesRecord: (args) => {
      recorded.push(args);
      return { puzzleId: args.puzzleId, solved: args.solved, attempts: 1, firstTriedAt: 0, lastTriedAt: 0 };
    },
    settingsSet: (args) => {
      saved.push(args);
      return null;
    },
    ...overrides,
  });
  return { saved, recorded, handle };
}

/** Plays the open round to its end: `pattern` says which puzzles were solved at the first try. */
async function playRound(pattern: boolean[]) {
  for (const firstTry of pattern) {
    const puzzle = tactics().round?.puzzles[tactics().index] as Puzzle;
    await tactics().finishPuzzle(puzzle.id, firstTry, true);
    tactics().nextPuzzle();
  }
}

describe("the Tactics and mates store", () => {
  it("starts on the list of the puzzle path", () => {
    expect(tactics()).toMatchObject(TACTICS_START);
    expect(TACTICS_START).toMatchObject({ part: "path", topic: null });
  });

  it("opens a topic at its example: a tactic before its move, a pattern at its mate", () => {
    tactics().open("forks");
    expect(tactics()).toMatchObject({ part: "path", topic: "forks", view: "intro", ply: 0 });
    tactics().open("hook");
    expect(tactics()).toMatchObject({ part: "patterns", topic: "hook", ply: 1 });
    expect(firstPly(topicById("opera")?.topic as never)).toBe(1);
    tactics().setPly(0);
    expect(tactics().ply).toBe(0);
    tactics().open(null);
    expect(tactics()).toMatchObject({ part: "patterns", topic: null });
    tactics().open("no-such-topic");
    expect(tactics().topic).toBeNull();
    tactics().setPart("path");
    expect(tactics()).toMatchObject({ part: "path", topic: null });
  });

  it("starts a topic's first round with its own puzzles, the easiest first", async () => {
    const { handle } = backend();
    tactics().open("forks");
    await tactics().startPuzzles();
    expect(handle.calls.find((c) => c.command === "puzzlesRound")?.args).toEqual({
      filter: { themes: ["fork"], without: ["mate"], maxRating: 999, round: 0, size: 10 },
    });
    expect(tactics()).toMatchObject({
      view: "puzzles",
      index: 0,
      results: [],
      counted: false,
      loading: false,
    });
    expect(tactics().round?.puzzles).toEqual(FORKS_ROUND);
  });

  it("carries on with a round where it was left, and asks for the round being played", async () => {
    const { handle } = backend();
    setProgress({ done: [], topics: { "mate-in-1": { round: 3, results: [true, false, true], best: 6 } } });
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    expect(handle.calls.find((c) => c.command === "puzzlesRound")?.args).toMatchObject({
      filter: { round: 3 },
    });
    expect(tactics()).toMatchObject({ view: "puzzles", index: 3, results: [true, false, true] });
  });

  it("each puzzle is counted once, saved under learn.tactics and recorded as a lichess puzzle", async () => {
    const { saved, recorded } = backend();
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    const first = MATE_IN_1_ROUND[0] as Puzzle;
    await tactics().finishPuzzle("not-this-one", true, true); // another puzzle: ignored
    await tactics().finishPuzzle(first.id, false, true); // solved, but with the hint
    await tactics().finishPuzzle(first.id, true, true); // counted already: ignored
    expect(tactics()).toMatchObject({ counted: true, results: [false], index: 0 });
    expect(saved).toEqual([
      {
        key: "learn.tactics",
        valueJson: '{"done":[],"topics":{"mate-in-1":{"round":0,"results":[false],"best":0}}}',
      },
    ]);
    expect(recorded).toEqual([{ puzzleId: first.id, solved: true }]);
    tactics().nextPuzzle();
    expect(tactics()).toMatchObject({ index: 1, counted: false, view: "puzzles" });
    tactics().nextPuzzle(); // not before the puzzle is over
    expect(tactics().index).toBe(1);
  });

  it("8 of 10 at the first try finishes the topic; the score page shows the round", async () => {
    backend();
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    const pattern = [true, true, false, true, true, true, false, true, true, true];
    await playRound(pattern);
    expect(tactics()).toMatchObject({ view: "result", results: pattern, last: { score: 8, passed: true } });
    expect(progress()).toEqual({
      done: ["mate-in-1"],
      topics: { "mate-in-1": { round: 1, results: [], best: 8 } },
    });
  });

  it("7 of 10 does not; the next round asks for new puzzles", async () => {
    const { handle } = backend();
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    await playRound([true, true, false, true, true, false, false, true, true, true]);
    expect(tactics().last).toEqual({ score: 7, passed: false });
    expect(progress().done).toEqual([]);
    handle.clear();
    await tactics().startPuzzles();
    expect(handle.calls.find((c) => c.command === "puzzlesRound")?.args).toMatchObject({
      filter: { round: 1 },
    });
    expect(tactics()).toMatchObject({ view: "puzzles", index: 0, results: [], last: null });
  });

  it("says so when a round cannot be made or loaded", async () => {
    backend({ puzzlesRound: () => ({ puzzles: MATE_IN_1_ROUND.slice(0, 4), rounds: 1 }) });
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    expect(tactics()).toMatchObject({ view: "intro", loading: false });
    expect(tactics().error).toBe("Only 4 puzzles of this kind were found: a round needs 10.");
    backend({
      puzzlesRound: () => {
        throw { kind: "io", message: "no puzzles file" };
      },
    });
    await tactics().startPuzzles();
    expect(tactics().error).toBe("Could not load the puzzles: no puzzles file");
    backend({
      puzzlesRound: () => {
        throw "the store is busy";
      },
    });
    await tactics().startPuzzles();
    expect(tactics().error).toBe("Could not load the puzzles: the store is busy");
    tactics().open(null); // nothing open: nothing to start
    await tactics().startPuzzles();
    expect(tactics()).toMatchObject({ topic: null, view: "intro", loading: false, error: null });
  });

  it("a late answer for a topic left meanwhile is dropped", async () => {
    let answer: (r: ReturnType<typeof roundFrom>) => void = () => undefined;
    backend({ puzzlesRound: () => new Promise((resolve) => (answer = resolve)) });
    tactics().open("mate-in-1");
    const loading = tactics().startPuzzles();
    expect(tactics().loading).toBe(true);
    tactics().open("forks");
    answer({ puzzles: [...MATE_IN_1_ROUND], rounds: 1 });
    await loading;
    expect(tactics()).toMatchObject({ topic: "forks", view: "intro", round: null, loading: false });
    // Back to the explanation while loading: dropped too.
    backend({ puzzlesRound: () => new Promise((resolve) => (answer = resolve)) });
    const again = tactics().startPuzzles();
    tactics().backToIntro();
    answer({ puzzles: [...FORKS_ROUND], rounds: 1 });
    await again;
    expect(tactics()).toMatchObject({ view: "intro", round: null });
  });

  it("when saving fails, says why", async () => {
    backend({
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    tactics().open("mate-in-1");
    await tactics().startPuzzles();
    await tactics().finishPuzzle((MATE_IN_1_ROUND[0] as Puzzle).id, true, true);
    await waitFor(() => expect(tactics().saveError).toBe("disk full"));
  });

  it("back to the explanation leaves the round (it carries on from the setting next time)", async () => {
    backend();
    tactics().open("back-rank");
    tactics().setPly(0);
    await tactics().startPuzzles();
    tactics().backToIntro();
    expect(tactics()).toMatchObject({ view: "intro", round: null, ply: 1 });
    useTacticsStore.setState({ topic: "gone" });
    tactics().backToIntro();
    expect(tactics().ply).toBe(0);
  });
});
