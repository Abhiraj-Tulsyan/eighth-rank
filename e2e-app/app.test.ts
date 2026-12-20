/**
 * The real desktop app: built binary, real webview (WebKitGTK on Linux,
 * WebView2 on Windows), real Stockfish, real database in a temporary folder.
 * Run with `pnpm e2e:app` (it builds the app first).
 *
 * Every test launches its own app on a new, empty data folder and closes it
 * afterwards (docs/testing.md, "Every test stands alone"): a test sets up what
 * it needs itself and never relies on one that ran before it.
 */
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type App,
  appDataDir,
  clickButton,
  closeApp,
  launchApp,
  moves,
  playMove,
  restartApp,
  text,
  treeMoves,
  waitUntilStill,
} from "./driver";

let app: App;

/** An element's position and size on the page. */
async function rect(
  el: WebdriverIO.Element,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const { x, y } = await el.getLocation();
  const { width, height } = await el.getSize();
  return { x, y, width, height };
}

beforeEach(async () => {
  app = await launchApp(); // a new app on a new, empty data folder
});

afterEach(async () => {
  await closeApp(app);
});

/** Starts a game against the computer at level 1 (fast), playing White. */
async function startComputerGame(): Promise<void> {
  await clickButton(app, "Play the computer");
  const dialog = await app.$('[role="dialog"]');
  await dialog.waitForDisplayed();
  // It slides in: a click sent meanwhile lands beside the control it was meant for.
  await waitUntilStill(app, dialog, "the new game dialog");
  await (await dialog.$('//label[normalize-space(.)="White"]')).click();
  // Level 1 (fast): the slider dragged all the way left, past its start. (In
  // WebKitGTK the Home key once pressed here after clicking the slider's thumb
  // did nothing, so these games were played at the default level 3.)
  const thumb = await dialog.$('[role="slider"]');
  const [at, size, edge] = [await thumb.getLocation(), await thumb.getSize(), await dialog.getLocation()];
  await thumb.dragAndDrop({ x: Math.round(edge.x + 4 - (at.x + size.width / 2)), y: 0 });
  await app.waitUntil(async () => (await text(app, '[data-testid="level-description"]')).startsWith("1 ·"), {
    timeout: 5_000,
    timeoutMsg: "level 1 was not chosen",
  });
  await clickButton(app, "Start game");
  // It fades out over the board: wait until it has gone.
  await app.waitUntil(async () => !(await app.$('[role="dialog"]').isExisting()), {
    timeout: 5_000,
    timeoutMsg: "the new game dialog did not close",
  });
}

/** Opens Settings, then one of its tabs (General, Voice, Updates, Error reports, About). */
async function openSettingsTab(name: string): Promise<void> {
  await (await app.$('//nav[@aria-label="App"]//a[normalize-space(.)="Settings"]')).click();
  const tab = await app.$(`//*[@role="tab"][normalize-space(.)="${name}"]`);
  await tab.waitForDisplayed();
  await tab.click();
  await app.waitUntil(async () => (await tab.getAttribute("aria-selected")) === "true", {
    timeout: 5_000,
    timeoutMsg: `the ${name} tab did not open`,
  });
}

/** Waits until the move list has `count` moves (the computer answers by itself). */
async function waitForMoves(count: number, what: string): Promise<void> {
  await app.waitUntil(async () => (await moves(app)).length === count, { timeout: 20_000, timeoutMsg: what });
}

