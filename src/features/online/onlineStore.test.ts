// The online store (docs/online-bindings.md): driven through the same stand-in for Rust as the
// browser tests (src/test/e2e/onlineMock.ts), so the store meets the commands and events exactly
// as the doc describes them. Expected games, clocks and results come from the rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import {
  type OnlineBackend,
  type OnlineEvent,
  type OnlineLogEntry,
  type OnlineMessage,
  setOnlineBackend,
} from "./backend";
import { boardOfFen } from "./board";
import { CHAT_KEEP } from "./chat";

const FEN_AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

import { codeHint, endMessage } from "./messages";
import { onlineGameInput } from "./onlineService";
import {
  type Board,
  chatShown,
  chatWithLog,
  clockShown,
  gameOpen,
  gameSetup,
  isFinal,
  newChat,
  onlineGameInProgress,
  type Session,
  setMonotonicClock,
  shownState,
  stampedState,
  useOnlineStore,
  yourMoveCount,
  yourTimeLeft,
} from "./onlineStore";

/** The store as one game sees it (the main board): only the calls are mapped (src/test/onlineOneBoard.ts). */
const store = oneBoard;
const session = () => {
  const s = store().session;
  if (!s) throw new Error("no session");
  return s;
};
/** Lets the stand-in's channel events (microtasks) and short timers through. */
const settle = (ms = 10) => new Promise((done) => setTimeout(done, ms));

let mono = 0;
let hooks: OnlineHooks;
let backend: OnlineBackend;

function install(params = ""): void {
  const mock = installOnlineMock(new URLSearchParams(params));
  hooks = mock.hooks;
  backend = mock.backend;
  setOnlineBackend(backend);
}

beforeEach(() => {
  mockCommands({ settingsSet: () => null, gamesSave: () => "row-1" });
  mono = 0;
  setMonotonicClock(() => mono);
  install();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Creates a game as White (5+3) and lets the friend join. */
async function createdGame(color: "white" | "black" | "random" = "white"): Promise<void> {
  store().openDialog();
  await settle(40);
  await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color });
  await settle();
  hooks.friendJoins();
  await settle();
}

const sans = () => shownState(session()).game.moves.map((m) => m.san);

describe("the version gate", () => {
  it("opens Create and Join only when this is the newest version", async () => {
    store().openDialog();
    expect(store().dialogOpen).toBe(true);
    expect(store().gate).toEqual({ kind: "checking" });
    await settle(40);
    expect(store().gate).toEqual({ kind: "open" });
  });

  it("refuses when a newer version exists, GitHub cannot be reached, or the check failed", async () => {
    for (const [mode, kind] of [
      ["update", "updateNeeded"],
      ["unreachable", "unreachable"],
      ["failed", "checkFailed"],
    ] as const) {
      install(`onlineGate=${mode}`);
      await store().checkGate();
      const gate = store().gate;
      expect(gate.kind).toBe("refused");
      if (gate.kind === "refused") expect(gate.gate.kind).toBe(kind);
    }
  });

  it("says so when the gate itself fails", async () => {
    setOnlineBackend({
      ...backend,
      gate: () => Promise.reject({ kind: "online", message: "online: broken" }),
    });
    await store().checkGate();
    expect(store().gate).toEqual({ kind: "error", message: "online: broken" });
  });
});

