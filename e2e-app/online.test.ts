/**
 * Online play between two real apps on one computer (docs/online-testing.md
 * §6.5): the online-test build twice (A and B), each through its own chaos
 * proxy to a local relay in `wrangler dev`. Each test gets a new relay, new
 * proxies and two new apps on new data folders (e2e-app/online.ts), and after
 * it the two apps' games are compared and no app or engine may be left.
 *
 * Run with `pnpm e2e:online` (builds the online-test app, then runs this file
 * headless). Skipped in `pnpm e2e:app`, which tests the normal build.
 */
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { closeWindowByTitle } from "../scripts/online/x11.mjs";
import { clickButton, moves, playMove, text } from "./driver";
import {
  type ClockEstimate,
  type ClockPair,
  chatLines,
  clickStill,
  clickTestId,
  clockChanges,
  clockEstimate,
  connectionLine,
  createGame,
  exists,
  expectSameGame,
  findGame,
  invoke,
  type Online,
  openChat,
  openOnline,
  pairClockTicks,
  playLine,
  recordClocks,
  restart,
  sayInChat,
  startGame,
  startOnline,
  testLog,
  typeInto,
  waitForChat,
  waitForMoves,
  waitForTestId,
  waitForText,
  wrongCodeFor,
} from "./online";

const ONLINE = process.env.E2E_APP_ONLINE === "1";

/** The Ruy Lopez to move 10 (a legal line, checked by the apps themselves as it is played). */
const RUY_LOPEZ: [string, string][] = [
  ["e2", "e4"],
  ["e7", "e5"],
  ["g1", "f3"],
  ["b8", "c6"],
  ["f1", "b5"],
  ["a7", "a6"],
  ["b5", "a4"],
  ["g8", "f6"],
  ["e1", "g1"],
  ["f8", "e7"],
  ["f1", "e1"],
  ["b7", "b5"],
  ["a4", "b3"],
  ["d7", "d6"],
  ["c2", "c3"],
  ["e8", "g8"],
  ["h2", "h3"],
  ["c6", "b8"],
  ["d2", "d4"],
  ["b8", "d7"],
];
const RUY_LOPEZ_SAN = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7"];

/** The Ruy Lopez on to move 14 (…11.Nbd2 Bb7 12.Bc2 Re8 13.Nf1 Bf8 14.Ng3 g6; legal, checked with chessops). */
const LONG_LINE: [string, string][] = [
  ...RUY_LOPEZ,
  ["b1", "d2"],
  ["c8", "b7"],
  ["b3", "c2"],
  ["f8", "e8"],
  ["d2", "f1"],
  ["e7", "f8"],
  ["f1", "g3"],
  ["g7", "g6"],
];

/** A stretch of the clock test: A's delay each way, the moves played on it, and White's and Black's think. */
interface Stretch {
  name: string;
  delayMs: number;
  plies: [number, number];
  think: [number, number];
}

/** Both apps' estimates and connection lines at one moment. */
interface Sample {
  at: number;
  ply: number;
  stretch: string;
  A: Partial<ClockEstimate> & { line: string };
  B: Partial<ClockEstimate> & { line: string };
}

let online: Online | undefined;

afterEach(async () => {
  const running = online;
  online = undefined;
  if (!running) return;
  try {
    // Whatever the flow did, the two apps end it showing the same game.
    for (const seat of [running.A, running.B]) seat.proxy.clear();
    await expectSameGame(running);
  } finally {
    await running.stop();
  }
}, 120_000);