describe("the real app", () => {
  it("draws the whole board: 32 pieces inside it, and the squares", async () => {
    await (await app.$('[data-testid="board"]')).waitForDisplayed();
    // Measured in the page in one go (WebKitGTK's driver will not measure pieces).
    const { box, pieces } = await app.execute(() => {
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      };
      return {
        box: r(document.querySelector('[data-testid="board"]') as Element),
        // Not the hidden "ghost" chessground keeps for dragging.
        pieces: [...document.querySelectorAll('[data-testid="board"] piece:not(.ghost)')].map(r),
      };
    });
    expect(pieces).toHaveLength(32);
    for (const r of pieces) {
      expect(r.width).toBeGreaterThan(10);
      expect(r.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(r.y).toBeGreaterThanOrEqual(box.y - 1);
      expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(r.y + r.height).toBeLessThanOrEqual(box.y + box.height + 1);
    }
    const background = await app.execute(
      () => getComputedStyle(document.querySelector("cg-board") as Element).backgroundImage,
    );
    expect(background).not.toBe("none");
  });

  it("really shows the board on screen (pixels, not just elements)", async () => {
    const board = await app.$('[data-testid="board"]');
    const box = await rect(board);
    const scale = await app.execute(() => window.devicePixelRatio);
    const png = PNG.sync.read(Buffer.from(await app.takeScreenshot(), "base64"));
    // Count the distinct colours inside the board: an empty or blank board has one or two.
    const colours = new Set<number>();
    for (let y = box.y; y < box.y + box.height; y += 3) {
      for (let x = box.x; x < box.x + box.width; x += 3) {
        const i = (Math.round(y * scale) * png.width + Math.round(x * scale)) * 4;
        colours.add(((png.data[i] ?? 0) << 16) | ((png.data[i + 1] ?? 0) << 8) | (png.data[i + 2] ?? 0));
      }
    }
    expect(colours.size).toBeGreaterThan(20);
  });

  it("plays a move made with the mouse", async () => {
    await playMove(app, "e2", "e4");
    expect(await moves(app)).toEqual(["e4"]);
    await clickButton(app, "Reset board");
    await app.waitUntil(async () => (await moves(app)).length === 0);
  });

  it("plays the real Stockfish, and the eval bar shows its evaluation", async () => {
    await startComputerGame();
    await playMove(app, "e2", "e4");
    await waitForMoves(2, "Stockfish did not answer");
    const reply = (await moves(app))[1] ?? "";
    expect(reply).toMatch(/^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?|O-O(-O)?)[+#]?$/);

    const bar = await app.$('[data-testid="eval-bar"]');
    await app.waitUntil(
      async () => /^([+-]\d+\.\d|0\.0|#-?\d+)$/.test((await bar.getAttribute("aria-valuetext")) ?? ""),
      {
        timeout: 20_000,
        timeoutMsg: "the eval bar never showed an evaluation",
      },
    );
  });

  it("brings back the unfinished game after a restart", async () => {
    await startComputerGame();
    await playMove(app, "e2", "e4");
    await waitForMoves(2, "Stockfish did not answer");
    const before = await moves(app);
    app = await restartApp(app); // same data folder
    await app.waitUntil(async () => (await moves(app)).length === before.length, { timeout: 10_000 });
    expect(await moves(app)).toEqual(before);
    // The voice download was offered at the first start and answered: not asked again.
    expect(await app.$('[data-testid="voice-offer"]').isExisting()).toBe(false);
    expect(await text(app, '[data-testid="players"]')).toContain("You");
  });

  it("blindfold: the pieces are hidden, a typed move is played, Stockfish's reply is announced", async () => {
    await startComputerGame();
    await (await app.$('button[aria-label="Blindfold"]')).click();
    await app.waitUntil(async () => (await app.$$("cg-board piece:not(.ghost)")).length === 0, {
      timeout: 5_000,
      timeoutMsg: "the pieces are still shown",
    });
    // Tests are silent: speaking is switched off before anything is said.
    await (await app.$('//label[normalize-space(.)="Say moves out loud"]')).click();
    const box = await app.$('[aria-label="Your move"]');
    await box.setValue("knight f three"); // a new game: White to move, Nf3 is legal
    await app.keys("Enter");
    await waitForMoves(2, "the typed move was not played, or Stockfish did not answer");
    expect((await moves(app))[0]).toBe("Nf3");
    expect(await text(app, '[data-testid="blindfold-mover"]')).toMatch(/^Stockfish.* played$/);
    expect(await text(app, '[data-testid="blindfold-announcement"]')).toMatch(
      /^(king|queen|rook|bishop|knight|[a-h] takes|[a-h][1-8]|short|long)/,
    );

    // The speech command is there (blank text is refused before anything is said).
    const answer = await app.execute(() =>
      (
        window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => Promise<unknown> } }
      ).__TAURI_INTERNALS__
        .invoke("speech_say", { text: " " })
        .then(
          () => "said",
          (e: unknown) => JSON.stringify(e),
        ),
    );
    expect(answer).toContain('"kind":"invalidInput"');

    // Listening: a fresh data folder has no speech model, so the app offers the
    // download and does not open the microphone.
    const listen = await app.execute(() => {
      const ipc = (
        window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a?: object) => Promise<unknown> } }
      ).__TAURI_INTERNALS__;
      return Promise.all([
        ipc.invoke("voice_status").then((s) => JSON.stringify(s)),
        ipc.invoke("voice_listen", { onEvent: "__CHANNEL__:0" }).then(
          () => "listened",
          (e: unknown) => JSON.stringify(e),
        ),
      ]);
    });
    // Linux and Windows builds have the app's own voice (Kokoro): 1106 MB to listen (Cohere Nano), 93 MB to speak.
    expect(listen[0]).toBe(
      '{"listening":{"installed":false,"downloadMb":1106},"speaking":{"installed":false,"downloadMb":93}}',
    );
    // The device names for the microphone check (CI machines may have no microphone: null).
    const devices = await app.execute(() =>
      (
        window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string) => Promise<unknown> } }
      ).__TAURI_INTERNALS__
        .invoke("voice_devices")
        .then((d) => JSON.stringify(d)),
    );
    expect(devices).toMatch(/^\{"microphone":(null|"[^"]+"),"speaker":(null|"[^"]+")\}$/);
    expect(listen[1]).toContain('"kind":"notFound"');
    // Not set up: the panel offers the setup, which shows what it will download.
    await clickButton(app, "Set up voice");
    const setup = await app.$('[data-testid="voice-setup"]');
    await setup.waitForDisplayed({ timeout: 5_000 });
    expect(await text(app, '[data-testid="voice-setup"]')).toContain("1199 MB, one time");
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Play"]')).click();

    await (await app.$('button[aria-label="Blindfold"]')).click();
    await app.waitUntil(async () => (await app.$$("cg-board piece:not(.ghost)")).length > 0, {
      timeout: 5_000,
    });
  });

  it("the analysis board: both sides move, Stockfish's lines show, a line can be played, side lines branch", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Analysis"]')).click();
    await (await app.$('//h4[normalize-space(.)="Analysis"]')).waitForDisplayed();
    await clickButton(app, "New board");
    await playMove(app, "e2", "e4", treeMoves);
    await playMove(app, "e7", "e5", treeMoves); // Black moves too: no computer here
    expect(await treeMoves(app)).toEqual(["e4", "e5"]);

    const line = await app.$('(//*[@data-testid="engine-line"])[1]');
    await line.waitForDisplayed({ timeout: 20_000, timeoutMsg: "no engine line from the real Stockfish" });
    let seen = "";
    const forSecondMove = async () => {
      seen = await text(app, '[data-testid="engine-line"]');
      return seen.includes("2. ");
    };
    await app.waitUntil(forSecondMove, { timeout: 20_000 }).catch(() => {
      throw new Error(`the engine line is not for White's second move: "${seen}"`);
    });
    await line.click();
    await app.waitUntil(async () => (await treeMoves(app)).length > 2, { timeout: 5_000 });

    // Back to 1. e4 and another reply: a side line.
    // Click the move itself: its marks (★ ! …) can appear and shift the line while a robot clicks.
    await app.execute(() =>
      (document.querySelector('[aria-label="Moves"] [data-node="e2e4"]') as HTMLElement).click(),
    );
    await app.waitUntil(
      async () =>
        (await app.execute(() => document.querySelector("[data-current]")?.getAttribute("data-node"))) ===
        "e2e4",
      { timeout: 5_000, timeoutMsg: "1. e4 was not selected" },
    );
    await playMove(app, "c7", "c5", treeMoves);
    // The moves only, without their marks (★ ! ?? …).
    const shown = await app.execute(() => {
      const list = document.querySelector('[aria-label="Moves"]')?.cloneNode(true) as HTMLElement | undefined;
      for (const mark of list?.querySelectorAll('[data-testid="move-quality"]') ?? []) mark.remove();
      return list?.textContent ?? "";
    });
    expect(shown).toContain("(1...c5)");
    if (process.env.SCREENSHOTS) await app.saveScreenshot("screenshots/app-analysis.png");
  });

  it("marks a real blunder on the analysis board: giving the queen away with 3.Qxf7+ (Kxf7)", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Analysis"]')).click();
    await (await app.$('//h4[normalize-space(.)="Analysis"]')).waitForDisplayed();
    await clickButton(app, "New board");
    // A move is judged once both its positions are searched to depth 14. Each move's mark is
    // awaited before the next move is played, so every mark is checked as it comes (a fixed
    // wait of 1.5 s was not enough on a busy Windows runner). Positions passed on the way are
    // searched afterwards too (#92): e2e/analysis.spec.ts and analysis.test.ts test that.
    const mark = async (node: string) =>
      app.execute(
        (n) =>
          document
            .querySelector(`[aria-label="Moves"] [data-node="${n}"] [data-testid="move-quality"]`)
            ?.getAttribute("data-quality") ?? "",
        node,
      );
    // The first move needs the starting position searched to depth 14 as well.
    const depth = async () =>
      app.execute(() =>
        Number(document.querySelector('[data-testid="engine-depth"]')?.textContent?.replace(/\D/g, "") || 0),
      );
    await app.waitUntil(async () => (await depth()) >= 14, {
      timeout: 20_000,
      timeoutMsg: "the starting position was never searched to depth 14",
    });
    const played: string[] = [];
    for (const [from, to] of [
      ["e2", "e4"],
      ["e7", "e5"],
      ["d1", "h5"],
      ["b8", "c6"],
      ["h5", "f7"],
    ] as const) {
      await playMove(app, from, to, treeMoves);
      played.push(`${from}${to}`);
      const node = played.join(" ");
      await app.waitUntil(async () => (await mark(node)) !== "", {
        timeout: 20_000,
        timeoutMsg: `${node} was never judged`,
      });
    }
    expect(await mark("e2e4 e7e5 d1h5 b8c6 h5f7")).toBe("blunder");
    // The board draws its shapes on the next frame; until then the previous
    // move's badge (on c6) is still shown, so wait for the one on f7.
    const badge = async () =>
      app.execute(
        () =>
          document
            .querySelector('[data-testid="board"] [data-quality][data-square="f7"]')
            ?.getAttribute("data-quality") ?? "",
      );
    await app.waitUntil(async () => (await badge()) !== "", {
      timeout: 5_000,
      timeoutMsg: "no badge on f7",
    });
    expect(await badge()).toBe("blunder");
  });

  it("puzzles come from the bundled lichess set: a puzzle loads, its solution plays, the next one differs", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Puzzles"]')).click();
    const feedback = async () => text(app, '[data-testid="puzzle-feedback"]');
    // The first time, the puzzle set is loaded into its own database (a few seconds).
    await app.waitUntil(async () => (await feedback()).startsWith("Your turn"), {
      timeout: 60_000,
      timeoutMsg: "no puzzle loaded from the bundled set",
    });
    const side = (await feedback()).includes("White") ? "white" : "black";
    expect(await (await app.$('[data-testid="board"]')).getAttribute("data-orientation")).toBe(side);
    const first = await text(app, '[data-testid="puzzle-feedback"] ~ div');
    await clickButton(app, "Solution");
    await app.waitUntil(async () => (await feedback()) === "Here is the solution.", { timeout: 5_000 });
    await clickButton(app, "Next puzzle");
    await app.waitUntil(async () => (await feedback()).startsWith("Your turn"), { timeout: 10_000 });
    expect(await text(app, '[data-testid="puzzle-feedback"] ~ div')).not.toBe(first);
  });

  it("keeps its data in the test folder, never the owner's", async () => {
    await openSettingsTab("About");
    await (await app.$('[data-testid="data-dir"]')).waitForDisplayed();
    expect(await text(app, '[data-testid="data-dir"]')).toBe(appDataDir());
  });

  it("Settings → Updates: the version, and Check for updates through the real command, off the network", async () => {
    await openSettingsTab("Updates");
    await (await app.$('[data-testid="settings-version"]')).waitForDisplayed();
    expect(await text(app, '[data-testid="settings-version"]')).toMatch(/^Version \d+\.\d+\.\d+$/);
    await clickButton(app, "Check for updates");
    // The real `update_check` through the real IPC; the driver sets
    // EIGHTH_RANK_NO_UPDATE_CHECK, so no request leaves the test and the
    // answer is the calm "could not get the update information".
    await app.waitUntil(
      async () =>
        (await text(app, '[data-testid="update-status"]')).includes(
          "Could not get the update information from GitHub",
        ),
      { timeout: 10_000, timeoutMsg: "the update check did not answer" },
    );
    expect(await app.$('[data-testid="update-notice"]').isExisting()).toBe(false);
  });
});

