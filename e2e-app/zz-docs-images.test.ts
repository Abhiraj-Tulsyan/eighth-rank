/**
 * The README's pictures, taken from the real app with the real engine and, for
 * online games and Sessions, several apps on a local relay. Run on demand, with
 * no other real-app test running:
 *
 *   pnpm online:build
 *   DOCS_IMAGES=1 E2E_APP_ONLINE=1 pnpm e2e:app --no-build e2e-app/zz-docs-images.test.ts
 *
 * They go to docs/assets, or to the folder DOCS_IMAGES names. Look at each one
 * before committing it. The phone-*.png pictures are taken by hand in the
 * released Android app, and social-preview.png is drawn by hand.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { ONLINE_APP_BINARY } from "../scripts/online/build.mjs";
import {
  type App,
  AppDriver,
  clickButton,
  clickSquares,
  drawOnBoard,
  playMove,
  text,
  treeMoves,
} from "./driver";
import {
  clickStill,
  clickTestId,
  type Seat,
  sayInChat,
  showBoard,
  startBoard,
  startOnline,
  typeInto,
  waitForChat,
  waitForMoves,
  waitForTestId,
  waitForText,
} from "./online";

const wanted = process.env.DOCS_IMAGES;
const folder = wanted && existsSync(wanted) ? wanted : "docs/assets";
/** Twice as many pixels as the window's size, so the text stays sharp in the README. */
const SHARP = { GDK_SCALE: "2" };
const SIZE = [1248, 780] as const;

const driver = new AppDriver({ port: 4460, nativePort: 4461 }, ONLINE_APP_BINARY);
let single: App | undefined;
afterEach(async () => {
  const app = single;
  single = undefined;
  await driver.closeApp(app);
});

async function open(): Promise<App> {
  single = await driver.launchApp(undefined, true, SHARP);
  await single.setWindowSize(...SIZE);
  return single;
}

/** Saves the window once nothing moves any more: no tooltip, no notice, no menu highlight or piece on its way. */
async function picture(app: App, name: string) {
  await app.action("pointer").move({ x: 2, y: 2 }).perform();
  await app.waitUntil(() => app.execute(() => !document.querySelector(".mantine-Notification-root")), {
    timeout: 20_000,
    timeoutMsg: "a notice stayed on the screen",
  });
  await app.waitUntil(
    () =>
      app.execute(() =>
        document.getAnimations().every((a) => a.effect?.getComputedTiming().iterations === Infinity),
      ),
    { timeoutMsg: "something is still moving" },
  );
  await app.pause(400);
  await app.saveScreenshot(join(folder, `${name}.png`));
}

const menu = (app: App, name: string, nav = "Main") =>
  clickStill(app, `//nav[@aria-label="${nav}"]//a[normalize-space(.)="${name}"]`);

const press = (app: App, name: string) => clickStill(app, `//button[@aria-label="${name}"]`);

/** The mark on a square of the board ("blunder"), once the engine has judged the move. */
const marked = (app: App, square: string) =>
  app.waitUntil(
    () =>
      app.execute(
        (s: string) => !!document.querySelector(`[data-testid="board"] [data-quality][data-square="${s}"]`),
        square,
      ),
    { timeout: 60_000, timeoutMsg: `the move to ${square} was not judged` },
  );

/** The engine has finished the position shown, at the depth a new installation uses. */
const analysed = (app: App) =>
  app.waitUntil(
    () =>
      app.execute(
        () =>
          document.querySelector('[data-testid="engine-depth"]')?.textContent?.trim() === "depth 15" &&
          !document.querySelector(".mantine-Loader-root"),
      ),
    { timeout: 60_000, timeoutMsg: "the engine did not finish the position at depth 15" },
  );

type Line = [string, string][];
const ITALIAN: Line = [
  ["e2", "e4"],
  ["e7", "e5"],
  ["g1", "f3"],
  ["b8", "c6"],
  ["f1", "c4"],
  ["f8", "c5"],
  ["c2", "c3"],
  ["g8", "f6"],
];

