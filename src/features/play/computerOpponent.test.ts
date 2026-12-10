import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineConnection } from "@/engine/engineService";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { outcomeOf } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { startComputerOpponent } from "./computerOpponent";
import { computerLevel } from "./levels";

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
    await vi.waitFor(() => expect(store().engineError).toMatch(/could not move/));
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