describe("learn the basics (Learn)", () => {
  async function openLearn(): Promise<void> {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Learn"]')).click();
    await (await app.$('[data-testid="basics-overall"]')).waitForDisplayed({ timeout: 10_000 });
  }

  it("a lesson finished is kept in the real database (a setting) and is there after a restart", async () => {
    await openLearn();
    expect(await text(app, '[data-testid="basics-overall"]')).toBe("0 of 16 lessons finished.");
    const draws = await app.$('//button[@aria-label="Draws"]');
    await draws.waitForClickable({ timeout: 10_000 });
    await draws.click();
    // The Draws lesson's eight questions, answered by their number keys (the reasons cite FIDE Art. 5.2.2, 9.2, 9.3, 9.6).
    const answers = ["2", "2", "1", "2", "2", "2", "2", "2"];
    for (const [i, key] of answers.entries()) {
      await app.waitUntil(
        async () => (await text(app, '[data-testid="basics-counter"]')) === `Step ${i + 1} / 8`,
        {
          timeout: 5_000,
          timeoutMsg: `step ${i + 1} did not come`,
        },
      );
      await app.keys(key);
      await app.waitUntil(
        async () =>
          (await app.execute(
            () => document.querySelector('[data-testid="basics-feedback"]')?.getAttribute("data-kind") ?? "",
          )) === "done",
        { timeout: 5_000, timeoutMsg: `the answer to step ${i + 1} was not taken as right` },
      );
      await app.keys("Enter");
    }
    await (await app.$('[data-testid="basics-end"]')).waitForDisplayed({ timeout: 10_000 });
    expect(await text(app, '[data-testid="basics-end"]')).toContain("Lesson finished");

    app = await restartApp(app);
    await openLearn();
    await app.waitUntil(
      async () => (await text(app, '[data-testid="basics-overall"]')) === "1 of 16 lessons finished.",
      { timeout: 10_000, timeoutMsg: "the finished lesson is not kept after a restart" },
    );
    expect(
      await app.execute(() =>
        document.querySelector('button[aria-label="Draws"]')?.hasAttribute("data-finished"),
      ),
    ).toBe(true);
  });
});

