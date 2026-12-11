import { beforeEach, describe, expect, it } from "vitest";
import { gameFromPgn } from "@/features/game/pgn";
import { startSession } from "./endgameSession";
import { ENDGAMES } from "./endgames";
import { LEARN_START, resetLearnStore, useLearnStore } from "./learnStore";

const learn = () => useLearnStore.getState();
const ruyLopez = gameFromPgn("1. e4 e5 2. Nf3 Nc6 3. Bb5");

beforeEach(resetLearnStore);

describe("the Learn store", () => {
  it("starts on Basics (the first section) with nothing picked", () => {
    expect(learn()).toMatchObject(LEARN_START);
    expect(learn().section).toBe("basics");
  });

  it("showing another opening ends the practice of the last one", () => {
    learn().showOpening(3);
    learn().practise(ruyLopez, "white");
    expect(learn().practice?.color).toBe("white");
    learn().showOpening(4);
    expect(learn()).toMatchObject({ openingId: 4, practice: null });
  });

  it("practice moves: the book move is played, another is refused, the book replies", () => {
    expect(learn().practiceMove("e2", "e4")).toBe(false); // nothing to practise
    learn().bookReply(); // nothing to reply to
    learn().practise(ruyLopez, "white");
    expect(learn().practiceMove("d2", "d4")).toBe(false);
    expect(learn().practice?.wrong).toBe(true);
    expect(learn().practiceMove("e2", "e4")).toBe(true);
    learn().bookReply();
    expect(learn().practice?.played).toBe(2);
    learn().stopPractice();
    expect(learn().practice).toBeNull();
  });

  it("plays endgames from the list, the next one after the last being the first", () => {
    learn().playEndgame("lucena");
    expect(learn().endgame?.position.name).toBe("Lucena position");
    learn().playEndgame("no such position");
    expect(learn().endgame).toBeNull();
    learn().playEndgame(ENDGAMES.at(-1)?.id ?? null);
    learn().nextEndgame();
    expect(learn().endgame?.position.id).toBe(ENDGAMES[0]?.id);
    learn().playEndgame(null);
    learn().nextEndgame(); // from the list: the first one
    expect(learn().endgame?.position.id).toBe(ENDGAMES[0]?.id);
  });

  it("endgame moves are played only when legal, and a late computer reply to an old position is dropped", () => {
    expect(learn().endgameMove("e1", "e2")).toBe(false); // no position open
    learn().playEndgame("queen-mate");
    expect(learn().endgameMove("e1", "e8")).toBe(false); // the queen cannot pass its own king on e3
    const before = learn().endgame;
    expect(learn().endgameMove("e1", "e2")).toBe(true);
    const after = learn().endgame;
    if (!before || !after) throw new Error("no session");
    learn().advanceEndgame(before, startSession(before.position)); // stale: ignored
    expect(learn().endgame).toBe(after);
    const replied = { ...after };
    learn().advanceEndgame(after, replied);
    expect(learn().endgame).toBe(replied);
  });
});
