import type { Locator, Page } from "@playwright/test";
import { expect, TEST_ERROR_MARKER, test } from "../fixtures";
import { clickMove } from "../helpers";
import { box, friend, marked, type Name, onlineGame, onTab, open, play, press, tab } from "./phone";

/**
 * Android's Back (#171, src/android/back.ts): it closes the window on top, else goes one step up, else
 * to Play, and only from Play is the app left. Every window, menu and page of the phone app is here:
 * a new one belongs here too. Android's own half is tried by scripts/android-ui.mjs.
 */

const back = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.back());
const leftApp = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.leftApp());
const button = (page: Page, name: Name) => page.getByRole("button", { name, exact: true });

/** What Rust answers to `command` from now on. */
const answer = (page: Page, command: string, value: unknown) =>
  page.evaluate(
    ([name, result]) => {
      const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => unknown } })
        .__TAURI_INTERNALS__;
      const { invoke } = tauri;
      tauri.invoke = (...call) => (call[0] === name ? Promise.resolve(result) : invoke(...call));
    },
    [command, value] as const,
  );

/** Back closes `window` (a window, menu or list) and nothing else. */
async function closes(page: Page, window: Locator) {
  await expect(window).toBeVisible();
  await back(page);
  await expect(window).toBeHidden();
  await expect(page.locator('[role="dialog"], [role="menu"]')).toHaveCount(0);
  expect(await leftApp(page)).toBe(0);
}

/** Back on Play with nothing open leaves the app, and everything on the screen stays. */
async function leaves(page: Page) {
  await onTab(page, "Play");
  const screen = await page.locator("main").textContent();
  await back(page);
  expect(await leftApp(page)).toBe(1);
  await expect(page.locator("main")).toHaveText(screen ?? "");
}

test("Play: each window closes as a no, the game goes on, and then the app is left", async ({ page }) => {
  await open(page);
  await press(page, "Computer");
  await closes(page, box(page, "Play the computer"));
  await press(page, "Friend");
  await closes(page, box(page, "Play a friend here"));

  await press(page, "Friend", "Start game");
  await clickMove(page, "e2", "e4");
  await expect(page.getByText("Black to move")).toBeVisible();
  await press(page, "Game options");
  await closes(page, box(page, "Game options"));
  await press(page, "Game options", "White resigns");
  await closes(page, box(page, "Resign this game?"));
  await press(page, "Game options", "Offer draw");
  await closes(page, box(page, /offers a draw/));
  await press(page, "Home");
  await closes(page, box(page, "Return to Home?"));
  await expect(page.getByText("Black to move")).toBeVisible();
  await leaves(page);
});

test("a game against the computer: its settings, a promotion and the result close", async ({ page }) => {
  await open(page);
  const from = (fen: string) =>
    page.evaluate((f) => window.__eighthRankE2e?.startComputerGameFrom(f, "white"), fen);
  await from("7k/P7/8/8/8/8/8/K7 w - - 0 1");
  await press(page, "Computer settings");
  await closes(page, box(page, "Computer settings"));
  await clickMove(page, "a7", "a8");
  await closes(page, box(page, "Promote pawn to…"));
  await expect(page.getByText("White to move")).toBeVisible();
  await from("k7/8/8/8/8/8/r5PP/7K b - - 0 1");
  const result = page.getByRole("alertdialog");
  await closes(page, result);
  await leaves(page);
});

test("another tab goes to Play, one step at a time", async ({ page }) => {
  await open(page);
  for (const name of ["Analysis", "Puzzles", "Learn", "Games", "Settings"]) {
    await tab(page, name).click();
    await onTab(page, name);
    await back(page);
    await onTab(page, "Play");
  }
  await leaves(page);
});

/**
 * Learn: how each page is reached (a tab of Championships, else buttons), and the buttons Back presses
 * from there up to the section's own list.
 */