describe("making a game", () => {
  it("shows the code, the friend entering it, a new code after a wrong one, and remembers the choices", async () => {
    store().openDialog();
    await settle(40);
    await store().createGame({ timeControl: { minutes: 7, increment: 2 }, color: "black" });
    expect(useSettingsStore.getState().settings.onlineTimeControl).toEqual({ minutes: 7, increment: 2 });
    expect(useSettingsStore.getState().settings.onlineColor).toBe("black");
    await settle();
    const waiting = store().create;
    expect(waiting.step).toBe("waiting");
    if (waiting.step !== "waiting") return;
    expect(waiting.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(waiting.reason).toBe("new");
    hooks.friendEntering();
    await settle();
    expect(store().create).toMatchObject({ step: "waiting", friendJoining: true });
    hooks.wrongCodeTried();
    await settle();
    expect(store().create).toMatchObject({ step: "waiting", reason: "wrongCode", friendJoining: false });
    hooks.friendLeftBeforeStart();
    await settle();
    expect(store().create).toMatchObject({ step: "waiting", reason: "friendLeft" });
    hooks.end({ kind: "codeExpired" });
    await settle();
    expect(store().create).toEqual({ step: "ended", end: { kind: "codeExpired" } });
    store().createAgain();
    expect(store().create).toEqual({ step: "form" });
  });

  it("gives the code up when the dialog closes while it waits", async () => {
    store().openDialog();
    await settle(40);
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    await settle();
    store().closeDialog();
    await settle();
    expect(store().dialogOpen).toBe(false);
    expect(hooks.calls().leave).toBe(1);
    // Events of the code given up are not for us any more.
    hooks.friendEntering();
    await settle();
    expect(store().create).toEqual({ step: "form" });
  });

  it("says why when the code could not be made", async () => {
    hooks.nextCreate("full");
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    await settle();
    expect(store().create).toMatchObject({ step: "ended", end: { kind: "full" } });
    setOnlineBackend({
      ...backend,
      create: () => Promise.reject({ kind: "online", message: "online: one game at a time" }),
    });
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    expect(store().create).toEqual({ step: "failed", message: "online: one game at a time" });
  });

  it("says when the relay could not be reached (Rust's three tries), and Retry makes the same game", async () => {
    hooks.nextCreate("unreachable");
    await store().createGame({ timeControl: { minutes: 7, increment: 2 }, color: "black" });
    await settle();
    expect(store().create).toEqual({ step: "ended", end: { kind: "unreachable" } });
    hooks.nextCreate("waiting");
    await store().retryCreate();
    await settle();
    expect(store().create.step).toBe("waiting");
    expect(store().lastCreate).toEqual({ timeControl: { minutes: 7, increment: 2 }, color: "black" });
    expect(store().connection).toEqual({ state: "connected", retryAt: null, latencyMs: 120 });
    expect(hooks.calls().create).toBe(2);
  });

  it("has nothing to retry before a game was made", async () => {
    await store().retryCreate();
    expect(store().create).toEqual({ step: "form" });
    expect(hooks.calls().create).toBeUndefined();
  });
});

describe("joining a game", () => {
  it("does nothing with a code that does not read (the box catches it first)", async () => {
    await store().joinGame("03RJ-0XDW-T5HB");
    expect(store().join).toEqual({ step: "form", error: null });
    expect(hooks.calls().join).toBeUndefined();
  });

  it("shows the invitation, then Join starts the game as Black", async () => {
    const joining = store().joinGame("o3rj 0xdw t5ha");
    expect(store().join).toEqual({ step: "connecting", code: "03RJ-0XDW-T5HA" });
    await joining;
    await settle();
    expect(store().join).toEqual({
      step: "invitation",
      code: "03RJ-0XDW-T5HA",
      setup: { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" },
      you: "black",
    });
    await store().acceptJoin();
    await settle();
    expect(session()).toMatchObject({ game: 1, role: "joiner", you: "black" });
    expect(store().dialogOpen).toBe(false);
    expect(store().join).toEqual({ step: "form", error: null });
  });

  it("cannot be closed between Join and the board: the game has begun", async () => {
    store().openDialog();
    await settle(40);
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    hooks.holdStart();
    await store().acceptJoin();
    store().closeDialog();
    expect(store()).toMatchObject({ dialogOpen: true, join: { step: "starting" } });
    hooks.releaseStart();
    await settle();
    expect(store().dialogOpen).toBe(false);
    expect(session()).toMatchObject({ game: 1, role: "joiner", you: "black" });
    expect(useOnlineStore.getState().main).toBe(hooks.ids()[0]);
    expect(hooks.calls().leave).toBeUndefined();
  });

  it("says why a code cannot be used", async () => {
    hooks.nextJoin("busy");
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    expect(store().join).toEqual({ step: "ended", code: "03RJ-0XDW-T5HA", end: { kind: "busy" } });
    store().joinAgain();
    expect(store().join).toEqual({ step: "form", error: null });
  });

  it("shows a typing mistake Rust caught, and any other failure", async () => {
    setOnlineBackend({
      ...backend,
      join: () => Promise.reject({ kind: "invalidInput", message: "invalid input: code" }),
    });
    await store().joinGame("03RJ-0XDW-T5HA");
    expect(store().join).toEqual({ step: "form", error: codeHint({ kind: "typo" }) });
    setOnlineBackend({ ...backend, join: () => Promise.reject({ kind: "online", message: "online: busy" }) });
    await store().joinGame("03RJ-0XDW-T5HA");
    expect(store().join).toEqual({ step: "failed", code: "03RJ-0XDW-T5HA", message: "online: busy" });
  });

  it("declines the invitation (Cancel), and reports a Join that failed", async () => {
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    store().joinAgain();
    await settle();
    expect(hooks.calls().leave).toBe(1);
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    setOnlineBackend({
      ...backend,
      accept: () => Promise.reject({ kind: "online", message: "online: gone" }),
    });
    await store().acceptJoin();
    expect(store().join).toEqual({ step: "failed", code: "03RJ-0XDW-T5HA", message: "online: gone" });
    await store().acceptJoin(); // nothing to accept now
    expect(store().join.step).toBe("failed");
    store().closeDialog();
    expect(store().join).toEqual({ step: "form", error: null });
  });

  it("says when the relay could not be reached, and Retry tries the same code again", async () => {
    hooks.nextJoin("unreachable");
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    expect(store().join).toEqual({ step: "ended", code: "03RJ-0XDW-T5HA", end: { kind: "unreachable" } });
    hooks.nextJoin("invitation");
    await store().retryJoin();
    await settle();
    expect(store().join.step).toBe("invitation");
    expect(hooks.calls().join).toBe(2);
    await store().retryJoin(); // nothing to retry now
    expect(hooks.calls().join).toBe(2);
  });

  it("ends the join when online play in the room ends before the game", async () => {
    await store().joinGame("03RJ-0XDW-T5HA");
    await settle();
    hooks.end({ kind: "creatorAway" });
    await settle();
    expect(store().join).toEqual({ step: "ended", code: "03RJ-0XDW-T5HA", end: { kind: "creatorAway" } });
  });
});

describe("the game", () => {
  it("plays a move at once, sends it with the think time measured on this computer, then shows the stamped one", async () => {
    await createdGame();
    expect(store().tryMove("e2", "e4")).toBe("played");
    expect(sans()).toEqual(["e4"]); // shown before it is stamped
    await settle();
    expect(stampedState(session()).game.moves.map((m) => m.san)).toEqual(["e4"]);
    expect(session().local).toEqual([]);
    hooks.friendMove("e7e5", 3_000);
    await settle();
    mono += 4_200;
    expect(store().tryMove("g1", "f3")).toBe("played");
    expect(hooks.sent().at(-1)).toEqual({
      type: "move",
      ply: 2,
      uci: "g1f3",
      thinkMs: 4_200,
      // The board after 1. e4 e5 2. Nf3 (FEN's first four fields, SHA-256, 8 bytes).
      board: boardOfFen("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -"),
    });
  });

  it("refuses moves that are not yours to make, and redraws the board", async () => {
    await createdGame();
    const sync = session().boardSync;
    expect(store().tryMove("e7", "e5")).toBe("illegal"); // the friend's piece
    expect(store().tryMove("e2", "e5")).toBe("illegal"); // not a legal move
    expect(session().boardSync).toBe(sync + 2);
    store().tryMove("e2", "e4");
    await settle();
    expect(store().tryMove("d2", "d4")).toBe("illegal"); // the friend's turn
    expect(hooks.sent()).toHaveLength(1);
  });

  it("refuses a move once your own clock has run out on this computer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendMove("e7e5", 1_000);
    await settle();
    vi.setSystemTime(Date.now() + 303_000); // your 5:03 is gone
    expect(store().tryMove("g1", "f3")).toBe("illegal");
  });

  it("asks for the piece of a promotion, and plays it", async () => {
    await createdGame();
    // A game where White's pawn reaches the last rank: 1. b4 a5 2. bxa5 b6 3. axb6 Ra7 4. bxa7 h6.
    for (const [mine, theirs] of [
      [["b2", "b4"], "a7a5"],
      [["b4", "a5"], "b7b6"],
      [["a5", "b6"], "a8a7"],
      [["b6", "a7"], "h7h6"],
    ] as const) {
      expect(store().tryMove(mine[0], mine[1])).toBe("played");
      await settle();
      hooks.friendMove(theirs);
      await settle();
    }
    expect(store().tryMove("a7", "b8")).toBe("promotion");
    expect(session().promotion).toEqual({ from: "a7", to: "b8" });
    expect(store().tryMove("g1", "f3")).toBe("illegal"); // the piece first
    store().cancelPromotion();
    expect(session().promotion).toBeNull();
    store().tryMove("a7", "b8");
    expect(store().promote("knight")).toBe(true);
    expect(hooks.sent().at(-1)).toMatchObject({ type: "move", uci: "a7b8n" });
    expect(store().promote("queen")).toBe(false); // nothing waiting
  });

  it("shows a message that could not be sent, and takes it off the board", async () => {
    await createdGame();
    setOnlineBackend({
      ...backend,
      send: () => Promise.reject({ kind: "online", message: "online: 16 messages wait" }),
    });
    store().tryMove("e2", "e4");
    expect(sans()).toEqual(["e4"]);
    await settle();
    expect(sans()).toEqual([]);
    expect(session().sendError).toBe("That could not be sent: online: 16 messages wait");
  });

  it("keeps a move made while reconnecting on the board, unstamped, until it is sent", async () => {
    await createdGame();
    hooks.drop();
    await settle();
    expect(store().connection.state).toBe("reconnecting");
    store().tryMove("e2", "e4");
    await settle();
    expect(session().unstamped).toEqual([
      { type: "move", ply: 0, uci: "e2e4", thinkMs: 0, board: boardOfFen(FEN_AFTER_E4) },
    ]);
    expect(session().settled).toBe(false);
    expect(sans()).toEqual(["e4"]);
    hooks.reconnect();
    await settle();
    expect(session().unstamped).toEqual([]);
    expect(stampedState(session()).game.moves).toHaveLength(1);
  });

  it("draw offers: offering, answering, accepting the friend's by offering back", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendOffersDraw();
    await settle();
    store().answerDraw(false);
    await settle();
    expect(hooks.sent().at(-1)).toEqual({ type: "drawDecline", offerSeq: 1 });
    hooks.friendMove("e7e5");
    await settle();
    store().offerDraw();
    await settle();
    expect(hooks.sent().at(-1)).toEqual({ type: "drawOffer", ply: 2 });
    store().offerDraw(); // one at a time
    expect(hooks.sent().filter((m) => m.type === "drawOffer")).toHaveLength(1);
    store().answerDraw(true); // your own offer: nothing to answer
    hooks.friendAnswersDraw(false);
    await settle();
    store().offerDraw(); // declined: again only after your next move
    expect(hooks.sent().filter((m) => m.type === "drawOffer")).toHaveLength(1);
    store().tryMove("g1", "f3");
    await settle();
    hooks.friendOffersDraw();
    await settle();
    store().offerDraw(); // the friend's offer is open: this accepts it
    await settle();
    expect(hooks.sent().at(-1)).toMatchObject({ type: "drawAccept" });
    expect(stampedState(session()).end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
    store().offerDraw(); // over
    store().resign();
    expect(hooks.sent().at(-1)).toMatchObject({ type: "drawAccept" });
  });

  it("resign and abort, each only when it can count", async () => {
    await createdGame();
    store().abort();
    await settle();
    expect(stampedState(session()).end).toEqual({ kind: "aborted", by: "creator" });
    store().abort();
    expect(hooks.sent()).toEqual([{ type: "abort" }]);
  });

  it("claims the friend's flag only while the game goes on", async () => {
    await createdGame();
    store().claimFlag();
    await settle();
    expect(hooks.sent()).toEqual([{ type: "flagClaim" }]);
    store().resign();
    await settle();
    store().claimFlag();
    expect(hooks.sent()).toEqual([{ type: "flagClaim" }, { type: "resign" }]);
  });

  it("a rematch: offered and accepted by the friend, or the friend's accepted; colours swap", async () => {
    await createdGame();
    store().offerRematch(); // not over yet
    expect(hooks.sent()).toEqual([]);
    store().resign();
    await settle();
    store().offerRematch();
    await settle();
    store().offerRematch(); // one offer
    expect(hooks.sent()).toEqual([{ type: "resign" }, { type: "rematchOffer" }]);
    hooks.friendAnswersRematch(true);
    await settle();
    expect(session()).toMatchObject({ game: 2, you: "black", role: "creator" });
    expect(session().setup.creatorColor).toBe("black");
    hooks.friendMove("e2e4");
    await settle();
    hooks.friendResigns();
    await settle();
    hooks.friendOffersRematch();
    await settle();
    store().answerRematch(true);
    await settle();
    expect(session()).toMatchObject({ game: 3, you: "white" });
  });

  it("declines a rematch, or accepts the friend's by offering back", async () => {
    await createdGame();
    store().resign();
    await settle();
    store().answerRematch(true); // nothing offered
    hooks.friendOffersRematch();
    await settle();
    store().answerRematch(false);
    await settle();
    expect(hooks.sent().at(-1)).toEqual({ type: "rematchDecline" });
    hooks.friendOffersRematch();
    await settle();
    store().offerRematch();
    await settle();
    expect(session().game).toBe(2);
  });

  it("both press Rematch at the same moment: the offers cross, and this app sends one accept (G3)", async () => {
    await createdGame();
    store().resign();
    await settle();
    store().offerRematch();
    hooks.friendOffersRematch(); // sent before the friend's app saw ours
    await settle(30);
    // Rust starts the next game only on an accept: the window sends exactly one.
    expect(hooks.sent()).toEqual([{ type: "resign" }, { type: "rematchOffer" }, { type: "rematchAccept" }]);
    expect(session()).toMatchObject({ game: 2, you: "black" });
  });

  it("sends one accept for crossing offers: none while one is on its way or in the log, none after a leave (G3)", async () => {
    await createdGame();
    const said: OnlineMessage[] = [];
    // Rust takes each message and never answers: what the window sends stays on its way.
    setOnlineBackend({
      ...backend,
      send: (_id, m) => {
        said.push(m);
        return new Promise<never>(() => {});
      },
    });
    type Entry = OnlineLogEntry;
    const mine = (seq: number, stamp: number, message: OnlineMessage): Entry => ({
      mine: true,
      seq,
      stamp,
      delivered: true,
      message,
    });
    const friends = (seq: number, stamp: number, message: OnlineMessage): Entry => ({
      ...mine(seq, stamp, message),
      mine: false,
    });
    const log = (entries: Entry[], settled = true) =>
      store().handle(
        { type: "log", game: 1, entries, settled, horizon: 10_000, friendBoard: null },
        store().flow,
      );
    const crossed = [
      mine(1, 1_000, { type: "resign" }),
      mine(2, 2_000, { type: "rematchOffer" }),
      friends(1, 2_001, { type: "rematchOffer" }),
    ];
    // Not final yet (a stamp still unconfirmed): nothing.
    log(crossed, false);
    expect(said).toEqual([]);
    // The friend's app accepted already (or left): Rust starts the next game on that, or never.
    log([...crossed, friends(2, 2_500, { type: "rematchAccept" })]);
    log([...crossed, friends(2, 2_500, { type: "leave" })]);
    expect(said).toEqual([]);
    // Final, agreed by the crossing offers, nobody accepted: one accept, and only one.
    log(crossed);
    log(crossed);
    expect(said).toEqual([{ type: "rematchAccept" }]);
    // In the log now, unstamped: still one.
    log([...crossed, { ...mine(3, 0, { type: "rematchAccept" }), stamp: null }]);
    expect(said).toEqual([{ type: "rematchAccept" }]);
  });

  // Found by the impolite players (simTraces.test.ts): a message sent after the game (a rematch
  // offer, chat) leaves the log unsettled until its receipt comes, and the final result went back
  // to "waiting" meanwhile (and the Games row to unfinished). A final end now stays final while it
  // stays the same.
  it("a final result stays final while a rematch offer or a chat message sent after it waits for its receipt", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    hooks.friendMove("e7e5");
    await settle();
    hooks.friendResigns();
    await settle();
    expect(isFinal(session())).toBe(true);
    const result = stampedState(session()).end;
    hooks.holdReceipts();
    store().offerRematch();
    await settle();
    expect(session().settled).toBe(false); // our offer's stamp is not known yet
    expect(isFinal(session())).toBe(true);
    expect(stampedState(session()).end).toEqual(result);
    hooks.chatOpens();
    await settle();
    store().sendChat("gg");
    await settle();
    expect(session().settled).toBe(false);
    expect(isFinal(session())).toBe(true);
    hooks.releaseReceipts();
    await settle();
    expect(isFinal(session())).toBe(true);
  });

  it("the usual case: a final result with nothing sent after it is final, as before", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendResigns();
    await settle();
    expect(session().settled).toBe(true);
    expect(session().finalEnd).not.toBeNull();
    expect(isFinal(session())).toBe(true);
  });

  it("an end that is different from the one that was final is not taken as final on that account", async () => {
    await createdGame();
    const entry = (
      mine: boolean,
      seq: number,
      stamp: number | null,
      message: OnlineMessage,
    ): OnlineLogEntry => ({
      mine,
      seq,
      stamp,
      delivered: true,
      message,
    });
    const e4: OnlineMessage = { type: "move", ply: 0, uci: "e2e4", thinkMs: 0, board: "0000000000000000" };
    const log = (entries: OnlineLogEntry[], settled: boolean, horizon: number | null) =>
      store().handle({ type: "log", game: 1, entries, settled, horizon, friendBoard: null }, store().flow);
    // The friend resigned at 2 000: final.
    log([entry(true, 1, 1_000, e4), entry(false, 1, 2_000, { type: "resign" })], true, 2_000);
    expect(isFinal(session())).toBe(true);
    const first = session().finalEnd;
    // A log (that could never come from Rust) where this app resigned first, not settled: the
    // remembered end is not this one, so this one is not final.
    log(
      [
        entry(true, 1, 1_000, e4),
        entry(true, 2, 1_500, { type: "resign" }),
        entry(false, 1, 2_000, { type: "resign" }),
      ],
      false,
      2_000,
    );
    expect(stampedState(session()).end).toEqual({
      kind: "over",
      outcome: { kind: "resignation", winner: "black" },
    });
    expect(isFinal(session())).toBe(false);
    expect(session().finalEnd).toBe(first); // the first final end is what is remembered
  });

  it("shows a flag waiting for confirmation, then cancelled when the friend's move had come in time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    const e4 = stampedState(session()).clock.since ?? 0;
    hooks.holdHorizon();
    vi.setSystemTime(e4 + 301_000);
    store().claimFlag();
    await settle();
    // The claim is not in the log; a draw offer stamped after the deadline is, and shows the flag.
    expect(stampedState(session()).end).toBeNull();
    store().offerDraw();
    await settle();
    expect(stampedState(session()).end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
    expect(isFinal(session())).toBe(false);
    expect(onlineGameInProgress(store())).toBe(true); // not over until confirmed
    hooks.friendMove("e7e5", 290_000, e4 + 300_000);
    await settle();
    expect(stampedState(session()).end).toBeNull();
    expect(session().flagCancelled).toBe(true);
    store().dismissFlagCancelled();
    expect(session().flagCancelled).toBe(false);
  });

  it("the clocks as shown: your move not stamped yet stops your clock and starts your friend's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendMove("e7e5", 2_000);
    await settle();
    hooks.drop();
    await settle();
    mono += 7_000;
    store().tryMove("g1", "f3");
    await settle();
    const clock = clockShown(session());
    // 5:03 − 7 s + 3 s for your move; your friend's clock runs from when it reaches the relay:
    // made 7 s into your turn, plus one way (half the mock's 120 ms round trip).
    expect(clock.left.white).toBe(303_000 - 7_000 + 3_000);
    expect(clock.running).toEqual({ color: "black", since: session().turnSince + 7_000 + 60 });
  });

  it("on a slow link your move not stamped yet is charged as the relay will charge it (§6)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    // Your friend's move is stamped, and reaches you, 0.1 s later.
    vi.setSystemTime(1_000_100);
    hooks.friendMove("e7e5", 2_000);
    await settle();
    // 3 s each way: your move reaches the relay 3 s after you make it.
    hooks.latency(6_000);
    await settle();
    expect(session().up).toBe(3_000);
    hooks.holdReceipts();
    mono += 7_000;
    vi.setSystemTime(1_007_100);
    store().tryMove("g1", "f3");
    await settle();
    const clock = clockShown(session());
    // Stamped about 10 s after your friend's move (7 s think + 3 s on the way), you thought 7 s:
    // charged max(7, 10 − 0.5) = 9.5 s, +3 s. Your friend's clock starts when it arrives.
    const sinceFriend = session().turnSince;
    expect(clock.left.white).toBe(303_000 - 9_500 + 3_000);
    expect(clock.running).toEqual({ color: "black", since: sinceFriend + 7_000 + 3_000 });
  });

  it("follows the friend coming and going, the clock offset and the latency", async () => {
    await createdGame();
    hooks.friendAway();
    await settle();
    expect(session().friendHere).toBe(false);
    expect(session().friendSince).not.toBeNull();
    hooks.friendBack();
    await settle();
    expect(session()).toMatchObject({ friendHere: true, friendSince: null });
    hooks.skew(2_500);
    await settle();
    expect(session().offset).toBe(2_500);
    hooks.latency(950);
    await settle();
    expect(store().connection.latencyMs).toBe(950);
  });

  it("follows your latest move: sending, then sent, then with your friend's app", async () => {
    await createdGame();
    hooks.holdReceipts();
    store().tryMove("e2", "e4");
    expect(session().lastMove).toMatchObject({ ply: 0, state: "sending" });
    const since = session().lastMove?.since;
    await settle();
    expect(session().lastMove).toEqual({ ply: 0, state: "sending", since }); // still the same wait
    hooks.friendAway();
    hooks.releaseReceipts();
    await settle();
    expect(session().lastMove).toMatchObject({ ply: 0, state: "sent" });
    hooks.friendBack();
    await settle();
    expect(session().lastMove).toMatchObject({ ply: 0, state: "delivered" });
    hooks.friendMove("e7e5");
    await settle();
    expect(session().lastMove?.ply).toBe(0); // shown only while it is the last move (the page checks)
  });

  it("knows when the friend's connection seems lost, and the round trip for the clocks", async () => {
    await createdGame();
    hooks.friendSilent();
    await settle();
    expect(session().friendLostSince).not.toBeNull();
    expect(session().friendHere).toBe(true);
    hooks.friendMove("e2e4", 0, undefined); // out of turn, but something from them: not lost
    await settle();
    expect(session().friendLostSince).toBeNull();
    hooks.friendSilent();
    await settle();
    hooks.friendBack();
    await settle();
    expect(session().friendLostSince).toBeNull();
    hooks.latency(1_600);
    await settle();
    expect(session().rtt).toBe(1_600);
    expect(session().up).toBe(800);
  });

  it("your time left never shows more than the relay grants: the deadline less half the round trip", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    expect(yourTimeLeft(session(), Date.now())).toBeNull(); // your clock does not run
    hooks.friendMove("e7e5", 1_000);
    await settle();
    const now = Date.now();
    expect(yourTimeLeft(session(), now)).toBe(303_000 - (now - session().turnSince));
    hooks.latency(1_600); // 0.8 s one way: 0.3 s more than the allowance
    await settle();
    const since = stampedState(session()).clock.since ?? 0;
    expect(yourTimeLeft(session(), now)).toBe(303_000 - (now - (since - session().offset + 500 - 800)));
  });

  it("ignores logs of other games, and a second start of the same game", async () => {
    await createdGame();
    const before = session();
    store().handle(
      { type: "log", game: 7, entries: [], settled: true, horizon: 1, friendBoard: null },
      store().flow,
    );
    store().handle(
      {
        type: "started",
        game: 1,
        role: "creator",
        you: "white",
        setup: { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" },
        startedAt: 1,
        onlineGameId: "9f86d081884c7d659a2feaa0c55ad015",
      },
      store().flow,
    );
    expect(session()).toBe(before);
  });
});

