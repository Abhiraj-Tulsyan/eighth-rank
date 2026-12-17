/** Each test uses new data, new processes and a new local Worker. */
import { join as filePath } from "node:path";
import { describe, expect, it } from "vitest";
import { type App, clickSquares, drawOnBoard, text } from "./driver";
import {
  clickStill,
  clickTestId,
  exists,
  type Online,
  startOnline,
  waitForTestId,
  waitForText,
  wrongCodeFor,
} from "./online";

// Only touch the clipboard inside the test runner's private X server.
const privateClipboard =
  process.platform === "linux" &&
  !process.env.WAYLAND_DISPLAY &&
  !process.env.E2E_APP_ON_SCREEN &&
  process.env.XAUTHORITY?.includes("xvfb-run.");

async function shot(app: App, name: string) {
  const folder = process.env.E2E_APP_SESSION_SHOTS;
  if (!folder) return;
  // Wait for the tab highlight and any open drawer to reach their destinations.
  await app.waitUntil(() =>
    app.execute(
      () =>
        !document.querySelector('[aria-label="Session mode"]')?.getAnimations({ subtree: true }).length &&
        !document.querySelector('[role="dialog"]')?.getAnimations().length &&
        !document.querySelector('[aria-label="Scoreboard view"]')?.getAnimations({ subtree: true }).length,
    ),
  );
  await app.saveScreenshot(filePath(folder, `session-${name}.png`));
}
async function sessions(app: App) {
  await clickStill(app, '//nav[@aria-label="Main"]//a[normalize-space(.)="Sessions"]');
  await waitForTestId(app, "sessions-start");
}
async function teach(app: App) {
  await sessions(app);
  await clickTestId(app, "session-start");
  await waitForTestId(app, "session-code-text");
  const code = await text(app, '[data-testid="session-code-text"]');
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await shot(app, "code");
  if (privateClipboard) {
    await clickTestId(app, "session-copy-code");
    await waitForText(app, "session-copy-code", "Copied", 5000);
  }
  await clickTestId(app, "session-done");
  await app.$('[data-testid="session-done"]').waitForExist({ reverse: true });
  return code;
}
async function join(app: App, code: string) {
  const input = await app.$('[data-testid="session-code-input"]');
  await input.setValue(code.replaceAll("-", ""));
  await clickTestId(app, "session-join");
}
async function board(app: App, want: string) {
  const fen = () =>
    app.execute(() =>
      document
        .querySelector(
          '[data-testid="session-follow"], [data-testid="session-proper"], [data-testid="round-board"], [data-testid="board"][data-fen]',
        )
        ?.getAttribute("data-fen"),
    );
  await app.waitUntil(async () => (await fen()) === want, {
    timeout: 5000,
    timeoutMsg: `Board did not reach ${want}`,
  });
}
async function drawnSquares(app: App, piece: string) {
  return app.execute(
    (selector: string) =>
      Array.from(document.querySelectorAll(selector), (p) => (p as HTMLElement & { cgKey: string }).cgKey),
    `cg-board piece.${piece}:not(.fading)`,
  );
}
async function roster(app: App, names: string[], me = "Asha") {
  await waitForText(app, "session-count", `${names.length - 1} of 10`);
  const rows = await app.execute(() =>
    Array.from(document.querySelectorAll('[data-testid="session-person"]'), (p) => p.textContent),
  );
  expect(rows).toEqual(
    names.map((name, i) => name + (name === me ? "(Me)" : "") + (i === 0 ? "Teacher" : "")),
  );
}

async function studentLine(app: App, expected: string, current: string) {
  const list = await app.$('[data-testid="session-panel"] [aria-label="Moves"]');
  await list.waitForDisplayed({ timeout: 3500 });
  expect((await list.getText()).replace(/\s/g, "")).toBe(expected);
  expect(await list.$("[data-current]").getText()).toBe(current);
  expect(await list.$("button").isExisting()).toBe(false);
}
async function drawings(app: App, arrows: number, circles: number) {
  await app.waitUntil(
    async () =>
      app.execute(
        (lines: number, rings: number) =>
          document.querySelectorAll('svg.cg-shapes line[stroke="#15781B"]').length === lines &&
          document.querySelectorAll('svg.cg-shapes circle[stroke="#15781B"]').length === rings,
        arrows,
        circles,
      ),
    { timeout: 5000, timeoutMsg: `Expected ${arrows} green arrows and ${circles} green circles` },
  );
}

async function assignSides(online: Online) {
  if (!online.C) throw new Error("The second student did not start");
  const a = online.A.app,
    b = online.B.app,
    c = online.C.app;
  const code = await teach(a);
  for (const app of [b, c]) {
    await sessions(app);
    await join(app, code);
    await waitForTestId(app, "session-follow");
  }
  await sessionMode(a, "Proper");
  await waitForTestId(a, "session-control-2-black");
  await clickTestId(a, "session-control-1-white");
  await clickTestId(a, "session-control-2-black");
  for (const app of [b, c]) {
    await waitForTestId(app, "session-owner-1-white");
    await waitForTestId(app, "session-owner-2-black");
  }
  return { a, b, c, code };
}
async function sessionMode(app: App, mode: "Free" | "Proper") {
  await clickStill(app, `//label[normalize-space(.)="${mode} mode"]`);
}
const sessionFrames = (seat: Online["A"], dir: "up" | "down") =>
  seat.proxy.status().links[0]?.[dir].frames.bySize[592] ?? 0;
async function holdFirstMove(online: Online) {
  const { app, proxy } = online.B;
  const before = sessionFrames(online.B, "up");
  proxy.stall();
  await clickSquares(app, "e2", "e4");
  // Wait for a whole encrypted proposal. No guesses about network timing.
  await app.waitUntil(() => sessionFrames(online.B, "up") === before + 1, {
    timeout: 5000,
    timeoutMsg: "White did not send one proposal",
  });
  expect(proxy.status().links[0]?.up.waiting).toBeGreaterThan(0);
}
const opening = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
const kingsPawn = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR";
const sicilianAfterE4 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR";

async function setOpeningPuzzle(a: App) {
  await clickTestId(a, "round-create");
  await a.$('input[aria-label="FEN"]').setValue(`${opening} w KQkq - 0 1`);
  await clickStill(a, '//button[normalize-space(.)="Load"]');
  await clickStill(a, '//button[normalize-space(.)="Next: play the solution"]');
  await clickSquares(a, "e2", "e4");
  await clickTestId(a, "round-use");
  await clickTestId(a, "round-start");
}
async function checkPoints(app: App, expected: string[][]) {
  await app.$('[data-testid="round-results"]').waitForDisplayed({ timeout: 5000 });
  expect(
    await app.execute(() =>
      Array.from(document.querySelectorAll('[data-testid="round-results"] tbody tr'), (row) =>
        Array.from(
          row.querySelectorAll("td:first-child, td:nth-child(2), td:nth-last-child(2), td:last-child"),
          (cell) => cell.textContent,
        ),
      ),
    ),
  ).toEqual(expected);
}
async function details(app: App, seat: number) {
  return app.execute(
    (id: number) =>
      Array.from(
        document.querySelectorAll(`[data-testid="round-score-${id}"] td`),
        (cell) => cell.textContent,
      ),
    seat,
  );
}
async function closeResults(app: App) {
  await clickStill(app, '//button[@aria-label="Close results"]');
  await app.$('[data-testid="round-results"]').waitForExist({ reverse: true });
}
async function notice(app: App, phrase: string) {
  await app.waitUntil(async () => (await text(app, "body")).includes(phrase), {
    timeout: 3000,
    timeoutMsg: `Missing notice ${phrase}`,
  });
}

