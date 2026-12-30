// What is told of an online board that is not on the screen (#172): the friend's half of every game is
// played by the stand-in for Rust (src/test/e2e/onlineMock.ts), as in onlineStore.test.ts.
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { mockCommands } from "@/lib/bindings";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { setOnlineBackend } from "./backend";
import { chime, newsOf, newsWords, stillNews, useOnlineNews } from "./news";
import { type Board, type Session, stampedState, useOnlineStore } from "./onlineStore";

const settle = (ms = 10) => new Promise((done) => setTimeout(done, ms));
const board = () => {
  const s = useOnlineStore.getState();
  return s.boards[s.main as string] as Board;
};
let hooks: OnlineHooks;
let told: string[];

beforeEach(() => {
  mockCommands({ settingsSet: () => null, gamesSave: () => "row-1" });
  const mock = installOnlineMock(new URLSearchParams());
  hooks = mock.hooks;
  setOnlineBackend(mock.backend);
  told = [];
  renderHook(() =>
    useOnlineNews((id, news) => {
      told.push(newsWords(news, useOnlineStore.getState().boards[id] as Board));
    }),
  );
});

/** The friend does something; what was told of it. */
async function after(does: () => void): Promise<string[]> {
  told = [];
  does();
  await settle();
  return told;
}
const you = async (from: string, to: string) => {
  await oneBoard().tryMove(from as never, to as never);
  await settle();
};
async function start(color: "white" | "black") {
  oneBoard().openDialog();
  await settle(40);
  await oneBoard().createGame({ timeControl: { minutes: 5, increment: 3 }, color });
  await settle();
  hooks.friendJoins();
  await settle();
}

it("tells each thing the friend does once, and nothing you do yourself", async () => {
  await start("black");
  // The friend of the open dialog: you were looking at it.
  expect(told).toEqual([]);
  expect(await after(() => hooks.friendMove("e2e4"))).toEqual(["Your move against your friend"]);
  await you("e7", "e5");
  expect(told).toHaveLength(1);
  hooks.friendNamed("Asha");
  expect(await after(() => hooks.friendMove("g1f3"))).toEqual(["Your move against Asha"]);
  expect(stillNews("move", board())).toBe(true);
  expect(await after(() => hooks.friendOffersDraw())).toEqual(["Asha offers a draw"]);
  expect(stillNews("draw", board())).toBe(true);
  // A move answers the offer: neither is true any longer.
  await you("b8", "c6");
  expect(stillNews("draw", board())).toBe(false);
  expect(stillNews("move", board())).toBe(false);
  // A chat, a line that drops and comes back: not among the news.
  expect(await after(() => hooks.friendAway())).toEqual([]);
  expect(await after(() => hooks.friendBack())).toEqual([]);
  expect(await after(() => hooks.friendResigns())).toEqual(["You won! Asha resigned · 0-1"]);
  expect(stillNews("over", board())).toBe(true);
  expect(await after(() => hooks.friendOffersRematch())).toEqual(["Asha wants a rematch"]);
  expect(stillNews("rematch", board())).toBe(true);
  // The game is over already: the friend who goes is no second result.
  expect(await after(() => hooks.friendLeaves())).toEqual([]);
  expect(stillNews("rematch", board())).toBe(false);
});

it("a draw you offered and the friend agreed to", async () => {
  await start("white");
  await you("e2", "e4");
  void oneBoard().offerDraw();
  await settle();
  expect(told).toEqual([]);
  expect(await after(() => hooks.friendAnswersDraw(true))).toEqual([
    expect.stringMatching(/^Draw\. .+ · ½-½$/),
  ]);
});

it("the end you made yourself is no news: you resigned, agreed to a draw, or left", async () => {
  await start("white");
  await you("e2", "e4");
  expect(await after(() => oneBoard().resign())).toEqual([]);
  expect(newsOf(board(), board())).toBeNull();
  await start("white");
  await you("e2", "e4");
  await after(() => hooks.friendOffersDraw());
  expect(await after(() => void oneBoard().answerDraw(true))).toEqual([]);
  await start("white");
  expect(await after(() => void oneBoard().abort())).toEqual([]);
  expect(board().session && stampedState(board().session as Session).end?.kind).toBe("aborted");
  await start("white");
  await you("e2", "e4");
  expect(await after(() => void oneBoard().leave())).toEqual([]);
});

it("the friend's wish for a rematch is told, also when it comes together with the end you made", async () => {
  await start("white");
  await you("e2", "e4");
  const before = board();
  await after(() => oneBoard().resign());
  await after(() => hooks.friendOffersRematch());
  expect(newsOf(before, board())).toBe("rematch");
});

it("a friend who leaves in the middle of the game", async () => {
  await start("white");
  await you("e2", "e4");
  expect(await after(() => hooks.friendLeaves())).toEqual([
    "Your friend left the game. It is saved in Games, unfinished.",
  ]);
});

it("a code that waited is told when the friend joins; the moves of a game found at the start are not", async () => {
  await start("black");
  hooks.friendMove("e2e4");
  await settle();
  await you("e7", "e5");
  hooks.friendMove("g1f3");
  await settle();
  const now = board();
  const session = now.session as NonNullable<Board["session"]>;
  const waiting = { code: "K7M4-9TQ2-XW3P", expiresAt: 0 } as Board["waiting"];
  expect(newsOf({ ...now, session: null, waiting }, now)).toBe("joined");
  expect(newsWords("joined", { ...now, name: "K7M4" })).toBe("Your friend joined K7M4.");
  expect(stillNews("joined", now)).toBe(true);
  expect(newsOf({ ...now, session: null, waiting: null }, now)).toBeNull();
  expect(newsOf(now, { ...now, session: null })).toBeNull();
  // The same position, your move: all its moves at once, or only the last one new.
  expect(newsOf({ ...now, session: { ...session, log: [] } }, now)).toBeNull();
  expect(newsOf({ ...now, session: { ...session, log: session.log.slice(0, -1) } }, now)).toBe("move");
});

it("the chime follows the sound setting", () => {
  const played: string[] = [];
  setAudioBackend({ play: async (s) => void played.push(s.kind) });
  chime();
  expect(played).toEqual(["chime"]);
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, soundEnabled: false } }));
  chime();
  expect(played).toEqual(["chime"]);
});