describe("the Games row's key and closing the window", () => {
  it("keys the Games row by the room's start from `started`, kept by a rematch", async () => {
    await createdGame();
    const startedAt = session().roomStartedAt;
    expect(startedAt).toEqual(expect.any(Number));
    expect(hooks.calls().saved).toBeUndefined(); // no need to ask Rust for it
    store().resign();
    await settle();
    hooks.friendOffersRematch();
    await settle();
    store().answerRematch(true);
    await settle();
    expect(session().game).toBe(2);
    expect(session().roomStartedAt).toBe(startedAt);
  });

  it("asks before the window closes mid-game; Stay keeps it open; Close closes it, the session saved", async () => {
    await createdGame();
    store().askClose();
    expect(store().confirmClose).toBe(true);
    store().cancelClose();
    expect(store().confirmClose).toBe(false);
    expect(hooks.windowsClosed()).toBe(0);
    store().askClose();
    await store().closeWindow();
    expect(store().confirmClose).toBe(false);
    expect(hooks.windowsClosed()).toBe(1);
    expect(hooks.calls().leave).toBeUndefined(); // the room is not left: the game can be returned to
  });

  it("says so when the window cannot be closed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setOnlineBackend({ ...backend, closeWindow: () => Promise.reject(new Error("no window")) });
    store().askClose();
    await store().closeWindow();
    expect(warn).toHaveBeenCalledWith("could not close the window:", "no window");
    expect(store().confirmClose).toBe(false);
  });
});

