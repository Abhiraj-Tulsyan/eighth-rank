import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CallAction, CallView, OnlineBackend } from "./backend";
import { setOnlineBackend } from "./backend";
import { useCallStore } from "./callStore";
import { setCurrentGame } from "./currentGame";

const GAME = "00000000000000000000000000000abc";

const view = (phase: CallView["phase"], extra: Partial<CallView> = {}): CallView => ({
  available: "yes",
  phase,
  muted: false,
  friendMuted: false,
  hearing: false,
  notArriving: false,
  notice: null,
  ...extra,
});

let pressed: CallAction[];
let games: string[];
let refuse: string | null;

beforeEach(() => {
  pressed = [];
  games = [];
  refuse = null;
  setCurrentGame(GAME);
  setOnlineBackend({
    call: async (id: string, action: CallAction) => {
      games.push(id);
      pressed.push(action);
      if (refuse) throw { kind: "online", message: refuse };
    },
  } as unknown as OnlineBackend);
});

afterEach(() => setOnlineBackend(undefined));

describe("the call store", () => {
  it("keeps Rust's latest view, and the levels only during a call", () => {
    const s = useCallStore.getState();
    s.level(false, 50, true);
    expect(useCallStore.getState().friend).toEqual({ level: 0, speaking: false });
    s.take(view("inCall"));
    s.level(false, 50, true);
    s.level(true, 10, false);
    expect(useCallStore.getState().friend).toEqual({ level: 50, speaking: true });
    expect(useCallStore.getState().me).toEqual({ level: 10, speaking: false });
    // Out of the call the meters rest.
    s.take(view("idle", { notice: "ended" }));
    expect(useCallStore.getState().friend).toEqual({ level: 0, speaking: false });
    expect(useCallStore.getState().view?.notice).toBe("ended");
    s.reset();
    expect(useCallStore.getState().view).toBeNull();
  });

  it("passes presses on to the game shown, and shows the words of one Rust refused", async () => {
    await useCallStore.getState().press("talk");
    expect(pressed).toEqual(["talk"]);
    expect(games).toEqual([GAME]);
    expect(useCallStore.getState().error).toBeNull();
    refuse = "There is no call to answer.";
    await useCallStore.getState().press("accept");
    expect(useCallStore.getState().error).toBe("There is no call to answer.");
    expect(useCallStore.getState().busy).toBe(false);
    // The next press clears it.
    refuse = null;
    await useCallStore.getState().press("dismiss");
    expect(useCallStore.getState().error).toBeNull();
  });

  it("says there is no game when the window shows none, and asks Rust nothing", async () => {
    setCurrentGame(null);
    await useCallStore.getState().press("talk");
    expect(pressed).toEqual([]);
    expect(useCallStore.getState().error).toBe("No online game is running.");
    expect(useCallStore.getState().busy).toBe(false);
  });
});