const LEARN: [string, Name[], Name[]][] = [
  ["Basics", ["The board"], ["Back to the lessons"]],
  ["Tactics and mates", ["Mate in 1", "Solve 10 puzzles"], ["Back to the step", "Back to the steps"]],
  [
    "Board vision",
    ["Light or dark", "Start", "Light"],
    ["Stop the session", "Back to the drill", "Back to the drills"],
  ],
  ["Board vision", ["Remember a position", "Start"], ["Stop the session", "Back to the drills"]],
  ["Openings", ["Benko Gambit", "A59 Benko Gambit"], ["Back to the openings", "All families"]],
  ["Endgames", ["Key squares"], ["Back to the endgames"]],
  ["Theoretical draws", ["Not enough to mate"], ["Back to the lessons"]],
  ["Championships", ["1886 · Steinitz – Zukertort", /^Game 1:/], ["Back to the games", "All matches"]],
];
for (const [section, presses, buttons] of LEARN)
  test(`Learn, ${section}, ${presses[0]}: each page goes back to the one before`, async ({ page }) => {
    await open(page);
    await tab(page, "Learn").click();
    await press(page, section, ...presses);
    for (const name of buttons) {
      await expect(button(page, name)).toBeVisible();
      await back(page);
      await expect(button(page, name)).toHaveCount(0);
    }
    await expect(button(page, "Back to Learn")).toBeVisible();
    await back(page);
    await expect(page.getByRole("heading", { name: "Learn", exact: true })).toBeVisible();
    await onTab(page, "Learn");
    await back(page);
    await onTab(page, "Play");
    await leaves(page);
  });

test("Analysis: its menu, windows and question close, and the moves stay", async ({ page }) => {
  await open(page);
  await tab(page, "Analysis").click();
  await press(page, "Analysis settings");
  await closes(page, page.locator(".mantine-Popover-dropdown"));
  await press(page, "Load");
  await closes(page, box(page, "Load a position or game"));
  await clickMove(page, "e2", "e4");
  await press(page, "New board");
  await closes(page, box(page, "Start a new board?"));
  await press(page, "Delete move");
  await closes(page, box(page, "Delete e4?"));
  await expect(page.locator("[data-node]")).toHaveCount(1);
  await back(page);
  await onTab(page, "Play");
  await clickMove(page, "d2", "d4");
  await expect(page.getByText("Black to move")).toBeVisible();
  await press(page, "Analyse this position");
  await closes(page, box(page, "Replace your analysis?"));
  await onTab(page, "Play");
});

test("Puzzles: its two lists close, and the puzzle stays", async ({ page }) => {
  await open(page);
  await tab(page, "Puzzles").click();
  for (const name of ["Phase", "Theme"]) {
    await page.getByRole("combobox", { name }).click();
    await closes(page, page.getByRole("listbox"));
    await onTab(page, "Puzzles");
  }
});

test("Games: its actions and the question before a game is deleted close", async ({ page }) => {
  await open(page);
  await press(page, "Friend", "Start game");
  await clickMove(page, "e2", "e4");
  await tab(page, "Games").click();
  await press(page, "Local Friend");
  await press(page, "Saved game actions");
  await closes(page, box(page, "Game actions"));
  await press(page, "Saved game actions");
  await box(page, "Game actions").getByRole("button", { name: "Delete" }).click();
  await closes(page, box(page, "Delete this game?"));
  await expect(button(page, "Saved game actions")).toHaveCount(1);
});

test("Settings: each part goes back to Settings, and its windows close", async ({ page }) => {
  await open(page);
  await tab(page, "Settings").click();
  for (const part of ["General", "Analysis", "Accounts", "Updates", "Help and about"]) {
    await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: part }).click();
    await expect(button(page, "Back to Settings")).toBeVisible();
    if (part === "General") {
      await answer(page, "games_count_older_than", 3);
      const keep = page.getByRole("combobox", { name: "Keep finished games for" });
      await keep.click();
      await closes(page, page.getByRole("listbox"));
      await keep.click();
      await page.getByRole("option", { name: "1 year" }).click();
      await closes(page, box(page, "Remove old games?"));
      await expect(keep).toHaveValue("Forever");
    }
    if (part === "Accounts") {
      await page.getByLabel("Chess.com username").fill("erik");
      await press(page, "Find");
      await page.getByTestId("chesscom-yes").click();
      await press(page, "Disconnect");
      await closes(page, box(page, "Disconnect Chess.com?"));
    }
    if (part === "Help and about")
      for (const name of ["Report an issue", "Request a feature"]) {
        await press(page, name);
        await closes(page, box(page, name));
      }
    await back(page);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await onTab(page, "Settings");
  }
  await back(page);
  await onTab(page, "Play");
});