describe("leaving and coming back", () => {
  it("mid-game: asks first, then only the view closes; Return shows it again", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    store().askLeave();
    // The question is for this game (each game's own; one at a time).
    expect(store().confirmLeave).toBe(useOnlineStore.getState().main);
    store().cancelLeave();
    expect(store().confirmLeave).toBeNull();
    await store().leave();
    expect(session().hidden).toBe(true);
    expect(hooks.calls().leave).toBeUndefined();
    await store().returnToGame();
    expect(session().hidden).toBe(false);
  });

  it("after the game: the room is left for good", async () => {
    await createdGame();
    store().resign();
    await settle();
    store().askLeave(); // over: no question
    await settle();
    expect(store().session).toBeNull();
    expect(store().saved).toBeNull();
    expect(hooks.calls().leave).toBe(1);
  });

  it("when online play ended with the relay's problem the game stays saved, to return to", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.end({ kind: "relayError" });
    await settle();
    expect(session().ended).toEqual({ kind: "relayError" });
    expect(onlineGameInProgress(store())).toBe(false);
    store().tryMove("e7", "e5"); // nothing more can be sent
    await store().leave();
    expect(store().saved).toMatchObject({ role: "creator", game: 1, you: "white" });
    expect(hooks.calls().leave).toBeUndefined();
  });

  it.each(["relayError", "stopped"] as const)(
    "a finished game whose file Rust keeps (%s) is given up when it is left",
    async (kind) => {
      await createdGame();
      store().tryMove("e2", "e4");
      await settle();
      store().resign();
      await settle();
      hooks.end({ kind });
      await settle();
      await store().leave();
      expect(store().saved).toBeNull();
      expect(hooks.calls().leave).toBe(1);
    },
  );

  it("returns to a game saved on this computer, its Games row kept", async () => {
    install("online=saved");
    await store().loadSaved();
    const saved = store().saved;
    expect(saved).toMatchObject({ role: "creator", game: 1, you: "white" });
    await store().returnToGame();
    await settle(40);
    // Its row is found again by the game's id, as Rust gives it.
    expect(saved?.onlineGameId).toMatch(/^[0-9a-f]{32}$/);
    expect(session().onlineGameId).toBe(saved?.onlineGameId);
    expect(sans()).toEqual(["e4", "e5"]);
    expect(store().connection.state).toBe("connected");
    expect(hooks.calls().resume).toBe(1);
  });

  it("says so when the saved game cannot be returned to, or left", async () => {
    install("online=saved");
    await store().loadSaved();
    setOnlineBackend({
      ...backend,
      resume: () => Promise.reject({ kind: "online", message: "online: another copy holds it" }),
    });
    await store().returnToGame();
    expect(store().session).toBeNull();
    expect(store().error).toBe("Your online game could not be opened: online: another copy holds it");
    setOnlineBackend({ ...backend, leave: () => Promise.reject({ kind: "online", message: "online: no" }) });
    await store().leaveSaved();
    expect(store().error).toBe("The online game could not be left: online: no");
    setOnlineBackend(backend);
    await store().leaveSaved();
    expect(store().saved).toBeNull();
    expect(store().error).toBeNull();
  });

  it("reads nothing saved when there is none, and survives a failing read", async () => {
    await store().loadSaved();
    expect(store().saved).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setOnlineBackend({ ...backend, games: () => Promise.reject(new Error("disk")) });
    await store().loadSaved();
    expect(warn).toHaveBeenCalled();
  });
});