describe.runIf(ONLINE)("online play between two real apps", () => {
  it("two apps run side by side, each through its own proxy to one relay", async () => {
    online = await startOnline();
    const { A, B } = online;
    expect(A.home).not.toBe(B.home);
    for (const seat of [A, B]) {
      expect(await text(seat.app, '[data-testid="engine-status"]')).toMatch(/ready$/);
      expect(seat.binary).toMatch(/eighth-rank(\.exe)?$/);
    }
  });

  it("create, join and play ten moves: both move lists are the same", async () => {
    online = await startOnline();
    const { A, B } = online;
    const code = await createGame(A.app, { time: "10+0", color: "white" });
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(await findGame(B.app, code)).toContain("10+0, you play Black");
    await clickTestId(B.app, "online-join");
    await Promise.all([waitForTestId(A.app, "online-game"), waitForTestId(B.app, "online-game")]);
    await playLine(online, RUY_LOPEZ);
    const played = await expectSameGame(online);
    expect(played).toHaveLength(20);
    expect(played.slice(0, 10)).toEqual(RUY_LOPEZ_SAN);
    expect(await connectionLine(A.app)).toMatch(/^Connected/);
    // The last move (Black's) has reached White's app.
    await waitForText(B.app, "online-sending", "Your friend's app has your move");
  }, 120_000);

  it("names (0.8.4): each app shows its friend by the name the friend gave; a new name reaches the friend at once", async () => {
    online = await startOnline({ names: { A: "Asha", B: "  Ravi   Kumar " } });
    const { A, B } = online;
    const code = await createGame(A.app, { time: "10+0", color: "white" });
    await findGame(B.app, code);
    // The invitation names the game once A's app sent the name (right after the two hellos).
    await waitForText(B.app, "online-invitation", "Asha's game: 10+0, you play Black");
    await clickTestId(B.app, "online-join");
    await Promise.all([waitForTestId(A.app, "online-game"), waitForTestId(B.app, "online-game")]);
    // By the board, each app's friend by name (cleaned as both apps show it).
    await waitForText(A.app, "clock-black", "Ravi Kumar");
    await waitForText(B.app, "clock-white", "Asha");
    // A's player changes the name in Settings (the window tells Rust): B's board says it at once.
    await invoke(A.app, "online_my_name", { name: "Asha Rao" });
    await waitForText(B.app, "clock-white", "Asha Rao");
    await playLine(online, RUY_LOPEZ.slice(0, 2));
  }, 120_000);

  it("Left, Right, Home and End step through an online game's moves in the real app (#29)", async () => {
    online = await startOnline();
    const { A } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 4));
    const enabled = async (label: string) => (await A.app.$(`[aria-label="${label}"]`)).isEnabled();
    expect(await enabled("Forward")).toBe(false); // the live position
    await A.app.keys("ArrowLeft");
    await A.app.waitUntil(() => enabled("Forward"), { timeout: 5_000, timeoutMsg: "Left did not step back" });
    await A.app.keys("Home");
    await A.app.waitUntil(async () => !(await enabled("First move")), {
      timeout: 5_000,
      timeoutMsg: "Home did not go to the start",
    });
    await A.app.keys("ArrowRight");
    await A.app.waitUntil(() => enabled("First move"), {
      timeout: 5_000,
      timeoutMsg: "Right did not step on",
    });
    await A.app.keys("End");
    await A.app.waitUntil(async () => !(await enabled("Forward")), {
      timeout: 5_000,
      timeoutMsg: "End did not go back to the game",
    });
  }, 120_000);

  it("A's connection is cut mid-move, after and before the relay has it: no move is lost or doubled", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 4));
    // After send: the relay stamps A's move and passes it on, but A's connection ends before the receipt.
    A.proxy.cut("after-send");
    await playMove(A.app, ...(RUY_LOPEZ[4] as [string, string]));
    await waitForMoves(B.app, 5);
    expect(A.proxy.status().counters.cuts).toBe(1);
    // A noticed and came back on a new connection.
    await A.app.waitUntil(async () => A.proxy.status().counters.connections >= 2, {
      timeout: 30_000,
      timeoutMsg: "A never reconnected after the cut",
    });
    await waitForText(A.app, "online-connection", /^Connected/, 30_000);
    await playLine(online, RUY_LOPEZ.slice(5, 6));
    // Before send: A's move never reaches the relay; A sends it again once it is back.
    A.proxy.cut("before-send");
    await playMove(A.app, ...(RUY_LOPEZ[6] as [string, string]));
    await waitForMoves(B.app, 7);
    expect(A.proxy.status().counters.cuts).toBe(2);
    await playLine(online, RUY_LOPEZ.slice(7, 10));
    const played = await expectSameGame(online);
    expect(played).toEqual(RUY_LOPEZ_SAN);
  }, 120_000);

  it("A is offline for 30 s on B's move: B sees A away, A comes back, the game goes on", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 3)); // B (Black) to move
    A.proxy.offline(30);
    await waitForText(B.app, "online-connection", /Your friend is away \(0:\d\d\)/, 20_000);
    await waitForText(A.app, "online-connection", "Reconnecting…", 20_000);
    // B moves while A is away: the relay cannot deliver it yet.
    await playMove(B.app, ...(RUY_LOPEZ[3] as [string, string]));
    await waitForText(B.app, "online-sending", "Your friend is away", 10_000);
    expect((await moves(A.app)).length).toBe(3);
    // Back after 30 s: A reconnects by itself and gets B's move.
    await waitForMoves(A.app, 4, 60_000);
    await waitForText(A.app, "online-connection", /^Connected/, 30_000);
    await waitForText(B.app, "online-connection", /^Connected/, 30_000);
    await playLine(online, RUY_LOPEZ.slice(4, 8));
    expect(await expectSameGame(online)).toEqual(RUY_LOPEZ_SAN.slice(0, 8));
  }, 180_000);

  it("app B is closed mid-game and opened again: it offers the game back, and it goes on", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 4)); // White (A) to move
    await restart(B);
    await waitForTestId(B.app, "online-return", 30_000);
    expect(await text(B.app, '[data-testid="online-return"]')).toContain("Your online game is still going");
    await clickTestId(B.app, "online-return-button");
    await waitForTestId(B.app, "online-game");
    await waitForMoves(B.app, 4);
    await playLine(online, RUY_LOPEZ.slice(4, 10));
    expect(await expectSameGame(online)).toEqual(RUY_LOPEZ_SAN);
    expect(await exists(A.app, "online-ended")).toBe(false);
  }, 180_000);

  it.runIf(process.platform === "linux")(
    "B's window is closed with its close button mid-game: it asks first, and reopened the game goes on",
    async () => {
      online = await startOnline();
      const { A, B } = online;
      await startGame(online);
      await playLine(online, RUY_LOPEZ.slice(0, 4));
      // The close button (WM_DELETE_WINDOW): the app asks before it closes; Stay keeps the game.
      // (The dialog's root stays in the page once shown: its buttons say whether it is open.)
      const stay = () => B.app.$('[data-testid="online-close-stay"]');
      expect(await closeWindowByTitle("8th Rank — B")).toBe(1);
      await clickTestId(B.app, "online-close-stay");
      await B.app.waitUntil(async () => !(await (await stay()).isDisplayed()), {
        timeout: 10_000,
        timeoutMsg: "the question did not go away after Stay",
      });
      await playLine(online, RUY_LOPEZ.slice(4, 6));
      // Asked again, and this time it closes.
      expect(await closeWindowByTitle("8th Rank — B")).toBe(1);
      // The click closes the app, so WebDriver's session ends before it can answer.
      await clickTestId(B.app, "online-close-confirm-button").catch((err: unknown) => {
        if (!/invalid session id|session deleted|terminated/i.test(String(err))) throw err;
      });
      await waitForText(A.app, "online-connection", /Your friend is away/, 30_000);
      expect(await closeWindowByTitle("8th Rank — B")).toBe(0);
      // Opened again on the same data: back to the game.
      await restart(B);
      await waitForTestId(B.app, "online-return", 30_000);
      await clickTestId(B.app, "online-return-button");
      await waitForTestId(B.app, "online-game");
      await waitForMoves(B.app, 6);
      await playLine(online, RUY_LOPEZ.slice(6, 10));
      expect(await expectSameGame(online)).toEqual(RUY_LOPEZ_SAN);
    },
    180_000,
  );

  it("a draw offered and accepted, a rematch with the colours swapped, then a resignation", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 4));
    // Draw: A offers, B accepts.
    await clickTestId(A.app, "online-offer-draw");
    await waitForTestId(A.app, "online-your-offer");
    await waitForTestId(B.app, "online-draw-offer");
    await clickTestId(B.app, "online-draw-accept");
    await waitForText(A.app, "online-result", /^Draw: .*½-½/);
    await waitForText(B.app, "online-result", /^Draw: .*½-½/);
    await expectSameGame(online);
    // Rematch: A asks, B accepts; A now plays Black.
    await clickTestId(A.app, "online-card-rematch");
    await waitForTestId(B.app, "online-rematch-offer");
    await clickTestId(B.app, "online-rematch-accept");
    await A.app.waitUntil(
      async () => (await moves(A.app)).length === 0 && (await moves(B.app)).length === 0,
      {
        timeout: 30_000,
        timeoutMsg: "the rematch did not start",
      },
    );
    expect(await A.app.$('[data-testid="board"]').getAttribute("data-orientation")).toBe("black");
    await playLine(online, RUY_LOPEZ.slice(0, 2), "B");
    // Resign: B (White now) resigns; A wins.
    await clickTestId(B.app, "online-resign");
    await clickTestId(B.app, "online-resign-confirm");
    await waitForText(A.app, "online-result", /^You won!: Your friend resigned · 0-1/);
    await waitForText(B.app, "online-result", /^Your friend won: You resigned · 0-1/);
  }, 180_000);

  it("each game has one Games row on each app, under the same online game id on both: through a restart and a rematch", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 4));
    // B is closed mid-game and opened again: its row must be found again, never doubled.
    await restart(B);
    await waitForTestId(B.app, "online-return", 30_000);
    await clickTestId(B.app, "online-return-button");
    await waitForTestId(B.app, "online-game");
    await waitForMoves(B.app, 4);
    await playLine(online, RUY_LOPEZ.slice(4, 6));
    await clickTestId(A.app, "online-offer-draw");
    await waitForTestId(B.app, "online-draw-offer");
    await clickTestId(B.app, "online-draw-accept");
    await waitForText(A.app, "online-result", /^Draw: .*½-½/);
    await waitForText(B.app, "online-result", /^Draw: .*½-½/);
    // The rematch is another game: a row of its own.
    await clickTestId(A.app, "online-card-rematch");
    await waitForTestId(B.app, "online-rematch-offer");
    await clickTestId(B.app, "online-rematch-accept");
    await A.app.waitUntil(async () => (await moves(A.app)).length === 0, {
      timeout: 30_000,
      timeoutMsg: "the rematch did not start",
    });
    await playLine(online, RUY_LOPEZ.slice(0, 2), "B");
    await clickTestId(B.app, "online-resign");
    await clickTestId(B.app, "online-resign-confirm");
    await waitForText(A.app, "online-result", /0-1/);
    type Row = {
      id: string;
      onlineGameId: string | null;
      status: string;
      result: string;
      plyCount: number;
      name: string | null;
      updatedAt: number;
    };
    const onlineRows = async (seat: typeof A) => {
      let rows: Row[] = [];
      // Saving follows the game by a moment: wait for both games' last state.
      await seat.app.waitUntil(
        async () => {
          rows = ((await invoke<Row[]>(seat.app, "games_list", { limit: 50, offset: 0 })) ?? []).filter(
            (r) => r.onlineGameId !== null,
          );
          return rows.length >= 2 && rows.every((r) => r.status === "finished");
        },
        { timeout: 20_000, timeoutMsg: "the two games were not saved finished" },
      );
      return new Map(rows.map((r) => [r.onlineGameId as string, r]));
    };
    const [a, b] = [await onlineRows(A), await onlineRows(B)];
    // Exactly one row per game on each app, and the same two ids on both.
    expect(a.size).toBe(2);
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
    for (const [id, row] of a) {
      expect(id).toMatch(/^[0-9a-f]{32}$/);
      const theirs = b.get(id);
      expect([theirs?.result, theirs?.plyCount]).toEqual([row.result, row.plyCount]);
    }
    expect([...a.values()].map((r) => [r.result, r.plyCount]).sort()).toEqual([
      ["0-1", 2],
      ["1/2-1/2", 6],
    ]);
    // Each game has its board's name (only this computer knows it; by default the code's first
    // group, the same on both apps).
    const named = (rows: Map<string, Row>) => [...new Set([...rows.values()].map((r) => r.name))];
    const before = named(a)[0] as string;
    expect(named(a)).toEqual([expect.stringMatching(/^[0-9A-Z]{4}$/)]);
    expect(named(b)).toEqual([before]);
    // A renames its board with the pencil: both its games take the new name, in A only, and keep
    // when they were played.
    await clickStill(A.app, '[aria-label="Rename this board"]', "the pencil");
    await typeInto(A.app, await A.app.$('[data-testid="online-rename"] input'), "Tuesday blitz");
    await clickButton(A.app, "Save");
    let renamed = a;
    await A.app.waitUntil(
      async () => {
        renamed = await onlineRows(A);
        return named(renamed)[0] === "Tuesday blitz" && named(renamed).length === 1;
      },
      { timeout: 20_000, timeoutMsg: "A's games did not take the board's new name" },
    );
    for (const [id, row] of a) expect(renamed.get(id)?.updatedAt).toBe(row.updatedAt);
    expect(named(await onlineRows(B))).toEqual([before]);
    // The real database finds them by the name, by a piece of an online game id, or by a game id.
    const found = async (seat: typeof A, search: string) =>
      ((await invoke<Row[]>(seat.app, "games_list", { limit: 50, offset: 0, search })) ?? [])
        .map((r) => r.id)
        .sort();
    expect(await found(A, "tuesday")).toEqual([...renamed.values()].map((r) => r.id).sort());
    expect(await found(B, "tuesday")).toEqual([]);
    const [someId, someRow] = [...renamed][0] as [string, Row];
    expect(await found(A, someId.slice(8, 20))).toEqual([someRow.id]);
    expect(await found(B, someId.slice(8, 20))).toEqual([(b.get(someId) as Row).id]);
    expect(await found(A, someRow.id)).toEqual([someRow.id]);
    // Through the real app's IPC: an older save never undoes the newer one, and the plain
    // save never takes an online game.
    const [drawId, drawRow] = [...a].find(([, r]) => r.result === "1/2-1/2") as [string, Row];
    const older = {
      id: null,
      status: "in_progress",
      mode: "two_player",
      white: "You",
      black: "Friend",
      engineSetupJson:
        '{"opponent":"online","timeControl":{"minutes":5,"increment":3},"color":"white","protocol":2}',
      startFen: null,
      pgn: "1. e4 e5 *",
      result: "*",
      termination: null,
      plyCount: 2,
    };
    const [board] = (await invoke<{ id: string }[]>(A.app, "online_games")) ?? [];
    expect(
      await invoke(A.app, "games_save_online", {
        input: older,
        onlineGameId: drawId,
        board: board?.id,
        name: "Tuesday blitz",
      }),
    ).toBe(drawRow.id);
    expect((await onlineRows(A)).get(drawId)).toMatchObject({ status: "finished", plyCount: 6 });
    await expect(invoke(A.app, "games_save", { input: older })).rejects.toThrow(/online game id/);
    expect((await onlineRows(A)).size).toBe(2);
  }, 240_000);

  it("a flag falls while A's connection is slow: both apps agree A lost on time", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online, { time: { minutes: 1, increment: 0 } });
    A.proxy.set({ both: { delayMs: 800, jitterMs: 100 } });
    await playLine(online, RUY_LOPEZ.slice(0, 2)); // White's clock (A) runs now; A never moves again
    await waitForText(B.app, "online-result", /^You won!: Your friend ran out of time · 0-1/, 120_000);
    await waitForText(A.app, "online-result", /^Your friend won: You ran out of time · 0-1/, 60_000);
  }, 240_000);

  it("A's link turns slow (800 ms, then 3 s each way) and normal again: both apps draw the same running clocks", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online, { time: { minutes: 10, increment: 5 } });
    await Promise.all([recordClocks(A.app), recordClocks(B.app)]);
    // The owner's test (docs/online-play.md §6): A (White) is slowed in stretches; Black (B) thinks
    // long enough on a slow link for A to draw B's clock for a few seconds, and A's frames go out
    // again before B's acknowledgement comes. Every second both apps' estimates are read.
    const normalAgain: Stretch = { name: "normal again", delayMs: 0, plies: [22, 28], think: [3_000, 3_000] };
    const stretches: Stretch[] = [
      { name: "normal", delayMs: 0, plies: [0, 4], think: [3_000, 3_000] },
      { name: "800 ms each way", delayMs: 800, plies: [4, 12], think: [3_000, 5_000] },
      { name: "3 s each way", delayMs: 3_000, plies: [12, 22], think: [3_000, 8_000] },
      normalAgain,
    ];
    const samples: Sample[] = [];
    let ply = 0;
    const sample = async (stretch: Stretch) => {
      const [ea, eb, la, lb] = await Promise.all([
        clockEstimate(A),
        clockEstimate(B),
        connectionLine(A.app),
        connectionLine(B.app),
      ]);
      samples.push({
        at: Date.now(),
        ply,
        stretch: stretch.name,
        A: { ...ea, line: la },
        B: { ...eb, line: lb },
      });
    };
    const think = async (stretch: Stretch, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        await sample(stretch);
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(1_000, end - Date.now()))));
      }
    };
    for (const stretch of stretches) {
      A.proxy.set({ both: { delayMs: stretch.delayMs } });
      for (; ply < stretch.plies[1]; ply++) {
        const [mover, other] = ply % 2 === 0 ? [A, B] : [B, A];
        await think(stretch, ply % 2 === 0 ? stretch.think[0] : stretch.think[1]);
        await playMove(mover.app, ...(LONG_LINE[ply] as [string, string]));
        await waitForMoves(other.app, ply + 1, 30_000);
      }
      await sample(stretch);
    }
    await think(normalAgain, 3_000);
    const [changesA, changesB, estimateA, estimateB] = await Promise.all([
      clockChanges(A.app),
      clockChanges(B.app),
      clockEstimate(A),
      clockEstimate(B),
    ]);
    const pairs = pairClockTicks(changesA, changesB);
    if (process.env.ONLINE_CLOCK_REPORT) {
      const report = {
        stretches,
        samples,
        pairs,
        changesA,
        changesB,
        traceA: estimateA?.trace,
        traceB: estimateB?.trace,
      };
      writeFileSync(process.env.ONLINE_CLOCK_REPORT, JSON.stringify(report, null, 1));
    }
    // The clock running while move `plies` is to be played belongs to the stretch that move is played in.
    const stretchOf = (p: ClockPair) => stretches.find((s) => p.plies >= s.plies[0] && p.plies < s.plies[1]);
    const range = (d: number[]) =>
      d.length ? `${Math.min(...d)}…${Math.max(...d)} ms (${d.length})` : "none";
    for (const stretch of stretches) {
      const of = (color: string) => pairs.filter((p) => p.color === color && stretchOf(p) === stretch);
      const friend = of("black").map((p) => p.diff);
      // A's own clock from A's third turn on the link: its frames sent on it have measured the way up.
      const own = of("white").filter((p) => p.plies >= stretch.plies[0] + 4);
      // H16: A's own clock runs from its turn (the way down after the stamp), or earlier by the way
      // up beyond the 0.5 s allowance; B draws it from the stamp.
      const up = stretch.delayMs;
      const expected = Math.min(up, 500 - up);
      const lines = samples.filter((s) => s.stretch === stretch.name);
      console.warn(
        `[online clocks] ${stretch.name}: your friend's clock, A − B: ${range(friend)}; ` +
          `A's own clock, A − B: ${range(own.map((p) => p.diff))} (H16: ${expected}); ` +
          `A's line at the end: ${lines.at(-1)?.A.line}`,
      );
      // The friend's clock as A draws it agrees with B's own within 0.5 s at every tick.
      expect(friend.length, `ticks of B's clock compared (${stretch.name})`).toBeGreaterThan(0);
      for (const d of friend)
        expect(Math.abs(d), `B's clock on A − on B (${stretch.name})`).toBeLessThanOrEqual(500);
      // A's own clock: what the relay will charge, within 0.5 s (the way up itself varies: one
      // frame of 3 s each way once took 3.25 s, and A's clock counted that).
      if (stretch.plies[1] - stretch.plies[0] >= 6) {
        expect(own.length, `ticks of A's clock compared (${stretch.name})`).toBeGreaterThan(0);
        for (const p of own)
          expect(Math.abs(p.diff - expected), `A's own clock (${stretch.name})`).toBeLessThanOrEqual(500);
      }
      // The connection line follows the link within two of A's frames.
      const last = lines.at(-1)?.A;
      const rtt = 2 * stretch.delayMs;
      expect(last?.latencyMs ?? -1, `A's round trip (${stretch.name})`).toBeGreaterThanOrEqual(rtt);
      expect(last?.latencyMs ?? Infinity, `A's round trip (${stretch.name})`).toBeLessThanOrEqual(rtt + 150);
      expect(last?.line).toMatch(rtt > 800 ? /^Slow connection · \d+ ms$/ : /^Connected · \d+ ms$/);
    }
    // Both apps run on this computer, as the relay does: their estimates of the relay's clock agree.
    for (const s of samples) {
      if (s.A.offsetMs == null || s.B.offsetMs == null) continue;
      expect(Math.abs(s.A.offsetMs - s.B.offsetMs), `the two estimates at ${s.at}`).toBeLessThanOrEqual(50);
    }
    const measuredNothing = (estimateA?.trace ?? []).filter((t) => !t.clean).length;
    console.warn(
      `[online clocks] A's receipts that measured nothing (resends, frames or syncs sent twice): ${measuredNothing}`,
    );
  }, 420_000);

  it("chat asks first: an invitation declined, one accepted, then ended for both by either side", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    // Nothing to type in before both agreed.
    await waitForTestId(A.app, "online-chat-invite", 30_000);
    expect(await exists(A.app, "online-chat-input")).toBe(false);
    // Declined: A is told, nothing opens.
    await clickTestId(A.app, "online-chat-invite");
    await waitForText(B.app, "online-chat-invited", "Your friend wants to chat.", 30_000);
    await clickTestId(B.app, "online-chat-decline");
    await waitForText(A.app, "online-chat-notice", "Your friend declined.", 30_000);
    expect(await exists(B.app, "online-chat-input")).toBe(false);
    await clickTestId(A.app, "online-chat-dismiss");
    // B invites, A accepts: chat goes both ways.
    await openChat(B.app, A.app);
    await sayInChat(B.app, "thanks for accepting");
    await waitForChat(A.app, ["Friend: thanks for accepting"]);
    await sayInChat(A.app, "hello B");
    await waitForChat(B.app, ["You: thanks for accepting", "Friend: hello B"]);
    // A ends it: both closed, both told; the box is gone on both.
    await clickTestId(A.app, "online-chat-end");
    for (const app of [A.app, B.app]) {
      await waitForText(app, "online-chat-notice", "Chat ended.", 30_000);
      await app.waitUntil(async () => !(await exists(app, "online-chat-input")), {
        timeout: 10_000,
        timeoutMsg: "the chat box stayed after the chat ended",
      });
    }
    // Either can invite again.
    await openChat(A.app, B.app);
    await sayInChat(A.app, "again");
    await waitForChat(B.app, ["You: thanks for accepting", "Friend: hello B", "Friend: again"]);
  }, 180_000);

  it("A and B chat during the game, through a dropped connection: each message once, in order, the game untouched", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 2));
    await openChat(A.app, B.app);
    const hello = "Hello from A, नमस्ते 👋";
    const markup = "<b>Hi A</b> https://example.org";
    await sayInChat(A.app, hello);
    await waitForChat(B.app, [`Friend: ${hello}`]);
    await sayInChat(B.app, markup);
    await waitForChat(A.app, [`You: ${hello}`, `Friend: ${markup}`]);
    // Plain text on the real WebKit too: no element made from the words, nothing to click.
    expect(
      await A.app.execute(
        () =>
          document.querySelectorAll('[data-testid="online-chat"] b, [data-testid="online-chat"] a').length,
      ),
    ).toBe(0);
    // A's line is cut before its next frame reaches the relay: the message waits, then goes once.
    await new Promise((done) => setTimeout(done, 1_100));
    A.proxy.cut("before-send");
    const down = "Sent while my line was down";
    await sayInChat(A.app, down);
    await waitForChat(B.app, [`Friend: ${hello}`, `You: ${markup}`, `Friend: ${down}`], 60_000);
    await waitForText(A.app, "online-connection", /^Connected/, 30_000);
    expect(A.proxy.status().counters.cuts).toBe(1);
    // The game goes on as if nothing had been said.
    await playLine(online, RUY_LOPEZ.slice(2, 6));
    // B ends the chat: A can no longer send, and both say so; the game goes on.
    await clickTestId(B.app, "online-chat-end");
    await waitForText(A.app, "online-chat-notice", "Chat ended.", 30_000);
    expect(await exists(A.app, "online-chat-input")).toBe(false);
    expect(await expectSameGame(online)).toEqual(RUY_LOPEZ_SAN.slice(0, 6));
    // Each message once, on both apps (kept in view after the end).
    expect(await chatLines(A.app)).toHaveLength(3);
    expect(await chatLines(B.app)).toHaveLength(3);
  }, 180_000);

  it("the board check: one app's move with a wrong board stops the game on both apps, saying why", async () => {
    online = await startOnline();
    const { A, B } = online;
    await startGame(online);
    await playLine(online, RUY_LOPEZ.slice(0, 2));
    // A test-only switch (the online-test build; never in a release, see
    // scripts/check-no-test-hooks.mjs): A's next move claims a wrong board,
    // as a broken or changed app's would.
    expect(await invoke(A.app, "online_test_corrupt_board")).toBeNull();
    await playLine(online, RUY_LOPEZ.slice(2, 3));
    const title = "Your boards don't match: the game stops.";
    for (const { app } of [A, B]) await waitForText(app, "online-mismatch", title, 30_000);
    expect(await expectSameGame(online)).toEqual(RUY_LOPEZ_SAN.slice(0, 3));

    // The hook corrupts A's logged move too. Both windows check that log, so
    // either can report first. Rust orders settled entries by stamp, seat and seq.
    const log = await testLog(A);
    expect(log?.settled).toBe(true);
    const first = log?.entries.find((entry) => (entry.message as { type: string }).type === "boardMismatch");
    expect(first?.stamp).toBeTypeOf("number");
    expect(first?.message).toMatchObject({ type: "boardMismatch", ply: 3, on: "move" });
    expect(["creator", "joiner"]).toContain(first?.by);
    for (const [seat, role] of [
      [A, "creator"],
      [B, "joiner"],
    ] as const) {
      const who = first?.by === role ? "This app" : "Your friend's app";
      await waitForText(
        seat.app,
        "online-mismatch",
        `${who} found a different position after 3 moves. The game is kept unfinished, with no winner.`,
      );
      expect(await exists(seat.app, "online-card-rematch")).toBe(false);
    }
  }, 180_000);

  it("a wrong code and a code nobody uses give the right messages", async () => {
    online = await startOnline();
    const { A, B } = online;
    const code = await createGame(A.app);
    await findGameExpectingEnd(B, wrongCodeFor(code));
    await waitForText(B.app, "online-join-ended", "That code did not work.");
    await waitForText(A.app, "online-new-code", "Someone entered a wrong code. Here is a new one.");
    const fresh = (await text(A.app, '[data-testid="online-code-text"]')).trim();
    expect(fresh).not.toBe(code);
    // The old code is burned: nobody waits behind it any more.
    await findGameExpectingEnd(B, code);
    await waitForText(B.app, "online-join-ended", "This code is not in use. Ask your friend for a new one.");
  }, 180_000);

  it("a reload while a code waits gives the code up: the friend is told, and no game starts unseen (#75)", async () => {
    online = await startOnline();
    const { A, B } = online;
    const code = await createGame(A.app);
    // F5 in A's window: the new page would never show this code again.
    await A.app.refresh();
    await waitForTestId(A.app, "engine-status");
    await findGameExpectingEnd(B, code);
    await waitForText(B.app, "online-join-ended", "This code is not in use. Ask your friend for a new one.");
    expect(await exists(A.app, "online-game")).toBe(false);
  }, 180_000);
});

