// What is told of an online board that is not on the screen (#172): the friend's half of every game is
// played by the stand-in for Rust (src/test/e2e/onlineMock.ts), as in onlineStore.test.ts.
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { mockCommands } from "@/lib/bindings";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import {
  type GameEvent,
  type OnlineEvent,
  type OnlineLogEntry,
  type OnlineMessage,
  setOnlineBackend,
} from "./backend";
import { boardOfFen } from "./board";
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
  expect(newsOf({ ...now, session: { ...session, catchingUp: true, log: [] } }, now)).toBeNull();
  expect(newsOf({ ...now, session: { ...session, log: session.log.slice(0, -1) } }, now)).toBe("move");
});

it("an end your own move made is no news, the friend's is: checkmate, a draw by the rules", async () => {
  const mate = ["f2f3", "e7e5", "g2g4", "d8h4"];
  // The third time the same position is on the board, by Black's move.
  const repeated = ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"];
  for (const [moves, end] of [
    [mate, /^Your friend won\. Checkmate/],
    [repeated, /^Draw\. .*repetition/i],
  ] as const)
    for (const color of ["black", "white"] as const) {
      await start(color);
      for (const [ply, uci] of moves.entries()) {
        told = [];
        if ((ply % 2 === 0) === (color === "white")) await you(uci.slice(0, 2), uci.slice(2));
        else await after(() => hooks.friendMove(uci));
      }
      expect(stampedState(board().session as Session).end?.kind).toBe("over");
      expect(told).toEqual(color === "black" ? [] : [expect.stringMatching(end)]);
    }
});

// What Rust itself sends of a game, event by event (session.rs, `restore` and `emit_log`).
const ID = "1".repeat(32);
const T0 = 1_000_000;
const SETUP = { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" } as const;
const said = (mine: boolean, seq: number, stamp: number, message: OnlineMessage): OnlineLogEntry => ({
  mine,
  seq,
  stamp,
  delivered: true,
  message,
});
const move = (ply: number, uci: string, fen: string): OnlineMessage => ({
  type: "move",
  ply,
  uci,
  thinkMs: 0,
  board: boardOfFen(fen),
});
const E4 = said(false, 1, T0, move(0, "e2e4", "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"));
const E5 = said(
  true,
  1,
  T0 + 1_000,
  move(1, "e7e5", "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"),
);
const DRAW = said(false, 2, T0 + 2_000, { type: "drawOffer", ply: 1 });
const RESIGNS = said(false, 3, T0 + 3_000, { type: "resign" });
const REMATCH = said(false, 4, T0 + 4_000, { type: "rematchOffer" });
/** Long after any clock has run out. */
const LATE = T0 + 3_600_000;
let send: (event: OnlineEvent, life?: number) => Promise<string[]>;
const log = (entries: OnlineLogEntry[], settled = true, horizon: number | null = null): OnlineEvent => ({
  type: "log",
  game: 1,
  entries,
  settled,
  horizon,
  friendBoard: null,
});
const GAME = {
  game: 1,
  role: "joiner",
  you: "black",
  setup: SETUP,
  startedAt: T0,
  onlineGameId: "a".repeat(32),
} as const;
const STARTED: OnlineEvent = { type: "started", ...GAME };
const channel = (to: (event: GameEvent) => void) => {
  send = (event, life = 1) => after(() => to({ game: ID, life, event }));
};

/** The app starts with a game you play as Black. */
async function found() {
  const { backend } = installOnlineMock(new URLSearchParams());
  setOnlineBackend({
    ...backend,
    games: async () => [{ id: ID, name: "7KQ2", running: true, over: false, saved: GAME, life: 1 }],
    resume: async (_id, on) => channel(on),
  });
  useOnlineStore.setState({ boards: {}, order: [], main: null });
  await useOnlineStore.getState().loadSaved();
  await send(STARTED);
}

it("the friend's first move and an offer that come together in a new game: the offer is told", async () => {
  const { backend } = installOnlineMock(new URLSearchParams());
  setOnlineBackend({
    ...backend,
    create: async (_setup, on) => {
      channel(on);
      return ID;
    },
  });
  oneBoard().openDialog();
  await settle(40);
  await oneBoard().createGame({ timeControl: SETUP.timeControl, color: "black" });
  await send({ type: "waiting", code: "7KQ2-M9XA-3FD8", expiresAt: LATE, reason: "new" });
  expect(await send(STARTED)).toEqual([]);
  // Its very first log.
  expect(await send(log([E4, DRAW]))).toEqual(["Your friend offers a draw"]);
});

it("a game found at the start: what its first log has is old, also when it is confirmed later; the rest is news", async () => {
  // [the first log, up to where the friend's messages are known a moment later, what comes then, what is told of it]
  for (const [first, horizon, then, words] of [
    [[E4], T0 + 1_500, [DRAW], ["Your friend offers a draw"]],
    [[E4, DRAW], T0 + 2_500, [RESIGNS], ["You won! Your friend resigned · 0-1"]],
    [[E4, RESIGNS], T0 + 3_500, [REMATCH], ["Your friend wants a rematch"]],
    // Your time ran out long before the offer: the result and the offer are both old.
    [[E4, said(false, 2, LATE, { type: "rematchOffer" })], LATE + 1, [], []],
  ] as const) {
    await found();
    expect(await send(log([...first], false))).toEqual([]);
    expect(await send(log([...first], true, horizon))).toEqual([]);
    expect(await send(log([...first, ...then], true, horizon))).toEqual(words);
  }
  // Time that is known to have run out only later is news, the friend's and yours.
  await found();
  expect(await send(log([E4]))).toEqual([]);
  expect(await send(log([E4], true, LATE))).toEqual([
    expect.stringMatching(/^Your friend won\. You ran out of time/),
  ]);
  await found();
  expect(await send(log([E4, E5]))).toEqual([]);
  expect(await send(log([E4, E5], true, LATE))).toEqual([
    expect.stringMatching(/^You won! .*ran out of time/),
  ]);
});

it("a game Rust started again from its file: its first log is no news, and an end is still told once", async () => {
  await found();
  await send(log([E4]));
  expect(await send(STARTED, 2)).toEqual([]);
  expect(await send(log([E4, DRAW]), 2)).toEqual([]);
  // The friend's end waits for its confirmation when Rust starts the game once more.
  expect(await send(log([E4, DRAW, RESIGNS], false), 2)).toEqual([]);
  expect(await send(log([E4, DRAW, RESIGNS], false), 3)).toEqual([]);
  expect(await send(log([E4, DRAW, RESIGNS]), 3)).toEqual(["You won! Your friend resigned · 0-1"]);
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