describe("chat (owner, 2026-12-12)", () => {
  /** Time passes, on both clocks the chat's second is measured with (this computer's and the stand-in's). */
  const later = (ms: number) => {
    mono += ms;
    vi.setSystemTime(Date.now() + ms);
  };
  const shown = () => chatShown(session().chat).map((l) => `${l.mine ? "You" : "Friend"}: ${l.text}`);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
  });
  /** A game with chat open (we invited, the friend accepted). */
  const chatting = async () => {
    await createdGame();
    await store().pressChat("invite");
    hooks.friendAnswersChat(true);
    await settle();
    expect(store().chatConsent?.phase).toBe("open");
  };

  it("asks first: nothing goes before the friend accepts; Rust's words for each step reach the window", async () => {
    await createdGame();
    expect(store().chatConsent).toEqual({ available: "yes", phase: "idle", notice: null });
    expect(store().sendChat("too early")).toBe(false);
    await store().pressChat("invite");
    await settle();
    expect(store().chatConsent?.phase).toBe("inviting");
    expect(store().sendChat("still early")).toBe(false);
    hooks.friendAnswersChat(false);
    await settle();
    expect(store().chatConsent).toMatchObject({ phase: "idle", notice: "declined" });
    await store().pressChat("dismiss");
    await settle();
    expect(store().chatConsent?.notice).toBeNull();
    // The friend invites; we accept: open, and the panel unfolds for it.
    store().setChatExpanded(false);
    hooks.friendInvitesChat();
    await settle();
    expect(store().chatConsent?.phase).toBe("invited");
    await store().pressChat("accept");
    await settle();
    expect(store().chatConsent?.phase).toBe("open");
    expect(session().chat.expanded).toBe(true);
    expect(store().sendChat("now")).toBe(true);
    await settle();
    // The friend ends it: closed again, with a word.
    hooks.friendEndsChat();
    await settle();
    expect(store().chatConsent).toMatchObject({ phase: "idle", notice: "ended" });
    later(1_000);
    expect(store().sendChat("after")).toBe(false);
    expect(hooks.chatPresses()).toEqual(["invite", "dismiss", "accept"]);
    expect(hooks.sent()).toEqual([{ type: "chat", text: "now" }]);
  });

  it("a press Rust refuses says why, and the next one clears it", async () => {
    await createdGame();
    await store().pressChat("accept");
    expect(store().chatPressError).toBe("There is no invitation to answer.");
    expect(store().chatBusy).toBe(false);
    await store().pressChat("invite");
    expect(store().chatPressError).toBeNull();
  });

  it("with an older friend's app chat is open without asking", async () => {
    await createdGame();
    hooks.chatAvailable("friendOld");
    await settle();
    expect(store().chatConsent).toEqual({ available: "friendOld", phase: "open", notice: null });
    expect(store().sendChat("hello, old friend")).toBe(true);
    await store().pressChat("invite");
    expect(store().chatPressError).toBe("Your friend's app is older, so chat is open without asking.");
  });

  it("a friend's message that came while chat was not open has no words, and is never shown", async () => {
    await createdGame();
    hooks.friendChats("before anyone agreed");
    await settle();
    expect(chatShown(session().chat)).toEqual([]);
    expect(session().chat.unread).toBe(0);
    await store().pressChat("invite");
    hooks.friendAnswersChat(true);
    hooks.friendChats("after");
    await settle();
    expect(shown()).toEqual(["Friend: after"]);
  });

  it("a new room starts with nothing of the last one's chat", async () => {
    await chatting();
    store().resign();
    await settle();
    await store().leave(); // after the game: the room is left
    await settle();
    expect(store().session).toBeNull();
    await createdGame();
    expect(store().chatConsent).toEqual({ available: "yes", phase: "idle", notice: null });
  });

  it("shows yours at once, then as the log has it; the friend's as it comes; the game is untouched", async () => {
    await chatting();
    expect(store().sendChat("  Hello, Black!  ")).toBe(true);
    expect(chatShown(session().chat)).toMatchObject([
      { mine: true, text: "Hello, Black!", state: "sending" },
    ]);
    await settle();
    expect(chatShown(session().chat)).toMatchObject([
      { id: "1:you:1", mine: true, text: "Hello, Black!", state: "delivered" },
    ]);
    expect(session().chat.pending).toEqual([]);
    hooks.friendChats("नमस्ते 👋 <b>hi</b>");
    hooks.friendMove("e7e5", 900, undefined); // a move for the wrong side: still the game decides
    await settle();
    expect(shown()).toEqual(["You: Hello, Black!", "Friend: नमस्ते 👋 <b>hi</b>"]);
    // Only the game's messages are the game.
    expect(session().log.every((e) => e.body.type !== "chat")).toBe(true);
    expect(hooks.sent()).toEqual([{ type: "chat", text: "Hello, Black!" }]);
  });

  it("goes at most once a second: too soon is refused with a word, and the words stay to send", async () => {
    await chatting();
    expect(store().sendChat("one")).toBe(true);
    await settle();
    later(999);
    expect(store().sendChat("two")).toBe(false);
    expect(session().chat.error).toBe("Wait a second between chat messages.");
    later(1);
    expect(store().sendChat("two")).toBe(true);
    expect(session().chat.error).toBeNull();
    await settle();
    later(1_000);
    expect(store().sendChat("three")).toBe(true);
    await settle();
    expect(hooks.sent().map((m) => (m.type === "chat" ? m.text : m.type))).toEqual(["one", "two", "three"]);
    // Rust's own refusal (the stand-in's here) is never met: the window waits from Rust's answer.
    expect(shown()).toEqual(["You: one", "You: two", "You: three"]);
  });

  it("sends nothing blank, and nothing after online play ended", async () => {
    await chatting();
    expect(store().sendChat("   ")).toBe(false);
    hooks.end({ kind: "friendLeft" });
    await settle();
    expect(store().sendChat("hi")).toBe(false);
    expect(hooks.sent()).toEqual([]);
  });

  it("counts what comes while the chat is folded away or the game is not shown, until it is in view", async () => {
    await chatting();
    store().tryMove("e2", "e4");
    await settle();
    store().setChatExpanded(false);
    hooks.friendChats("one");
    hooks.friendChats("two");
    await settle();
    expect(session().chat.unread).toBe(2);
    store().setChatExpanded(true);
    expect(session().chat.unread).toBe(0);
    await store().leave(); // mid-game: only the view closes
    expect(session().hidden).toBe(true);
    hooks.friendChats("are you there?");
    await settle();
    expect(session().chat.unread).toBe(1);
    await store().returnToGame();
    expect(session().chat.unread).toBe(0);
    // Your own messages are never unread.
    store().setChatExpanded(false);
    later(1_000);
    store().sendChat("yes");
    await settle();
    expect(session().chat.unread).toBe(0);
  });

  it("in a chat longer than the lines kept, what was read stays read: the next logs bring nothing new", async () => {
    await chatting();
    for (let i = 1; i <= CHAT_KEEP + 5; i++) hooks.friendChats(`line ${i}`);
    await settle();
    expect(session().chat.lines.map((l) => l.text)).toEqual(
      Array.from({ length: CHAT_KEEP }, (_, i) => `line ${i + 6}`),
    );
    store().setChatExpanded(false);
    for (let sync = 0; sync < 3; sync++) {
      hooks.friendSyncs(0);
      await settle();
    }
    expect(session().chat.unread).toBe(0);
    hooks.friendChats("are you there?");
    await settle();
    expect(session().chat.unread).toBe(1);
  });

  it("a message that could not be sent says why, and its words come back to the box", async () => {
    await chatting();
    setOnlineBackend({
      ...backend,
      send: () => Promise.reject({ kind: "online", message: "No online game is running." }),
    });
    expect(store().sendChat("lost words")).toBe(true);
    await settle();
    expect(session().chat.pending).toEqual([]);
    expect(session().chat.error).toBe("Not sent: No online game is running.");
    expect(session().chat.unsent).toBe("lost words");
    store().takeUnsentChat();
    expect(session().chat.unsent).toBeNull();
  });

  it("keeps the conversation through a rematch, and a late message of the last game too", async () => {
    await chatting();
    store().sendChat("good luck");
    await settle();
    store().resign();
    await settle();
    later(1_000);
    store().sendChat("gg");
    await settle();
    hooks.friendOffersRematch();
    await settle();
    store().answerRematch(true);
    await settle();
    expect(session().game).toBe(2);
    hooks.friendChats("again!");
    await settle();
    expect(shown()).toEqual(["You: good luck", "You: gg", "Friend: again!"]);
    // A message of game 1 that arrives once game 2 is on (Rust sends game 1's log again): shown.
    store().handle(
      {
        type: "log",
        game: 1,
        entries: [
          { mine: false, seq: 9, stamp: 5, delivered: true, message: { type: "chat", text: "late gg" } },
        ],
        settled: true,
        horizon: null,
        friendBoard: null,
      },
      store().flow,
    );
    expect(shown()).toEqual(["You: good luck", "You: gg", "Friend: late gg", "Friend: again!"]);
  });

  it("shows nothing for a chat restored from the session file (its words were never saved)", async () => {
    await createdGame();
    store().handle(
      {
        type: "log",
        game: 1,
        entries: [
          { mine: false, seq: 1, stamp: 5, delivered: true, message: { type: "chat", text: "" } },
          { mine: true, seq: 1, stamp: 6, delivered: true, message: { type: "chat", text: "" } },
        ],
        settled: true,
        horizon: null,
        friendBoard: null,
      },
      store().flow,
    );
    expect(chatShown(session().chat)).toEqual([]);
    expect(session().chat.unread).toBe(0);
  });

  it("keeps at most the last 200 lines of a long conversation", () => {
    const entries = Array.from({ length: 250 }, (_, i) => ({
      mine: false,
      seq: i + 1,
      stamp: i,
      delivered: true,
      message: { type: "chat" as const, text: `line ${i + 1}` },
    }));
    const chat = chatWithLog(newChat(), 1, entries, true);
    expect(chat.lines).toHaveLength(200);
    expect(chat.lines[0]?.text).toBe("line 51");
  });
});