describe("board vision (Learn)", () => {
  async function openLightOrDark(): Promise<void> {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Learn"]')).click();
    // Learn opens Basics, and its sections are listed under it in the menu: Board vision is the second.
    const section = await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Board vision"]');
    await section.waitForClickable({ timeout: 10_000 });
    await section.click();
    await app.waitUntil(async () => (await section.getAttribute("aria-current")) === "page", {
      timeout: 5_000,
      timeoutMsg: "Board vision did not open",
    });
    const drill = await app.$('//button[@aria-label="Light or dark"]');
    await drill.waitForClickable({ timeout: 10_000 });
    await drill.click();
    await (await app.$('[data-testid="vision-summary"]')).waitForDisplayed({ timeout: 10_000 });
  }

  it("a Light or dark session is saved in the real database, and its progress is there after a restart", async () => {
    await openLightOrDark();
    // Seen from White, so the progress shown afterwards (White's by default) is this session's.
    await (await app.$('//label[normalize-space(.)="White"]')).click();
    await clickButton(app, "Start");
    for (let i = 1; i <= 10; i++) {
      await app.waitUntil(async () => (await text(app, '[data-testid="vision-counter"]')) === `${i} / 10`, {
        timeout: 5_000,
        timeoutMsg: `question ${i} did not come`,
      });
      const square = await text(app, '[data-testid="vision-prompt"]');
      // FIDE Laws Art. 2.1: h1 is light, so a square is dark when its file number and rank add up to an even number.
      const dark = (square.charCodeAt(0) - 96 + Number(square[1])) % 2 === 0;
      await app.keys(dark ? "d" : "l");
      await app.waitUntil(
        async () => (await text(app, '[data-testid="vision-feedback"]')).startsWith("Right"),
        {
          timeout: 5_000,
          timeoutMsg: `the answer to ${square} was not taken as right`,
        },
      );
      await app.keys("Enter");
    }
    await (await app.$('[data-testid="vision-saved"]')).waitForDisplayed({ timeout: 10_000 });
    expect(await text(app, '[data-testid="vision-result-score"]')).toBe("10 / 10");

    app = await restartApp(app);
    await openLightOrDark();
    await app.waitUntil(
      async () =>
        (await text(app, '[data-testid="vision-summary"]')).startsWith("Your last 10 answers as White: 100%"),
      { timeout: 10_000, timeoutMsg: "the saved session is not in the progress after a restart" },
    );
    // The heat map is drawn on the board just after the progress text shows (later on a slow
    // machine): wait for its ten squares rather than counting once.
    const heat = () =>
      app.execute(() => document.querySelectorAll('[data-testid="board"] [data-mark="heat"]').length);
    await app.waitUntil(async () => (await heat()) === 10, {
      timeout: 10_000,
      timeoutMsg: "the heat map does not show the ten squares answered",
    });
    expect(await heat()).toBe(10);
  });
});

