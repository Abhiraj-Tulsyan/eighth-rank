/**
 * Several online boards between real apps (docs/online-multi-game-plan.md §16,
 * flows E1, E2, E3, E4, E5, E9, E14): the online-test build, each app through its own
 * chaos proxy to a local relay in `wrangler dev`, new apps on new data folders
 * for each test (e2e-app/online.ts). Boards are told apart by their names: the
 * code's first group, the same on both apps.
 *
 * Run with `pnpm e2e:online` (it builds the online-test app first).
 */
import { afterEach, describe, expect, it } from "vitest";
import { moves, playMove, text } from "./driver";
import {
  boardIds,
  boardState,
  clickTestId,
  connectionLine,
  expectSameBoard,
  invoke,
  mainBoard,
  type Online,
  openChat,
  restart,
  type Seat,
  showBoard,
  startBoard,
  startOnline,
  waitForMoves,
  waitForTestId,
  yourMoveBadge,
} from "./online";

const ONLINE = process.env.E2E_APP_ONLINE === "1";

type Line = [string, string][];
const RUY: Line = [
  ["e2", "e4"],
  ["e7", "e5"],
  ["g1", "f3"],
  ["b8", "c6"],
  ["f1", "b5"],
  ["a7", "a6"],
];
const QUEENS: Line = [
  ["d2", "d4"],
  ["d7", "d5"],
  ["c2", "c4"],
  ["e7", "e6"],
  ["b1", "c3"],
  ["g8", "f6"],
];
const ENGLISH: Line = [
  ["c2", "c4"],
  ["e7", "e5"],
  ["b1", "c3"],
  ["g8", "f6"],
  ["g2", "g3"],
  ["d7", "d5"],
];

let online: Online | undefined;

afterEach(async () => {
  const running = online;
  online = undefined;
  if (!running) return;
  for (const seat of [running.A, running.B, running.C]) seat?.proxy.clear();
  await running.stop();
}, 120_000);

/**
 * Plays `line` on the board `name`, picked on both apps first: each move by
 * the app whose turn it is (`white` plays White there), then waits until the
 * other app shows it on the same board.
 */
async function playOn(
  x: Seat,
  y: Seat,
  name: string,
  line: Line,
  white: Seat,
  timeout = 30_000,
): Promise<void> {
  await Promise.all([showBoard(x.app, name), showBoard(y.app, name)]);
  for (const [from, to] of line) {
    const plies = (await moves(x.app)).length;
    const mover = plies % 2 === 0 ? white : white === x ? y : x;
    const other = mover === x ? y : x;
    await playMove(mover.app, from, to);
    await waitForMoves(other.app, plies + 1, timeout);
  }
}

/** Waits until a small board says `words`. */
async function waitForState(seat: Seat, name: string, words: string, timeout = 30_000): Promise<void> {
  let last = "";
  await seat.app
    .waitUntil(
      async () => {
        last = await boardState(seat.app, name);
        return last === words;
      },
      { timeout },
    )
    .catch(() => {
      throw new Error(`${seat.label}'s board ${name} never said "${words}"; it said "${last}"`);
    });
}

/** Waits until the board `seat` shows is connected (its line under the players says so). */
async function waitForConnected(seat: Seat, timeout = 60_000): Promise<void> {
  let last = "";
  await seat.app
    .waitUntil(
      async () => {
        last = await connectionLine(seat.app);
        return last.startsWith("Connected");
      },
      { timeout },
    )
    .catch(async () => {
      throw new Error(
        `${seat.label}'s board ${await mainBoard(seat.app)} never connected; it said "${last}"`,
      );
    });
}

/** The main board's two clocks, in seconds left ([White, Black]). */
async function clocks(seat: Seat): Promise<[number, number]> {
  const read = async (color: string) => {
    const [m, s] = (await text(seat.app, `[data-testid="clock-${color}"] [role="timer"]`))
      .split(":")
      .map(Number);
    return (m ?? 0) * 60 + (s ?? 0);
  };
  return [await read("white"), await read("black")];
}

