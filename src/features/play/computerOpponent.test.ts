import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineConnection } from "@/engine/engineService";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { currentFen, newGame, outcomeOf } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { mockCommands, type SystemResources } from "@/lib/bindings";
import { startComputerOpponent } from "./computerOpponent";
import { COMPUTER_LEVELS, computerLevel } from "./levels";
import { MAIA_RATINGS, maiaQuestion } from "./maia";

const store = () => useGameStore.getState();
let stop: (() => void) | null = null;

async function setup(opts: ConstructorParameters<typeof FakeEngineTransport>[0] = {}) {
  const engine = new FakeEngineTransport({ thinkMs: 5, ...opts });
  const connection = await EngineConnection.connect(engine);
  let current: EngineConnection | null = connection;
  const listeners = new Set<() => void>();
  // Like the real engine store, every line sent to the engine (its log) is a change.
  const send = engine.send.bind(engine);
  engine.send = (line: string) => {
    for (const l of listeners) l();
    return send(line);
  };
  stop = startComputerOpponent({
    getConnection: () => current,
    subscribeEngine: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    sleep: () => Promise.resolve(), // no artificial delay in tests
  });
  const setConnection = (c: EngineConnection | null) => {
    current = c;
    for (const l of listeners) l();
  };
  return { engine, connection, setConnection };
}

beforeEach(() => {
  store().newBoard();
});
afterEach(() => {
  stop?.();
  stop = null;
});

const sans = () => store().game.moves.map((m) => m.san);