describe("championships (Learn)", () => {
  it("World Rapid: an edition's round lists its boards, and a game opens move by move", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Learn"]')).click();
    const section = await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Championships"]');
    await section.waitForClickable({ timeout: 10_000 });
    await section.click();
    const tab = await app.$('//*[@role="tab"][normalize-space(.)="World Rapid"]');
    await tab.waitForClickable({ timeout: 10_000 });
    await tab.click();
    // The section's games load when it is opened (a chunk of their own).
    const edition = await app.$('//button[@aria-label="World Rapid 2025 · Open"]');
    await edition.waitForClickable({ timeout: 10_000 });
    await edition.click();
    await app.waitUntil(
      async () => (await text(app, '[data-testid="swiss-champion"]')) === "Champion: Magnus Carlsen",
      {
        timeout: 10_000,
        timeoutMsg: "the section did not open",
      },
    );
    const round = await app.$('//ul[@aria-label="Rounds"]//button[starts-with(@aria-label, "Round 1,")]');
    await round.waitForClickable({ timeout: 10_000 });
    await round.click();
    const board = await app.$('//button[@aria-label="Board 1: Carlsen, Magnus – Lodici, Lorenzo, 1-0"]');
    await board.waitForClickable({ timeout: 10_000 });
    await board.click();
    await app.waitUntil(
      async () => (await text(app, '[data-testid="wcc-game"]')) === "Carlsen, Magnus – Lodici, Lorenzo · 1-0",
      { timeout: 10_000, timeoutMsg: "the game did not open" },
    );
    expect((await moves(app)).slice(0, 4)).toEqual(["d4", "Nf6", "c4", "e6"]);
    await app.keys("End");
    await app.waitUntil(
      async () =>
        (await app.execute(
          () => document.querySelector('[aria-label="Moves"] [data-current]')?.textContent ?? "",
        )) === "Nf3",
      { timeout: 5_000, timeoutMsg: "End did not go to the last move, 47.Nf3" },
    );
  });

  it("the status bar's Credits link opens the Credits page, with the lichess games' licence", async () => {
    const link = await app.$('[data-testid="link-credits"]');
    await link.waitForClickable({ timeout: 10_000 });
    await link.click();
    const heading = await app.$('//h2[normalize-space(.)="Credits"]');
    await heading.waitForDisplayed({ timeout: 10_000 });
    const licence = await app.$(
      '//ul[@aria-label="Games, puzzles and openings"]//li[.//*[normalize-space(.)="lichess.org broadcasts"]]//a[@href="https://creativecommons.org/licenses/by-sa/4.0/"]',
    );
    expect(await licence.isDisplayed()).toBe(true);
  });
});