/**
 * B types `code` and asks for the game, which ends with a message instead of
 * an invitation (the dialog is opened first, or brought back to the form after
 * the last message).
 */
async function findGameExpectingEnd(seat: Online["B"], code: string): Promise<void> {
  const app = seat.app;
  if (await exists(app, "online-join-ended")) {
    await clickButtonIn(app, "Enter another code", "Try again");
  } else {
    await openOnline(app);
    // Once it stops moving: a click while the dialog still opens can miss (it did, 2026-12-12).
    await clickStill(
      app,
      '//*[@aria-label="Create or join"]//label[normalize-space(.)="Join a game"]',
      "Join a game",
    );
  }
  const input = await app.$('[data-testid="online-code-input"]');
  await input.waitForDisplayed({ timeout: 10_000 });
  await input.clearValue();
  await input.setValue(code);
  await clickTestId(app, "online-find");
  await waitForTestId(app, "online-join-ended", 30_000);
}

/** Clicks the first of these buttons that is there. */
async function clickButtonIn(app: Online["B"]["app"], ...names: string[]): Promise<void> {
  for (const name of names) {
    const button = await app.$(`//button[normalize-space(.)="${name}"]`);
    if (await button.isExisting()) return button.click();
  }
  throw new Error(`none of these buttons is there: ${names.join(", ")}`);
}