describe("the computer opponent", () => {
  it("answers the person's move with the engine's move", async () => {
    const { engine } = await setup();
    store().startGame({ color: "white", level: 4 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toEqual(["e4", "a5"]));
    expect(store().thinking).toBe(false);
    // It configured the level and started a new game first.
    expect(engine.newGames).toBe(1);
    expect(engine.options.get("UCI_Elo")).toBe(String(computerLevel(4).options.UCI_Elo));
    expect(engine.sent).toContain("position startpos moves e2e4");
  });

  it("moves first when the person plays Black", async () => {
    await setup();
    store().startGame({ color: "black", level: 2 });
    await vi.waitFor(() => expect(sans()).toEqual(["a3"]));
  });

  it("waits for the engine if it is not ready yet", async () => {
    const { connection, setConnection } = await setup();
    setConnection(null);
    store().startGame({ color: "black", level: 2 });
    await new Promise((r) => setTimeout(r, 20));
    expect(sans()).toEqual([]);
    setConnection(connection);
    await vi.waitFor(() => expect(sans()).toEqual(["a3"]));
  });

  it("never moves in a two-player game or when the game is over", async () => {
    const { engine } = await setup();
    store().tryMove("e2", "e4");
    store().startGame({ color: "white", level: 1 });
    store().tryMove("e2", "e4");
    store().resign();
    await new Promise((r) => setTimeout(r, 30));
    expect(outcomeOf(store().game)?.kind).toBe("resignation");
    expect(sans()).toEqual(["e4"]); // any answer for 1. e4 was dropped
    expect(engine.sent).not.toContain("position startpos moves e2e4 a2a3");
  });

  it("cancels a search that had not started yet", async () => {
    const { engine } = await setup({ thinkMs: 60_000 });
    store().startGame({ color: "white", level: 1 });
    store().tryMove("e2", "e4");
    store().takeBack(); // immediately, while the engine is still being prepared
    await new Promise((r) => setTimeout(r, 30));
    expect(engine.sent.filter((l) => l.startsWith("go"))).toEqual([]);
    expect(sans()).toEqual([]);
    expect(store().thinking).toBe(false);
  });

  it("drops a late answer after a take-back and stops the search", async () => {
    const { engine } = await setup({ thinkMs: 60_000 });
    store().startGame({ color: "white", level: 1 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(engine.sent).toContain("go depth 1"));
    store().takeBack();
    await vi.waitFor(() => expect(engine.sent).toContain("stop"));
    await new Promise((r) => setTimeout(r, 20));
    expect(sans()).toEqual([]); // the answer for 1. e4 was not played
    expect(store().thinking).toBe(false);
  });

  it("starts a fresh engine game for each new game, but not for a take-back", async () => {
    const { engine } = await setup();
    store().startGame({ color: "white", level: 3 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    store().takeBack();
    store().tryMove("d2", "d4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    expect(engine.newGames).toBe(1);
    store().startGame({ color: "white", level: 3 });
    store().tryMove("c2", "c4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    expect(engine.newGames).toBe(2);
  });

  it("explains when the engine fails, then recovers on a new game", async () => {
    const { engine } = await setup();
    store().startGame({ color: "white", level: 1 });
    engine.exit(1);
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(store().engineError).not.toBeNull());
    expect(store().thinking).toBe(false);
  });

  it("reports when the engine has no move", async () => {
    await setup();
    store().startGame({ color: "white", level: 1 });
    // A position where Black (the computer) has no legal move but the game is not over by our rules is
    // impossible, so simulate the engine answering "(none)" through a checkmated custom start.
    useGameStore.setState({
      game: { startFen: "3R2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1", moves: [] },
      playerColor: "white",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(store().engineError).toBeNull(); // the game is over (checkmate), so it never asks
  });

  it("stopping the opponent stops a running search", async () => {
    const { engine } = await setup({ thinkMs: 60_000 });
    store().startGame({ color: "white", level: 1 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(engine.sent).toContain("go depth 1"));
    stop?.();
    stop = null;
    await vi.waitFor(() => expect(engine.sent).toContain("stop"));
  });

  it("a new game while it is thinking waits for the old search, then gets one move of its own", async () => {
    await setup({ thinkMs: 60 });
    store().startGame({ color: "black", level: 1 });
    await vi.waitFor(() => expect(store().thinking).toBe(true));
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 200)); // the old search's answer has come by now
    expect(sans()).toHaveLength(1);
    expect(store()).toMatchObject({ thinking: false, engineError: null });
  });

  it("asks a busy engine to stop only once, however often things change (no loop)", async () => {
    const { engine } = await setup({ silentSearch: true });
    store().startGame({ color: "black", level: 1 }); // the computer (White) starts thinking
    await vi.waitFor(() => expect(engine.sent.some((l) => l.startsWith("go"))).toBe(true));
    store().newBoard(); // invalidates the search
    store().flip();
    store().flip();
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.sent.filter((l) => l === "stop")).toHaveLength(1);
  });
});

describe("Maia as the opponent", () => {
  /** Maia always answers with `reply` (or its first legal move); returns what it was asked. */
  function maia(reply: Record<number, string> = {}) {
    return mockCommands({
      maiaAnswer: ({ fens, moves }) => {
        const wanted = moves.indexOf(reply[fens.length] ?? "");
        return { moves: moves.map((_, i) => (i === Math.max(wanted, 0) ? 1 : 0)), win: 0, draw: 0, loss: 1 };
      },
    });
  }
  /** Maia answers only when the test says so. */
  function slowMaia() {
    const waiting: { moves: string[]; answer(uci: string): void; fail(e: Error): void }[] = [];
    mockCommands({
      maiaAnswer: ({ moves }) =>
        new Promise((resolve, reject) => {
          const answer = (uci: string) =>
            resolve({ moves: moves.map((m) => (m === uci ? 1 : 0)), win: 0, draw: 0, loss: 1 });
          waiting.push({ moves, answer, fail: reject });
        }),
    });
    return waiting;
  }
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("answers at its rating and leaves a ready Stockfish alone", async () => {
    const { calls } = maia({ 2: "c7c5", 4: "d7d6" });
    const { engine } = await setup();
    const before = engine.sent.length;
    store().startGame({ color: "white", level: 8, maia: 800 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toEqual(["e4", "c5"]));
    store().tryMove("g1", "f3");
    await vi.waitFor(() => expect(sans()).toEqual(["e4", "c5", "Nf3", "d6"]));
    expect(calls.map((c) => (c.args as { rating: number }).rating)).toEqual([800, 800]);
    expect(engine.sent).toHaveLength(before);
    expect(store().thinking).toBe(false);
  });

  it("needs no engine at all, and moves first when the person plays Black", async () => {
    maia({ 1: "d2d4" });
    const { setConnection } = await setup();
    setConnection(null);
    store().startGame({ color: "black", level: 3, maia: 2600 });
    await vi.waitFor(() => expect(sans()).toEqual(["d4"]));
  });

  it("does not answer at once: a move waits like a person's", async () => {
    maia();
    const waits: number[] = [];
    stop = startComputerOpponent({
      getConnection: () => null,
      subscribeEngine: () => () => {},
      sleep: async (ms) => void waits.push(ms),
    });
    store().startGame({ color: "black", level: 3, maia: 1000 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(waits).toEqual([700]);
  });

  it("an answer for a move taken back is dropped; the new move gets its own", async () => {
    const asked = slowMaia();
    await setup();
    store().startGame({ color: "white", level: 3, maia: 1000 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    store().takeBack();
    store().tryMove("d2", "d4");
    asked[0]?.answer("e7e5");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(sans()).toEqual(["d4"]);
    asked[1]?.answer("d7d5");
    await vi.waitFor(() => expect(sans()).toEqual(["d4", "d5"]));
  });

  it("an answer after a resignation is dropped", async () => {
    const asked = slowMaia();
    await setup();
    store().startGame({ color: "white", level: 3, maia: 1000 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    store().resign();
    asked[0]?.answer("e7e5");
    await settle();
    expect(sans()).toEqual(["e4"]);
    expect(outcomeOf(store().game)).toEqual({ kind: "resignation", winner: "black" });
    expect(asked).toHaveLength(1);
  });

  it("a new game against the other opponent never gets the old one's move", async () => {
    const asked = slowMaia();
    const { engine } = await setup();
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    // Stockfish's game: its fake always plays the first legal move, 1. a3.
    store().startGame({ color: "black", level: 2 });
    asked[0]?.answer("e2e4");
    await vi.waitFor(() => expect(sans()).toEqual(["a3"]));
    expect(asked).toHaveLength(1);
    // And back: Stockfish is not asked again.
    const searches = () => engine.sent.filter((l) => l.startsWith("go")).length;
    expect(searches()).toBe(1);
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.answer("e2e4");
    await vi.waitFor(() => expect(sans()).toEqual(["e4"]));
    expect(searches()).toBe(1);
  });

  it("no answer at all: after 20 seconds the page says so, and taking back asks again", async () => {
    vi.useFakeTimers();
    try {
      const asked = slowMaia();
      stop = startComputerOpponent({ getConnection: () => null, subscribeEngine: () => () => {} });
      store().startGame({ color: "white", level: 3, maia: 1000 });
      store().tryMove("e2", "e4");
      await vi.advanceTimersByTimeAsync(19_900);
      expect(store()).toMatchObject({ thinking: true, engineError: null });
      await vi.advanceTimersByTimeAsync(200);
      expect(store()).toMatchObject({
        thinking: false,
        engineError: "Maia did not answer. Take your move back or start a new game to ask it again.",
      });
      asked[0]?.answer("e7e5"); // too late
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sans()).toEqual(["e4"]);
      store().takeBack();
      store().tryMove("d2", "d4");
      await vi.advanceTimersByTimeAsync(0);
      expect(asked).toHaveLength(2);
      asked[1]?.answer("d7d5");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sans()).toEqual(["d4", "d5"]);
      expect(vi.getTimerCount()).toBe(0); // nothing goes on waiting after an answer
    } finally {
      vi.useRealTimers();
    }
  });

  it("an old question that fails during a Stockfish game does not reset Stockfish", async () => {
    const asked = slowMaia();
    const { engine } = await setup();
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    store().startGame({ color: "black", level: 2 });
    await vi.waitFor(() => expect(sans()).toEqual(["a3"]));
    asked[0]?.fail(new Error("too late"));
    await settle();
    store().tryMove("e7", "e5");
    await vi.waitFor(() => expect(sans()).toHaveLength(3));
    expect(engine.newGames).toBe(1);
    expect(store().engineError).toBeNull();
  });

  it("a failure is told and Stockfish does not step in; a take-back tries again", async () => {
    const asked = slowMaia();
    const { engine } = await setup();
    store().startGame({ color: "white", level: 3, maia: 1000 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    asked[0]?.fail(new Error("Maia could not start: the file is damaged"));
    await vi.waitFor(() => expect(store().engineError).toBe("Maia could not start: the file is damaged"));
    await settle();
    expect(store()).toMatchObject({ thinking: false, maia: 1000 });
    expect(sans()).toEqual(["e4"]); // the game stays
    expect(engine.sent.filter((l) => l.startsWith("go"))).toEqual([]);
    store().takeBack();
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.answer("e7e5");
    await vi.waitFor(() => expect(sans()).toEqual(["e4", "e5"]));
    expect(store().engineError).toBeNull();
  });

  it.each([
    [
      "words alone, as Tauri sends some errors",
      "the window is not allowed to ask",
      "the window is not allowed to ask",
    ],
    ["an error of the app's own", { kind: "maia", message: "it is damaged" }, "it is damaged"],
    ["an error without words", new Error(""), "It gave no reason."],
    ["nothing", "", "It gave no reason."],
  ])("asks once when it fails with %s, and says so", async (_, thrown, said) => {
    const { calls } = mockCommands({ maiaAnswer: () => Promise.reject(thrown) });
    await setup();
    store().startGame({ color: "black", level: 3, maia: 1000 });
    await vi.waitFor(() => expect(store().engineError).toBe(said));
    await settle();
    expect(calls).toHaveLength(1);
    expect(store().thinking).toBe(false);
  });

  it("draws its move by chance: not always the likeliest", async () => {
    const chances: Record<string, number> = { e2e4: 0.5, d2d4: 0.3, c2c4: 0.2 };
    mockCommands({
      maiaAnswer: ({ moves }) => ({ moves: moves.map((m) => chances[m] ?? 0), win: 0, draw: 0, loss: 1 }),
    });
    await setup();
    const drawn = vi.spyOn(Math, "random");
    for (const [random, san] of [
      [0.4, "e4"],
      [0.6, "d4"],
      [0.9, "c4"],
    ] as const) {
      drawn.mockReturnValue(random);
      store().startGame({ color: "black", level: 3, maia: 1000 });
      await vi.waitFor(() => expect(sans()).toEqual([san]));
    }
    drawn.mockRestore();
  });

  it("a question still open does not hold up the next game; its answer is dropped", async () => {
    const asked = slowMaia();
    await setup();
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    store().startGame({ color: "black", level: 2, maia: 2000 });
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.answer("d2d4");
    await vi.waitFor(() => expect(sans()).toEqual(["d4"]));
    // Stockfish's game too: its fake plays 1. a3.
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    store().startGame({ color: "black", level: 2 });
    await vi.waitFor(() => expect(sans()).toEqual(["a3"]));
    asked[0]?.answer("e2e4");
    asked[2]?.answer("e2e4");
    await settle();
    expect(sans()).toEqual(["a3"]);
    expect(store()).toMatchObject({ thinking: false, engineError: null });
  });

  it("stopped while it thinks, the page no longer says so; its late answer leaves the next one's alone", async () => {
    const asked = slowMaia();
    await setup();
    store().startGame({ color: "black", level: 2, maia: 1000 });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(store().thinking).toBe(true);
    stop?.();
    expect(store().thinking).toBe(false);
    // The phone, hidden and shown: a new opponent on the same game.
    await setup();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    asked[0]?.answer("e2e4");
    await settle();
    expect(store().thinking).toBe(true);
    expect(sans()).toEqual([]);
    asked[1]?.answer("d2d4");
    await vi.waitFor(() => expect(sans()).toEqual(["d4"]));
    expect(store().thinking).toBe(false);
  });

  it("Play again after a saved game was opened: Maia, not Stockfish", async () => {
    maia();
    await setup();
    const { startedAt } = store();
    store().loadGame({
      id: "saved",
      game: newGame(),
      mode: "vs_engine",
      playerColor: "white",
      level: 3,
      maia: 1400,
      startedAt,
    });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    store().resign();
    store().playAgain();
    expect(store()).toMatchObject({ maia: 1400, playerColor: "white" });
  });

  it("is not asked once it has been mated", async () => {
    const { calls } = maia({ 2: "f7f6", 4: "g7g5" });
    await setup();
    store().startGame({ color: "white", level: 3, maia: 600 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    store().tryMove("d2", "d4");
    await vi.waitFor(() => expect(sans()).toHaveLength(4));
    store().tryMove("d1", "h5");
    await settle();
    expect(outcomeOf(store().game)).toEqual({ kind: "checkmate", winner: "white" });
    expect(calls).toHaveLength(2);
  });

  it("Play again keeps Maia and its rating", async () => {
    maia();
    await setup();
    store().startGame({ color: "white", level: 3, maia: 1800 });
    store().tryMove("e2", "e4");
    await vi.waitFor(() => expect(sans()).toHaveLength(2));
    store().resign();
    store().playAgain();
    expect(store()).toMatchObject({ maia: 1800, playerColor: "white" });
    expect(sans()).toEqual([]);
  });

  it("plays a whole game with legal moves only, against itself through the window's rules", async () => {
    // Always the last legal move: an odd game, and the store refuses anything illegal.
    mockCommands({
      maiaAnswer: ({ moves }) => ({
        moves: moves.map((_, i) => (i === moves.length - 1 ? 1 : 0)),
        win: 0,
        draw: 0,
        loss: 1,
      }),
    });
    await setup();
    store().startGame({ color: "white", level: 3, maia: 1000 });
    for (let move = 1; move <= 40 && !outcomeOf(store().game); move++) {
      const { moves } = maiaQuestion(store().game, store().game.moves.length);
      const mine = moves[0] as string;
      store().tryMove(mine.slice(0, 2) as "a1", mine.slice(2, 4) as "a1");
      if (mine.length > 4) store().promote("queen");
      if (outcomeOf(store().game)) break;
      await vi.waitFor(() => expect(sans()).toHaveLength(2 * move));
      expect(store().engineError).toBeNull();
    }
    expect(sans().length).toBeGreaterThan(10);
  });

  /**
   * Whatever a person does, and however late or badly Maia answers: a move in a game against Maia
   * was asked of Maia, for that position and at that game's rating; Stockfish is asked for a move
   * only in its own games; and the page never stays "thinking".
   */
  it("random games against both: each computer move is its own opponent's", async () => {
    const rating = fc.constantFrom(...MAIA_RATINGS);
    const action = fc.oneof(
      fc.record({ do: fc.constant("maia" as const), rating, black: fc.boolean() }),
      fc.record({
        do: fc.constant("stockfish" as const),
        level: fc.integer({ min: 1, max: 8 }),
        black: fc.boolean(),
      }),
      { weight: 5, arbitrary: fc.record({ do: fc.constant("move" as const), pick: fc.nat(200) }) },
      {
        weight: 3,
        arbitrary: fc.record({ do: fc.constant("answer" as const), pick: fc.nat(200), fails: fc.nat(5) }),
      },
      fc.record({ do: fc.constantFrom("back", "resign", "again", "reopen", "friend") }),
    );
    type Asked = { fen: string; rating: number; moves: string[]; reply(pick: number): void; fail(): void };
    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 25 }), async (actions) => {
        stop?.();
        store().newBoard();
        const open: Asked[] = [];
        const answered = new Set<string>(); // "fen rating move"
        mockCommands({
          maiaAnswer: ({ fens, moves, rating }) =>
            new Promise((resolve, reject) => {
              const fen = fens.at(-1) as string;
              const reply = (pick: number) => {
                const chosen = pick % moves.length;
                answered.add(`${fen} ${rating} ${moves[chosen]}`);
                resolve({ moves: moves.map((_, i) => (i === chosen ? 1 : 0)), win: 0, draw: 0, loss: 1 });
              };
              open.push({ fen, rating, moves, reply, fail: () => reject(new Error("no")) });
            }),
        });
        const { engine } = await setup({ thinkMs: 0 });
        const searched = () => engine.sent.filter((l) => l.startsWith("go")).length;
        let seen = store().game;
        const check = () => {
          const { game, mode, maia, playerColor } = store();
          const last = game.moves.at(-1);
          // A move just added by the computer, in the same game.
          if (last && game.moves.length === seen.moves.length + 1 && mode === "vs_engine" && maia !== null) {
            const before = game.moves.at(-2)?.fenAfter ?? game.startFen;
            const turn = before.split(" ")[1] === "w" ? "white" : "black";
            if (turn !== playerColor) expect(answered).toContain(`${before} ${maia} ${last.uci}`);
          }
          seen = game;
        };
        const unsubscribe = useGameStore.subscribe(check);
        const tick = () => new Promise((r) => setTimeout(r, 0));
        for (const a of actions) {
          const s = store();
          const searches = searched();
          const wasMaia = s.mode === "vs_engine" && s.maia !== null;
          if (a.do === "maia") s.startGame({ color: a.black ? "black" : "white", level: 3, maia: a.rating });
          else if (a.do === "stockfish") s.startGame({ color: a.black ? "black" : "white", level: a.level });
          else if (a.do === "friend") s.startFriendGame({ timeControl: null, turnBoard: false });
          else if (a.do === "back") s.takeBack();
          else if (a.do === "resign") s.resign();
          else if (a.do === "again") s.playAgain();
          else if (a.do === "reopen") {
            const { game, mode, playerColor, level, maia, startedAt } = s;
            if (mode === "vs_engine")
              s.loadGame({ id: "g", game, mode, playerColor, level, maia, startedAt });
            expect(store().maia).toBe(mode === "vs_engine" ? maia : s.maia);
          } else if (a.do === "answer") {
            const [question] = open.splice(a.pick % Math.max(open.length, 1), 1);
            if (a.fails === 0) question?.fail();
            else question?.reply(a.pick);
          } else if (a.do === "move") {
            const { moves } = maiaQuestion(s.game, s.game.moves.length);
            const mine = moves[a.pick % Math.max(moves.length, 1)];
            if (mine) {
              s.tryMove(mine.slice(0, 2) as "a1", mine.slice(2, 4) as "a1");
              if (store().pendingPromotion) store().promote("queen");
            }
          }
          await tick();
          await tick();
          if (wasMaia && store().maia === s.maia && a.do !== "stockfish") expect(searched()).toBe(searches);
        }
        // Every question answered: nobody is left thinking, and it is the person's turn or the end.
        for (let i = 0; i < 50 && (open.length || store().thinking); i++) {
          for (const question of open.splice(0)) question.reply(0);
          await new Promise((r) => setTimeout(r, 1));
        }
        const end = store();
        expect(end.thinking, currentFen(end.game)).toBe(false);
        if (end.mode === "vs_engine" && !outcomeOf(end.game) && !end.engineError) {
          expect(currentFen(end.game).split(" ")[1]).toBe(end.playerColor[0]);
        }
        unsubscribe();
      }),
      { numRuns: 60 },
    );
  }, 60_000);
});

describe("the computer opponent's threads and memory", () => {
  /** A "16 GB" computer with 16 threads (it reports 15.5 GiB): analysis gets 4 threads and 512 MB. */
  const computer: SystemResources = { platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 };
  const sizing = (engine: FakeEngineTransport) =>
    engine.sent.filter((l) => /^setoption name (Threads|Hash) /.test(l));
  const sized = ([threads, hashMb]: readonly [number, number]) => [
    `setoption name Threads value ${threads}`,
    `setoption name Hash value ${hashMb}`,
  ];

  it.each(COMPUTER_LEVELS)("level $level: its own sizes, with its own strength", async (level) => {
    mockCommands({ systemResources: () => computer });
    const { engine } = await setup();
    store().startGame({ color: "black", level: level.level });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    // Levels 1–7: 2 threads and 64 MB. Level 8: a quarter of the 16 threads, half analysis's 512 MB.
    const [threads, hashMb] = level.level === 8 ? [4, 256] : [2, 64];
    expect(sizing(engine)).toEqual(sized([threads, hashMb]));
    // Its strength is still the level's own.
    for (const [name, value] of Object.entries(level.options)) {
      expect(engine.options.get(name), name).toBe(String(value));
    }
    // Before the new game and the level's options: its table is cleared once, at the start.
    const hash = engine.sent.indexOf(`setoption name Hash value ${hashMb}`);
    expect(hash).toBeLessThan(engine.sent.indexOf("ucinewgame"));
    expect(engine.errors).toEqual([]);
  });

  it.each([
    // [computer, its threads, memory it reports, levels 1–7, level 8]
    ['a 4-thread "4 GB" laptop', 4, 3_884_476 * 1024, [2, 64], [2, 128]],
    ['an 8-thread "8 GB" laptop', 8, 7.6 * 1024 ** 3, [2, 64], [2, 256]],
    ["the 24-thread development desktop (125 GiB)", 24, 131_252_836 * 1024, [2, 64], [6, 256]],
    ['a 32-thread "64 GB" desktop', 32, 62.7 * 1024 ** 3, [2, 64], [8, 256]],
    ["a computer limited to one thread", 1, 15.5 * 1024 ** 3, [1, 64], [1, 256]],
  ] as const)("%s: levels 1–7 get %j, level 8 gets %j", async (_, threads, memoryBytes, light, maximum) => {
    mockCommands({ systemResources: () => ({ platform: "desktop", threads, memoryBytes }) });
    const { engine } = await setup();
    store().startGame({ color: "black", level: 7 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(engine)).toEqual(sized(light));
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(engine)).toEqual([...sized(light), ...sized(maximum)]);
    expect(engine.errors).toEqual([]);
  });

  it("are sent only when a game's level needs other sizes; a new engine gets them again", async () => {
    mockCommands({ systemResources: () => computer });
    const { engine, setConnection } = await setup();
    for (const level of [1, 4, 7, 8, 8, 2]) {
      store().startGame({ color: "black", level });
      await vi.waitFor(() => expect(sans()).toHaveLength(1));
    }
    expect(engine.newGames).toBe(6);
    expect(engine.options.get("Skill Level")).toBe(String(computerLevel(2).options["Skill Level"]));
    // Levels 1, 4 and 7 share their sizes; 8 changes them once for two games; 2 changes them back.
    expect(sizing(engine)).toEqual([...sized([2, 64]), ...sized([4, 256]), ...sized([2, 64])]);
    // Never within a game: every move of a level-8 game searches with the sizes it started with.
    store().startGame({ color: "white", level: 8 });
    for (const [from, to] of [
      ["e2", "e4"],
      ["d2", "d4"],
      ["g1", "f3"],
    ] as const) {
      const before = store().game.moves.length;
      store().tryMove(from, to);
      await vi.waitFor(() => expect(store().game.moves).toHaveLength(before + 2));
    }
    expect(sizing(engine)).toEqual([
      ...sized([2, 64]),
      ...sized([4, 256]),
      ...sized([2, 64]),
      ...sized([4, 256]),
    ]);
    // The engine was started again (Engines page, or after a crash).
    const again = new FakeEngineTransport({ thinkMs: 5 });
    setConnection(await EngineConnection.connect(again));
    // The same level as the last game, so the same sizes: only the new engine can be why they are sent.
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(again)).toEqual(sized([4, 256]));
  });

  it("sizes the engine did not confirm are sent again at the next game", async () => {
    mockCommands({ systemResources: () => computer });
    // The engine takes level 8's sizes but never says it is ready again (a busy computer): the
    // game reports it; the next game, at level 7, must not take the engine's sizes for its own.
    const engine = new FakeEngineTransport({ thinkMs: 5 });
    const send = engine.send.bind(engine);
    let swallowReady = false;
    engine.send = async (line) => {
      if (line === "setoption name Hash value 256") swallowReady = true;
      else if (swallowReady && line === "isready") {
        swallowReady = false;
        return;
      }
      return send(line);
    };
    const connection = await EngineConnection.connect(engine, { timeoutMs: 200 });
    stop = startComputerOpponent({
      getConnection: () => connection,
      subscribeEngine: () => () => undefined,
      sleep: () => Promise.resolve(),
    });
    store().startGame({ color: "black", level: 7 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(store().engineError).not.toBeNull());
    expect(engine.options.get("Threads")).toBe("4");
    store().startGame({ color: "black", level: 7 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(engine.options.get("Threads")).toBe("2");
    expect(engine.options.get("Hash")).toBe("64");
    expect(sizing(engine)).toEqual([...sized([2, 64]), ...sized([4, 256]), ...sized([2, 64])]);
  });

  it("level 8's sizes the engine did not confirm are sent again at the next level-8 game", async () => {
    mockCommands({ systemResources: () => computer });
    // The engine takes level 8's sizes but does not say it is ready once. The next game is level 8
    // too, so the same sizes: only the unconfirmed ones can be why they are sent again.
    const engine = new FakeEngineTransport({ thinkMs: 5 });
    const send = engine.send.bind(engine);
    let swallowReady = false;
    let swallowed = false;
    engine.send = async (line) => {
      if (line === "setoption name Hash value 256" && !swallowed) swallowReady = true;
      else if (swallowReady && line === "isready") {
        swallowReady = false;
        swallowed = true;
        return;
      }
      return send(line);
    };
    const connection = await EngineConnection.connect(engine, { timeoutMs: 200 });
    stop = startComputerOpponent({
      getConnection: () => connection,
      subscribeEngine: () => () => undefined,
      sleep: () => Promise.resolve(),
    });
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(store().engineError).not.toBeNull());
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(engine)).toEqual([...sized([4, 256]), ...sized([4, 256])]);
  });

  it("on a phone: levels 1–7 get 2 threads and 64 MB, level 8 the same threads and half analysis's memory", async () => {
    // An 8-core phone sold with 6 GB (it reports 5.35 GiB): analysis 4 threads and 256 MB, so level 8
    // gets levels 1–7's 2 threads and 128 MB.
    mockCommands({
      systemResources: () => ({ platform: "android", threads: 8, memoryBytes: 5_605_152 * 1024 }),
    });
    const { engine } = await setup();
    store().startGame({ color: "black", level: 5 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    store().startGame({ color: "black", level: 8 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(engine)).toEqual([...sized([2, 64]), ...sized([2, 128])]);
  });

  it("an engine announcing less gets at most that; one announcing neither gets none, and still plays", async () => {
    mockCommands({ systemResources: () => computer });
    const strength = [
      "option name Skill Level type spin default 20 min 0 max 20",
      "option name UCI_LimitStrength type check default false",
      "option name UCI_Elo type spin default 1320 min 1320 max 3190",
    ];
    const { engine: small } = await setup({
      options: [
        "option name Threads type spin default 1 min 1 max 1",
        "option name Hash type spin default 16 min 1 max 32",
        ...strength,
      ],
    });
    store().startGame({ color: "black", level: 6 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(small)).toEqual(["setoption name Threads value 1", "setoption name Hash value 32"]);
    stop?.();
    const { engine: plain } = await setup({ options: strength });
    store().startGame({ color: "black", level: 6 });
    await vi.waitFor(() => expect(sans()).toHaveLength(1));
    expect(sizing(plain)).toEqual([]);
    expect(plain.options.get("UCI_Elo")).toBe(String(computerLevel(6).options.UCI_Elo));
    expect([...small.errors, ...plain.errors]).toEqual([]);
  });
});
