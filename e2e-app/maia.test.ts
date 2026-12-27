/**
 * Maia in the real app: the network that ships with it, run by the app's own code
 * (src-tauri/src/maia.rs), offline. docs/maia.md says what it is.
 *
 * With E2E_APP_SHOTS=<folder> the tests also save their pages there.
 */
import { join } from "node:path";
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aLegalMove } from "../scripts/a-legal-move.mjs";
import reference from "../src-tauri/tests/fixtures/maia/reference.json";
import {
  type App,
  clickButton,
  closeApp,
  launchApp,
  moves,
  playMove,
  restartApp,
  text,
  waitUntilStill,
} from "./driver";
import { appPid, threadNames } from "./proc";

let app: App;
beforeEach(async () => {
  app = await launchApp();
});
afterEach(async () => {
  await closeApp(app);
});

const shot = async (name: string) => {
  if (process.env.E2E_APP_SHOTS) await app.saveScreenshot(join(process.env.E2E_APP_SHOTS, `${name}.png`));
};
const openPage = async (name: string) =>
  (await app.$(`//nav[@aria-label="Main"]//a[normalize-space(.)="${name}"]`)).click();

/** Opens a dialog's control only once the dialog has stopped sliding in. */
async function dialog(): Promise<WebdriverIO.Element> {
  const box = await app.$('[role="dialog"]');
  await box.waitForDisplayed();
  await waitUntilStill(app, box, "the dialog");
  return box as unknown as WebdriverIO.Element;
}
async function dialogGone(): Promise<void> {
  await app.waitUntil(async () => !(await app.$('[role="dialog"]').isExisting()), {
    timeout: 5_000,
    timeoutMsg: "the dialog did not close",
  });
}
/** The names over the board: three elements side by side, so no spaces between them here. */
const players = async () => (await text(app, '[data-testid="players"]')).replace(/\s+/g, " ");
async function waitForMoves(count: number): Promise<void> {
  await app.waitUntil(async () => (await moves(app)).length === count, {
    timeout: 20_000,
    timeoutMsg: `there are not ${count} moves: Maia did not answer`,
  });
}

describe("Maia in the real app", () => {
  it("plays a game as Maia 1000; saved, it goes on with Maia after a restart", async () => {
    await clickButton(app, "Play the computer");
    const box = await dialog();
    await shot("new-game-stockfish");
    await (await box.$('//label[normalize-space(.)="White"]')).click();
    await (await box.$('//label[normalize-space(.)="Maia"]')).click();
    await app.waitUntil(async () => (await text(app, '[data-testid="level-description"]')) === "1000", {
      timeout: 5_000,
      timeoutMsg: "Maia was not chosen at 1000",
    });
    await waitUntilStill(app, box, "the dialog");
    await shot("new-game-maia");
    await clickButton(app, "Start game");
    await dialogGone();
    expect(await players()).toBe("YouvsMaia 1000");

    for (const count of [2, 4, 6]) {
      await playMove(app, ...aLegalMove(await moves(app)));
      await waitForMoves(count);
    }
    await shot("game-against-maia");
    const played = await moves(app);

    app = await restartApp(app);
    await openPage("Games");
    const row = await app.$('//tr[contains(normalize-space(.), "Maia 1000")]');
    await row.waitForDisplayed({ timeout: 10_000 });
    await shot("games");
    await (await row.$('.//button[contains(normalize-space(.), "Continue")]')).click();
    await waitForMoves(6);
    expect(await moves(app)).toEqual(played);
    expect(await players()).toBe("YouvsMaia 1000");
    await playMove(app, ...aLegalMove(played));
    await waitForMoves(8);
  });

  it("opens the game when you play Black; its network runs on one thread", async () => {
    await clickButton(app, "Play the computer");
    const box = await dialog();
    await (await box.$('//label[normalize-space(.)="Black"]')).click();
    await (await box.$('//label[normalize-space(.)="Maia"]')).click();
    await clickButton(app, "Start game");
    await dialogGone();
    await waitForMoves(1);
    const [first = ""] = await moves(app);
    expect(parseSan(Chess.default(), first), `${first} opens a game`).toBeDefined();
    expect(await (await app.$('[data-testid="board"]')).getAttribute("data-orientation")).toBe("black");
    expect(await players()).toBe("YouvsMaia 1000");
    await playMove(app, ...aLegalMove([first]));
    await waitForMoves(3);
    // Without RTEN_NUM_THREADS it takes one for every core (src-tauri/src/startup_env.rs).
    if (process.platform === "linux")
      expect(threadNames(appPid()).filter((name) => name.startsWith("rten"))).toEqual(["rten-0"]);
  });

  it("Analysis shows what players rated 800 play, as the original Maia says", async () => {
    // 1. e4 e5 2. Qh5 Nc6 3. Bc4: answered by the original code (scripts/maia/reference.py).
    const original = reference.find((r) => r.name === "Scholar's mate threatened");
    if (original?.rating !== 800) throw new Error("the reference table has changed");
    const chances = new Map(Object.entries(original.moves));
    const share = (uci: string) => `${Math.round((chances.get(uci) ?? 0) * 100)}%`;
    const expected = [`g6${share("g7g6")}`, `Nf6${share("g8f6")}played`, `Nh6${share("g8h6")}`];

    await openPage("Analysis");
    await clickButton(app, "Load");
    const load = await dialog();
    await (await load.$("textarea")).setValue("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#");
    await (await load.$('.//button[normalize-space(.)="Load"]')).click();
    await dialogGone();
    for (let i = 0; i < 5; i++) await (await app.$('[aria-label="Forward"]')).click();
    await app.waitUntil(async () => (await app.$$('[data-testid="engine-line"]').length) === 3, {
      timeout: 20_000,
      timeoutMsg: "Stockfish's three lines are not there",
    });
    expect(await app.$('[data-testid="human-moves"]').isExisting()).toBe(false);
    await shot("analysis-off");

    await (await app.$('[aria-label="Analysis settings"]')).click();
    const control = await app.$('//label[contains(normalize-space(.), "What players play")]');
    await control.waitForClickable({ timeout: 5_000 });
    await waitUntilStill(app, control as unknown as WebdriverIO.Element, "the settings");
    await control.click();
    await shot("analysis-settings");
    await (await app.$('[aria-label="Analysis settings"]')).click();
    const rating = await app.$('input[aria-label="Players rated"]');
    await rating.waitForClickable({ timeout: 5_000 });
    await rating.click();
    const choice = await app.$('//*[@role="option"][normalize-space(.)="800"]');
    await choice.waitForClickable({ timeout: 5_000 });
    await choice.click();
    const rows = () =>
      app.execute(() =>
        [...document.querySelectorAll('[data-testid="human-move"]')].map((e) => e.textContent ?? ""),
      );
    await app.waitUntil(async () => (await rows()).join() === expected.join(), {
      timeout: 10_000,
      timeoutMsg: `expected ${expected.join(", ")}`,
    });
    await shot("analysis-on");
  });
});
