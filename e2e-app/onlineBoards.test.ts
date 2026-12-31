/**
 * Several online boards between real apps (docs/online-multi-game-plan.md §16,
 * flows E1 to E11, E14, E15, a code waiting through a restart, and E16 for Parallel view): the online-test build, each app through its own
 * chaos proxy to a local relay in `wrangler dev`, new apps on new data folders
 * for each test (e2e-app/online.ts). Boards are told apart by their names: the
 * code's first group, the same on both apps.
 *
 * Run with `pnpm e2e:online` (it builds the online-test app first).
 */
import { join } from "node:path";
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { makeSquare } from "chessops/util";
import { afterEach, describe, expect, it } from "vitest";
import { closeWindowByTitle } from "../scripts/online/x11.mjs";
import { clickButton, moves, playMove, text } from "./driver";
import {
  boardIds,
  boardState,
  chooseSegment,
  clickTestId,
  connectionLine,
  createGame,
  exists,
  expectSameBoard,
  invoke,
  mainBoard,
  type Online,
  openChat,
  openOnline,
  restart,
  type Seat,
  sayInChat,
  showBoard,
  startBoard,
  startOnline,
  waitForChat,
  waitForMoves,
  waitForTestId,
  waitForText,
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

/** What a friend who types a code that no longer waits is told (src/features/online/messages.ts). */
const EXPECTED_GONE = "This code is not in use. Ask your friend for a new one.";

/** A seeded random number generator (mulberry32): a soak run can be replayed by its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The position after the moves a board shows (in SAN), by the rules of chess (chessops). */
function positionAfter(sans: string[]): Chess {
  const pos = Chess.default();
  for (const san of sans) {
    const move = parseSan(pos, san);
    if (!move) throw new Error(`${san} is not a move after ${sans.join(" ")}`);
    pos.play(move);
  }
  return pos;
}

/** A random legal move as [from, to]: no promotion and no castling (each asks more of the board). */
function randomMove(pos: Chess, random: () => number): [string, string] | null {
  const choices: [string, string][] = [];
  for (const [from, tos] of pos.allDests()) {
    const role = pos.board.get(from)?.role;
    for (const to of tos) {
      if (role === "pawn" && (to >> 3 === 7 || to >> 3 === 0)) continue;
      if (role === "king" && Math.abs((to & 7) - (from & 7)) > 1) continue;
      choices.push([makeSquare(from), makeSquare(to)]);
    }
  }
  return choices.length > 0 ? (choices[Math.floor(random() * choices.length)] as [string, string]) : null;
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

  it("E7: within seconds, a resignation on one board, a draw agreed on another, a rematch on a third: each result right and final on both apps; a fourth board untouched", async () => {
    online = await startOnline();
    const { A, B } = online;
    const [one, two, three, four] = [
      await startBoard(A, B),
      await startBoard(A, B),
      await startBoard(A, B),
      await startBoard(A, B),
    ] as [string, string, string, string];
    const lines: [string, Line][] = [
      [one, RUY],
      [two, QUEENS],
      [three, ENGLISH],
      [four, RUY],
    ];
    for (const [name, line] of lines) await playOn(A, B, name, line.slice(0, 2), A);
    const startedAt = Date.now();
    // B resigns on one.
    await Promise.all([showBoard(A.app, one), showBoard(B.app, one)]);
    await clickTestId(B.app, "online-resign");
    await clickTestId(B.app, "online-resign-confirm");
    // A offers a draw on two; B accepts.
    await Promise.all([showBoard(A.app, two), showBoard(B.app, two)]);
    await clickTestId(A.app, "online-offer-draw");
    await waitForTestId(B.app, "online-draw-offer");
    await clickTestId(B.app, "online-draw-accept");
    // A resigns on three and asks for a rematch; B accepts: a new game there, colours swapped.
    await Promise.all([showBoard(A.app, three), showBoard(B.app, three)]);
    await clickTestId(A.app, "online-resign");
    await clickTestId(A.app, "online-resign-confirm");
    await clickTestId(A.app, "online-card-rematch");
    await clickTestId(B.app, "online-rematch-accept");
    expect(Date.now() - startedAt, "the three ends came within seconds").toBeLessThan(30_000);
    // Seen from board four: each small board says its result, the same way round on both apps.
    await Promise.all([showBoard(A.app, four), showBoard(B.app, four)]);
    await waitForState(A, one, "You won");
    await waitForState(B, one, "Your friend won");
    await waitForState(A, two, "Draw");
    await waitForState(B, two, "Draw");
    // The rematch on three: B plays White now, so it is B's move.
    await waitForState(A, three, "Friend's move");
    await waitForState(B, three, "Your move");
    // Board four untouched: its two moves, A to move, the game going on.
    expect(await moves(A.app)).toEqual(await moves(B.app));
    expect(await moves(A.app)).toHaveLength(2);
    await playOn(A, B, four, RUY.slice(2, 4), A);
    for (const [name] of lines) await expectSameBoard(A, B, name);
    // Final in Games on both apps: the two ended games and the one resigned before its rematch.
    type Row = { onlineGameId: string | null; status: string; result: string };
    const finished = async (seat: Seat) => {
      let results: string[] = [];
      await seat.app
        .waitUntil(
          async () => {
            const rows = (await invoke<Row[]>(seat.app, "games_list", { limit: 50, offset: 0 })) ?? [];
            results = rows
              .filter((r) => r.onlineGameId !== null && r.status === "finished")
              .map((r) => r.result)
              .sort();
            return results.length === 3;
          },
          { timeout: 20_000 },
        )
        .catch(() => undefined);
      return results;
    };
    // One: B resigned (A, White, won 1-0); two: drawn; three: A resigned (Black won 0-1).
    expect(await finished(A)).toEqual(["0-1", "1-0", "1/2-1/2"]);
    expect(await finished(B)).toEqual(["0-1", "1-0", "1/2-1/2"]);
  }, 300_000);

  it("E8: a flag falls on a board that is not the main board: its small board says so on both apps; the main board stays, and its game goes on", async () => {
    online = await startOnline();
    const { A, B } = online;
    // A one-minute board: the clocks run from White's first move; then it is A's (White's) move.
    const fast = await startBoard(A, B, "white", { minutes: 1, increment: 0 });
    await playOn(A, B, fast, RUY.slice(0, 2), A);
    // A ten-minute board, the main one on both apps from now on.
    const slow = await startBoard(A, B);
    await playOn(A, B, slow, QUEENS.slice(0, 2), A);
    // A's minute on the fast board runs out there (B's app claims it), while A plays on the slow one.
    await waitForState(A, fast, "Your friend won", 120_000);
    await waitForState(B, fast, "You won", 30_000);
    for (const seat of [A, B]) expect(await mainBoard(seat.app), seat.label).toBe(slow);
    await expectSameBoard(A, B, fast);
    await playOn(A, B, slow, QUEENS.slice(2, 4), A);
    await expectSameBoard(A, B, slow);
  }, 300_000);

  it("E10: A's window is closed with its close button with three boards going: it asks first, for all three; reopened, the three reconnect and go on", async () => {
    online = await startOnline();
    const { A, B } = online;
    const names = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)];
    const lines = [RUY, QUEENS, ENGLISH];
    for (const [i, name] of names.entries()) await playOn(A, B, name, (lines[i] as Line).slice(0, 2), A);
    // The close button (WM_DELETE_WINDOW): the app asks first, for its three games.
    expect(await closeWindowByTitle("8th Rank — A")).toBe(1);
    await waitForText(A.app, "online-close-confirm", "Leave your 3 online games? Your clocks keep running.");
    // Closed: the click ends the app, so WebDriver's session ends before it can answer.
    await clickTestId(A.app, "online-close-confirm-button").catch((err: unknown) => {
      if (!/invalid session id|session deleted|terminated/i.test(String(err))) throw err;
    });
    await waitForText(B.app, "online-connection", /Your friend is away/, 30_000);
    for (const name of names.slice(0, 2)) await waitForState(B, name, "Friend away");
    expect(await closeWindowByTitle("8th Rank — A")).toBe(0);
    // Opened again on the same data: back to the three games, each where it was.
    await restart(A);
    await waitForTestId(A.app, "online-return", 30_000);
    expect(await text(A.app, '[data-testid="online-return"]')).toContain(
      "Your 3 online games are still going",
    );
    await clickTestId(A.app, "online-return-button");
    await waitForTestId(A.app, "online-game", 30_000);
    expect((await boardIds(A)).map((g) => g.name)).toEqual(names);
    for (const [i, name] of names.entries()) await playOn(A, B, name, (lines[i] as Line).slice(2, 4), A);
    for (const name of names) await expectSameBoard(A, B, name);
  }, 300_000);

  it("E11: the board check fails on one board: only that board stops, saying why on both apps; the others go on", async () => {
    online = await startOnline();
    const { A, B } = online;
    const [one, two, three] = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)] as [
      string,
      string,
      string,
    ];
    await playOn(A, B, one, RUY.slice(0, 2), A);
    await playOn(A, B, two, QUEENS.slice(0, 2), A);
    await playOn(A, B, three, ENGLISH.slice(0, 2), A);
    // A test hook of the online-test build only: A's next move on board two claims a wrong board,
    // as a broken or changed app's would.
    const id = (await boardIds(A)).find((g) => g.name === two)?.id;
    expect(id, "A holds board two").toBeDefined();
    expect(await invoke(A.app, "online_test_corrupt_board", { id })).toBeNull();
    await Promise.all([showBoard(A.app, two), showBoard(B.app, two)]);
    await playMove(A.app, "c2", "c4");
    const title = "Your boards don't match: the game stops.";
    await waitForText(B.app, "online-mismatch", title, 30_000);
    await waitForText(A.app, "online-mismatch", title, 30_000);
    // A real mismatch is a bug worth hearing of: each app asks to send a report (not sent here).
    for (const seat of [A, B]) {
      await waitForText(seat.app, "error-report-dialog", "Something went wrong in Online", 30_000);
      await clickButton(seat.app, "Don't send");
      await seat.app.waitUntil(async () => !(await exists(seat.app, "error-report-dialog")), {
        timeout: 10_000,
        timeoutMsg: `${seat.label}'s report question did not go away`,
      });
    }
    await expectSameBoard(A, B, two);
    // The other two boards go on as before, and say board two stopped.
    await playOn(A, B, one, RUY.slice(2, 4), A);
    await playOn(A, B, three, ENGLISH.slice(2, 4), A);
    for (const name of [one, three]) await expectSameBoard(A, B, name);
    await waitForState(A, two, title);
    await waitForState(B, two, title);
  }, 300_000);

  it("E6: chat on two boards with the same friend at the same moment: each board's chat holds only its own lines; ending one leaves the other open", async () => {
    online = await startOnline();
    const { A, B } = online;
    const [one, two] = [await startBoard(A, B), await startBoard(A, B)] as [string, string];
    for (const name of [one, two]) {
      await Promise.all([showBoard(A.app, name), showBoard(B.app, name)]);
      await openChat(A.app, B.app);
    }
    // At the same moment: A writes on board one, B on board two.
    await Promise.all([showBoard(A.app, one), showBoard(B.app, two)]);
    await Promise.all([sayInChat(A.app, "On one, from A"), sayInChat(B.app, "On two, from B")]);
    await waitForChat(A.app, ["You: On one, from A"]);
    await waitForChat(B.app, ["You: On two, from B"]);
    // Each board's chat, on the other app, holds only its own line.
    await Promise.all([showBoard(A.app, two), showBoard(B.app, one)]);
    await waitForChat(A.app, ["Friend: On two, from B"]);
    await waitForChat(B.app, ["Friend: On one, from A"]);
    // A ends the chat on board one: closed there on both apps; board two's stays open on both.
    await showBoard(A.app, one);
    await clickTestId(A.app, "online-chat-end");
    for (const seat of [A, B]) await waitForTestId(seat.app, "online-chat-invite", 30_000);
    await Promise.all([showBoard(A.app, two), showBoard(B.app, two)]);
    for (const seat of [A, B]) await waitForTestId(seat.app, "online-chat-input", 30_000);
    await sayInChat(B.app, "Still here");
    await waitForChat(A.app, ["Friend: On two, from B", "Friend: Still here"]);
    for (const name of [one, two]) await expectSameBoard(A, B, name);
  }, 300_000);

  it("a code waiting for its friend when the app closes: after the restart it is gone, the friend who types it is told so, and the game goes on", async () => {
    online = await startOnline();
    const { A, B } = online;
    const game = await startBoard(A, B);
    await playOn(A, B, game, RUY.slice(0, 2), A);
    // A makes a second code and keeps it waiting.
    const code = await createGame(A.app);
    await clickButton(A.app, "Done");
    await waitForTestId(A.app, "online-waiting-codes");
    // A is closed and opened again.
    await restart(A);
    await waitForTestId(A.app, "online-return", 30_000);
    expect(await text(A.app, '[data-testid="online-return"]')).toContain("still going");
    await clickTestId(A.app, "online-return-button");
    await waitForTestId(A.app, "online-game", 30_000);
    // The code no longer waits: no list, only the game's board.
    expect(await exists(A.app, "online-waiting-codes")).toBe(false);
    expect((await boardIds(A)).map((g) => g.name)).toEqual([game]);
    // B types the code: told it cannot be used.
    await openOnline(B.app);
    await chooseSegment(B.app, "Create or join", "Join a game");
    const box = await B.app.$('[data-testid="online-code-input"]');
    await box.waitForDisplayed({ timeout: 10_000 });
    await box.setValue(code);
    await clickTestId(B.app, "online-find");
    const said = await waitForText(B.app, "online-join-ended", /./, 30_000);
    console.warn(`[real-app] a code given up by a closed app, typed by the friend: ${said}`);
    expect(said).toContain(EXPECTED_GONE);
    // The note offers Enter another code and the window's close button; Escape closes it.
    await B.app.keys("Escape");
    await B.app.waitUntil(async () => !(await exists(B.app, "online-join-ended")), {
      timeout: 10_000,
      timeoutMsg: "the Join window did not close",
    });
    // The game goes on.
    await playOn(A, B, game, RUY.slice(2, 4), A);
    await expectSameBoard(A, B, game);
  }, 300_000);

  it("E15: a soak: three apps, ten boards, random legal moves, single rooms cut at random; every board the same on both of its apps at the end", async () => {
    online = await startOnline({ third: true });
    const { A, B } = online;
    const C = online.C as Seat;
    const seed = Number(process.env.E2E_SOAK_SEED ?? 15);
    const steps = Number(process.env.E2E_SOAK_STEPS ?? 60);
    const random = mulberry32(seed);
    console.warn(`[real-app] soak: seed ${seed}, ${steps} steps`);
    // Ten boards: A–B four, A–C three, B–C three (the maker plays White).
    const boards: { name: string; white: Seat; black: Seat; plies: number; over: boolean }[] = [];
    for (const [white, black, count] of [
      [A, B, 4],
      [A, C, 3],
      [B, C, 3],
    ] as [Seat, Seat, number][]) {
      for (let i = 0; i < count; i++)
        boards.push({ name: await startBoard(white, black), white, black, plies: 0, over: false });
    }
    let cuts = 0;
    for (let step = 0; step < steps; step++) {
      const board = boards[Math.floor(random() * boards.length)] as (typeof boards)[number];
      if (board.over) continue;
      // Now and then one side's connection to this room only is cut for a few seconds.
      if (random() < 0.15) {
        const side = random() < 0.5 ? board.white : board.black;
        side.proxy.offline(2 + Math.floor(random() * 4), { room: board.name });
        cuts++;
      }
      await Promise.all([showBoard(board.white.app, board.name), showBoard(board.black.app, board.name)]);
      const pos = positionAfter(await moves(board.white.app));
      const move = pos.isEnd() ? null : randomMove(pos, random);
      if (!move) {
        board.over = true;
        continue;
      }
      const [mover, other] = pos.turn === "white" ? [board.white, board.black] : [board.black, board.white];
      await playMove(mover.app, move[0], move[1]);
      board.plies++;
      await waitForMoves(other.app, board.plies, 60_000);
    }
    console.warn(
      `[real-app] soak: ${boards.reduce((n, b) => n + b.plies, 0)} moves on ${boards.length} boards, ${cuts} rooms cut`,
    );
    expect(cuts, "rooms were cut along the way").toBeGreaterThan(0);
    // Every board: the same game on both of its apps, with exactly the moves played on it.
    for (const board of boards) {
      const log = await expectSameBoard(board.white, board.black, board.name, 60_000);
      expect(
        log.entries.filter((e) => (e.message as { type: string }).type === "move"),
        board.name,
      ).toHaveLength(board.plies);
    }
  }, 900_000);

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

  it("a single real click creates board three when Create moves as the pointer arrives", async () => {
    online = await startOnline();
    const { A, B } = online;
    const one = await startBoard(A, B);
    const two = await startBoard(A, B);
    // createGame clicks the colour last, then clickCreate moves the pointer onto Create.
    // Arm the shift on that colour click so an earlier pass over a Create button (a dialog
    // opening under a resting pointer, a path across it, a remounted form) cannot use it up.
    // Both listeners sit on document in the capture phase, so they follow whichever Create
    // node React renders.
    await A.app.execute(() => {
      const trace = { armed: false, shifts: 0, clicks: [] as string[], clickedShifted: false };
      let shifted: HTMLElement | undefined;
      const createIn = (event: Event) =>
        event.target instanceof Element
          ? (event.target.closest<HTMLElement>('[data-testid="online-create"]') ?? undefined)
          : undefined;
      document.addEventListener(
        "click",
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[aria-labelledby="online-color-label"]')
          )
            trace.armed = true;
          const button = createIn(event);
          if (!button) return;
          trace.clicks.push(event.isTrusted ? "trusted" : "synthetic");
          trace.clickedShifted = button === shifted;
        },
        true,
      );
      document.addEventListener(
        "pointerover",
        (event) => {
          const button = createIn(event);
          if (!trace.armed || shifted || !button) return;
          shifted = button;
          trace.shifts += 1;
          button.style.transform = "translateY(-60px)";
          requestAnimationFrame(() => requestAnimationFrame(() => button.style.removeProperty("transform")));
        },
        true,
      );
      Object.assign(window, { createTrace: trace });
    });
    const three = await startBoard(A, B);
    expect(await A.app.execute(() => (window as unknown as { createTrace: unknown }).createTrace)).toEqual({
      armed: true,
      shifts: 1,
      clicks: ["trusted"],
      clickedShifted: true,
    });
    // One click made exactly one new board, on both apps: none lost, none doubled.
    for (const seat of [A, B]) expect((await boardIds(seat)).map((g) => g.name)).toEqual([one, two, three]);
  }, 180_000);

  it("a single real click creates board three when Create has moved away from the resting pointer", async () => {
    online = await startOnline();
    const { A, B } = online;
    const one = await startBoard(A, B);
    const two = await startBoard(A, B);
    // As the pointer first arrives, Create moves 60 px up and stays there, so the
    // pointer is left where the button was (E7 on CI: a pointer that is no longer
    // over Create, and WebKitGTK sets :hover again only when the pointer moves).
    // The click must still be one real click on the button where it is now.
    await A.app.execute(() => {
      const trace = { armed: false, moved: 0, clicks: [] as string[] };
      const createIn = (event: Event) =>
        event.target instanceof Element
          ? (event.target.closest<HTMLElement>('[data-testid="online-create"]') ?? undefined)
          : undefined;
      document.addEventListener(
        "click",
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[aria-labelledby="online-color-label"]')
          )
            trace.armed = true;
          if (createIn(event)) trace.clicks.push(event.isTrusted ? "trusted" : "synthetic");
        },
        true,
      );
      document.addEventListener(
        "pointerover",
        (event) => {
          const button = createIn(event);
          if (!trace.armed || trace.moved || !button) return;
          trace.moved += 1;
          button.style.transform = "translateY(-60px)";
        },
        true,
      );
      Object.assign(window, { createTrace: trace });
    });
    const three = await startBoard(A, B);
    expect(await A.app.execute(() => (window as unknown as { createTrace: unknown }).createTrace)).toEqual({
      armed: true,
      moved: 1,
      clicks: ["trusted"],
    });
    for (const seat of [A, B]) expect((await boardIds(seat)).map((g) => g.name)).toEqual([one, two, three]);
  }, 180_000);

  it("a single real click creates a game when the dialog moves between press and release", async () => {
    online = await startOnline();
    const { A, B } = online;
    // On CI the same button moved down 29 px after pointerdown. A release at
    // the old coordinates hit the surrounding stack and the dialog stayed open.
    await A.app.execute(() => {
      const events: string[] = [];
      const record = (event: Event) => {
        const button =
          event.target instanceof Element && event.target.closest('[data-testid="online-create"]');
        if (!button) return;
        events.push(event.isTrusted ? event.type : "synthetic");
        if (event.type === "pointerdown") {
          const dialog = button.closest<HTMLElement>('[role="dialog"]');
          const top = button.getBoundingClientRect().top;
          if (dialog) dialog.style.translate = "0 29px";
          events.push(`moved ${Math.round(button.getBoundingClientRect().top - top)} px`);
        }
      };
      for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, record, true);
      Object.assign(window, { createEvents: events });
    });

    const name = await startBoard(A, B);
    expect(await A.app.execute(() => (window as unknown as { createEvents: string[] }).createEvents)).toEqual(
      ["pointerdown", "moved 29 px", "pointerup", "click"],
    );
    for (const seat of [A, B]) expect((await boardIds(seat)).map((g) => g.name)).toEqual([name]);
  }, 120_000);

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

  it("E16: Parallel view (#32): A sees its three boards side by side and plays on each there; B, on its main board, gets each move on its own board; the arrow keys step nothing; the same games on both apps", async () => {
    online = await startOnline();
    const { A, B } = online;
    const names = [await startBoard(A, B), await startBoard(A, B), await startBoard(A, B)];
    await (
      await A.app.$('//*[@data-testid="online-view-switch"]//label[normalize-space(.)="Parallel view"]')
    ).click();
    await waitForTestId(A.app, "online-parallel");
    expect(
      await A.app.execute(() =>
        [...document.querySelectorAll('[data-testid="online-tile-name"]')].map((n) => n.textContent),
      ),
    ).toEqual(names);
    const lines = [RUY.slice(0, 2), QUEENS.slice(0, 2), ENGLISH.slice(0, 2)];
    for (const [i, name] of names.entries()) {
      const [mine, reply] = lines[i] as Line;
      await tileMove(A, name, mine as [string, string]);
      await waitForTileState(A, name, "Friend's move");
      await showBoard(B.app, name);
      await waitForMoves(B.app, 1);
      await playMove(B.app, ...(reply as [string, string]));
      await waitForTileState(A, name, "Your move");
    }
    // Left and Home on A step through no game: each board stays at its live position.
    await A.app.keys(["ArrowLeft", "Home"]);
    for (const name of names) await waitForTileState(A, name, "Your move");
    if (process.env.E2E_APP_SHOTS)
      await A.app.saveScreenshot(join(process.env.E2E_APP_SHOTS, "parallel-view.png"));
    for (const [i, name] of names.entries()) {
      const log = await expectSameBoard(A, B, name);
      expect(log.entries.filter((e) => (e.message as { type: string }).type === "move")).toHaveLength(
        (lines[i] as Line).length,
      );
    }
  }, 300_000);
});