test("a child: the question at the first start stays, Play safely and Parent controls close", async ({
  page,
}) => {
  await page.goto("./");
  const age = box(page, "Are you 13 or older?");
  await expect(age).toBeVisible();
  await back(page);
  await expect(age).toBeVisible();
  expect(await leftApp(page)).toBe(0);
  await press(page, "No");
  await press(page, "Online");
  await closes(page, box(page, "Play safely"));
  await tab(page, "Settings").click();
  await press(page, "Manage");
  await closes(page, box(page, "Parent controls"));
});

test("a child's online game: the windows that say a parent decides close", async ({ page }) => {
  await page.goto("./?online=none");
  await press(page, "No", "Online");
  await page.getByLabel("I understand").check();
  await press(page, "Continue");
  await page.getByTestId("online-create").click();
  await friend(page, "friendJoins");
  await friend(page, "friendInvitesChat");
  await press(page, "Chat");
  await closes(page, box(page, "Game chat"));
  // A call opens its window by itself.
  await friend(page, "friendCalls");
  await closes(page, box(page, "Voice call"));
  await leaves(page);
});

for (const [key, title] of [
  ["android.feedback.v1", "Help improve 8th Rank"],
  ["android.support.v1", "Keep 8th Rank free"],
] as const)
  test(`a reminder at the start closes: ${title}`, async ({ page }) => {
    await page.addInitScript((name) => localStorage.setItem(name, '{"due":1}'), key);
    await page.goto("./?online=none");
    await press(page, "Yes");
    await closes(page, box(page, title));
  });

test("the window of an error closes, and nothing is sent", async ({ page }) => {
  await open(page);
  await page.evaluate((marker) => {
    setTimeout(() => {
      throw new Error(`the board fell off ${marker}`);
    });
  }, TEST_ERROR_MARKER);
  await closes(page, box(page, /^Something went wrong/));
  expect(await page.evaluate(() => window.__eighthRankE2e?.sentReports())).toEqual([]);
});

test("an update on its way: Back is its Cancel, and later its Close", async ({ page }) => {
  await open(page);
  const cancelled = await page.evaluateHandle(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => unknown } })
      .__TAURI_INTERNALS__;
    const { invoke } = tauri;
    const list: unknown[] = [];
    tauri.invoke = (command, args, ...rest) => {
      if (command === "android_update_cancel") return Promise.resolve(list.push(args));
      if (command !== "android_update") return invoke(command, args, ...rest);
      const { install, onProgress } = args as {
        install: boolean;
        onProgress: { onmessage(n: number): void };
      };
      if (!install) return Promise.resolve("available");
      if (list.length) return Promise.reject("space");
      onProgress.onmessage(42);
      return new Promise(() => {});
    };
    return list;
  });
  await tab(page, "Settings").click();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Updates" }).click();
  await press(page, "Check for updates", "Update");
  await expect(box(page, "Update 8th Rank")).toContainText("Downloading, 42%");
  await closes(page, box(page, "Update 8th Rank"));
  expect(await cancelled.evaluate((list) => list.length)).toBe(1);
  await press(page, "Update");
  await expect(box(page, "Update 8th Rank")).toContainText("not enough free space");
  await closes(page, box(page, "Update 8th Rank"));
  await expect(button(page, "Back to Settings")).toBeVisible();
});

