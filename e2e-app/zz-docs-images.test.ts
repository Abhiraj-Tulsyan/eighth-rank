/**
 * README screenshots from the real app with the real Stockfish. Run on demand:
 *   DOCS_IMAGES=1 xvfb-run -a pnpm exec vitest run -c vitest.app.config.ts e2e-app/zz-docs-images.test.ts
 * (after `pnpm tauri build --debug --no-bundle`).
 */
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, it } from "vitest";
import { type App, clickButton, launchApp, moves, playMove, stopDriver } from "./driver";

let app: App;

beforeAll(async () => {
  if (process.env.DOCS_IMAGES) app = await launchApp();
});

afterAll(async () => {
  await app?.deleteSession().catch(() => undefined);
  stopDriver();
});

async function shot(path: string) {
  writeFileSync(path, Buffer.from(await app.takeScreenshot(), "base64"));
}

/** Plays the first of `candidates` that is legal now, then waits for the computer's reply. */
async function playOneOf(candidates: [string, string][]) {
  const before = (await moves(app)).length;
  for (const [from, to] of candidates) {
    try {
      await playMove(app, from, to);
      break;
    } catch {
      // not legal in this game: try the next one
    }
  }
  await app.waitUntil(async () => (await moves(app)).length >= before + 2, { timeout: 20_000 });
}

describe.runIf(process.env.DOCS_IMAGES)("README screenshots", () => {
  it("a game against Stockfish with the eval bar, engine lines and move marks", async () => {
    await app.setWindowSize(1440, 900);
    await clickButton(app, "Play the computer");
    const dialog = await app.$('[role="dialog"]');
    await dialog.waitForDisplayed();
    await (await dialog.$('//label[normalize-space(.)="White"]')).click();
    await clickButton(app, "Start game");
    await (await app.$('[aria-label="View settings"]')).click();
    await (await app.$('//label[normalize-space(.)="Engine lines"]')).click();
    await app.keys("Escape");

    await playOneOf([["e2", "e4"]]);
    await playOneOf([["g1", "f3"]]);
    await playOneOf([
      ["f1", "c4"],
      ["f1", "b5"],
      ["b1", "c3"],
    ]);
    await playOneOf([
      ["b1", "c3"],
      ["d2", "d3"],
      ["e1", "g1"],
    ]);
    await app.pause(2500); // let the analysis settle
    await shot("docs/assets/screenshot-light.png");

    await (await app.$('//nav[@aria-label="App"]//a[normalize-space(.)="Settings"]')).click();
    await (await app.$('//label[normalize-space(.)="Dark"]')).click();
    await (await app.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Play"]')).click();
    await app.pause(2500);
    await shot("docs/assets/screenshot-dark.png");
  });
});