/** A tile of Parallel view, by its board's name (XPath). */
const tileOf = (name: string) =>
  `//*[@data-testid="online-tile"][.//*[@data-testid="online-tile-name" and normalize-space(.)="${name}"]]`;

/** What a tile says (its state in words, as a screen reader has it: "Your move" is drawn as a sign), by the board's name. */
async function tileState(seat: Seat, name: string): Promise<string> {
  const state = await seat.app.$(`${tileOf(name)}//*[@data-testid="online-tile-state"]`);
  return String(await state.getProperty("textContent")).trim();
}

async function waitForTileState(seat: Seat, name: string, words: string, timeout = 30_000): Promise<void> {
  let last = "";
  await seat.app
    .waitUntil(
      async () => {
        last = await tileState(seat, name).catch(() => "");
        return last === words;
      },
      { timeout },
    )
    .catch(() => {
      throw new Error(`${seat.label}'s tile ${name} never said "${words}"; it said "${last}"`);
    });
}

/** Plays a move on the tile of the board `name`, by clicking its two squares. */
async function tileMove(seat: Seat, name: string, [from, to]: [string, string]): Promise<void> {
  const board = await seat.app.$(`${tileOf(name)}//*[@data-testid="board"]`);
  const size = await board.getSize();
  const flipped = (await board.getAttribute("data-orientation")) === "black";
  for (const square of [from, to]) {
    const file = square.charCodeAt(0) - "a".charCodeAt(0);
    const rank = Number(square[1]) - 1;
    const [col, row] = [flipped ? 7 - file : file, flipped ? rank : 7 - rank];
    const cell = size.width / 8;
    await board.click({
      x: Math.round((col + 0.5) * cell - size.width / 2),
      y: Math.round((row + 0.5) * cell - size.height / 2),
    });
  }
}
