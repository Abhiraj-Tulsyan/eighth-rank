// The Games list in every window the app allows (at least 900 × 600, src-tauri/tauri.conf.json).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openApp } from "./helpers";

/** A command of Rust, as the app itself sends it (its stand-in answers: src/test/e2e/installMocks.ts). */
const rust = (page: Page, command: string, args: object) =>
  page.evaluate(
    ({ command, args }) => {
      const { __TAURI_INTERNALS__: tauri } = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (command: string, args: object) => Promise<unknown> };
      };
      return tauri.invoke(command, args);
    },
    { command, args },
  );

const unfinished = {
  id: null,
  status: "in_progress",
  white: "You",
  startFen: null,
  pgn: "1. e4 e5 *",
  result: "*",
  termination: null,
  plyCount: 2,
};

test("the buttons of every game stay in view, however narrow the window and long the names (#167)", async ({
  page,
}) => {
  await openApp(page);
  const list = page.getByRole("table", { name: "Saved games" });
  const buttons = list.getByRole("button", { name: /^(Continue|Analyse|Copy PGN|Delete)/ });
  const inViewEverywhere = async (count: number) => {
    for (const width of [900, 960, 1000, 1100, 1280]) {
      await page.setViewportSize({ width, height: 600 });
      await expect(buttons).toHaveCount(count);
      for (const button of await buttons.all())
        await expect(button, `at ${width} px`).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 900, height: 600 });
  };
  await rust(page, "games_save", {
    input: {
      ...unfinished,
      mode: "vs_engine",
      black: "Stockfish 19 · Level 1",
      engineSetupJson: JSON.stringify({ engine: "Stockfish 19", level: 1, playerColor: "white" }),
    },
  });
  await page.getByRole("link", { name: "Games", exact: true }).click();
  await inViewEverywhere(4);

  // A friend's name has at most 20 characters (playerName.ts); a board's name is cut at 170 px.
  await page.getByRole("link", { name: "Play", exact: true }).click();
  await rust(page, "games_save_online", {
    input: {
      ...unfinished,
      mode: "two_player",
      black: "Wolfeschlegelsteinha",
      engineSetupJson: JSON.stringify({ opponent: "online", timeControl: null, color: "white", protocol: 2 }),
    },
    onlineGameId: "9f86d081884c7d659a2feaa0c55ad015",
    board: "9f86d081884c7d659a2feaa0c55ad016",
    name: "The long evening game with grandfather",
  });
  await page.getByRole("link", { name: "Games", exact: true }).click();
  await inViewEverywhere(7);

  // The rest of a row is under them then, and does not shine through.
  const ofButtons = list.locator("tr > :last-child");
  await expect(ofButtons).toHaveCount(3);
  for (const cell of await ofButtons.all())
    await expect(cell).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  // With the keyboard it comes out.
  const id = list.getByTestId("games-online-id");
  await expect(id).not.toBeInViewport({ ratio: 1 });
  await id.focus();
  await expect
    .poll(async () => {
      const [shown, over] = [await id.boundingBox(), await ofButtons.nth(1).boundingBox()];
      return !!shown && !!over && shown.x + shown.width <= over.x;
    })
    .toBe(true);

  await list.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("list", { name: "Moves" }).locator("[data-ply]")).toHaveCount(2);
});