test("an online game: its windows and menus close, and Back never leaves the game", async ({ page }) => {
  await open(page, [], "./?online=none");
  await page.getByTestId("online-open").click();
  await closes(page, box(page, "Play a friend online"));
  await onlineGame(page);
  await play(page, "e2", "e4");
  await friend(page, "friendMove", "e7e5");
  for (const [name, title] of [
    ["Rename this board", "Rename this board"],
    ["Chat", "Game chat"],
    ["Voice call", "Voice call"],
  ] as const) {
    await press(page, name);
    await closes(page, box(page, title));
  }
  await press(page, "Game menu");
  await closes(page, page.getByRole("menu"));
  await press(page, "Game menu");
  await page.getByTestId("online-resign").click();
  await closes(page, box(page, "Resign this game?"));
  await press(page, "Game menu");
  await page.getByTestId("online-leave").click();
  await closes(page, box(page, "Leave the game? Your clock keeps running."));
  // Another board is made, its code sent: Back is Done, and the friend can still come.
  await press(page, "Add board");
  const dialog = box(page, "Play a friend online");
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await closes(page, dialog);
  await friend(page, "friendJoins");
  await page.getByTestId("phone-board-selector").click();
  await closes(page, page.getByRole("menu"));
  await leaves(page);
  const calls = await page.evaluate(() => window.__eighthRankE2e?.online.calls());
  expect(calls?.leave ?? 0).toBe(0);
  expect(await page.evaluate(() => window.__eighthRankE2e?.online.sent().map((m) => m.type))).toEqual([
    "move",
  ]);
});

test("between Join and the board of an online game, Back waits: the game is never lost", async ({ page }) => {
  await open(page, [], "./?online=none");
  await page.getByTestId("online-open").click();
  const dialog = box(page, "Play a friend online");
  await dialog.getByText("Join a game", { exact: true }).click();
  await dialog.getByTestId("online-code-input").fill("03RJ-0XDW-T5HA");
  await dialog.getByTestId("online-find").click();
  await expect(dialog.getByTestId("online-invitation")).toBeVisible();
  await friend(page, "holdStart");
  await dialog.getByTestId("online-join").click();
  await expect(dialog.getByTestId("online-join")).toBeDisabled();
  await back(page);
  await friend(page, "releaseStart");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  await friend(page, "friendMove", "e2e4");
  await marked(page);
  expect(await leftApp(page)).toBe(0);
  const calls = await page.evaluate(() => window.__eighthRankE2e?.online.calls());
  expect(calls?.leave ?? 0).toBe(0);
});

test("a saved online game: its question closes, and the game is kept", async ({ page }) => {
  await open(page, [], "./?online=saved");
  await page.getByTestId("online-open").click();
  await closes(page, box(page, "Saved online game"));
  const calls = await page.evaluate(() => window.__eighthRankE2e?.online.calls());
  expect(calls?.leave ?? 0).toBe(0);
});

test("a session: its windows close, the session goes on, and its form goes back to Play", async ({
  page,
}) => {
  await open(page, [["player.name", '"Asha"']], "./?class=two");
  await press(page, "Sessions");
  await back(page);
  await expect(page.getByTestId("sessions-start")).toHaveCount(0);
  await press(page, "Sessions");
  await page.getByTestId("session-code-input").fill("7KQ2-M9XA-3FD8");
  await page.getByTestId("session-join").click();
  const session = page.getByTestId("session-panel");
  await expect(session).toBeVisible();
  await page.getByTestId("chat-open-group").click();
  await closes(page, box(page, "Group chat"));
  await page.getByTestId("session-participants").click();
  await closes(page, box(page, "Participants"));
  await page.getByTestId("session-participants").click();
  await page.getByTestId("chat-open-0").click();
  await closes(page, box(page, /^Private chat/));
  await page.evaluate(() =>
    window.__eighthRankE2e?.sessionPuzzle({ round: 1, data: { kind: "recap", scores: [[1, 10]] } }),
  );
  await page.getByTestId("session-scoreboard").click();
  await closes(page, box(page, "Puzzle results"));
  await leaves(page);
  await expect(session).toBeVisible();
});