describe("the board check (protocol 2: every move and sync carries the board)", () => {
  const mismatches = () => hooks.sent().filter((m) => m.type === "boardMismatch");

  it("honest moves both ways, and a sync of the same board, never stop the game", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendMove("e7e5");
    await settle();
    store().tryMove("g1", "f3");
    await settle();
    hooks.friendSyncs(3);
    hooks.friendSyncs(0);
    await settle();
    expect(shownState(session()).end).toBeNull();
    expect(mismatches()).toEqual([]);
  });

  it("a friend's move claiming another board stops the game here at once, and the friend is told once", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendWrongBoard();
    hooks.friendMove("e7e5");
    await settle();
    expect(shownState(session()).end).toEqual({ kind: "mismatch", by: "creator", ply: 2, on: "move" });
    expect(mismatches()).toEqual([{ type: "boardMismatch", ply: 2, on: "move" }]);
    // More of the friend's frames change nothing, and nothing is sent again.
    hooks.friendMove("g8f6");
    hooks.friendSyncs(1, "0000000000000000");
    await settle();
    expect(mismatches()).toHaveLength(1);
    expect(shownState(session()).game.moves).toHaveLength(2);
    // No move can be made, no rematch offered.
    expect(store().tryMove("g1", "f3")).not.toBe("played");
    store().offerRematch();
    expect(hooks.sent().some((m) => m.type === "rematchOffer")).toBe(false);
    expect(isFinal(session())).toBe(true);
  });

  it("a friend's sync stating another board stops it too; one ahead of this window waits", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendSyncs(3, "0000000000000000"); // the friend says 3 moves: we know 1
    await settle();
    expect(mismatches()).toEqual([]);
    hooks.friendSyncs(1, "0123456789abcdef");
    await settle();
    expect(mismatches()).toEqual([{ type: "boardMismatch", ply: 1, on: "sync" }]);
    expect(shownState(session()).end).toMatchObject({ kind: "mismatch", on: "sync", ply: 1 });
  });

  it("when the friend's app finds it, the game stops here too, and nothing is sent back", async () => {
    await createdGame();
    store().tryMove("e2", "e4");
    await settle();
    hooks.friendFindsMismatch("move");
    await settle();
    expect(stampedState(session()).end).toEqual({ kind: "mismatch", by: "joiner", ply: 1, on: "move" });
    expect(mismatches()).toEqual([]);
  });
});

