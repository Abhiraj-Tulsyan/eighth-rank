import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import { BASICS_START, useBasicsStore } from "./basicsStore";
import { lessonById } from "./lessons";

const basics = () => useBasicsStore.getState();
const progress = () => useSettingsStore.getState().settings.basicsProgress;

/** The settings backend, keeping what is saved. */
function backend() {
  const saved: { key: string; valueJson: string }[] = [];
  mockCommands({
    settingsSet: (args) => {
      saved.push(args);
      return null;
    },
  });
  return saved;
}

describe("the Basics store", () => {
  it("starts on the list of lessons", () => {
    expect(basics()).toMatchObject(BASICS_START);
  });

  it("opens a lesson at its first step not done; null or an unknown id goes back to the list", () => {
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, basicsProgress: { done: [], steps: { rook: ["first", "two-stars"] } } },
    }));
    basics().openLesson("rook");
    expect(basics()).toMatchObject({ lesson: "rook", index: 2, ended: false });
    expect(basics().step?.fen).toBe(lessonById("rook")?.steps[2]?.fen);
    basics().openLesson(null);
    expect(basics()).toMatchObject({ lesson: null, step: null });
    basics().openLesson("no-such-lesson");
    expect(basics().lesson).toBeNull();
  });

  it("a step done is saved at once under learn.basics", async () => {
    const saved = backend();
    basics().openLesson("rook");
    basics().move("c2", "c7");
    expect(basics().step?.status).toBe("done");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ key: "learn.basics", valueJson: '{"done":[],"steps":{"rook":["first"]}}' });
    expect(progress().steps.rook).toEqual(["first"]);
    expect(basics().saveError).toBeNull();
  });

  it("when saving fails, says why (and the progress stays as it was)", async () => {
    mockCommands({
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    basics().openLesson("rook");
    basics().move("c2", "c7");
    await waitFor(() => expect(basics().saveError).toBe("disk full"));
    expect(progress()).toEqual({ done: [], steps: {} });
  });

  it("a step done while the save before it is failing keeps both steps, in the next save too", async () => {
    const saves: { valueJson: string; answer(ok: boolean): void }[] = [];
    mockCommands({
      settingsSet: ({ valueJson }) =>
        new Promise<null>((resolve, reject) => {
          const answer = (ok: boolean) => (ok ? resolve(null) : reject({ message: "database is locked" }));
          saves.push({ valueJson, answer });
        }),
    });
    const written = (i: number) => JSON.parse(saves[i]?.valueJson ?? "null");
    basics().openLesson("board");
    basics().goToStep(4);
    basics().tap("h1"); // White's right-hand corner
    basics().goToStep(5);
    basics().tap("a8"); // Black's
    saves[0]?.answer(false);
    await waitFor(() => expect(basics().saveError).toBe("database is locked"));
    saves[1]?.answer(true);
    basics().goToStep(6);
    basics().tap("d1"); // the white queen's square
    await waitFor(() => expect(saves).toHaveLength(3));
    expect(written(1).steps.board).toEqual(["corner-white", "corner-black"]);
    expect(written(2).steps.board).toEqual(["corner-white", "corner-black", "queen"]);
  });

  it("a refused move redraws the board; a hint only after two misses", () => {
    backend();
    basics().openLesson("rook");
    const sync = basics().sync;
    basics().move("c2", "d3"); // not a rook move (3.3)
    expect(basics().sync).toBe(sync + 1);
    expect(basics().step?.feedback?.kind).toBe("illegal");
    basics().showHint();
    expect(basics().hint).toBeNull();
    basics().move("c2", "b1");
    basics().showHint();
    expect(basics().hint).toEqual({ arrow: ["c2", "c7"] });
    basics().cancelMove();
    expect(basics().sync).toBe(sync + 3);
  });

  it("moves of pieces that may not move, and actions with no lesson open, change nothing", () => {
    basics().move("e2", "e4");
    basics().tap("e4");
    basics().choose("yes");
    basics().reply();
    basics().showHint();
    basics().restartStep();
    basics().next();
    basics().goToStep(1);
    expect(basics()).toMatchObject(BASICS_START);
  });

  it("the opponent's reply comes when asked for, then the lesson goes on", () => {
    backend();
    basics().openLesson("castling");
    basics().goToStep(7); // rights lost: Kf1, Kd8, Ke1, Ke8, then try to castle
    basics().move("e1", "f1");
    expect(basics().step?.status).toBe("waiting");
    basics().reply();
    expect(basics().step?.lastMove).toEqual(["e8", "d8"]);
    basics().move("f1", "e1");
    basics().reply();
    basics().move("e1", "g1");
    expect(basics().step?.status).toBe("done");
  });

  it("taps and answers go to the step on screen; restart, next and the lesson's end", async () => {
    const saved = backend();
    basics().openLesson("board");
    basics().tap("e1");
    basics().tap("e2");
    basics().restartStep();
    expect(basics().step?.found).toEqual([]);
    basics().goToStep(7);
    basics().choose("bishop");
    expect(basics().step?.wrong).toBe("bishop");
    basics().choose("knight");
    expect(basics().step?.status).toBe("done");
    basics().next();
    expect(basics().ended).toBe(true);
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    basics().goToStep(0);
    expect(basics()).toMatchObject({ index: 0, ended: false });
    basics().next();
    expect(basics().index).toBe(1);
  });

  it("finishing every step finishes the lesson, which then opens from its start", async () => {
    backend();
    const lesson = lessonById("king");
    if (!lesson) throw new Error("no king lesson");
    basics().openLesson("king");
    const play = (uci: string) => basics().move(uci.slice(0, 2) as never, uci.slice(2, 4) as never);
    for (const uci of ["d1d2", "d2d3"]) play(uci);
    basics().next();
    for (const uci of ["b2c3", "c3d4", "d4e5"]) play(uci);
    basics().next();
    for (const uci of ["e2f3", "f3e4", "e4e5", "e5e6"]) play(uci);
    basics().next();
    for (const uci of ["e4d5", "d5e5", "e5f5"]) play(uci);
    basics().next();
    basics().choose("no");
    await waitFor(() => expect(progress().done).toEqual(["king"]));
    expect(progress().steps).toEqual({});
    basics().openLesson("king");
    expect(basics().index).toBe(0);
  });
});
