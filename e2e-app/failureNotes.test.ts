// @vitest-environment jsdom
/** What is saved in words when a real-app test fails (driver.ts, saveFailure), on a small page of its own. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { type App, AppDriver, failureNotes, keepConsole, MAIN_PORTS } from "./driver";

it("a failed test leaves the element it looked for last, what covers it, the console and the page", async () => {
  document.body.innerHTML = `<button data-testid="save" disabled>Save</button><div id="overlay">Wait</div>`;
  const covering = document.getElementById("overlay");
  Object.assign(document, { elementFromPoint: () => covering }); // jsdom draws nothing.
  const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  keepConsole();
  console.warn("the engine is slow", 3);
  covering?.dispatchEvent(new Event("pointerdown", { bubbles: true }));

  const home = mkdtempSync(join(tmpdir(), "failure-notes-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const driver = new AppDriver(MAIN_PORTS);
  Object.assign(driver, { currentHome: home, lookedFor: '//button[normalize-space(.)="Save"]' });
  const app = {
    takeScreenshot: () => Promise.reject(Error("the window hangs")),
    execute: async (run: (selector: string) => string, selector: string) => run(selector),
  };
  await driver.saveFailure(app as unknown as App, "saves a game");

  const notes = readFileSync(join(home, "failed-saves-a-game.txt"), "utf8");
  expect(notes).toContain('Looked for last: //button[normalize-space(.)="Save"]\n<button data-testid="save"');
  expect(notes).toContain("\ndisabled, ");
  expect(notes).toContain('At its centre: <div id="overlay">Wait</div>');
  expect(notes).toMatch(
    /presses:\n\S+ warn: the engine is slow 3\n\S+ pressed: <div id="overlay">Wait<\/div>\n/,
  );
  expect(notes).toContain("The page:\n<body>");
  expect(quiet).toHaveBeenCalledWith("the engine is slow", 3); // The console still gets it.
  expect(failureNotes('[data-testid="gone"]')).toContain("It is not in the page.");
  expect(failureNotes("e2 >")).toContain("Looked for last: e2 >\nSyntaxError"); // Not a selector: said, not thrown.
});