describe.runIf(ONLINE)("several boards between real apps", () => {
  it("E1: A makes three boards and B joins each; moves on each in turn land on their own board in both apps; the small boards and the badges agree", async () => {
    online = await startOnline();
    const { A, B } = online;
    const names = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)];
    expect(new Set(names).size).toBe(3);
    // A plays White everywhere: three boards wait for A, none for B.
    expect(await yourMoveBadge(A.app)).toBe(3);
    expect(await yourMoveBadge(B.app)).toBe(0);
    const lines = [RUY.slice(0, 4), QUEENS.slice(0, 3), ENGLISH.slice(0, 2)];
    for (const [i, name] of names.entries()) await playOn(A, B, name, lines[i] as Line, A);
    // Each board's game is the same in both apps, and holds only its own moves.
    for (const [i, name] of names.entries()) {
      const log = await expectSameBoard(A, B, name);
      expect(log.entries.filter((e) => (e.message as { type: string }).type === "move")).toHaveLength(
        (lines[i] as Line).length,
      );
    }
    // The last board played stays the main one; the others say whose move it is, the same way round.
    for (const seat of [A, B]) expect(await mainBoard(seat.app)).toBe(names[2]);
    await waitForState(A, names[0] as string, "Your move");
    await waitForState(B, names[0] as string, "Friend's move");
    await waitForState(A, names[1] as string, "Friend's move");
    await waitForState(B, names[1] as string, "Your move");
    expect(await yourMoveBadge(A.app)).toBe(2);
    expect(await yourMoveBadge(B.app)).toBe(1);
  }, 300_000);

  it("E2: A plays two boards with B and one with C (three apps); nothing crosses between them", async () => {
    online = await startOnline({ third: true });
    const { A, B } = online;
    const C = online.C as Seat;
    const ab1 = await startBoard(A, B);
    const ac = await startBoard(A, C);
    const ab2 = await startBoard(A, B, "black");
    await playOn(A, B, ab1, RUY.slice(0, 4), A);
    await playOn(A, C, ac, QUEENS.slice(0, 3), A);
    await playOn(A, B, ab2, ENGLISH.slice(0, 2), B);
    // The same friend on two boards: a chat on one never shows on the other.
    await Promise.all([showBoard(A.app, ab1), showBoard(B.app, ab1)]);
    await openChat(A.app, B.app);
    await Promise.all([showBoard(A.app, ab2), showBoard(B.app, ab2)]);
    for (const app of [A.app, B.app]) await waitForTestId(app, "online-chat-invite");
    await expectSameBoard(A, B, ab1);
    await expectSameBoard(A, C, ac);
    await expectSameBoard(A, B, ab2);
    expect((await boardIds(A)).map((g) => g.name)).toEqual([ab1, ac, ab2]);
    expect((await boardIds(B)).map((g) => g.name)).toEqual([ab1, ab2]);
    expect((await boardIds(C)).map((g) => g.name)).toEqual([ac]);
  }, 300_000);

  it("three apps, each on four boards (two with each friend), rematches on two of them: every game one Games row on both of its apps, under one id, through a restart", async () => {
    online = await startOnline({ third: true });
    const { A, B } = online;
    const C = online.C as Seat;
    // Six games, four boards on every app: [board, its maker (White), the joiner, the line].
    const games: [string, Seat, Seat, Line][] = [];
    for (const [maker, joiner, line] of [
      [A, B, RUY],
      [B, A, QUEENS],
      [A, C, ENGLISH],
      [C, A, RUY],
      [B, C, QUEENS],
      [C, B, ENGLISH],
    ] as [Seat, Seat, Line][]) {
      games.push([await startBoard(maker, joiner), maker, joiner, line]);
    }
    for (const [name, white, black, line] of games) await playOn(white, black, name, line.slice(0, 2), white);
    // C is closed and opened again with its four boards going on.
    await restart(C);
    await waitForTestId(C.app, "online-return", 30_000);
    await clickTestId(C.app, "online-return-button");
    await waitForTestId(C.app, "online-game", 30_000);
    for (const [name, white, black, line] of games) await playOn(white, black, name, line.slice(2, 4), white);
    for (const [name, white, black] of games) await expectSameBoard(white, black, name);
    // Rematches on the first A–B board and the first B–C board, while the others wait: Black
    // resigns, White asks, Black accepts; the next game in the same room, colours swapped.
    const [ab1, , , , bc1] = games as [string, Seat, Seat, Line][];
    for (const [name, white, black] of [ab1, bc1] as [string, Seat, Seat, Line][]) {
      await Promise.all([showBoard(white.app, name), showBoard(black.app, name)]);
      await clickTestId(black.app, "online-resign");
      await clickTestId(black.app, "online-resign-confirm");
      await clickTestId(white.app, "online-card-rematch");
      await clickTestId(black.app, "online-rematch-accept");
      for (const app of [white.app, black.app]) {
        await app.waitUntil(async () => (await moves(app)).length === 0, {
          timeout: 30_000,
          timeoutMsg: `${name}: the rematch did not start`,
        });
      }
      await playOn(white, black, name, QUEENS.slice(0, 2), black);
      await expectSameBoard(white, black, name);
    }
    type Row = {
      onlineGameId: string | null;
      status: string;
      result: string;
      plyCount: number;
      name: string | null;
    };
    const shape = (r: Row) => `${r.status} ${r.result} ${r.plyCount}`;
    /** The app's online rows, once they are what the games played make them. */
    const rowsOf = async (seat: Seat, want: string[]): Promise<Row[]> => {
      let rows: Row[] = [];
      await seat.app
        .waitUntil(
          async () => {
            rows = ((await invoke<Row[]>(seat.app, "games_list", { limit: 50, offset: 0 })) ?? []).filter(
              (r) => r.onlineGameId !== null,
            );
            return rows.map(shape).sort().join() === [...want].sort().join();
          },
          { timeout: 20_000 },
        )
        .catch(() => undefined);
      return rows;
    };
    // Each game's row: a resigned first game, its rematch two moves in, the others four moves in.
    const [resigned, rematch, going] = ["finished 1-0 4", "in_progress * 2", "in_progress * 4"];
    const a = await rowsOf(A, [resigned, rematch, going, going, going]);
    const b = await rowsOf(B, [resigned, rematch, going, resigned, rematch, going]);
    const c = await rowsOf(C, [going, going, resigned, rematch, going]);
    expect(a.map(shape).sort()).toEqual([resigned, rematch, going, going, going].sort());
    expect(b.map(shape).sort()).toEqual([resigned, rematch, going, resigned, rematch, going].sort());
    expect(c.map(shape).sort()).toEqual([going, going, resigned, rematch, going].sort());
    // Every game under one id on both of its apps, and on no third app: eight games, eight ids.
    const byId = (rows: Row[]) => new Map(rows.map((r) => [r.onlineGameId as string, r]));
    const [ia, ib, ic] = [byId(a), byId(b), byId(c)];
    const shared = (x: Map<string, Row>, y: Map<string, Row>) => [...x.keys()].filter((id) => y.has(id));
    expect(shared(ia, ib)).toHaveLength(3);
    expect(shared(ia, ic)).toHaveLength(2);
    expect(shared(ib, ic)).toHaveLength(3);
    expect(shared(ia, ib).filter((id) => ic.has(id))).toEqual([]);
    expect(new Set([...ia.keys(), ...ib.keys(), ...ic.keys()]).size).toBe(8);
    for (const [x, y] of [
      [ia, ib],
      [ia, ic],
      [ib, ic],
    ] as const) {
      for (const id of shared(x, y)) {
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        expect(shape(y.get(id) as Row), id).toBe(shape(x.get(id) as Row));
        // Its board's name on each app: the code's first group (none renamed), the same on both.
        expect(x.get(id)?.name, id).toMatch(/^[0-9A-Z]{4}$/);
        expect(y.get(id)?.name, id).toBe(x.get(id)?.name);
      }
    }
    // Four boards on each app: a game and its rematch share their board's name.
    for (const rows of [a, b, c]) expect(new Set(rows.map((r) => r.name)).size).toBe(4);
  }, 600_000);

  it("E3: one board's connection is cut for 20 s while moves go on in the others: only it shows Reconnecting, then catches up", async () => {
    online = await startOnline();
    const { A, B } = online;
    const [one, two, three] = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)] as [
      string,
      string,
      string,
    ];
    await playOn(A, B, two, QUEENS.slice(0, 2), A);
    await playOn(A, B, one, RUY.slice(0, 2), A);
    // A's connection to the room of board two only: reset, and refused for 20 s.
    A.proxy.offline(20, { room: two });
    await waitForState(A, two, "Reconnecting", 15_000);
    await waitForState(B, two, "Friend away", 15_000);
    // Meanwhile the other boards play on at their usual pace.
    const cutAt = Date.now();
    await playOn(A, B, one, RUY.slice(2, 4), A, 10_000);
    await playOn(A, B, three, ENGLISH.slice(0, 2), A, 10_000);
    await playOn(A, B, one, RUY.slice(4, 6), A, 10_000);
    expect(Date.now() - cutAt, "the other boards played during the cut").toBeLessThan(20_000);
    expect(await connectionLine(A.app)).toMatch(/^Connected/);
    expect(await boardState(A.app, two)).toBe("Reconnecting");
    // Back after the 20 s: board two reconnects by itself, and its game goes on.
    await waitForState(A, two, "Your move", 60_000);
    await waitForState(B, two, "Friend's move", 30_000);
    await playOn(A, B, two, QUEENS.slice(2, 4), A);
    for (const name of [one, two, three]) await expectSameBoard(A, B, name);
    expect(A.proxy.status().counters.refused).toBeGreaterThan(0);
  }, 300_000);

  it("E14: the relay restarts with three boards in play: each board finds it again by itself; no move lost or doubled; the clocks agree", async () => {
    online = await startOnline();
    const { A, B, relay } = online;
    const names = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)];
    const lines = [RUY, QUEENS, ENGLISH];
    for (const [i, name] of names.entries()) await playOn(A, B, name, (lines[i] as Line).slice(0, 2), A);
    const before = [A.proxy.status().counters.connections, B.proxy.status().counters.connections];
    // The relay goes down and comes back on the same address (wrangler stopped and started again).
    await relay.restart();
    for (const [i, name] of names.entries()) {
      await Promise.all([showBoard(A.app, name), showBoard(B.app, name)]);
      await waitForConnected(A);
      await waitForConnected(B);
      // The game goes on where it was, with the same clocks on both apps.
      await playOn(A, B, name, (lines[i] as Line).slice(2, 4), A);
      const [a, b] = [await clocks(A), await clocks(B)];
      expect(Math.abs(a[0] - b[0]), `${name}: White's clock`).toBeLessThanOrEqual(2);
      expect(Math.abs(a[1] - b[1]), `${name}: Black's clock`).toBeLessThanOrEqual(2);
    }
    for (const name of names) await expectSameBoard(A, B, name);
    // Each of the three rooms was opened again by each app.
    expect(A.proxy.status().counters.connections - (before[0] as number)).toBeGreaterThanOrEqual(3);
    expect(B.proxy.status().counters.connections - (before[1] as number)).toBeGreaterThanOrEqual(3);
  }, 300_000);

  it("E4: A's network drops every board at once and comes back (a network change): each board returns by itself; a move made on each side meanwhile arrives once", async () => {
    online = await startOnline();
    const { A, B } = online;
    const [one, two, three] = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)] as [
      string,
      string,
      string,
    ];
    // A (White) to move on boards one and two, B on board three.
    await playOn(A, B, one, RUY.slice(0, 2), A);
    await playOn(A, B, two, QUEENS.slice(0, 2), A);
    await playOn(A, B, three, ENGLISH.slice(0, 3), A);
    await Promise.all([showBoard(A.app, one), showBoard(B.app, three)]);
    const before = A.proxy.status().counters.connections;
    // A's network is gone for 10 s: every room's connection reset, new ones refused; A notices.
    A.proxy.offline(10);
    await A.app.waitUntil(async () => !(await connectionLine(A.app)).startsWith("Connected"), {
      timeout: 15_000,
      timeoutMsg: "A never noticed its network was gone",
    });
    // Meanwhile A moves on board one (it waits to be sent), and B on board three (it waits for A).
    await playMove(A.app, "g1", "f3");
    await playMove(B.app, "g8", "f6");
    // Back: every board reconnects by itself, and both moves are on both apps, once each.
    for (const [name, plies] of [
      [one, 3],
      [two, 2],
      [three, 4],
    ] as [string, number][]) {
      await Promise.all([showBoard(A.app, name), showBoard(B.app, name)]);
      await waitForConnected(A);
      await waitForMoves(A.app, plies, 30_000);
      await waitForMoves(B.app, plies, 30_000);
      expect(await moves(A.app), name).toEqual(await moves(B.app));
      expect(await moves(A.app), name).toHaveLength(plies);
    }
    expect(A.proxy.status().counters.refused, "A's connections were refused while away").toBeGreaterThan(0);
    expect(A.proxy.status().counters.connections - before).toBeGreaterThanOrEqual(3);
    // And they go on.
    await playOn(A, B, one, RUY.slice(3, 5), A);
    await playOn(A, B, two, QUEENS.slice(2, 4), A);
    await playOn(A, B, three, ENGLISH.slice(4, 6), A);
    for (const name of [one, two, three]) await expectSameBoard(A, B, name);
  }, 300_000);

  it("E5: A is closed and opened again with three boards going on: each reconnects by itself; positions, clocks and chat are as before", async () => {
    online = await startOnline();
    const { A, B } = online;
    const names = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)];
    const lines = [RUY.slice(0, 4), QUEENS.slice(0, 3), ENGLISH.slice(0, 2)];
    for (const [i, name] of names.entries()) await playOn(A, B, name, lines[i] as Line, A);
    // Chat open on the second board only.
    await Promise.all([showBoard(A.app, names[1] as string), showBoard(B.app, names[1] as string)]);
    await openChat(A.app, B.app);
    await restart(A);
    await waitForTestId(A.app, "online-return", 30_000);
    expect(await text(A.app, '[data-testid="online-return"]')).toContain(
      "Your 3 online games are still going",
    );
    await clickTestId(A.app, "online-return-button");
    await waitForTestId(A.app, "online-game", 30_000);
    // The three boards, in the order they were made, each where it was.
    expect((await boardIds(A)).map((g) => g.name)).toEqual(names);
    for (const [i, name] of names.entries()) {
      await Promise.all([showBoard(A.app, name), showBoard(B.app, name)]);
      await waitForMoves(A.app, (lines[i] as Line).length);
      expect(await moves(A.app)).toEqual(await moves(B.app));
      // The clocks agree with the friend's (within the second they tick on).
      const [a, b] = [await clocks(A), await clocks(B)];
      expect(Math.abs(a[0] - b[0]), `${name}: White's clock`).toBeLessThanOrEqual(2);
      expect(Math.abs(a[1] - b[1]), `${name}: Black's clock`).toBeLessThanOrEqual(2);
      // Chat: open where it was open, asked for where it was not.
      await waitForTestId(A.app, i === 1 ? "online-chat-input" : "online-chat-invite", 30_000);
    }
    // And they go on.
    for (const [i, name] of names.entries()) {
      const played = (lines[i] as Line).length;
      await playOn(A, B, name, [[RUY, QUEENS, ENGLISH][i]?.[played] as [string, string]], A);
      await expectSameBoard(A, B, name);
    }
  }, 300_000);

  it("E9: with ten boards, Add board is greyed out, saying why; the ten keep playing", async () => {
    online = await startOnline();
    const { A, B } = online;
    const names: string[] = [];
    for (let i = 0; i < 10; i++) names.push(await startBoard(A, B, i % 2 === 0 ? "white" : "black"));
    for (const seat of [A, B]) {
      const button = await seat.app.$('[data-testid="online-new-board"]');
      expect(await button.isEnabled(), `${seat.label}'s Add board`).toBe(false);
      expect(await text(seat.app, '[data-testid="online-boards-full"]')).toBe(
        "You have 10 online boards. Finish or leave one first.",
      );
    }
    await playOn(A, B, names[0] as string, RUY.slice(0, 2), A);
    await playOn(A, B, names[9] as string, QUEENS.slice(0, 2), B);
    await expectSameBoard(A, B, names[0] as string);
    await expectSameBoard(A, B, names[9] as string);
    expect(await boardIds(A)).toHaveLength(10);
  }, 420_000);
});
