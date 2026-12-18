import { afterEach, beforeEach, expect, it } from "vitest";
import { type App, closeApp, launchApp, restartApp, waitUntilStill } from "./driver";

let app: App;

beforeEach(async () => {
  // Use a fresh profile, but handle the first-start dialogs in this test.
  app = await launchApp(undefined, false);
});

afterEach(async () => {
  await closeApp(app);
});

it("saves a first-start name with a pointer click and keeps it after restarting", async () => {
  const field = await app.$('[data-testid="name-ask-input"]');
  await field.waitForClickable({ timeout: 10_000 });
  await field.setValue("Meera");
  expect(await field.getValue()).toBe("Meera");
  const save = await app.$('[data-testid="name-ask-save"]');
  await save.waitForClickable({ timeout: 10_000 });
  await waitUntilStill(app, save, "the name question");
  await save.click();
  const skip = await app.$('//*[@data-testid="voice-offer"]//button[normalize-space(.)="Not now"]');
  await skip.waitForClickable({ timeout: 10_000 });
  await waitUntilStill(app, skip, "the voice offer");
  await skip.click();
  await app.waitUntil(() => app.execute(() => !document.querySelector('[data-testid="voice-offer"]')), {
    timeout: 5_000,
    timeoutMsg: "the voice offer did not close after choosing Not now",
  });

  app = await restartApp(app);
  const settings = await app.$('//nav[@aria-label="App"]//a[normalize-space(.)="Settings"]');
  await settings.waitForClickable({ timeout: 10_000 });
  await waitUntilStill(app, settings, "the Settings link");
  await settings.click();
  const saved = await app.$('[data-testid="settings-player-name"]');
  await saved.waitForDisplayed({ timeout: 10_000 });
  expect(await saved.getValue()).toBe("Meera");
});