describe("theoretical draws (Learn)", () => {
  /** A score as the eval bar writes one: "+0.4", "-1.2", "0.0", "#3", "#-2". */
  const SCORE = /[+-]\d+\.\d|(^|[^\d.])0\.0($|[^\d.])|#-?\d/;

  it("moves tried on a question are marked by the real Stockfish, with no score shown", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Learn"]')).click();
    const section = await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Theoretical draws"]');
    await section.waitForClickable({ timeout: 10_000 });
    await section.click();
    const lesson = await app.$('//button[@aria-label="Queen against a pawn on the seventh"]');
    await lesson.waitForClickable({ timeout: 10_000 });
    await lesson.click();
    const step = await app.$('//ol[@aria-label="Steps"]//button[@aria-label="Step 2"]');
    await step.waitForClickable({ timeout: 10_000 });
    await step.click();
    await app.waitUntil(async () => (await text(app, '[data-testid="draws-counter"]')) === "Step 2 / 5", {
      timeout: 5_000,
      timeoutMsg: "the question did not open",
    });

    // White: Kh8, Qh1; Black: Ke2, Pd2. 1.Qe1+ leaves the queen where the pawn takes it
    // (…dxe1=Q): a queen given away for nothing is a blunder (moveQuality.ts).
    await playMove(app, "h1", "e1");
    await app.waitUntil(async () => (await text(app, '[data-testid="draws-try-mark"]')) === "Qe1+: Blunder", {
      timeout: 30_000,
      timeoutMsg: "Stockfish did not mark 1.Qe1+ a blunder",
    });
    const badge = () =>
      app.execute(
        () =>
          document
            .querySelector('[data-testid="board"] svg.cg-custom-svgs [data-quality]')
            ?.getAttribute("data-quality") ?? null,
      );
    await app.waitUntil(async () => (await badge()) === "blunder", {
      timeout: 5_000,
      timeoutMsg: "the mark is not on the board",
    });
    // Black's move next, on the same board. 1…Kf3 steps away instead of taking: White's queen takes the
    // pawn (2.Qxd2), and a king and queen mate a lone king. A win thrown into a loss: a blunder.
    await playMove(app, "e2", "f3");
    await app.waitUntil(async () => (await text(app, '[data-testid="draws-try-mark"]')) === "Kf3: Blunder", {
      timeout: 30_000,
      timeoutMsg: "Stockfish did not mark 1…Kf3 a blunder",
    });
    expect(await moves(app)).toEqual(["Qe1+", "Kf3"]);
    expect(await app.execute(() => document.querySelector('[data-testid="eval-bar"]') === null)).toBe(true);
    expect(await text(app, "body")).not.toMatch(SCORE);

    await clickButton(app, "Back to the position");
    await app.waitUntil(async () => (await moves(app)).length === 0, {
      timeout: 5_000,
      timeoutMsg: "the board did not go back to the position",
    });
    await app.keys("1"); // Yes: White wins
    await app.waitUntil(
      async () =>
        (await app.execute(
          () => document.querySelector('[data-testid="draws-verdict"]')?.getAttribute("data-kind") ?? "",
        )) === "right",
      { timeout: 5_000, timeoutMsg: "the answer was not taken as right" },
    );
  });
});

describe("Sessions", () => {
  it("offers to teach or join, and catches a mistyped code before connecting", async () => {
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Sessions"]')).click();
    await app.$('[data-testid="session-start"]').waitForDisplayed();
    const input = await app.$('[data-testid="session-code-input"]');
    await input.setValue("7KQ2M9XA3FD0");
    expect(await app.$('[data-testid="session-join"]').isEnabled()).toBe(false);
    expect(await app.$('[data-testid="board"]').isExisting()).toBe(false);
  });
});