describe.runIf(process.env.E2E_APP_ONLINE === "1")("Teacher and student sessions", () => {
  it("keeps group chat and teacher replies separate through mute and unmute", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      const { a, b, c } = await assignSides(online);
      const input = (app: App) => app.$('[data-testid="session-chat-input"]');
      const close = async (app: App) => {
        await clickStill(app, '//button[@aria-label="Close chat"]');
        await app.$('[role="dialog"]').waitForExist({ reverse: true });
      };
      const post = async (app: App, message: string) => {
        await input(app).setValue(message);
        await clickTestId(app, "session-chat-send");
        await waitForText(app, "session-messages", message, 5000);
      };
      const group = async (app: App) => {
        await clickTestId(app, "chat-open-group");
        await waitForTestId(app, "session-chat-input");
      };
      for (const app of [a, b, c]) await group(app);
      await post(b, "Hello everyone");
      for (const app of [a, c]) await waitForText(app, "session-messages", "Hello everyone");
      expect(await text(a, '[data-testid="session-messages"]')).toBe("RaviHello everyone");
      // WebKitGTK treats Mantine's transparent switch input as hidden.
      const mute = '//label[normalize-space(.)="Mute group chat"]';
      await shot(a, "group-open");
      await clickStill(a, mute);
      for (const app of [b, c])
        await app.waitUntil(async () => !(await input(app).isEnabled()), { timeout: 5000 });
      await post(a, "Read this first");
      await waitForText(c, "session-messages", "Read this first");
      await shot(a, "group-muted");
      await close(b);
      expect(await exists(b, "chat-open-2")).toBe(false);
      await clickTestId(b, "chat-open-0");
      await post(b, "Private question");
      await close(a);
      await clickTestId(a, "chat-open-1");
      await waitForText(a, "session-messages", "Private question");
      await post(a, "Private reply");
      await waitForText(b, "session-messages", "Private reply");
      await shot(b, "private-chat");
      await close(a);
      await group(a);
      await clickStill(a, mute);
      await c.waitUntil(async () => input(c).isEnabled(), { timeout: 5000 });
      await post(c, "Back together");
      await waitForText(a, "session-messages", "Back together");
      for (const app of [a, c])
        expect(await text(app, '[data-testid="session-messages"]')).not.toContain("Private");
      await close(c);
      await clickTestId(c, "chat-open-0");
      await waitForTestId(c, "session-messages");
      expect(await text(c, '[data-testid="session-messages"]')).toBe("");
    } finally {
      await online.stop();
    }
  });
  it("publishes the previous puzzle while the next is running and keeps solution access independent", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      const { a, b, c } = await assignSides(online);
      await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
      await setOpeningPuzzle(a);
      await waitForTestId(b, "round-clock");
      await clickSquares(b, "e2", "e4");
      await waitForText(b, "round-feedback", "Puzzle solved");
      await clickTestId(a, "round-end");
      await clickTestId(a, "round-reveal");
      await waitForTestId(b, "round-line");
      await clickTestId(a, "round-new");
      await setOpeningPuzzle(a);
      await waitForTestId(b, "round-clock");
      await clickTestId(b, "session-scoreboard");
      await checkPoints(b, [
        ["—", "Ravi", "—", "—"],
        ["—", "Meera", "—", "—"],
      ]);
      await shot(b, "unpublished");
      await clickStill(b, '//button[normalize-space(.)="View solution"]');
      await clickStill(b, '//button[@aria-label="Last move"]');
      // The replay stores a full FEN, including whose turn it is after e4.
      expect(await b.$('[data-testid="mini-board"]').getAttribute("data-fen")).toBe(
        `${kingsPawn} b KQkq - 0 1`,
      );
      await shot(b, "review-earlier");
      await clickTestId(a, "session-scoreboard");
      await clickTestId(a, "publish-selected");
      await notice(c, "Puzzle 1 results published.");
      await closeResults(a);
      expect(await exists(c, "round-results")).toBe(false);
      expect(await exists(c, "round-clock")).toBe(true);
      await clickStill(b, '//button[normalize-space(.)="Back to scores"]');
      await checkPoints(b, [
        ["1", "Ravi", "10", "10"],
        ["2", "Meera", "0", "0"],
      ]);
      await closeResults(b);
      await clickSquares(c, "e2", "e4");
      await waitForText(c, "round-feedback", "Puzzle solved");
      await clickTestId(a, "round-end");
      await clickTestId(a, "round-publish");
      for (const app of [b, c]) {
        await checkPoints(app, [
          ["1", "Ravi", "0", "10"],
          ["1", "Meera", "10", "10"],
        ]);
        expect(await app.$('//button[normalize-space(.)="View solution"]').isExisting()).toBe(false);
      }
      await shot(c, "live-scoreboard");
    } finally {
      await online.stop();
    }
  });
  it("catches up a late student after two puzzles and publishes a missed round during the third", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      if (!online.C) throw Error("Missing second student");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
      for (const round of [1, 2]) {
        await setOpeningPuzzle(a);
        await waitForTestId(b, "round-clock");
        if (round === 2) {
          await clickTestId(a, "round-allow-1");
          await clickTestId(b, "round-hint");
          await waitForText(b, "round-hint", "Show where");
        }
        await clickSquares(b, "e2", "e4");
        await waitForText(b, "round-feedback", "Puzzle solved");
        await clickTestId(a, "round-end");
        if (round === 1) {
          await clickTestId(a, "round-publish");
          await waitForTestId(b, "round-results");
          await closeResults(b);
        }
        await clickTestId(a, "round-new");
      }
      await sessions(c);
      await join(c, code);
      await waitForTestId(c, "session-scoreboard");
      await setOpeningPuzzle(a);
      await waitForTestId(c, "round-clock");
      await clickTestId(c, "session-scoreboard");
      await waitForText(c, "published-count", "1/2 published");
      await checkPoints(c, [
        ["1", "Ravi", "—", "10"],
        ["2", "Meera", "—", "0"],
      ]);
      expect(await details(c, 1)).toEqual(["1", "Ravi", "—", "—", "—", "—", "—", "—", "10"]);
      const view = '//button[normalize-space(.)="View solution"]';
      const all = '//label[normalize-space(.)="All puzzles"]';
      await clickStill(c, all);
      expect(await details(c, 2)).toEqual(["2", "Meera", "0", "—", "0"]);
      await shot(c, "all-puzzles");
      await clickStill(c, '//button[normalize-space(.)="Puzzle 1"]');
      expect(await details(c, 2)).toEqual(["2", "Meera", "Joined later", "—", "—", "—", "—", "0", "0"]);
      expect(await c.$(view).isExisting()).toBe(false);
      await clickStill(c, all);
      await clickStill(c, '//button[normalize-space(.)="Puzzle 2"]');
      await clickTestId(a, "session-scoreboard");
      await waitForText(a, "published-count", "1/2 published");
      // The title exists before the opening animation ends. Exercise the
      // actual teacher preview and make sure it stays private.
      await clickStill(a, view);
      await a.$('[data-testid="mini-board"]').waitForDisplayed({ timeout: 5000 });
      expect(await c.$(view).isExisting()).toBe(false);
      await clickStill(a, '//button[normalize-space(.)="Back to scores"]');
      await clickTestId(a, "publish-selected");
      await waitForText(c, "published-count", "2/2 published");
      expect(await details(c, 1)).toEqual([
        "1",
        "Ravi",
        "Solved with hints",
        "1",
        "0",
        "1",
        expect.stringMatching(/^\d+:\d{2}$/),
        "9",
        "19",
      ]);
      expect(await details(c, 2)).toEqual(["2", "Meera", "Joined later", "—", "—", "—", "—", "0", "0"]);
      expect(await c.$(view).isExisting()).toBe(false);
      await shot(c, "late-details");
      await clickTestId(a, "share-solution");
      await clickStill(c, view);
      await clickStill(c, '//button[@aria-label="Last move"]');
      expect(await c.$('[data-testid="mini-board"]').getAttribute("data-fen")).toBe(
        `${kingsPawn} b KQkq - 0 1`,
      );
      await clickStill(c, '//button[normalize-space(.)="Back to scores"]');
      await closeResults(c);
      await closeResults(a);
      await board(c, opening);
      await clickSquares(c, "e2", "e4");
      await waitForText(c, "round-feedback", "Puzzle solved");
      await waitForText(a, "round-progress-2", "Solved");
    } finally {
      await online.stop();
    }
  });
  it("runs a private puzzle with independent moves, hints, a late join and a shared review", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      if (!online.C) throw Error("Missing second student");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
      await clickTestId(a, "round-create");
      await a.$('input[aria-label="FEN"]').setValue("3r2k1/5ppp/8/8/8/4R3/5PPP/6K1 b - - 0 30");
      expect(await a.$('//button[normalize-space(.)="From the Analysis board"]').isExisting()).toBe(false);
      await clickStill(a, '//button[normalize-space(.)="Load"]');
      await clickStill(a, '//button[normalize-space(.)="Clear board"]');
      await board(a, "8/8/8/8/8/8/8/8");
      await clickStill(a, '//button[@aria-label="Undo"]');
      await board(a, "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
      await shot(a, "puzzle-editor");
      await clickStill(a, '//button[normalize-space(.)="Next: play the solution"]');
      await clickSquares(a, "d8", "d1");
      await clickSquares(a, "e3", "e1");
      await clickSquares(a, "d1", "e1");
      await clickTestId(a, "round-use");
      await waitForTestId(b, "session-follow");
      expect(await exists(b, "round-board")).toBe(false);
      await shot(a, "puzzle-ready");
      await clickTestId(a, "round-start");
      await waitForTestId(b, "round-board");
      await notice(b, "New puzzle.");
      await clickTestId(a, "round-allow-1");
      await notice(b, "Hints are available below your board.");
      await clickTestId(b, "round-hint");
      await waitForText(b, "round-hint", "Show where");
      await clickTestId(b, "round-hint");
      await drawings(b, 1, 0);
      await shot(b, "puzzle-hint");
      await clickSquares(b, "d8", "d1");
      await board(b, "6k1/5ppp/8/8/8/8/5PPP/3rR1K1");
      await sessions(c);
      await join(c, code);
      await waitForTestId(c, "round-board");
      await board(c, "3r2k1/5ppp/8/8/8/4R3/5PPP/6K1");
      expect(await exists(c, "round-hint")).toBe(false);
      await drawOnBoard(c, "a2");
      await drawings(c, 0, 1);
      await clickTestId(a, "round-allow-2");
      await waitForTestId(c, "round-hint");
      await drawings(c, 0, 1);
      await clickTestId(a, "round-allow-2");
      await c.$('[data-testid="round-hint"]').waitForExist({ reverse: true });
      await drawings(b, 0, 0);
      await clickSquares(c, "d8", "d7");
      await waitForText(c, "round-feedback", "Try again");
      await clickTestId(a, "round-allow-all");
      await waitForTestId(c, "round-hint");
      await clickTestId(a, "round-allow-all");
      await c.$('[data-testid="round-hint"]').waitForExist({ reverse: true });
      await clickSquares(b, "d1", "e1");
      await waitForText(b, "round-feedback", "Puzzle solved");
      await waitForText(a, "round-progress-1", "Solved");
      await waitForText(c, "round-feedback", "Try again");
      await shot(a, "puzzle-progress");
      await clickTestId(a, "round-end");
      await waitForText(c, "round-feedback", "Unfinished");
      await waitForText(b, "round-feedback", "Solved with hints");
      await waitForText(a, "round-progress-1", "2 attempts");
      const first = [
        ["1", "Ravi", "8", "8"],
        ["2", "Meera", "0", "0"],
      ];
      await shot(a, "puzzle-end");
      await clickTestId(a, "round-view");
      await checkPoints(a, first);
      expect(await details(a, 1)).toEqual([
        "1",
        "Ravi",
        "Solved with hints",
        "2",
        "0",
        "2",
        expect.stringMatching(/^\d+:\d{2}$/),
        "8",
        "8",
      ]);
      expect(await details(a, 2)).toEqual(["2", "Meera", "Unfinished", "1", "1", "0", "—", "0", "0"]);
      await shot(a, "private-details");
      await closeResults(a);
      for (const student of [b, c]) expect(await exists(student, "round-results")).toBe(false);
      await clickTestId(a, "round-publish");
      await Promise.all([b, c].map((app) => notice(app, "Results published.")));
      for (const student of [b, c]) await checkPoints(student, first);
      await b.keys("Escape");
      await b.$('[data-testid="round-results"]').waitForExist({ reverse: true });
      await clickTestId(b, "round-view");
      await checkPoints(b, first);
      for (const student of [b, c]) await closeResults(student);
      await clickTestId(a, "round-reveal");
      for (const app of [a, b, c]) await waitForText(app, "round-line", "Starting position");
      await drawOnBoard(a, "d8", "d1");
      await drawOnBoard(a, "g1");
      for (const app of [a, b, c]) await drawings(app, 1, 1);
      await drawOnBoard(c, "e2");
      await drawings(c, 1, 1);
      await shot(b, "puzzle-annotations");
      await a.keys("ArrowRight");
      for (const app of [a, b, c]) {
        await board(app, "6k1/5ppp/8/8/8/4R3/5PPP/3r2K1");
        await drawings(app, 0, 0);
      }
      await b.keys("ArrowRight");
      expect(await text(b, '[data-testid="round-line"]')).toBe("Rd1+");
      await a.keys("ArrowLeft");
      for (const app of [a, b, c]) await waitForText(app, "round-line", "Starting position");
      await clickStill(a, '//button[@aria-label="Last move"]');
      for (const student of [b, c]) await board(student, "6k1/5ppp/8/8/8/8/5PPP/4r1K1");
      await waitForText(b, "round-feedback", "Solved with hints");
      await waitForText(c, "round-feedback", "Unfinished");
      await shot(c, "puzzle-review");
      await shot(a, "puzzle-next");
      await clickTestId(a, "round-new");
      await setOpeningPuzzle(a);
      await board(b, opening);
      await board(c, opening);
      expect(await exists(b, "round-hint")).toBe(false);
      expect(await exists(c, "round-results")).toBe(false);
      await clickTestId(a, "round-allow-2");
      await clickTestId(c, "round-hint");
      await waitForText(c, "round-hint", "Show where");
      await clickSquares(b, "e2", "e4");
      await waitForText(b, "round-feedback", "Puzzle solved");
      await clickTestId(a, "round-end");
      await waitForText(c, "round-feedback", "-1 pt");
      await clickTestId(a, "round-publish");
      await clickTestId(a, "round-view");
      for (const app of [a, b, c])
        await checkPoints(app, [
          ["1", "Ravi", "10", "18"],
          ["2", "Meera", "-1", "-1"],
        ]);
      await c.$('[role="dialog"]').waitForStable();
      await shot(c, "puzzle-totals");
    } finally {
      await online.stop();
    }
  });
  it("keeps a solved puzzle running until the one-minute timer expires on all three boards", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Ravi" } });
    try {
      const { a, b, c } = await assignSides(online);
      await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
      await setOpeningPuzzle(a);
      for (const student of [b, c]) {
        await waitForTestId(student, "round-clock");
        await clickSquares(student, "e2", "e4");
        await waitForText(student, "round-feedback", "Puzzle solved");
      }
      await waitForText(a, "session-panel", "2 of 2 solved");
      for (const app of [a, b, c]) expect(await exists(app, "round-clock")).toBe(true);
      await waitForTestId(a, "round-reveal", 70_000);
      for (const student of [b, c]) {
        await waitForText(student, "round-feedback", "10 pts");
        expect(await exists(student, "round-results")).toBe(false);
      }
      await clickTestId(a, "round-publish");
      await clickTestId(a, "round-view");
      for (const app of [a, b, c]) {
        await checkPoints(app, [
          ["1", "Ravi (1)", "10", "10"],
          ["1", "Ravi (2)", "10", "10"],
        ]);
        await closeResults(app);
      }
      await clickTestId(a, "round-new");
      await waitForTestId(a, "round-create");
    } finally {
      await online.stop();
    }
  }, 120_000);
  it("ends a round with a delayed puzzle answer, rejects both copies in the next round and keeps the Proper assignments", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      await clickStill(a, '//label[normalize-space(.)="Puzzles"]');
      await setOpeningPuzzle(a);
      await waitForTestId(b, "round-clock");
      await waitForTestId(c, "round-clock");
      const received = sessionFrames(online.A, "down");
      await holdFirstMove(online);
      await board(b, kingsPawn);
      await board(c, opening);
      // End manually so we hold just the move, never a periodic WebSocket ping.
      await clickTestId(a, "round-end");
      await waitForText(c, "round-feedback", "No attempt");
      await clickTestId(a, "round-new");
      await setOpeningPuzzle(a);
      await waitForTestId(c, "round-clock");
      online.B.proxy.unstall({ duplicateUp: true });
      await a.waitUntil(() => sessionFrames(online.A, "down") === received + 2, {
        timeout: 5000,
        timeoutMsg: "Both encrypted copies of the old answer must arrive",
      });
      await waitForText(b, "round-feedback", "Your move");
      await waitForText(a, "round-progress-1", "0 / 1");
      // Exercise a new legal move as a barrier after the old packets.
      await clickSquares(b, "d2", "d4");
      await waitForText(b, "round-feedback", "Try again");
      await clickSquares(b, "e2", "e4");
      await waitForText(b, "round-feedback", "Puzzle solved");
      await waitForText(a, "round-progress-1", "Solved after retry");
      await board(c, opening);
      await clickTestId(a, "round-end");
      await waitForText(b, "round-feedback", "Solved after retry");
      await sessionMode(a, "Proper");
      await waitForTestId(b, "session-owner-1-white");
      await waitForTestId(c, "session-owner-2-black");
      await clickSquares(b, "e2", "e4");
      for (const app of [a, b, c]) await board(app, kingsPawn);
    } finally {
      await online.stop();
    }
  });
  it("rejects a delayed student move after d4 and Back even though e4 is legal again", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      await holdFirstMove(online);
      await clickSquares(a, "d2", "d4");
      await board(c, "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR");
      await clickStill(a, '//button[@aria-label="Back"]');
      await board(c, opening);
      const revision = await a.$('[data-testid="session-proper"]').getAttribute("data-revision");
      expect(revision).toBeTruthy();
      online.B.proxy.unstall();
      await b.waitUntil(
        async () => (await b.$('[data-testid="session-follow"]').getAttribute("data-revision")) === revision,
      );
      // A fresh proposal on the very same ordered channel is a delivery barrier.
      // If the earlier e4 took effect, c4 cannot be White's first move.
      await clickSquares(b, "c2", "c4");
      for (const app of [a, b, c]) await board(app, "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR");
    } finally {
      await online.stop();
    }
  });
  it("animates a student move once when they play both colours and the teacher can still move", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      await clickTestId(a, "session-control-1-black");
      await waitForTestId(b, "session-owner-1-black");
      // Separate the local move and the reply. Checking only the final FEN
      // misses a pawn jumping back to its origin between the two.
      for (const [from, to, colour, before, after] of [
        ["e2", "e4", "white", opening, kingsPawn],
        ["c7", "c5", "black", kingsPawn, sicilianAfterE4],
      ] as const) {
        const sent = sessionFrames(online.B, "up");
        online.B.proxy.stall();
        await clickSquares(b, from, to);
        await b.waitUntil(() => sessionFrames(online.B, "up") === sent + 1);
        await board(a, before);
        await board(c, before);
        await b.$("cg-board piece.anim").waitForExist({ reverse: true, timeout: 3000 });
        const squares = await drawnSquares(b, `pawn.${colour}`);
        expect(squares, `Waiting for confirmation of ${from}-${to}`).toContain(to);
        expect(squares).not.toContain(from);
        online.B.proxy.unstall();
        for (const app of [a, b, c]) await board(app, after);
        expect(await drawnSquares(b, `pawn.${colour}`)).toContain(to);
      }
      // Both pawn buttons are still on. The teacher can make either move.
      await clickSquares(a, "g1", "f3");
      await waitForText(b, "session-status", "Black to move");
      await clickSquares(a, "b8", "c6");
      for (const app of [a, b, c]) await board(app, "r1bqkbnr/pp1ppppp/2n5/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R");
      for (const side of ["white", "black"]) await waitForTestId(b, `session-owner-1-${side}`);
    } finally {
      await online.stop();
    }
  });
  it("withdraws a pending move after returning to an earlier occurrence of the same position", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      const first = "g1f3 g8f6 f3g1 f6g8";
      for (const [index, uci] of `${first} ${first}`.split(" ").entries()) {
        await clickSquares(a, uci.slice(0, 2), uci.slice(2));
        await waitForText(a, "session-status", index % 2 ? "White to move" : "Black to move");
      }
      await board(b, opening);
      await studentLine(b, "1.Nf3Nf62.Ng1Ng83.Nf3Nf64.Ng1Ng8", "Ng8");
      await holdFirstMove(online);
      await clickStill(a, `[data-node="${first}"]`);
      const revision = await a.$('[data-testid="session-proper"]').getAttribute("data-revision");
      online.B.proxy.unstall();
      await b.waitUntil(
        async () => (await b.$('[data-testid="session-follow"]').getAttribute("data-revision")) === revision,
      );
      await studentLine(b, "1.Nf3Nf62.Ng1Ng8", "Ng8");
      await b.waitUntil(async () => (await drawnSquares(b, "pawn.white")).includes("e2"), {
        timeout: 3000,
        timeoutMsg: "The unconfirmed e4 remained after stepping back",
      });
      await clickSquares(b, "d2", "d4");
      for (const app of [a, b, c]) await board(app, "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR");
    } finally {
      await online.stop();
    }
  });

  it("delivers a valid delayed student move twice, applies it once and keeps that seat connected", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      await clickTestId(a, "session-control-1-black");
      await waitForTestId(b, "session-owner-1-black");
      const received = sessionFrames(online.A, "down");
      await holdFirstMove(online);
      // The teacher can draw while a valid move waits.
      await drawOnBoard(a, "g1", "f3");
      await drawings(c, 1, 0);
      await board(c, opening);
      online.B.proxy.unstall({ duplicateUp: true });
      await a.waitUntil(() => sessionFrames(online.A, "down") === received + 2, {
        timeout: 5000,
        timeoutMsg: "Both copies did not reach the teacher",
      });
      for (const app of [a, b, c]) {
        await board(app, kingsPawn);
        await drawings(app, 0, 0);
        await waitForText(app, "session-count", "2 of 10");
      }
      await clickSquares(b, "c7", "c5");
      for (const app of [a, b, c]) await board(app, sicilianAfterE4);
    } finally {
      await online.stop();
    }
  });
  it("shows each student their own colours through transfers and returns to view only", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      const { a, b, c } = await assignSides(online);
      await waitForText(b, "session-access", "You play White", 3000);
      await waitForText(c, "session-access", "You play Black", 3000);
      await roster(c, ["Asha", "Meera", "Ravi"], "Meera");
      await clickTestId(a, "session-control-1-black");
      await notice(b, "You can now play both colours.");
      await notice(c, "You now have view-only access.");
      await waitForText(b, "session-access", "You play both colours");
      await waitForText(c, "session-access", "View only");
      await shot(b, "both-colours");
      await clickTestId(a, "session-control-2-white");
      await notice(c, "You can now play White.");
      await notice(b, "You can now play Black.");
      await waitForText(c, "session-access", "You play White");
      await waitForText(b, "session-access", "You play Black");
      await clickSquares(c, "e2", "e4");
      await board(b, kingsPawn);
      await clickSquares(b, "c7", "c5");
      for (const app of [a, b, c]) {
        await board(app, sicilianAfterE4);
        expect(await app.$('[data-testid="session-person"]:first-child piece').isExisting()).toBe(false);
      }
      await b.waitUntil(async () => !(await text(b, "body")).includes("You can now play Black."), {
        timeout: 5000,
      });
      await waitForText(b, "session-access", "You play Black");
      expect(await exists(a, "session-access")).toBe(false);
      await clickTestId(a, "session-control-1-black");
      await waitForText(b, "session-access", "View only");
      await notice(b, "You now have view-only access.");
    } finally {
      await online.stop();
    }
  });

  it("permits split colours in Proper during a Free demonstration, and clears a departing student's access", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      const { a, b, c, code } = await assignSides(online);
      await shot(a, "access-teacher");
      await shot(b, "access-student");
      await drawOnBoard(b, "g1", "f3");
      await drawings(b, 0, 0);
      await sessionMode(a, "Free");
      await clickStill(a, '//button[@aria-label="Clear board"]');
      await drawOnBoard(a, "c6");
      for (const app of [b, c]) {
        await board(app, "8/8/8/8/8/8/8/8");
        await drawings(app, 0, 1);
        await sessionMode(app, "Proper");
        await waitForText(app, "session-teacher-mode", "Free mode");
      }
      await clickSquares(b, "e2", "e4");
      await board(c, kingsPawn);
      await clickSquares(c, "c7", "c5");
      await board(b, sicilianAfterE4);
      await drawings(a, 0, 1);
      await waitForText(b, "session-teacher-mode", "Free mode");
      await clickTestId(c, "session-end");
      await waitForText(a, "session-count", "1 of 10");
      await waitForText(b, "session-count", "1 of 10");
      await waitForText(b, "session-access", "You play White");
      await waitForTestId(c, "session-code-input");
      await join(c, code);
      await drawings(c, 0, 1);
      await sessionMode(c, "Proper");
      await board(c, sicilianAfterE4);
      await waitForText(c, "session-access", "View only");
      expect(await c.$('[data-testid="session-follow"]').getAttribute("data-can-move")).toBe("false");
      await sessionMode(a, "Proper");
      await board(a, sicilianAfterE4);
      await clickStill(a, '//button[@aria-label="Reset board"]');
      for (const app of [b, c]) {
        await board(app, opening);
        await waitForText(app, "session-access", "View only");
        expect(await app.$('[data-testid^="session-owner-"]').isExisting()).toBe(false);
      }
    } finally {
      await online.stop();
    }
  });
  it("cancels a selected student piece when the teacher jumps to another White turn", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      await clickSquares(b, "e2", "e4");
      await board(c, kingsPawn);
      await clickSquares(c, "c7", "c5");
      await board(b, sicilianAfterE4);
      await clickSquares(b, "g1");
      const selected = b.$("cg-board square.selected");
      await selected.waitForDisplayed({ timeout: 3000 });
      // A new mark is still the same turn. A different position is not.
      await drawOnBoard(a, "d2", "d4");
      await drawings(b, 1, 0);
      expect(await selected.isDisplayed()).toBe(true);
      await clickStill(a, '//button[@aria-label="First move"]');
      await board(b, opening);
      await b.$("cg-board square.selected").waitForDisplayed({
        reverse: true,
        timeout: 3000,
        timeoutMsg: "Student knight stayed selected on a new turn",
      });
      await clickSquares(b, "f3", "e2", "e4");
      for (const app of [a, b, c]) await board(app, kingsPawn);
    } finally {
      await online.stop();
    }
  });

  it("lets students underpromote and keeps the teacher's promotion open when White leaves", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      for (const [from, to] of [
        ["a2", "a4"],
        ["h7", "h5"],
        ["a4", "a5"],
        ["h5", "h4"],
        ["a5", "a6"],
        ["h4", "h3"],
        ["a6", "b7"],
        ["h3", "g2"],
      ] as const) {
        await clickSquares(a, from, to);
        await waitForText(a, "session-status", from[0] === "a" ? "Black to move" : "White to move");
      }
      const before = "rnbqkbnr/pPppppp1/8/8/8/8/1PPPPPpP/RNBQKBNR";
      await board(b, before);
      const promote = '//button[@aria-label="Promote to knight"]';
      await clickSquares(b, "b7", "a8");
      await clickStill(b, promote);
      for (const app of [a, b, c]) await board(app, "Nnbqkbnr/p1ppppp1/8/8/8/8/1PPPPPpP/RNBQKBNR");
      await clickStill(a, '//button[@aria-label="Back"]');
      await board(b, before);
      await clickSquares(a, "b7", "a8");
      await a.$(promote).waitForDisplayed();
      await clickTestId(b, "session-end");
      await waitForText(a, "session-count", "1 of 10");
      await clickStill(a, promote, "Teacher promotion after White left", 3000);
      for (const app of [a, c]) await board(app, "Nnbqkbnr/p1ppppp1/8/8/8/8/1PPPPPpP/RNBQKBNR");
    } finally {
      await online.stop();
    }
  });

  it("continues shared feedback for student moves while Free is live", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      for (const label of ["Share evaluation bar", "Share move feedback", "Top 3 moves"])
        await clickStill(a, `//button[@aria-label="${label}"]`);
      await sessionMode(a, "Free");
      await drawOnBoard(a, "c6");
      for (const app of [b, c]) {
        await drawings(app, 0, 1);
        await sessionMode(app, "Proper");
      }
      await clickSquares(b, "e2", "e4");
      for (const app of [b, c]) {
        await board(app, kingsPawn);
        await studentLine(app, "1.e4", "e4");
        await app.waitUntil(
          () =>
            app.execute(() => {
              const value = document
                .querySelector('[data-testid="eval-bar"]')
                ?.getAttribute("aria-valuetext");
              return !!value && value !== "…" && !!document.querySelector('[data-quality][data-square="e4"]');
            }),
          {
            timeout: 20000,
            timeoutMsg: "Student still waiting for shared evaluation and badge while Free is live",
          },
        );
        await waitForText(app, "session-teacher-mode", "Free mode");
      }
      await drawings(a, 0, 1);
      expect(await exists(a, "eval-bar")).toBe(false);
      for (const app of [a, b, c]) expect(await exists(app, "session-candidate")).toBe(false);
    } finally {
      await online.stop();
    }
  });

  it("holds the last finished evaluation on all three screens while Stockfish analyses the next move", async () => {
    const online = await startOnline({ third: true });
    try {
      const { a, b, c } = await assignSides(online);
      for (const label of ["Share evaluation bar", "Share move feedback"])
        await clickStill(a, `//button[@aria-label="${label}"]`);
      // Give up White's queen so that a reset to the centre is unmistakable.
      for (const [ply, move] of ["e2e4", "e7e5", "d1h5", "b8c6", "h5e5", "c6e5"].entries()) {
        await clickSquares(a, move.slice(0, 2), move.slice(2));
        await waitForText(a, "session-status", ply % 2 ? "White to move" : "Black to move");
      }
      const apps = [a, b, c];
      // Qxe5+ and Nxe5 share a square. The old badge can survive a frame
      // while the new position is still showing the previous score.
      const settled = async (app: App, position: string, square: string) => {
        await board(app, position);
        await app
          .$(
            '[data-testid="eval-bar"][aria-valuetext]:not([aria-valuetext="…"]):not([title="Last completed evaluation"])',
          )
          .waitForExist({ timeout: 20000 });
        await app
          .$(`[data-testid="board"] [data-quality][data-square="${square}"]`)
          .waitForExist({ timeout: 20000 });
      };
      for (const app of apps) {
        await settled(app, "r1bqkbnr/pppp1ppp/8/4n3/4P3/8/PPPP1PPP/RNB1KBNR", "e5");
        // Record every change. Polling for the final result alone misses
        // the brief jump to 50% between two settled evaluations.
        await app.execute(() => {
          const bar = document.querySelector('[data-testid="eval-bar"]');
          if (!bar) throw Error("Evaluation bar missing");
          const read = () =>
            [bar.getAttribute("aria-valuetext"), bar.getAttribute("aria-valuenow")].join("/");
          const values = [read()];
          const watch = new MutationObserver(() => values.push(read()));
          watch.observe(bar, { attributes: true, attributeFilter: ["aria-valuetext", "aria-valuenow"] });
          Object.assign(window, {
            readSessionEvaluations: () => {
              watch.disconnect();
              return values;
            },
          });
        });
      }
      await clickSquares(a, "d2", "d4");
      const history: string[][] = [];
      for (const app of apps) {
        await settled(app, "r1bqkbnr/pppp1ppp/8/4n3/3PP3/8/PPP2PPP/RNB1KBNR", "d4");
        history.push(
          await app.execute(
            () =>
              (window as Window & { readSessionEvaluations?(): string[] }).readSessionEvaluations?.() ?? [],
          ),
        );
      }
      const [before] = history[0] ?? [];
      const after = history[0]?.at(-1);
      expect(before).toMatch(/^-/);
      expect(after).toMatch(/^-/);
      expect(history).toEqual(apps.map(() => Array.from(new Set([before, after]))));
    } finally {
      await online.stop();
    }
  });

  it("shares the real engine's bar and badge separately, keeping the top moves private", async () => {
    const online = await startOnline({ third: true });
    try {
      if (!online.C) throw new Error("The second student did not start");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      const press = (name: string) => clickStill(a, `//button[@aria-label="${name}"]`);
      const read = (app: App) =>
        app.execute(() => ({
          bar: document.querySelector('[data-testid="eval-bar"]')?.getAttribute("aria-valuetext") ?? null,
          mark:
            document
              .querySelector('[data-testid="board"] [data-quality][data-square="e4"]')
              ?.getAttribute("data-quality") ?? null,
          choices: document.querySelectorAll('[data-testid="session-candidate"]').length,
        }));
      const ready = (app: App, bar: string | null, mark: string | null) =>
        app.waitUntil(
          async () => {
            const view = await read(app);
            return view.bar === bar && view.mark === mark && view.choices === 0;
          },
          { timeout: 8000, timeoutMsg: `Student did not show bar ${bar}, badge ${mark} and zero choices` },
        );
      await clickStill(a, '//label[normalize-space(.)="Proper mode"]');
      await waitForText(b, "session-status", "White to move");
      await press("Top 3 moves");
      await clickSquares(a, "e2", "e4");
      await waitForText(b, "session-status", "Black to move");
      await a.waitUntil(
        async () => {
          const view = await read(a);
          return !!view.mark && !!view.bar && view.bar !== "…" && view.choices === 3;
        },
        { timeout: 20000, timeoutMsg: "The teacher did not receive Stockfish feedback for e4" },
      );
      await ready(b, null, null);
      expect(await a.$$('[data-testid="board-below"] [data-testid="session-candidate"]')).toHaveLength(3);
      await press("Share move feedback");
      const { mark, bar } = await read(a);
      await ready(b, null, mark);
      await press("Share evaluation bar");
      await ready(b, bar, mark);
      await sessions(c);
      await join(c, code);
      await ready(c, bar, mark);
      await shot(a, "feedback-teacher");
      await shot(c, "feedback-student");
      await press("Share move feedback");
      for (const student of [b, c]) await ready(student, bar, null);
      await press("Share evaluation bar");
      for (const student of [b, c]) await ready(student, null, null);
      expect(await read(a)).toEqual({ bar, mark, choices: 3 });
      await press("Reset board");
      for (const student of [b, c]) await waitForText(student, "session-status", "White to move");
      // Reset again at the starting position with a shared eval. Neither
      // the unchanged position nor the engine refresh may leave an arrow.
      await press("Share evaluation bar");
      await b.waitUntil(
        async () => {
          const { bar } = await read(b);
          return !!bar && bar !== "…";
        },
        { timeout: 20000, timeoutMsg: "No shared starting evaluation" },
      );
      await drawOnBoard(a, "g1", "f3");
      for (const student of [b, c]) await drawings(student, 1, 0);
      await press("Reset board");
      for (const student of [b, c]) await drawings(student, 0, 0);
    } finally {
      await online.stop();
    }
  });

  it("shares independent Proper and Free boards with current and late students", async () => {
    const online = await startOnline({ third: true });
    try {
      if (!online.C) throw new Error("The second student did not start");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      await clickStill(a, '//button[@aria-label="Clear board"]');
      await drawOnBoard(a, "c6");
      await drawings(b, 0, 1);
      const mode = (name: string, app = a) => clickStill(app, `//label[normalize-space(.)="${name} mode"]`);
      const status = (app: App, message: string) => waitForText(app, "session-status", message, 5000);
      await mode("Proper");
      await status(b, "White to move");
      await drawings(b, 0, 0);
      await clickSquares(a, "e2", "e4");
      await status(b, "Black to move");
      await clickSquares(a, "e7", "e5");
      await status(b, "White to move");
      await clickStill(a, '//button[@aria-label="Back"]');
      await status(b, "Black to move");
      await studentLine(b, "1.e4", "e4");
      await clickSquares(a, "c7", "c5");
      await status(b, "White to move");
      expect((await text(a, '[aria-label="Moves"]')).replace(/\s/g, "")).toBe("1.e4c5");
      await drawOnBoard(a, "g1", "f3");
      await drawings(b, 1, 0);
      await sessions(c);
      await join(c, code);
      await status(c, "White to move");
      const sicilian = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR";
      for (const app of [b, c]) {
        await board(app, sicilian);
        await studentLine(app, "1.e4c5", "c5");
        await drawings(app, 1, 0);
        await waitForText(app, "session-teacher-mode", "Proper mode");
        expect(await app.$('[aria-label="Back"]').isExisting()).toBe(false);
      }
      await clickSquares(c, "g1", "f3");
      await drawOnBoard(c, "c3");
      expect(await drawnSquares(c, "knight.white")).toContain("g1");
      await drawings(c, 1, 0);
      await clickTestId(a, "session-show-code");
      await waitForText(a, "session-code-text", code);
      await clickTestId(a, "session-done");
      await a.$('[data-testid="session-done"]').waitForExist({ reverse: true });
      await shot(a, "proper-teacher");
      await shot(c, "proper-student");
      // A late join also has the other board, even with no prior Free updates.
      await mode("Free", c);
      await board(c, "8/8/8/8/8/8/8/8");
      await drawings(c, 0, 1);
      await waitForText(c, "session-teacher-mode", "Proper mode");
      await shot(c, "student-lookback");
      await board(b, sicilian);
      await mode("Proper", c);
      await board(c, sicilian);
      await mode("Free");
      for (const app of [b, c]) {
        await board(app, "8/8/8/8/8/8/8/8");
        await drawings(app, 0, 1);
      }
      await mode("Proper");
      for (const app of [b, c]) {
        await board(app, sicilian);
        await studentLine(app, "1.e4c5", "c5");
        await drawings(app, 1, 0);
      }
      await mode("Free", b);
      await clickStill(a, '//button[@aria-label="Flip board"]');
      await clickSquares(a, "g1", "f3");
      await status(c, "Black to move");
      await board(b, "8/8/8/8/8/8/8/8");
      await drawings(b, 0, 1);
      await mode("Proper", b);
      for (const app of [b, c]) {
        await status(app, "Black to move");
        await studentLine(app, "1.e4c52.Nf3", "Nf3");
        await drawings(app, 0, 0);
        expect(await drawnSquares(app, "knight.white")).toContain("f3");
        expect(await app.$('[data-testid="board"]').getAttribute("data-orientation")).toBe("black");
      }
    } finally {
      await online.stop();
    }
  });

  it("keeps the first twelve drawings and shows only the teacher the limit", async () => {
    const online = await startOnline();
    try {
      const a = online.A.app,
        b = online.B.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      for (const rank of "34") for (const file of "abcdef") await drawOnBoard(a, file + rank);
      await drawings(b, 0, 12);
      await drawOnBoard(a, "g1", "f3");
      const warning = "Only 12 annotations at a time on the board.";
      await waitForText(a, "session-panel", warning, 5000);
      await drawings(a, 0, 12);
      await shot(a, "limit");
      expect(await text(b, '[data-testid="session-panel"]')).not.toContain(warning);
      await drawOnBoard(a, "a3");
      await drawOnBoard(a, "g1", "f3");
      for (const app of [a, b]) await drawings(app, 1, 11);
      expect(await text(a, '[data-testid="session-panel"]')).not.toContain(warning);
    } finally {
      await online.stop();
    }
  });

  it("shares the teacher's arrows and circles with current and late students", async () => {
    const online = await startOnline({ third: true });
    try {
      if (!online.C) throw new Error("The second student did not start");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      // SVG centres are in square units, relative to the board centre.
      const placement = async (app: App, flipped: boolean) => {
        const sign = flipped ? -1 : 1;
        const values = await app.execute(() => {
          const arrow = document.querySelector('svg.cg-shapes line[stroke="#15781B"]');
          const circle = document.querySelector('svg.cg-shapes circle[stroke="#15781B"]');
          return [
            Number(arrow?.getAttribute("x1")),
            Number(arrow?.getAttribute("y1")),
            Number(arrow?.getAttribute("x2")),
            Number(arrow?.getAttribute("y2")),
            Number(circle?.getAttribute("cx")),
            Number(circle?.getAttribute("cy")),
          ];
        });
        // The end of the line is inset slightly for the arrowhead.
        expect(values.map((n) => Math.floor(n * sign))).toEqual([0, 2, 0, 0, -1, -1]);
      };
      await drawOnBoard(a, "e2", "e4");
      await drawOnBoard(a, "d5");
      await drawings(a, 1, 1);
      await drawings(b, 1, 1);
      await sessions(c);
      await join(c, code);
      await waitForTestId(c, "session-follow");
      await drawings(c, 1, 1);
      // Students cannot draw over the teacher's annotations.
      await drawOnBoard(b, "c6");
      await drawOnBoard(b, "b1", "c3");
      await drawings(b, 1, 1);
      for (const student of [b, c]) {
        await waitForText(student, "session-teacher-mode", "Free mode");
      }
      for (const app of [a, b, c]) await placement(app, false);
      await shot(c, "annotations");
      await clickStill(a, '//button[@aria-label="Flip board"]');
      for (const app of [b, c]) {
        await app.waitUntil(
          async () => (await app.$('[data-testid="board"]').getAttribute("data-orientation")) === "black",
        );
        await drawings(app, 1, 1);
        await placement(app, true);
      }
      await drawOnBoard(a, "d5");
      for (const app of [a, b, c]) await drawings(app, 1, 0);
      await drawOnBoard(a, "e2", "e4");
      for (const app of [a, b, c]) await drawings(app, 0, 0);
      await drawOnBoard(a, "b3");
      for (const app of [a, b, c]) await drawings(app, 0, 1);
      await clickSquares(a, "e2", "e4");
      for (const app of [a, b, c]) {
        await board(app, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
        await drawings(app, 0, 0);
      }
    } finally {
      await online.stop();
    }
  });
  it("shares a free board with two students including a late join and a return", async () => {
    const online = await startOnline({ third: true, names: { A: "Asha", B: "Ravi", C: "Meera" } });
    try {
      if (!online.C) throw new Error("The second student did not start");
      const a = online.A.app,
        b = online.B.app,
        c = online.C.app;
      const code = await teach(a);
      await sessions(b);
      if (privateClipboard) {
        await clickTestId(b, "session-code-input");
        await b.keys(["Control", "v"]);
        expect(await b.$('[data-testid="session-code-input"]').getValue()).toBe(code);
        await clickTestId(b, "session-join");
      } else await join(b, code);
      await waitForTestId(b, "session-follow");
      await roster(a, ["Asha", "Ravi"]);
      await clickSquares(a, "e2", "e4");
      await board(b, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR");
      await clickSquares(a, "e4", "e5");
      const twice = "rnbqkbnr/pppppppp/8/4P3/8/8/PPPP1PPP/RNBQKBNR";
      await board(b, twice);
      await sessions(c);
      await join(c, wrongCodeFor(code));
      await waitForText(c, "session-error", "incorrect");
      await roster(b, ["Asha", "Ravi"], "Ravi");
      await join(c, code);
      await waitForTestId(c, "session-follow");
      await board(c, twice);
      await roster(a, ["Asha", "Ravi", "Meera"]);
      await roster(b, ["Asha", "Ravi", "Meera"], "Ravi");
      await roster(c, ["Asha", "Meera", "Ravi"], "Meera");
      expect(await exists(c, "session-show-code")).toBe(false);
      await clickSquares(c, "d2", "d4");
      const studentPawns = await drawnSquares(c, "pawn.white");
      expect(studentPawns).toContain("d2");
      expect(studentPawns).not.toContain("d4");
      await board(c, twice);
      await clickStill(a, '//button[@aria-label="Black knight"]');
      await clickSquares(a, "d4");
      expect(await a.$('//button[@aria-label="Black knight"]').getAttribute("aria-pressed")).toBe("false");
      await clickSquares(a, "c5");
      for (const app of [a, b, c]) await board(app, "rnbqkbnr/pppppppp/8/4P3/3n4/8/PPPP1PPP/RNBQKBNR");
      for (const app of [b, c]) {
        expect(await drawnSquares(app, "knight.black")).toContain("d4");
      }
      await shot(a, "teacher");
      await shot(c, "student");
      await clickStill(a, '//button[@aria-label="Undo"]');
      for (const app of [a, b, c]) await board(app, twice);
      await clickTestId(b, "session-end");
      await roster(c, ["Asha", "Meera"], "Meera");
      await clickStill(a, '//button[@aria-label="Flip board"]');
      await clickStill(a, '//button[@aria-label="Clear board"]');
      await join(b, code);
      await waitForTestId(b, "session-follow");
      for (const app of [b, c]) {
        await board(app, "8/8/8/8/8/8/8/8");
        expect(await app.$('[data-testid="board"]').getAttribute("data-orientation")).toBe("black");
        await app.waitUntil(async () => (await app.$$("cg-board piece")).length === 0);
      }
      await clickTestId(a, "session-end");
      for (const app of [b, c]) await waitForText(app, "session-error", "teacher ended");
    } finally {
      await online.stop();
    }
  });
  it("refuses a wrong secret and keeps the code usable", async () => {
    const online = await startOnline();
    try {
      const a = online.A.app,
        b = online.B.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, wrongCodeFor(code));
      await waitForText(b, "session-error", "incorrect");
      expect(await exists(b, "session-follow")).toBe(false);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      await waitForText(a, "session-count", "1 of 10");
    } finally {
      await online.stop();
    }
  });

  it("keeps the room on navigation and ends it on a full teacher reload", async () => {
    const online = await startOnline();
    try {
      const a = online.A.app,
        b = online.B.app;
      const code = await teach(a);
      await sessions(b);
      await join(b, code);
      await waitForTestId(b, "session-follow");
      await clickStill(a, '//nav[@aria-label="Main"]//a[normalize-space(.)="Games"]');
      await clickStill(a, '//nav[@aria-label="Main"]//a[normalize-space(.)="Sessions"]');
      await waitForText(a, "session-count", "1 of 10");
      await a.refresh();
      await waitForText(b, "session-error", "teacher ended", 5000);
      await teach(a);
      await clickTestId(a, "session-end");
    } finally {
      await online.stop();
    }
  });
});