describe("helpers", () => {
  it("swaps the creator's colour in each rematch", () => {
    const room = { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" as const };
    expect(gameSetup(room, 1).creatorColor).toBe("white");
    expect(gameSetup(room, 2).creatorColor).toBe("black");
    expect(gameSetup(room, 3).creatorColor).toBe("white");
  });

  it("drops events of an earlier create, join or return", async () => {
    const event: OnlineEvent = { type: "joining" };
    store().handle(event, store().flow - 1);
    expect(store().create).toEqual({ step: "form" });
  });
});

describe("several games in Rust, one shown here (docs/online-multi-game-plan.md, phase 1)", () => {
  const OTHER = "ffffffffffffffffffffffffffffffff";
  const SETUP = { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" as const };

  /** A stand-in whose `create` hands back its channel, to speak on it as Rust would. */
  function capturing(): {
    channel: () => (e: import("./backend").GameEvent) => void;
    ids: string[];
    left: string[];
  } {
    let channel: ((e: import("./backend").GameEvent) => void) | null = null;
    const ids: string[] = [];
    const left: string[] = [];
    let n = 0;
    setOnlineBackend({
      ...backend,
      create: async (_setup, onEvent) => {
        channel = onEvent;
        n += 1;
        const id = n.toString(16).padStart(32, "a");
        ids.push(id);
        return id;
      },
      leave: async (id) => {
        left.push(id);
      },
    });
    return {
      channel: () => {
        if (!channel) throw new Error("no channel");
        return channel;
      },
      ids,
      left,
    };
  }

  it("follows the game it made: events of another game or of an older life are dropped, a newer life is taken", async () => {
    const rust = capturing();
    store().openDialog();
    await settle(40);
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    const id = rust.ids[0] as string;
    expect(store().gameId).toBe(id);
    const send = rust.channel();
    send({
      game: id,
      life: 1,
      event: { type: "waiting", code: "7KQ2-M9XA-3FD8", expiresAt: 1, reason: "new" },
    });
    expect(store().create).toMatchObject({ step: "waiting", code: "7KQ2-M9XA-3FD8" });
    // A late event of another game (one this window no longer shows): dropped, nothing changes.
    send({
      game: OTHER,
      life: 1,
      event: { type: "waiting", code: "0000-0000-0000", expiresAt: 2, reason: "wrongCode" },
    });
    expect(store().create).toMatchObject({ step: "waiting", code: "7KQ2-M9XA-3FD8", reason: "new" });
    expect(store().dropped).toBe(1);
    // Rust restarted the game's task from its file: life 2 is taken, life 1 is then old.
    send({
      game: id,
      life: 2,
      event: { type: "waiting", code: "7KQ2-M9XA-3FD8", expiresAt: 3, reason: "friendLeft" },
    });
    expect(store().life).toBe(2);
    expect(store().create).toMatchObject({ reason: "friendLeft" });
    send({
      game: id,
      life: 1,
      event: { type: "waiting", code: "1111-1111-1111", expiresAt: 4, reason: "new" },
    });
    expect(store().create).toMatchObject({ code: "7KQ2-M9XA-3FD8", reason: "friendLeft" });
    expect(store().dropped).toBe(2);
  });

  it("takes the first event's game as its own when it comes before Rust's answer", async () => {
    let channel: ((e: import("./backend").GameEvent) => void) | null = null;
    const id = "1".repeat(32);
    setOnlineBackend({
      ...backend,
      create: (_setup, onEvent) => {
        channel = onEvent;
        // Rust's first event (the code) comes before the command's answer.
        onEvent({
          game: id,
          life: 1,
          event: { type: "waiting", code: "7KQ2-M9XA-3FD8", expiresAt: 1, reason: "new" },
        });
        return Promise.resolve(id);
      },
    });
    store().openDialog();
    await settle(40);
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    expect(store().gameId).toBe(id);
    expect(store().create).toMatchObject({ step: "waiting", code: "7KQ2-M9XA-3FD8" });
    expect(channel).not.toBeNull();
  });

  it("gives up a game whose id came only after the dialog closed", async () => {
    let answer: (id: string) => void = () => undefined;
    const left: string[] = [];
    setOnlineBackend({
      ...backend,
      create: () => new Promise((done) => (answer = done)),
      leave: async (id) => {
        left.push(id);
      },
    });
    store().openDialog();
    await settle(40);
    const making = store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    store().closeDialog();
    // Nothing to leave yet: Rust has not said which game.
    expect(left).toEqual([]);
    answer("2".repeat(32));
    await making;
    expect(left).toEqual(["2".repeat(32)]);
    expect(store().gameId).toBeNull();
  });

  it("names its game in every command, and drops what comes for a game it left", async () => {
    await createdGame();
    const id = store().gameId as string;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const seen: [string, string][] = [];
    setOnlineBackend({
      ...backend,
      send: (gid, m) => {
        seen.push([gid, m.type]);
        return backend.send(gid, m);
      },
      chat: (gid, a) => {
        seen.push([gid, `chat:${a}`]);
        return backend.chat(gid, a);
      },
      leave: (gid) => {
        seen.push([gid, "leave"]);
        return backend.leave(gid);
      },
    });
    expect(store().tryMove("e2", "e4")).toBe("played");
    await store().pressChat("invite");
    store().resign();
    await settle();
    const flow = store().flow;
    await store().leave();
    expect(seen.map(([gid]) => gid)).toEqual([id, id, id, id]);
    expect(seen.map(([, what]) => what)).toEqual(["move", "chat:invite", "resign", "leave"]);
    expect(store().gameId).toBeNull();
    // A late event of the game left, on its old channel: dropped.
    const before = store().dropped;
    store().take({ game: id, life: 1, event: { type: "friend", here: false, lost: false, since: 1 } }, flow);
    store().take({ game: id, life: 1, event: { type: "ended", reason: { kind: "friendLeft" } } }, flow);
    expect(store().session).toBeNull();
    expect(store().gameId).toBeNull();
    expect(store().dropped).toBe(before + 2);
  });

  it("follows the game Rust reconnected at start, hidden, with its own Games row; Return shows it", async () => {
    install("online=running");
    const asked: string[] = [];
    const real = backend;
    const [game] = await real.games();
    const id = game?.id as string;
    setOnlineBackend({
      ...real,
      games: async () => [
        // A code still waiting for its friend has nothing to return to: not followed.
        { id: "3".repeat(32), name: "7KQ2", running: true, over: false, saved: null, life: 1 },
        ...(await real.games()),
      ],
      resume: (gid, onEvent) => {
        asked.push(gid);
        return real.resume(gid, onEvent);
      },
    });
    await store().loadSaved();
    await settle(60);
    // Followed at once, hidden: its moves, its row, and an update waits for it.
    expect(asked).toEqual([id]);
    expect(store().gameId).toBe(id);
    expect(session().hidden).toBe(true);
    // Its own Games row: found by the game's id, as Rust gives it.
    expect(game?.saved?.onlineGameId).toMatch(/^[0-9a-f]{32}$/);
    expect(session().onlineGameId).toBe(game?.saved?.onlineGameId);
    expect(sans()).toEqual(["e4", "e5"]);
    expect(onlineGameInProgress(store())).toBe(true);
    await store().returnToGame();
    expect(session().hidden).toBe(false);
    expect(store().saved).toBeNull();
    // Shown, not resumed again.
    expect(asked).toEqual([id]);
  });

  it("a game continued at the start and finished while hidden counts as open on a computer, not on a phone", async () => {
    install("online=running");
    await store().loadSaved();
    await settle(60);
    const id = session().onlineGameId;
    expect(gameOpen(store(), id, true)).toBe(true);
    hooks.friendResigns();
    await settle();
    hooks.friendLeaves();
    await settle();
    expect(session().ended).toEqual({ kind: "friendLeft" });
    expect(store().kept).toMatchObject([{ running: true }]);
    expect(gameOpen(store(), id)).toBe(true);
    expect(gameOpen(store(), id, true)).toBe(false);
  });

  it("takes the end of a game that ended before the window looked: its Games row says how it ended", async () => {
    install("online=saved");
    const real = backend;
    const [game] = await real.games();
    const id = game?.id as string;
    setOnlineBackend({
      ...real,
      // Rust lists it over, with what its file held (review 2).
      games: async () => [{ ...(game as NonNullable<typeof game>), running: false, over: true }],
      resume: async (gid, onEvent) => {
        await real.resume(gid, onEvent);
        onEvent({ game: gid, life: 1, event: { type: "ended", reason: { kind: "friendLeft" } } });
      },
    });
    await store().loadSaved();
    await settle(60);
    expect(store().gameId).toBe(id);
    expect(session().hidden).toBe(true);
    expect(session().ended).toEqual({ kind: "friendLeft" });
    const row = onlineGameInput(session());
    expect(row?.plyCount).toBe(2);
    expect(row?.termination).toBe(endMessage({ kind: "friendLeft" }, true));
  });

  it("Leave it gives up the game Rust reconnected at start, by its id", async () => {
    install("online=running");
    const [game] = await backend.games();
    await store().loadSaved();
    await settle(60);
    await store().leaveSaved();
    expect(hooks.calls().leave).toBe(1);
    expect(store().session).toBeNull();
    expect(store().saved).toBeNull();
    expect(store().gameId).toBeNull();
    expect(game?.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives up a join whose id came after the box was left, and says so when no game is followed", async () => {
    let answer: (id: string) => void = () => undefined;
    const left: string[] = [];
    setOnlineBackend({
      ...backend,
      join: () => new Promise((done) => (answer = done)),
      leave: async (id) => {
        left.push(id);
      },
    });
    store().openDialog();
    await settle(40);
    const joining = store().joinGame("03RJ-0XDW-T5HA");
    store().joinAgain();
    answer("4".repeat(32));
    await joining;
    expect(left).toEqual(["4".repeat(32)]);
    expect(store().gameId).toBeNull();
    // With no game followed, presses that need one say so and ask Rust nothing.
    await store().pressChat("invite");
    expect(store().chatPressError).toBe("No online game is running.");
    expect(store().sendChat("hello")).toBe(false);
  });

  it("leaves a code the dialog closes on, by its id, once and no more", async () => {
    const rust = capturing();
    store().openDialog();
    await settle(40);
    await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    const id = rust.ids[0] as string;
    rust.channel()({
      game: id,
      life: 1,
      event: { type: "waiting", code: "7KQ2-M9XA-3FD8", expiresAt: 1, reason: "new" },
    });
    store().closeDialog();
    await settle();
    expect(rust.left).toEqual([id]);
    expect(store().gameId).toBeNull();
    // Its late events are not this window's any more.
    rust.channel()({ game: id, life: 1, event: { type: "ended", reason: { kind: "left" } } });
    expect(store().create).toEqual({ step: "form" });
  });

  it("an invitation's Join with no game followed fails plainly", async () => {
    useOnlineStore.setState({
      join: { step: "invitation", code: "03RJ-0XDW-T5HA", setup: gameSetup(SETUP, 1), you: "black" },
      dialogGame: null,
    });
    await store().acceptJoin();
    expect(store().join).toMatchObject({ step: "failed", message: "No online game is running." });
  });
});

describe("several boards (docs/online-multi-game-plan.md §15)", () => {
  const s = () => useOnlineStore.getState();
  /** Makes a board through the dialog (5+3, you `color`) that the friend joins: its id. */
  async function board(color: "white" | "black", name: string | null = null): Promise<string> {
    s().openDialog();
    await settle(40);
    await s().createGame({ timeControl: { minutes: 5, increment: 3 }, color }, name);
    await settle();
    hooks.friendJoins();
    await settle();
    return hooks.ids().at(-1) as string;
  }
  /** The friend of board `n` (the order they were made) moves. */
  async function friendMoves(n: number, uci: string): Promise<void> {
    hooks.select(n);
    hooks.friendMove(uci);
    await settle();
  }

  it("counts the boards waiting for your move", async () => {
    await board("white");
    await board("black");
    await board("black");
    expect(yourMoveCount(s())).toBe(1);
    await friendMoves(2, "e2e4");
    expect(yourMoveCount(s())).toBe(2);
    // Your move made on the first: one fewer; a finished board never counts.
    s().tryMove(hooks.ids()[0] as string, "e2", "e4");
    await settle();
    expect(yourMoveCount(s())).toBe(1);
    hooks.select(2);
    hooks.friendResigns();
    await settle();
    expect(yourMoveCount(s())).toBe(0);
  });

  it("keeps the order: making, finishing and closing boards never moves the others, nor the main board", async () => {
    const [a, b, c] = [await board("white"), await board("white"), await board("white")];
    expect(s().order).toEqual([a, b, c]);
    s().show(a);
    hooks.select(2);
    hooks.friendResigns();
    await settle();
    expect(s().order).toEqual([a, b, c]);
    expect(s().main).toBe(a);
    // A code kept waiting on its board (Done), whose friend comes later: it starts where it is.
    s().openDialog();
    await settle(40);
    await s().createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    await settle();
    s().keepWaiting();
    const d = hooks.ids().at(-1) as string;
    expect(s().order).toEqual([a, b, c, d]);
    hooks.friendJoins();
    await settle();
    expect(s().boards[d]?.session).not.toBeNull();
    expect(s().main).toBe(a);
    await s().leave(b);
    expect(s().order).toEqual([a, c, d]);
    expect(s().main).toBe(a);
  });

  it("closing the main board makes the next one in order the main one (after the last: the first)", async () => {
    const [a, b, c] = [await board("white"), await board("white"), await board("white")];
    for (const n of [1, 2, 3]) {
      hooks.select(n);
      hooks.friendResigns();
    }
    await settle();
    s().show(b);
    await s().leave(b);
    expect(s().main).toBe(c);
    await s().leave(c);
    expect(s().main).toBe(a);
    await s().leave(a);
    expect(s().main).toBeNull();
    expect(s().order).toEqual([]);
  });

  it("drops what comes late for a closed board: no board comes back, nothing is shown", async () => {
    const [a, b] = [await board("white"), await board("white")];
    const channel: { send?: (e: import("./backend").GameEvent) => void } = {};
    // Rust's channel of board b, as it was: a late event of its game after it was closed.
    const flow = s().boards[b]?.flow ?? -1;
    channel.send = (e) => s().take(e, flow);
    hooks.select(2);
    hooks.friendResigns();
    await settle();
    await s().leave(b);
    const dropped = s().dropped;
    channel.send({ game: b, life: 1, event: { type: "friend", here: false, lost: false, since: 1 } });
    channel.send({
      game: b,
      life: 1,
      event: { type: "log", game: 1, entries: [], settled: true, horizon: 1, friendBoard: null },
    });
    expect(s().boards[b]).toBeUndefined();
    expect(s().order).toEqual([a]);
    expect(s().dropped).toBe(dropped + 2);
  });

  it("a move keeps the id of the board it was made on, even when another board is picked right after", async () => {
    const [a, b] = [await board("white"), await board("white")];
    const sentTo: string[] = [];
    setOnlineBackend({
      ...backend,
      send: (id, m) => {
        sentTo.push(id);
        return backend.send(id, m);
      },
    });
    expect(s().main).toBe(b);
    expect(s().tryMove(b, "e2", "e4")).toBe("played");
    s().show(a);
    await settle();
    expect(sentTo).toEqual([b]);
    expect(shownState(s().boards[b]?.session as Session).game.moves.map((m) => m.san)).toEqual(["e4"]);
    expect(shownState(s().boards[a]?.session as Session).game.moves).toEqual([]);
    // A promotion choice open on a board is dropped when another is picked: nothing is sent.
    useOnlineStore.setState({
      boards: {
        ...s().boards,
        [a]: {
          ...(s().boards[a] as Board),
          session: { ...(s().boards[a]?.session as Session), promotion: { from: "b7", to: "b8" } },
        },
      },
    });
    s().show(a);
    s().show(b);
    expect(s().boards[a]?.session?.promotion).toBeNull();
    expect(sentTo).toEqual([b]);
  });

  it("names a board as typed, else by the code's first group; a rename shows at once", async () => {
    const named = await board("white", "  Tuesday blitz ");
    expect(s().boards[named]?.name).toBe("Tuesday blitz");
    const plain = await board("white");
    expect(s().boards[plain]?.name).toMatch(/^[0-9A-Z]{4}$/);
    await s().rename(plain, "Rahul 2");
    expect(s().boards[plain]?.name).toBe("Rahul 2");
    await expect(s().rename(plain, "x".repeat(41))).rejects.toMatchObject({ message: /at most 40/ });
    expect(s().boards[plain]?.name).toBe("Rahul 2");
  });
});