describe.runIf(wanted && process.env.E2E_APP_ONLINE === "1")("README pictures", () => {
  it("the analysis board: a mistake explained, the safety view and the engine's lines, light and dark", async () => {
    const app = await open();
    await menu(app, "Analysis");
    await press(app, "Safety view");
    const line: Line = [
      ["e2", "e4"],
      ["e7", "e5"],
      ["d1", "h5"],
      ["b8", "c6"],
      ["f1", "c4"],
      ["g8", "f6"],
    ];
    // Each move is judged before the next one, as when someone plays through a game.
    for (const [from, to] of line) {
      await playMove(app, from, to, treeMoves);
      await marked(app, to);
    }
    await app.waitUntil(async () => (await text(app, "body")).includes("White can checkmate with Qxf7#"));
    await analysed(app);
    await picture(app, "screenshot-light");
    await menu(app, "Settings", "App");
    await clickStill(app, '//label[normalize-space(.)="Dark"]');
    await menu(app, "Analysis");
    await marked(app, "f6");
    await analysed(app);
    await picture(app, "screenshot-dark");
  }, 300_000);

  it("Learn: the knight's first step", async () => {
    const app = await open();
    await app.setWindowSize(SIZE[0], 860); // the menu with Learn open, without a scrollbar
    await menu(app, "Learn");
    await press(app, "The knight");
    await app.$('[data-testid="board"]').waitForDisplayed();
    await picture(app, "screenshot-learn-basics");
  }, 120_000);

  it("Puzzles: one to solve", async () => {
    const app = await open();
    await menu(app, "Puzzles");
    await app.$('[data-testid="puzzle-feedback"]').waitForDisplayed();
    await picture(app, "screenshot-puzzles");
  }, 120_000);

  it("Online: six games with three friends", async () => {
    const names = { A: "Asha", B: "Ravi", C: "Meera", D: "Kabir" };
    const env = { A: SHARP, B: {}, C: {}, D: {} };
    const { A, B, C, D } = await startOnline({ fourth: true, names, env });
    if (!C || !D) throw new Error("not every friend started");
    await A.app.setWindowSize(...SIZE);
    const games: { friend: Seat; name: string; white: boolean; line: Line }[] = [
      { friend: B, name: "Ravi", white: true, line: ITALIAN },
      {
        friend: C,
        name: "Meera",
        white: false,
        line: [
          ["d2", "d4"],
          ["d7", "d5"],
          ["c2", "c4"],
          ["e7", "e6"],
          ["b1", "c3"],
          ["g8", "f6"],
        ],
      },
      {
        friend: D,
        name: "Kabir",
        white: true,
        line: [
          ["c2", "c4"],
          ["e7", "e5"],
          ["b1", "c3"],
          ["g8", "f6"],
          ["g2", "g3"],
          ["d7", "d5"],
        ],
      },
      {
        friend: B,
        name: "Ravi 2",
        white: false,
        line: [
          ["e2", "e4"],
          ["c7", "c5"],
          ["g1", "f3"],
          ["d7", "d6"],
          ["d2", "d4"],
        ],
      },
      {
        friend: C,
        name: "Meera 2",
        white: true,
        line: [
          ["e2", "e4"],
          ["e7", "e6"],
          ["d2", "d4"],
          ["d7", "d5"],
          ["b1", "c3"],
        ],
      },
      {
        friend: D,
        name: "Kabir 2",
        white: false,
        line: [
          ["e2", "e4"],
          ["c7", "c6"],
          ["d2", "d4"],
          ["d7", "d5"],
          ["e4", "e5"],
        ],
      },
    ];
    let ravi = ""; // the first game's name on Ravi's own computer
    for (const { friend, name, white, line } of games) {
      const code = await startBoard(A, friend, white ? "white" : "black", "15+10");
      await clickTestId(A.app, "online-rename-board");
      const input = await A.app.$('[data-testid="online-rename-input"]');
      await input.waitForDisplayed();
      await typeInto(A.app, input, name);
      await clickTestId(A.app, "online-rename-save");
      await input.waitForExist({ reverse: true });
      await waitForText(A.app, "online-board-name", name);
      for (const [i, [from, to]] of line.entries()) {
        const mine = (i % 2 === 0) === white;
        await playMove(mine ? A.app : friend.app, from, to);
        await waitForMoves(mine ? friend.app : A.app, i + 1);
      }
      ravi ||= code;
    }
    await showBoard(A.app, "Ravi");
    await showBoard(B.app, ravi);
    await clickTestId(A.app, "online-chat-invite");
    await clickTestId(B.app, "online-chat-accept");
    await sayInChat(A.app, "Good luck, Ravi!");
    await sayInChat(B.app, "You too. I know this one 🙂");
    await waitForChat(A.app, ["You: Good luck, Ravi!", "Friend: You too. I know this one 🙂"]);
    await picture(A.app, "screenshot-online-friends");
    await A.app.setWindowSize(SIZE[0], 1060); // room for six boards
    await clickStill(
      A.app,
      '//*[@data-testid="online-view-switch"]//label[normalize-space(.)="Parallel view"]',
    );
    await waitForTestId(A.app, "online-parallel");
    await picture(A.app, "screenshot-online-parallel");
  }, 400_000);

  it("Sessions: a shared game in Proper mode, then a puzzle", async () => {
    const names = { A: "Asha", B: "Ravi", C: "Meera", D: "Kabir" };
    const { A, B, C, D } = await startOnline({ fourth: true, names, env: { A: SHARP, B: SHARP } });
    if (!C || !D) throw new Error("not every student started");
    const [a, b, c, d] = [A.app, B.app, C.app, D.app];
    for (const app of [a, b]) await app.setWindowSize(...SIZE);
    for (const app of [a, b, c, d]) {
      await menu(app, "Sessions");
      await waitForTestId(app, "sessions-start");
    }
    await clickTestId(a, "session-start");
    await waitForTestId(a, "session-code-text");
    const code = await text(a, '[data-testid="session-code-text"]');
    await clickTestId(a, "session-done");
    for (const [i, app] of [b, c, d].entries()) {
      await app.$('[data-testid="session-code-input"]').setValue(code.replaceAll("-", ""));
      await clickTestId(app, "session-join");
      await waitForTestId(app, "session-follow");
      await waitForText(a, "session-count", `${i + 1} of 25`);
    }

    await clickStill(a, '//label[normalize-space(.)="Proper mode"]');
    await clickTestId(a, "session-control-1-white");
    await clickTestId(a, "session-control-2-black");
    for (const app of [b, c]) await waitForTestId(app, "session-owner-2-black");
    await press(a, "Top 3 moves");
    await press(a, "Share evaluation bar");
    await press(a, "Share move feedback");
    for (const [i, [from, to]] of ITALIAN.slice(0, 7).entries()) {
      await waitForText(a, "session-status", i % 2 === 0 ? "White to move" : "Black to move");
      await clickSquares(i % 2 === 0 ? b : c, from, to);
      await marked(a, to);
    }
    await a.waitUntil(async () => (await a.$$('[data-testid="session-candidate"]').length) === 3, {
      timeout: 30_000,
      timeoutMsg: "the teacher did not get three moves",
    });
    await picture(a, "session-access-teacher");

    await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
    await clickTestId(a, "round-create");
    await a.$('input[aria-label="FEN"]').setValue("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30");
    await clickButton(a, "Load");
    await clickButton(a, "Next: play the solution");
    await clickSquares(a, "d8", "d1");
    await clickSquares(a, "e3", "e1");
    await clickSquares(a, "d1", "e1");
    await clickTestId(a, "round-use");
    await clickTestId(a, "round-start");
    for (const app of [b, c, d]) await waitForTestId(app, "round-board");
    await clickSquares(b, "d8", "d1");
    await b.pause(1500); // White's answer
    await clickSquares(b, "d1", "e1");
    await waitForText(b, "round-feedback", "Puzzle solved");
    await clickSquares(c, "d8", "d7");
    await waitForText(c, "round-feedback", "Try again");
    await waitForText(a, "round-progress-1", "Solved");
    await picture(a, "session-puzzle-teacher");
    await clickTestId(a, "round-end");
    await clickTestId(a, "round-reveal");
    for (const app of [a, b]) await waitForText(app, "round-line", "Starting position");
    await drawOnBoard(a, "d8", "d1");
    await drawOnBoard(a, "g1");
    await b.waitUntil(() =>
      b.execute(() => document.querySelectorAll('svg.cg-shapes [stroke="#15781B"]').length === 2),
    );
    await picture(b, "session-puzzle-annotations");
  }, 400_000);
});
