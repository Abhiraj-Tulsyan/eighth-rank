// Real Android touches in a disposable AVD. Never clear data on a review device.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _android as android, expect } from "@playwright/test";
import reference from "../src-tauri/tests/fixtures/maia/reference.json" with { type: "json" };
import { aLegalMove } from "./a-legal-move.mjs";
import { checkAppFocus, goHome } from "./android-focus.mjs";
import { capture } from "./android-screens.mjs";
import { openAppPage } from "./android-webview.mjs";
export function webviewBounds(activity, windows) {
  const frame = activity.match(/\.RustWebView\{[^\n]*? (\d+),(\d+)-(\d+),(\d+)/);
  assert(frame, "No running 8th Rank WebView");
  const [x, y, right, bottom] = frame.slice(1, 5).map(Number);
  // Android 10 reports stable content bounds instead of separate bar frames.
  const stable = windows.match(/mStable=\[0,(\d+)\]\[\d+,(\d+)\]/);
  if (stable) assert(y >= Number(stable[1]) && bottom <= Number(stable[2]), "System bars overlap");
  const status = windows.match(/type=statusBars frame=\[0,0\]\[\d+,(\d+)\] visible=true/);
  const gesture = windows.match(/type=navigationBars frame=\[0,(\d+)\]\[\d+,\d+\] visible=true/);
  if (status) assert(y >= Number(status[1]), "Android status bar overlaps the app");
  if (gesture) assert(bottom <= Number(gesture[1]), "Android gesture bar overlaps the app");
  return { x, y, width: right - x, height: bottom - y };
}
const pkg = "org.eighthrank.chess.debug";
const serial = process.env.ANDROID_TEST_SERIAL ?? "emulator-5582";
assert(/^emulator-\d+$/.test(serial));
const adb = (...args) =>
  execFileSync("adb", ["-s", serial, ...args], {
    encoding: "utf8",
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
  });
assert.equal(adb("emu", "avd", "name").split(/\r?\n/)[0], "Eighth_Rank_UI_Tests");
const shell = (...args) => adb("shell", ...args).trim();
/** A shell command that may take longer than adb's usual 15 s (a cold start on a busy emulator). */
const slow = (...args) =>
  execFileSync("adb", ["-s", serial, "shell", ...args], { encoding: "utf8", timeout: 90000 }).trim();
const clear = () => {
  assert.equal(shell("pm", "clear", pkg), "Success");
  shell("appops", "reset", pkg); // pm clear keeps the permission to install.
  // pm clear says Success before its clean-up is done (#67). One second later Android kills what
  // runs of the app ("Destroy timeout of remove-task"), also an app that has just been opened.
  shell("sleep", "2");
  slow("am", "wait-for-broadcast-idle");
};
const activity = `${pkg}/org.eighthrank.chess.MainActivity`;
const launch = () => {
  const said = slow("am", "start", "-W", "-n", activity);
  assert.match(said, /Status: ok/, `the app did not start: ${said}`);
};
const engine = () => shell("pidof libstockfish.so || true");
function point(box, square, black, scale, frame) {
  let file = square.charCodeAt(0) - 97;
  let rank = 8 - Number(square[1]);
  if (black) {
    file = 7 - file;
    rank = 7 - rank;
  }
  return [
    Math.round(frame.x + (box.x + ((file + 0.5) * box.width) / 8) * scale),
    Math.round(frame.y + (box.y + ((rank + 0.5) * box.height) / 8) * scale),
  ];
}
const onTop = () => shell("dumpsys activity activities | grep ResumedActivity || true");
// Looks now and then: a call to adb stops this program, and with it the download it serves.
const installerOnTop = () => expect.poll(onTop, { timeout: 60000 }).toContain("packageinstaller");
/** Presses a button of Android's installer, once it is on the screen. */
async function tapInstaller(name) {
  await installerOnTop();
  // In front is not drawn yet: until then uiautomator finds an empty screen and writes no file.
  let button;
  const look = () => {
    slow("rm -f /sdcard/screen.xml; uiautomator dump /sdcard/screen.xml");
    const nodes = shell("cat /sdcard/screen.xml || true").match(/<node [^>]*>/g) ?? [];
    button = nodes.find((node) => name.test(node.match(/ text="([^"]*)"/)[1]));
    return button !== undefined;
  };
  await expect.poll(look, { timeout: 60000, message: `Android's installer shows ${name}` }).toBe(true);
  const [left, top, right, bottom] = button.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).slice(1);
  shell("input", "tap", `${(+left + +right) >> 1}`, `${(+top + +bottom) >> 1}`);
}
let casesRun = 0;
async function exercise(name, run) {
  if (process.env.ANDROID_CASE && !name.includes(process.env.ANDROID_CASE)) return;
  casesRun++;
  clear();
  launch();
  const devices = await android.devices();
  try {
    const device = devices.find((d) => d.serial() === serial);
    const page = () => openAppPage(device, pkg);
    const p = await page();
    await expect(p.getByText("Are you 13 or older?", { exact: true })).toBeVisible();
    await p.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
    const runningView = () => shell("dumpsys activity top | grep -F '.RustWebView{' || true");
    // The WebView can connect to Playwright before Android has laid out
    // the activity on a cold boot. Only measure the actual visible frame.
    await expect.poll(runningView, { timeout: 10000 }).toMatch(/RustWebView.*-\d{3,},\d{3,}/);
    const frame = webviewBounds(
      runningView(),
      shell("dumpsys window |grep -E 'type=(statusBars|navigationBars) frame=|mStable=\\['"),
    );
    const scale = await p.evaluate(() => devicePixelRatio);
    const button = (name) => p.getByRole("button", { name, exact: true });
    const click = async (name) => button(name).click();
    const touch = async (from, to, screen = p, lastMove) => {
      // Android input bypasses Playwright's hit testing. A closing settings
      // dialog can still intercept the first finger down on the board.
      const hit = () =>
        screen.locator("cg-board").evaluate((board) => {
          const box = board.getBoundingClientRect();
          const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return board.contains(target) ? "board" : (target?.className ?? "off screen");
        });
      const initial = await hit();
      if (initial !== "board") console.log("Waiting for board input behind", initial);
      await expect.poll(hit).toBe("board");
      const box = await screen.locator("cg-board").boundingBox();
      const black = (await screen.getByTestId("board").getAttribute("data-orientation")) === "black";
      const coord = (sq) => point(box, sq, black, scale, frame);
      assert(
        shell("dumpsys activity activities |grep -E 'topResumedActivity|mResumedActivity'").includes(pkg),
      );
      // Resumed is not enough: a real touch goes to the window with focus (#63).
      await checkAppFocus(device, pkg, "--emulators");
      if (lastMove) {
        // A busy WebView can coalesce MOVE events. Send one intermediate
        // square and lift directly on the destination without another MOVE.
        shell(
          `input motionevent DOWN ${coord(from).join(" ")} && ` +
            `input motionevent MOVE ${coord(lastMove).join(" ")} && sleep 0.1 && ` +
            `input motionevent UP ${coord(to).join(" ")}`,
        );
      } else if (to) shell("input", "swipe", ...coord(from).map(String), ...coord(to).map(String), "360");
      else shell("input", "tap", ...coord(from).map(String));
    };
    const restart = async () => {
      shell("am", "force-stop", pkg);
      await expect.poll(() => device.webViews().some((view) => view.pkg() === pkg)).toBe(false);
      launch();
      return page();
    };
    const last = await run({ p, restart, button, click, touch });
    await expect((last ?? p).getByTestId("error-report-dialog")).toHaveCount(0);
    console.log("PASS", name);
  } finally {
    await Promise.all(devices.map((d) => d.close()));
    shell("am", "force-stop", pkg);
  }
}
const shot = (p, name) => capture(serial, p, name);
async function fits(p) {
  const problems = await p.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        "main, nav, [data-board-page], [data-board-top], [data-board-panel], [data-board-top] button, [data-board-panel] button",
      ),
    ).flatMap((el) =>
      el.scrollWidth > el.clientWidth + 2 && el.clientWidth
        ? [[el.tagName, el.className, el.scrollWidth - el.clientWidth]]
        : [],
    ),
  );
  assert.deepEqual(problems, [], `Horizontal overflow: ${JSON.stringify(problems)}`);
}
async function centered(p) {
  const compactLesson = await p
    .locator(
      '[data-testid="tactics-topic"],[data-testid="tactics-counter"],[data-testid="basics-lesson"],[data-testid="draws-lesson"]',
    )
    .count();
  if (compactLesson) {
    const top = await p.locator("[data-board-top]").boundingBox();
    const rect = await p.locator("cg-board").boundingBox();
    assert(
      rect.y - top.y - top.height < 10 && rect.y >= top.y + top.height - 1,
      "Keep board close to heading",
    );
    return rect;
  }
  // Measure the whole play area in one frame. A busy WebView can take
  // longer than 400 ms to answer even when the eval bar is already visible.
  const { bounds, dx, dy, viewport } = await p.locator("cg-board").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const main = document.querySelector("main").getBoundingClientRect();
    const bar = document.querySelector('[data-testid="eval-bar"]')?.getBoundingClientRect();
    const left = bar?.width ? bar.left : rect.left;
    return {
      bounds: rect.toJSON(),
      dx: (left + rect.right - main.left - main.right) / 2,
      dy: (rect.top + rect.bottom - main.top - main.bottom) / 2,
      viewport: innerWidth,
    };
  });
  assert(Math.abs(dx) < 5 && Math.abs(dy) < 5, `Board is off centre by (${dx}, ${dy})`);
  assert(bounds.width > viewport * 0.68, "Board is too small");
  return bounds;
}
async function aboveBoard(p, controls) {
  const lesson = await p.locator('[data-board-page="lesson"]').count();
  const board = lesson ? await p.locator("cg-board").boundingBox() : await centered(p);
  if (lesson) {
    const main = await p.locator("main").boundingBox();
    assert(
      Math.abs(board.x + board.width / 2 - main.width / 2) < 5 && Math.abs(board.width - board.height) < 1,
    );
  }
  for (const control of controls) {
    const rect = await control.boundingBox();
    assert(rect && rect.y + rect.height <= board.y + 1, "Controls must stay above the board");
  }
}
async function localControls(p, action = "New game") {
  const board = await p.locator("cg-board").boundingBox();
  const moves = await p.getByRole("button", { name: "Back", exact: true }).boundingBox();
  const flip = await p.getByRole("button", { name: "Flip board" }).boundingBox();
  const gaps = [moves.y - board.y - board.height, flip.y - moves.y - moves.height];
  assert(
    gaps.every((g) => g >= 3 && g <= 22),
    `Local Play control gaps: ${gaps.join(", ")}`,
  );
  assert(Math.abs(board.width - board.height) < 1);
  await expect(p.getByRole("button", { name: action, exact: true })).toBeInViewport({ ratio: 0.99 });
}
await exercise("release square wins over the last touchmove", async ({ p, touch }) => {
  await touch("d2", "d4");
  const strip = p.getByTestId("move-strip");
  await expect(strip).toContainText("d4");
  await touch("e7", "e5", p, "e6");
  await expect(strip).toContainText("e5");
  await expect(strip).not.toContainText("e6");
  await touch("d4", "e5");
  await expect(strip).toContainText("dxe5");
});

await exercise("centered Play, tap, drag, history and restore", async ({ p, restart, touch, click }) => {
  await expect(p.locator("html")).toHaveAttribute("data-mantine-color-scheme", "light");
  await centered(p);
  await fits(p);
  await shot(p, "01-play");
  await localControls(p, "Reset board");
  for (const name of ["Friend", "Computer"]) {
    await expect(p.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "false");
  }
  await touch("e2");
  await touch("e4");
  await expect(p.getByTestId("move-strip")).toContainText("e4");
  await touch("e7", "e5");
  await expect(p.getByTestId("move-strip")).toContainText("e5");
  await shot(p, "02-pass-play");
  await expect(p.getByRole("button", { name: "All moves" })).toHaveCount(0);
  await click("Back");
  const current = p.getByTestId("move-strip").locator("[aria-current]");
  await expect(current).toContainText("e4");
  await expect(p.getByText(/Move 1 of 2|Return to game/)).toHaveCount(0);
  const selected = await current.locator("span").boundingBox();
  const tap = await current.boundingBox();
  assert(selected.height <= 34 && tap.height >= 44);
  assert(Math.abs(selected.x + selected.width / 2 - tap.x - tap.width / 2) < 1);
  await shot(p, "03-move-list");
  await click("Forward");
  await expect(current).toContainText("e5");
  const options = p.getByRole("button", { name: "Game options" });
  await expect(options).toHaveCount(0);
  await click("Games");
  // Games opens on Computer: one filter is always on.
  await expect(p.getByRole("button", { name: "Computer", pressed: true })).toBeVisible();
  await expect(p.getByText("Your games against the computer will appear here.")).toBeVisible();
  await click("Play");
  await click("Reset board");
  await expect(p.getByTestId("move-strip")).toBeEmpty();
  await click("Friend");
  await p.getByText("No clock", { exact: true }).click();
  await click("Start game");
  await expect(options).toHaveCount(0);
  for (const [from, to, san] of [
    ["d2", "d4", "d4"],
    ["e7", "e5", "e5"],
    ["d4", "e5", "dxe5"],
  ]) {
    await touch(from, to);
    await expect(p.getByTestId("move-strip")).toContainText(san);
  }
  await expect(options).toBeVisible();
  await click("Back");
  await expect(options).toHaveCount(0);
  await click("Forward");
  await click("Home");
  await expect(p.getByText("Return to Home?")).toBeVisible();
  await shot(p, "03-home");
  await click("Cancel");
  await expect(p.getByTestId("move-strip")).toContainText("dxe5");
  await click("Home");
  await click("Go Home");
  await expect(p.getByTestId("move-strip")).toBeEmpty();
  await expect(options).toHaveCount(0);
  await click("Games");
  // Games opens on Computer: a game with a friend here is under Local Friend.
  await click("Local Friend");
  await expect(p.getByText(/· 2 moves/)).toBeVisible();
  await shot(p, "04-games");
  const reopened = await restart();
  await expect(reopened.getByTestId("move-strip")).toBeEmpty();
  await reopened.getByRole("button", { name: "Games", exact: true }).click();
  await reopened.getByRole("button", { name: "Local Friend", exact: true }).click();
  await reopened.getByRole("button", { name: /White vs Black/ }).click();
  await expect(reopened.getByTestId("move-strip")).toContainText("dxe5");
  await shot(reopened, "05-continued-friend");
  return reopened;
});
await exercise("Back closes a window, goes one step up, and leaves the app running", async (tools) => {
  const { p, button, click, touch } = tools;
  // Each page of the phone app has a browser test (e2e/android/back.spec.ts); this is Android's half.
  const back = () => shell("input", "keyevent", "KEYCODE_BACK");
  await touch("e2", "e4");
  const strip = p.getByTestId("move-strip");
  await expect(strip).toContainText("e4");
  await click("Computer");
  await expect(p.getByRole("dialog", { name: "Play the computer" })).toBeVisible();
  back();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await click("Learn");
  await click("Basics");
  await click("The board");
  for (const name of ["Back to the lessons", "Back to Learn"]) {
    await expect(button(name)).toBeVisible();
    back();
    await expect(button(name)).toHaveCount(0);
  }
  await expect(button("Learn")).toHaveAttribute("aria-current", "page");
  back();
  await expect(button("Play")).toHaveAttribute("aria-current", "page");
  assert(onTop().includes(pkg), "Back from Learn must not leave the app");
  const running = shell("pidof", pkg);
  back();
  await expect.poll(onTop, { timeout: 60000 }).not.toContain(pkg);
  launch();
  await expect.poll(onTop, { timeout: 60000 }).toContain(pkg);
  assert.equal(shell("pidof", pkg), running, "Back must not end the app");
  // The same page went on: this board is not saved, so a page loaded again would have lost the move.
  await expect(strip).toContainText("e4");
});
await exercise(
  "Computer Home confirms before move one and during a game",
  async ({ p, click, touch, button }) => {
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    await click("Home");
    await expect(p.getByText("Return to Home?")).toBeVisible();
    await expect(p.getByText(/No moves yet/)).toBeVisible();
    await shot(p, "06-computer-empty-home");
    await click("Cancel");
    await touch("e2", "e4");
    await expect(p.getByTestId("move-strip")).toContainText("e4");
    // Stockfish's reply starts another save and can disable Go Home between
    // pointer down and up. Wait for both moves before checking the saved state.
    await expect(p.getByTestId("move-strip").getByRole("button")).toHaveCount(2, { timeout: 18000 });
    await click("Home");
    await expect(p.getByText("Return to Home?")).toBeVisible();
    await expect(p.getByText(/Your game is saved/)).toBeVisible();
    await expect(button("Go Home")).toBeEnabled();
    await shot(p, "06-computer-home");
    await click("Go Home");
    await expect(button("Reset board")).toBeVisible();
    await click("Computer");
    await expect(button("Continue")).toBeVisible();
  },
);

await exercise(
  "Resume local matches by opponent and filter saved games",
  async ({ p, click, button, touch, restart }) => {
    const moves = p.getByTestId("move-strip");
    await click("Friend");
    await click("Start game");
    await touch("e2", "e4");
    await expect(moves).toContainText("e4");
    await click("Home");
    await click("Go Home");
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    await touch("d2", "d4");
    await expect(moves.getByRole("button")).toHaveCount(2, { timeout: 18000 });
    await click("Home");
    await click("Go Home");
    await click("Computer");
    await expect(button("Continue")).toBeVisible();
    await shot(p, "06-continue-computer");
    await click("Continue");
    await expect(moves).toContainText("d4");
    await click("Home");
    await click("Go Home");
    await click("Games");
    const games = p.locator("[data-games]");
    await click("Local Friend");
    await expect(games.getByText("White vs Black")).toBeVisible();
    await expect(games.getByText(/Stockfish/)).toHaveCount(0);
    const selected = games.getByRole("button", { name: "Local Friend", pressed: true });
    const filter = await selected.evaluate((el) => {
      const tap = el.getBoundingClientRect();
      const highlight = (el.firstElementChild ?? el).getBoundingClientRect();
      return {
        height: highlight.height,
        target: tap.height,
        center: highlight.y + highlight.height / 2 - tap.y - tap.height / 2,
      };
    });
    assert(
      filter.height <= 32 && filter.target >= 44 && Math.abs(filter.center) < 1,
      `Expected a compact centred filter with a full tap area, got ${JSON.stringify(filter)}`,
    );
    await shot(p, "07-game-filters");
    await click("Computer");
    await expect(games.getByText(/Stockfish/)).toBeVisible();
    await expect(games.getByText("White vs Black")).toHaveCount(0);
    await click("Online");
    await expect(p.getByText("Your online games will appear here.")).toBeVisible();
    // A second tap keeps Online on (there is no "no filter").
    await click("Online");
    await expect(games.getByRole("button", { name: "Online", pressed: true })).toBeVisible();
    await expect(games.getByText(/Stockfish/)).toHaveCount(0);
    await fits(p);
    const reopened = await restart();
    const press = async (name) => reopened.getByRole("button", { name, exact: true }).click();
    await press("Friend");
    await expect(reopened.getByRole("button", { name: "Continue" })).toBeVisible();
    await shot(reopened, "08-continue-friend");
    await press("Continue");
    await expect(reopened.getByTestId("move-strip")).toContainText("e4");
    await expect(reopened.getByRole("timer", { name: "Black's clock" })).toBeVisible();
    return reopened;
  },
);

await exercise("native Stockfish, move, variation, back and stop", async ({ p, click, touch, button }) => {
  await click("Analysis");
  await expect(p.getByTestId("engine-name")).toContainText("Stockfish 19");
  await expect(p.getByTestId("engine-line")).toHaveCount(2, { timeout: 15000 });
  assert(engine());
  await fits(p);
  assert((await p.getByTestId("engine-line").first().boundingBox()).height >= 27, "Small engine row");
  await shot(p, "10-analysis");
  const header = await button("New board").boundingBox();
  assert(header.height >= 44 && (await button("New board").getAttribute("data-variant")) === "subtle");
  const gear = await button("Analysis settings").boundingBox();
  assert((await p.evaluate(() => innerWidth)) - gear.x - gear.width >= 14, "Space beside the gear");
  const board = await p.locator("cg-board").boundingBox();
  const steps = await p.locator("[data-steps] button").evaluateAll((buttons) =>
    buttons.map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const inset = parseFloat(getComputedStyle(el).borderTopWidth);
      return {
        x,
        y,
        width,
        height,
        inset,
        hit: [-20, 20].every((dx) =>
          el.contains(document.elementFromPoint(x + width / 2 + dx, y + height / 2)),
        ),
      };
    }),
  );
  assert.equal(steps.length, 6);
  assert(
    steps.every(
      (s) =>
        s.width >= 44 &&
        s.height >= 44 &&
        s.width - 2 * s.inset <= 36 &&
        s.height - 2 * s.inset <= 36 &&
        s.y + s.inset >= board.y + board.height + 9,
    ),
    "Compact controls with a clear gap under the board",
  );
  assert(
    steps.slice(1).every((s, i) => s.x - steps[i].x >= 44),
    "Separate touch targets",
  );
  assert(steps[4].hit && steps[5].hit, "Flip and Safety have larger touch areas than their icons");
  assert(
    Math.abs(steps[0].x + steps[5].x + steps[5].width - (await p.evaluate(() => innerWidth))) < 2,
    "Centred controls",
  );
  await click("Flip board");
  await expect(p.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  await click("Flip board");
  await click("Safety view");
  await expect(button("Safety view")).toHaveAttribute("aria-pressed", "true");
  await click("Safety view");
  await aboveBoard(p, [button("New board")]);
  await expect(button("Main line")).toHaveCount(0);
  await expect(button("Delete")).toHaveCount(0);
  await expect(p.getByText("Move a piece or tap an engine line.")).toHaveCount(0);
  await expect(button("New board")).toBeInViewport({ ratio: 0.98 });
  await click("Analysis settings");
  await expect(p.getByTestId("depth-value")).toHaveText("9");
  await expect(p.getByRole("slider")).toHaveAttribute("aria-valuemax", "15");
  const choices = p.getByRole("radiogroup", { name: "Number of lines" });
  await expect(choices.getByRole("radio")).toHaveCount(3);
  await expect(choices.getByLabel("2", { exact: true })).toBeChecked();
  await shot(p, "15-analysis-settings");
  await p.keyboard.press("Escape");
  await click("Load");
  await expect(p.getByLabel("FEN or PGN")).not.toBeFocused();
  await expect(p.getByRole("dialog").getByRole("button", { name: "Load", exact: true })).toBeInViewport({
    ratio: 0.98,
  });
  await shot(p, "16-analysis-load");
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await aboveBoard(p, [
    p.getByTestId("engine-line").last(),
    p.getByRole("button", { name: "Analysis settings" }),
    p.getByRole("button", { name: "Load", exact: true }),
  ]);
  await touch("e2", "e4");
  await expect(p.locator('[data-node="e2e4"]')).toBeVisible();
  await expect(p.getByTestId("engine-line").first()).toContainText(/1[. …]+[a-zA-Z]/);
  await click("Back");
  await touch("d2", "d4");
  await expect(p.locator('[data-node="d2d4"]')).toBeVisible();
  await shot(p, "11-analysis-variation");
  await expect(p.locator('[data-node="e2e4"]')).toBeVisible();
  await click("Play");
  await expect.poll(engine).toBe("");
  await expect(p.getByTestId("move-strip")).toBeEmpty();
});
// The network that ships with the app, run by the phone itself (docs/maia.md).
await exercise("Maia plays, is saved and goes on after a restart", async ({ p, click, touch, restart }) => {
  // It answers as the original Maia code did (scripts/maia/reference.py), on this processor too.
  const asked = reference.map((r) => ({ fens: r.fens, moves: Object.keys(r.moves), rating: r.rating }));
  const chances = await p.evaluate(
    (questions) => Promise.all(questions.map((q) => window.__TAURI_INTERNALS__.invoke("maia_answer", q))),
    asked,
  );
  assert.equal(chances.length, 20);
  for (const [i, original] of reference.entries())
    for (const [j, [move, chance]] of Object.entries(original.moves).entries())
      assert(Math.abs(chances[i].moves[j] - chance) < 0.002, `${original.name}: ${move}`);
  // On one thread: without RTEN_NUM_THREADS (MainActivity.kt) it takes one for every core.
  const threads = shell(`run-as ${pkg} sh -c 'cat /proc/$(pidof ${pkg})/task/*/comm'`).split(/\r?\n/);
  assert.deepEqual(
    threads.filter((name) => name.startsWith("rten")),
    ["rten-0"],
  );
  await click("Computer");
  const dialog = p.getByRole("dialog", { name: "Play the computer" });
  await expect(dialog).toHaveCSS("opacity", "1");
  await dialog.getByText("White", { exact: true }).click();
  await shot(p, "40-new-game-stockfish");
  await dialog.getByText("Maia", { exact: true }).click();
  await expect(dialog.getByTestId("level-description")).toHaveText("1000");
  await shot(p, "41-new-game-maia");
  await click("Start game");
  await expect(dialog).toHaveCount(0);
  let screen = p;
  const played = () => screen.getByTestId("move-strip").getByRole("button");
  const answers = (count) => expect(played()).toHaveCount(count, { timeout: 18000 });
  const sans = async () =>
    (await played().allTextContents()).map((text) => text.replace(/^\d+\.+/, "").trim()); // "1.e4"
  await touch("e2", "e4");
  await answers(2);
  await touch(...aLegalMove(await sans()));
  await answers(4);
  await fits(p);
  await shot(p, "42-game-against-maia");
  const moves = await sans();
  screen = await restart();
  await screen.getByRole("button", { name: "Games", exact: true }).click();
  const saved = screen.getByRole("button", { name: /Maia 1000/ });
  await expect(saved).toBeVisible();
  await shot(screen, "43-games");
  await saved.click();
  await expect.poll(sans).toEqual(moves);
  await touch(...aLegalMove(moves), screen);
  await answers(6);
  return screen;
});
await exercise("Analysis header stays fixed as Stockfish updates", async ({ p, click, touch }) => {
  await click("Analysis");
  const lines = p.getByTestId("engine-line");
  await expect(lines).toHaveCount(2, { timeout: 30000 });
  await click("Analysis settings");
  await p.getByRole("radiogroup", { name: "Number of lines" }).getByText("3", { exact: true }).click();
  await p.keyboard.press("Escape");
  await expect(lines).toHaveCount(3, { timeout: 30000 });
  // Sample the real layout in each calculation state, even if Stockfish finishes in one frame.
  const positions = await p.locator("[data-board-top]").evaluate((top) => {
    const rows = [...top.querySelectorAll('[data-testid="engine-line"]')];
    const boxes = () =>
      [
        top.firstElementChild,
        ...top.firstElementChild.querySelectorAll("button"),
        document.querySelector("cg-board"),
      ].map((el) => el.getBoundingClientRect().top);
    const full = boxes();
    const samples = [0, 1, 2].map((count) => {
      rows.forEach((row, i) => {
        row.style.display = i < count ? "" : "none";
      });
      return boxes();
    });
    for (const row of rows) row.style.removeProperty("display");
    return { full, samples };
  });
  for (const sample of positions.samples) assert.deepEqual(sample, positions.full);
  await touch("e2", "e4");
  await expect(p.locator('[data-node="e2e4"]')).toBeVisible();
  await expect(lines).toHaveCount(3, { timeout: 30000 });
  await aboveBoard(p, [lines.last()]);
  await expect(lines.last()).toBeInViewport({ ratio: 0.98 });
  await expect(p.getByRole("button", { name: "New board" })).toBeInViewport({ ratio: 0.99 });
  await shot(p, "10-three-lines");
});
await exercise("Analysis grades stay beside the correct move", async ({ p, click, touch }) => {
  await click("Analysis");
  await expect(p.getByTestId("engine-depth")).toHaveText("depth 9", { timeout: 30000 });
  // Analysis shows the lines' header on a tall screen (the test AVD's): toHaveText passes hidden ones.
  await expect(p.getByTestId("engine-depth")).toBeVisible();
  const grades = p.getByTestId("move-quality");
  for (const [i, uci] of ["e2e4", "e7e5", "d2d3"].entries()) {
    await touch(uci.slice(0, 2), uci.slice(2));
    await expect(grades).toHaveCount(i + 1, { timeout: 30000 });
  }
  await shot(p, "11-analysis-grades");
  const gaps = await grades.evaluateAll((els) =>
    els.map((grade) => {
      const button = grade.closest("button");
      if (!button) return null;
      const range = document.createRange();
      range.selectNodeContents(button.firstChild);
      return grade.getBoundingClientRect().left - range.getBoundingClientRect().right;
    }),
  );
  assert(
    gaps.every((gap) => gap >= 1 && gap <= 4),
    "Each grade belongs within a few pixels of its move",
  );
  await grades.nth(1).click();
  await expect(p.locator("[data-node][data-current]")).toHaveAttribute("data-node", "e2e4 e7e5");
});
await exercise("Analysis marks every move after a jump to the end", async ({ p, click }) => {
  // #92: positions passed by quick steps were never searched, so their moves stayed unmarked.
  await click("Analysis");
  await click("Load");
  await p.getByLabel("FEN or PGN").fill("1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5");
  await p.getByRole("dialog").getByRole("button", { name: "Load", exact: true }).click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await click("Last move");
  await expect(p.locator("[data-node][data-current]")).toHaveAttribute(
    "data-node",
    "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5",
  );
  await expect(p.getByTestId("move-quality")).toHaveCount(6, { timeout: 60000 });
  await shot(p, "11-analysis-jump-marks");
});
await exercise(
  "Analysis deletes only the chosen engine continuation",
  async ({ p, click, touch, button }) => {
    await click("Analysis");
    await touch("e2", "e4");
    await touch("e7", "e5");
    await click("Back");
    await expect(p.getByTestId("engine-depth")).toHaveText("depth 9", { timeout: 30000 });
    await expect(p.getByTestId("engine-depth")).toBeVisible();
    const line = p
      .getByTestId("engine-line")
      .filter({ hasNotText: /1\.\.\. e5\b/ })
      .first();
    await line.click();
    const selected = p.locator("[data-node][data-current]");
    const first = await selected.getAttribute("data-node");
    assert(first.startsWith("e2e4 ") && first !== "e2e4 e7e5");
    await click("Forward");
    await click("Back");
    await expect(selected).toHaveAttribute("data-node", first);
    await click("Delete move");
    await expect(p.getByRole("dialog")).toContainText("continuations");
    await shot(p, "11-remove-line");
    await click("Cancel");
    await expect(p.getByRole("dialog")).toHaveCount(0);
    await expect(selected).toHaveAttribute("data-node", first);
    await click("Delete move");
    await click("Delete");
    await expect(p.getByRole("dialog")).toHaveCount(0);
    await expect(selected).toHaveAttribute("data-node", "e2e4");
    await expect(p.locator("[data-node]")).toHaveCount(2);
    await click("Forward");
    await expect(selected).toHaveAttribute("data-node", "e2e4 e7e5");
    await click("First move");
    await expect(button("Delete move")).toHaveCount(0);
  },
);
await exercise("Analysis horizontal history, coaching and reset", async ({ p, click, touch }) => {
  const load = async (text) => {
    await click("Load");
    const dialog = p.getByRole("dialog");
    await dialog.getByLabel("FEN or PGN").fill(text);
    await dialog.getByRole("button", { name: "Load", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };
  await click("Analysis");
  await load(
    "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 *",
  );
  const moves = p.locator("[data-node]");
  await expect(moves).toHaveCount(20);
  await click("Last move");
  await expect(moves.last()).toBeInViewport({ ratio: 0.99 });
  assert(
    await moves.evaluateAll((nodes) => new Set(nodes.map((el) => el.getBoundingClientRect().top)).size === 1),
    "Single move row",
  );
  await shot(p, "11-long-line");
  await click("First move");
  await expect(moves.first()).toBeInViewport({ ratio: 0.99 });
  await click("New board");
  // It asks first, as Delete does: twenty moves would go.
  await expect(moves).toHaveCount(20);
  await p.getByRole("dialog").getByRole("button", { name: "New board" }).click();
  await expect(moves).toHaveCount(0);
  await load("r5k1/8/8/8/3Q4/8/8/7K w - - 0 1");
  await expect(p.getByTestId("engine-depth")).toHaveText("depth 9", { timeout: 30000 });
  await expect(p.getByTestId("engine-depth")).toBeVisible();
  await touch("d4", "a7");
  const coach = p.getByTestId("coach");
  await expect(coach).toBeInViewport({ ratio: 0.99, timeout: 30000 });
  await expect(moves.first()).toBeInViewport({ ratio: 0.99 });
  assert((await coach.boundingBox()).y > (await moves.first().boundingBox()).y);
  await shot(p, "11-coach");
  await click("Back");
  await expect(coach).toHaveCount(0);
  await click("Forward");
  await expect(coach).toBeInViewport({ ratio: 0.99 });
});
await exercise(
  "Forks header shares space with playback and leaves room for the lesson",
  async ({ p, click, button }) => {
    await click("Learn");
    await click("Tactics and mates");
    await p.getByRole("button", { name: /^Forks$/ }).click();
    const title = await p.getByTestId("tactics-topic").boundingBox();
    const forward = await button("Forward").boundingBox();
    const board = await centered(p);
    assert(
      Math.abs(title.y + title.height / 2 - forward.y - forward.height / 2) < 5 && board.y < 76,
      "Compact topic header",
    );
    await shot(p, "67-forks");
    await expect(p.getByTestId("tactics-explanation")).toBeInViewport({ ratio: 0.99 });
    const start = button("Solve 10 puzzles");
    await expect(start).toBeInViewport({ ratio: 0.99 });
    assert((await start.boundingBox()).height >= 40);
    await click("Forward");
    await expect(button("Back")).toBeEnabled();
    await click("Back");
    await expect(button("Back")).toBeDisabled();
    const back = p.locator("[data-board-top] button").first();
    const before = await back.boundingBox();
    await start.click();
    const counter = p.getByTestId("tactics-counter");
    // This is the first puzzle request after clearing app data. Building the
    // index can take as long as the first visit to the Puzzles tab.
    await expect(counter).toHaveText("Puzzle 1 of 10", { timeout: 60000 });
    await shot(p, "67-forks-start");
    const after = await back.boundingBox();
    assert(
      Math.abs(before.y - after.y) <= 3 && Math.abs(before.x - after.x) <= 3,
      "Keep the same heading when starting puzzles",
    );
    const surface = await p.locator("cg-board").boundingBox();
    const boxes = await p.getByRole("list", { name: "This round" }).boundingBox();
    const cells = await p
      .getByRole("list", { name: "This round" })
      .locator("li")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    assert(cells[0].left >= 3 && cells[1].left - cells[0].right >= 1.9, "Separate the ten targets");
    assert(surface.y - boxes.y - boxes.height < 12 && surface.y >= boxes.y + boxes.height - 1);
    for (const label of ["Hint", "Solution"]) {
      const action = button(label);
      const rect = await action.boundingBox();
      assert(rect.height >= 44 && rect.y - surface.y - surface.height < 22);
      const gap = await action.evaluate(
        (el) =>
          el.querySelector(".mantine-Button-label").getBoundingClientRect().left -
          el.querySelector("svg").getBoundingClientRect().right,
      );
      assert(gap >= 0 && gap <= 6, label + " icon spacing");
    }
    await click("Hint");
    await expect(button("Show where")).toBeEnabled();
    await shot(p, "67-forks-hint");
    await click("Solution");
    await click("Next puzzle");
    await expect(counter).toHaveText("Puzzle 2 of 10");
    await click("Hint");
    await click("Retry puzzle 1");
    await expect(counter).toHaveText(/1 of 10/);
    await expect(button("Hint")).toBeEnabled();
    await fits(p);
    await shot(p, "67-forks-retry");
    await click("Solution");
    await click("Return to puzzle 2");
    await expect(counter).toHaveText("Puzzle 2 of 10");
    await expect(button("Show where")).toBeEnabled();
    await fits(p);
  },
);
await exercise(
  "Learn shows Restart with a blocked pawn and a draw mistake",
  async ({ p, click, touch, button }) => {
    const checkRestart = async (id, image) => {
      const verdict = p.getByTestId(id);
      const restart = button("Start the step again");
      await expect(verdict).toContainText("Not allowed");
      await expect(restart).toBeInViewport({ ratio: 0.99 });
      await expect(verdict.getByRole("button", { name: "Start the step again" })).toBeVisible();
      const box = await restart.boundingBox();
      const rect = await verdict.boundingBox();
      assert(box.x > rect.x + rect.width / 2 && box.y - rect.y < 15);
      await shot(p, image);
      await restart.click();
      await expect(verdict).toHaveCount(0);
    };
    await click("Learn");
    await click("Basics");
    await click("The pawn");
    await click("Step 3");
    await touch("e4", "e5");
    await checkRestart("basics-feedback", "29-pawn-restart");
    await touch("e4", "f5");
    await expect(button("Next step")).toBeInViewport({ ratio: 0.99 });
    await click("Back to the lessons");
    await click("Back to Learn");
    await click("Theoretical draws");
    await click("King and pawn against king");
    await click("Step 4");
    await touch("e7", "e5");
    await expect(p.getByLabel("Or type your move")).toHaveCount(0);
    await checkRestart("draws-verdict", "69-draw-restart");
    await click("Step 6");
    await expect(p.getByTestId("draws-practice-count")).toBeVisible();
    await expect(p.getByLabel("Or type your move")).toHaveCount(0);
    await touch("e6", "d6");
    await expect(p.getByTestId("draws-practice-count")).toContainText("1 of 10", { timeout: 30000 });
    await shot(p, "69-draw-touch");
  },
);
await exercise("Play uses spare room above the four choices", async ({ p, button, click }) => {
  const area = await p.locator("[data-board-top]").boundingBox();
  const logo = p.getByTestId("play-brand");
  const choices = p.getByRole("group", { name: "Play against" });
  const space = await p.locator("[data-board-top]").evaluate((el) => {
    const style = getComputedStyle(el);
    return el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  });
  // A 720 × 1600 phone with navigation buttons has 136 px free in Friend.
  if (space >= 128) {
    await expect(logo).toBeVisible();
    await expect(logo.getByText("8th Rank", { exact: true })).toBeVisible();
    const icon = await logo.locator("img").boundingBox();
    const text = await logo.getByText("8th Rank", { exact: true }).boundingBox();
    assert(icon.x + icon.width < text.x && Math.abs(icon.y + icon.height / 2 - text.y - text.height / 2) < 2);
    const mark = await logo.boundingBox();
    const row = await choices.boundingBox();
    assert(mark.height <= 32 && mark.y + mark.height <= row.y && row.y - area.y >= 36);
    assert(Math.abs(mark.x + mark.width / 2 - area.width / 2) < 2);
  } else await expect(logo).toBeHidden();
  await aboveBoard(p, [choices, button("Computer")]);
  await shot(p, "01-play-choices");
  await expect(p.locator("[data-board-top]")).toBeInViewport({ ratio: 0.99 });
  assert(
    await p.locator("[data-board-top]").evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    "Play header clips content",
  );
  await click("Computer");
  await p.getByText("White", { exact: true }).click();
  await click("Start game");
  await click("Computer settings");
  await p.getByRole("switch", { name: "Engine lines" }).click();
  await click("Done");
  await expect(p.getByTestId("engine-line").first()).toBeVisible({ timeout: 30000 });
  await expect(logo).toBeHidden();
});
await exercise("Feedback reminder opens a draft and stays dismissed after reload", async ({ p }) => {
  // Reload the app in its WebView. Killing Android immediately after seeding a
  // date can discard the pending disk write before the test even starts.
  const reload = async () => {
    await p.reload();
    await p.getByRole("navigation").waitFor();
    return p;
  };
  const key = "android.feedback.v1";
  const later = "Later";
  await expect(p.getByRole("dialog")).toHaveCount(0);
  const makeDue = async (page) =>
    page.evaluate((k) => {
      const record = JSON.parse(localStorage.getItem(k));
      if (!record?.due) throw new Error("No scheduled feedback reminder");
      localStorage.setItem(k, JSON.stringify({ ...record, due: Date.now() - 1000 }));
    }, key);
  await makeDue(p);
  const first = await reload();
  await expect(first.getByRole("dialog")).toBeVisible();
  await shot(first, "44-feedback");
  await first.getByRole("button", { name: later }).click();
  await expect(first.getByRole("dialog")).toHaveCount(0);
  await makeDue(first);
  const second = await reload();
  await expect(second.getByRole("button", { name: later })).toHaveCount(0);
  await second.getByRole("button", { name: "Request a feature" }).click();
  await expect(second.getByTestId("request-feature-about")).toContainText("Android");
  await second.getByRole("button", { name: "Cancel" }).click();
  const last = await reload();
  await expect(last.getByRole("dialog")).toHaveCount(0);
  return last;
});
await exercise("Support reminder snoozes without leaving Play", async ({ p }) => {
  const key = "android.support.v1";
  await p.evaluate((k) => localStorage.setItem(k, JSON.stringify({ due: 1 })), key);
  await p.reload();
  const dialog = p.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Donate now" })).toBeVisible();
  await shot(p, "45-support");
  await dialog.getByRole("button", { name: "Remind me next month" }).click();
  await expect(dialog).toHaveCount(0);
  assert(await p.evaluate((k) => JSON.parse(localStorage.getItem(k)).due > Date.now(), key));
  await p.reload();
  await p.getByRole("navigation").waitFor();
  await expect(dialog).toHaveCount(0);
});
await exercise("Learn by tapping the board", async ({ p, click, touch }) => {
  await click("Learn");
  await expect(p.locator("[data-lesson-intro]")).toBeHidden();
  await expect(p.locator("cg-board")).toHaveCount(0);
  await click("Basics");
  await expect(p.locator("cg-board")).toHaveCount(0);
  await click("The board");
  await aboveBoard(p, [p.getByTestId("basics-lesson"), p.getByRole("list", { name: "Steps" })]);
  const steps = p.getByRole("list", { name: "Steps" }).getByRole("button");
  const firstStep = await steps.first().boundingBox();
  assert(firstStep.height >= 44 && firstStep.width >= 40, "Small lesson step");
  await expect(steps.last()).toBeInViewport({ ratio: 0.98 });
  await shot(p, "28-basics-exercise");
  await expect(p.getByLabel("Or type a square")).toHaveCount(0);
  for (const file of ["e1", "e2", "e3"]) await touch(file);
  await expect(p.getByTestId("basics-feedback")).toHaveAttribute("data-correct", "true");
  await expect(p.getByTestId("basics-side-strip")).toBeVisible();
  await expect(p.getByText(/Seen from|You play/)).toHaveCount(0);
  const next = p.getByRole("button", { name: "Next step" });
  await expect(next).toBeInViewport({ ratio: 0.99 });
  await next.click();
  await expect(p.getByTestId("basics-counter")).toContainText("Step 2");
  await click("Back to the lessons");
  await click("The rook");
  await touch("c2", "c7");
  await expect(next).toBeInViewport({ ratio: 0.99 });
  await expect(p.getByRole("button", { name: "Start the step again" })).toBeInViewport({ ratio: 0.99 });
  await shot(p, "29-rook-complete");
  await click("Start the step again");
  await expect(next).toHaveCount(0);
  await click("Back to the lessons");
  await click("The queen");
  await aboveBoard(p, [p.getByRole("list", { name: "Steps" })]);
  await expect(p.getByTestId("basics-text")).toBeInViewport({ ratio: 0.95 });
  await shot(p, "65-queen-lesson");
});
for (const [section, list, sublist, shotName] of [
  ["Tactics and mates", "Puzzle path steps", null, "66-tactics-example"],
  ["Openings", "Opening families", "Alekhine Defense", "67-opening"],
  ["Endgames", "Endgame positions", null, "68-endgame"],
  ["Theoretical draws", "Theoretical draws lessons", null, "69-draws-lesson"],
]) {
  await exercise(`Learn exercise in ${section}`, async ({ p, click }) => {
    await click("Learn");
    await click(section);
    for (const name of [list, sublist].filter(Boolean))
      await p.getByRole("list", { name, exact: true }).getByRole("button").first().click();
    await expect(p.locator("cg-board")).toBeVisible();
    await aboveBoard(p, [p.locator("[data-board-top]")]);
    const clipped = await p
      .locator("[data-board-panel] .mantine-Button-label")
      .evaluateAll((labels) =>
        labels.filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => l.textContent),
      );
    assert.deepEqual(clipped, [], "Lesson actions must show their full labels");
    if (section === "Openings") {
      const firstMove = p.getByRole("list", { name: "Moves" }).getByRole("button").first();
      await expect(firstMove).toBeInViewport({ ratio: 0.98 });
    }
    await fits(p);
    await shot(p, shotName);
  });
}
for (const kind of ["Matches", "World Rapid", "World Blitz"]) {
  await exercise("Championship replay " + kind, async ({ p, click, button }) => {
    await click("Learn");
    await click("Championships");
    const lists =
      kind === "Matches" ? ["World Championship matches", "Games"] : [kind + " editions", "Rounds", "Boards"];
    if (kind !== "Matches") await p.getByRole("tab", { name: kind }).click();
    for (const name of lists)
      await p.getByRole("list", { name, exact: true }).getByRole("button").first().click();
    await expect(p.getByTestId("wcc-game")).toBeVisible();
    assert(
      await p.getByTestId("wcc-game").evaluate((e) => {
        const t = e.querySelector("span")?.firstChild ?? e.lastChild;
        const r = document.createRange();
        r.setStart(t, t.length - 3);
        r.setEnd(t, t.length);
        return r.getClientRects().length === 1;
      }),
      "A championship result must stay together on one line",
    );
    const strip = p.getByTestId("move-strip");
    await expect(strip).toBeInViewport({ ratio: 0.99 });
    await aboveBoard(p, [strip]);
    const board = await p.locator("cg-board").boundingBox();
    const step = strip.getByRole("button");
    assert(await strip.evaluate((e) => new Set([...e.children].map((m) => m.offsetTop)).size === 1));
    for (const control of ["First move", "Back", "Forward", "Last move", "Flip board", "Analyse"]) {
      await expect(button(control)).toBeInViewport({ ratio: 0.98 });
      assert((await button(control).boundingBox()).y >= board.y + board.height - 1);
    }
    await click("Forward");
    await expect(step.first()).toHaveAttribute("aria-current", "step");
    await click("Last move");
    await expect(step.last()).toBeInViewport({ ratio: 0.97 });
    await expect(step.last()).toHaveAttribute("aria-current", "step");
    await click("Back");
    await click("First move");
    await step.nth(1).click();
    await expect(step.nth(1)).toHaveAttribute("aria-current", "step");
    await click("Flip board");
    await expect(p.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await fits(p);
    await expect(p.getByRole("tooltip")).toHaveCount(0);
    if (kind !== "Matches") await expect(p.getByTestId("wcc-game-detail")).toContainText(/board 1/i);
    await shot(p, "70-" + kind.toLowerCase().replace(" ", "-"));
    await click("Analyse");
    await expect(p.locator('[data-android-page="analysis"]')).toBeVisible();
  });
}
await exercise("Draws keep the next step within reach in long lessons", async ({ p, click, button }) => {
  await click("Learn");
  await click("Theoretical draws");
  for (const i of [1, 3]) {
    await p.getByRole("list", { name: "Theoretical draws lessons" }).getByRole("button").nth(i).click();
    await expect(button("Next step")).toBeInViewport({ ratio: 0.98 });
    await shot(p, `69-draws-${i + 1}`);
    await click("Next step");
    await expect(p.getByTestId("draws-counter")).toContainText("Step 2");
    await click("Back to the lessons");
  }
});
await exercise(
  "puzzle cache eviction preserves progress and personal puzzles",
  async ({ p, click, restart }) => {
    const saved = await p.evaluate(async () => {
      const api = window.__TAURI_INTERNALS__;
      const puzzle = await api.invoke("puzzles_next", {
        filter: { minRating: 1000, maxRating: 1399, themes: [], seed: 0 },
      });
      await api.invoke("puzzles_record", { puzzleId: puzzle.id, solved: true });
      return api.invoke("custom_puzzles_create", {
        puzzle: {
          name: "Mate on f7",
          fen: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
          solution: { v: 1, line: ["h5f7"] },
          note: "",
        },
      });
    });
    // Android may evict the cache while SQLite still has an open handle.
    // Delete only the disposable index, never the user database.
    shell("run-as", pkg, "rm", "cache/puzzles.db");
    await click("Puzzles");
    const stats = p.getByTestId("puzzle-stats");
    await expect(stats).toHaveText(/^1 \/ .+ solved$/, { timeout: 90000 });
    assert(Number(shell("run-as", pkg, "stat", "-c", "%s", "cache/puzzles.db")) > 0);
    const expected = await stats.textContent();
    const restored = await restart();
    await restored.getByRole("button", { name: "Puzzles", exact: true }).click();
    await expect(restored.getByTestId("puzzle-stats")).toHaveText(expected, { timeout: 30000 });
    const personal = await restored.evaluate(() => window.__TAURI_INTERNALS__.invoke("custom_puzzles_list"));
    assert.deepEqual(personal, [saved]);
    return restored;
  },
);
await exercise("puzzle hints, reveal and send to Analysis", async ({ p, click, button }) => {
  await click("Puzzles");
  await expect(button("Hint")).toBeEnabled({ timeout: 60000 });
  await expect(p.getByRole("tab")).toHaveCount(0);
  const heading = p.getByRole("heading", { name: "Puzzles" });
  const progress = p.getByTestId("puzzle-stats");
  await expect(progress).toContainText("solved");
  for (const item of [heading, progress]) await expect(item).toBeInViewport({ ratio: 0.99 });
  await aboveBoard(p, [
    heading,
    progress,
    p.getByText("Beginner", { exact: true }),
    p.getByRole("combobox", { name: "Phase" }),
    p.getByRole("combobox", { name: "Theme" }),
  ]);
  await expect(p.locator('svg.cg-shapes line[stroke="#f5c400"]')).toHaveCount(1);
  await expect(p.getByTestId("puzzle-last-move")).toHaveCount(0);
  await expect(p.getByTestId("puzzle-feedback")).toHaveText(/^(White|Black) to move: find the best move$/);
  const skip = button("Skip puzzle");
  await expect(skip.locator("svg")).toBeVisible();
  await expect(skip).toBeInViewport({ ratio: 0.98 });
  for (const item of [button("Hint"), button("Solution")]) {
    const box = await item.boundingBox();
    const icon = await item.locator("svg").boundingBox();
    if (icon) {
      const label = await item.locator(".mantine-Button-label").boundingBox();
      const gap = label.x - icon.x - icon.width;
      assert(gap >= 3 && gap <= 6, `Icon spacing ${gap}`);
      assert(Math.abs(icon.x - box.x - (box.x + box.width - label.x - label.width)) <= 2, "Centred contents");
    }
    assert(box.height <= 36 && box.width <= 130, "Puzzle controls should fit their labels");
  }
  await click("Hint");
  await expect(p.getByTestId("puzzle-hint")).toBeVisible();
  await skip.click();
  await expect(button("Hint")).toBeEnabled();
  await expect(p.getByTestId("puzzle-hint")).toHaveCount(0);
  await fits(p);
  await shot(p, "12-puzzles");
  await click("Hint");
  await fits(p);
  await shot(p, "13-puzzle-hint");
  await expect(button("Show where")).toBeInViewport({ ratio: 0.98 });
  await click("Show where");
  await expect(skip).toBeInViewport({ ratio: 0.98 });
  await click("Solution");
  await expect(button("Next puzzle")).toBeVisible();
  await expect(progress).toBeInViewport({ ratio: 0.99 });
  await expect(p.getByTestId("puzzle-rating")).toBeVisible();
  await shot(p, "14-puzzle-solution");
  const solution = p.getByTestId("puzzle-steps").locator("button").first();
  await expect(solution).toBeInViewport({ ratio: 0.98 });
  await expect(p.getByTestId("puzzle-steps").locator('button[aria-current="step"]')).toBeInViewport({
    ratio: 0.98,
  });
  await click("Last move");
  await expect(p.getByTestId("puzzle-steps").locator('button[aria-current="step"]')).toBeInViewport({
    ratio: 0.98,
  });
  await click("First move");
  await expect(button("Next puzzle")).toBeInViewport({ ratio: 0.98 });
  await expect(button("Analyse")).toBeInViewport({ ratio: 0.98 });
  await click("Analyse");
  await expect(p.getByTestId("engine-lines")).toBeVisible();
  await expect(p.locator("[data-node]")).not.toHaveCount(0);
});
await exercise("Android report preview never sends a report", async ({ p, click, button }) => {
  await click("Settings");
  // Settings is a menu of its parts, each opened on its own. "Analysis" is also the name of a
  // tab in the bar below, so a part is looked for in the Settings menu.
  const part = (name) =>
    p.getByRole("navigation", { name: "Settings" }).getByRole("button", { name, exact: true });
  for (const name of ["General", "Analysis", "Accounts", "Updates", "Help and about"])
    await expect(part(name)).toBeVisible();
  await shot(p, "40-settings-menu");
  await part("General").click();
  await expect(button("Play the move sound")).toBeVisible();
  await expect(p.getByText("Offer a review after every game against the computer")).toHaveCount(0);
  await fits(p);
  await shot(p, "40-settings");
  const sound = p.getByRole("switch", { name: "Play sounds for moves" });
  await sound.click();
  await expect(button("Play the move sound")).toBeDisabled();
  await sound.click();
  await expect(button("Play the move sound")).toBeEnabled();
  await click("Back to Settings");
  await part("Analysis").click();
  const depth = await p.locator("#depth-label").boundingBox();
  const number = await p.getByTestId("depth-value").boundingBox();
  assert(
    number.x - depth.x - depth.width <= 10 && Math.abs(number.y - depth.y) <= 2,
    "Group the depth and its value",
  );
  const lines = p.getByRole("radiogroup", { name: "Number of lines" });
  const options = await lines.boundingBox();
  const label = await p.locator("#line-count-label").boundingBox();
  assert(
    options.width <= 160 && Math.abs(options.y + options.height / 2 - label.y - label.height / 2) <= 4,
    "Keep line count beside its label",
  );
  await lines.scrollIntoViewIfNeeded();
  await lines.getByText("3", { exact: true }).click();
  await expect(lines.getByRole("radio", { name: "3" })).toBeChecked();
  await shot(p, "40-analysis-settings");
  await click("Back to Settings");
  await part("Accounts").click();
  await expect(p.getByLabel("Your Chess.com username")).toBeVisible();
  await shot(p, "40-accounts-settings");
  await click("Back to Settings");
  await part("Updates").click();
  await click("Check for updates");
  // This build asks 127.0.0.1, where only the update's own test answers.
  await expect(p.getByText("Could not check for an update. Try again.")).toBeVisible();
  await click("Back to Settings");
  await part("Help and about").click();
  for (const engine of ["Stockfish 19", "Maia-3 5M"]) {
    await p.getByText(engine, { exact: true }).scrollIntoViewIfNeeded();
    await expect(p.getByText(engine, { exact: true })).toBeInViewport({ ratio: 1 });
  }
  await fits(p);
  await shot(p, "41-engines");
  await button("Report an issue").scrollIntoViewIfNeeded();
  await shot(p, "41-support");
  await click("Report an issue");
  await expect(p.getByText(/No account needed/)).toHaveCount(0);
  await expect(p.getByTestId("report-issue-about")).toContainText("Android · x86_64");
  const about = p.getByTestId("report-issue-about");
  await expect(about).toHaveCSS("color", "rgb(89, 102, 117)");
  await shot(p, "42-issue");
  await expect(button("Send")).toHaveCount(0);
  await click("Cancel");
  await click("Request a feature");
  await expect(p.getByTestId("request-feature-about")).toContainText("Android");
  await shot(p, "43-request");
  await click("Cancel");
  await p.evaluate(() => window.dispatchEvent(new ErrorEvent("error", { message: "Android test error" })));
  await expect(p.getByTestId("error-report-summary")).toContainText("Android");
  await expect(p.getByTestId("error-report-summary")).toContainText("Settings");
  await expect(button("Send report")).toHaveCount(0);
  const link = p.getByText("What a report holds", { exact: true });
  assert((await link.boundingBox()).height < 30, "Keep the report link and icon together");
  await shot(p, "44-error-preview");
  await click("Don't send");
  await expect(p.getByTestId("error-report-dialog")).toHaveCount(0);
});

await exercise(
  "Computer engine lines follow the board and remain visible in Blindfold and stay off in Friend",
  async ({ p, click, button, touch }) => {
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    const lines = p.getByTestId("engine-line");
    const toggle = async (name) => p.getByRole("switch", { name }).click();
    await expect(lines).toHaveCount(0);
    await click("Computer settings");
    await toggle("Engine lines");
    const choices = p.getByRole("radiogroup", { name: "Number of lines" });
    await expect(choices.getByRole("radio")).toHaveCount(3);
    await expect(choices.getByLabel("2", { exact: true })).toBeChecked();
    await expect(p.getByTestId("depth-value")).toHaveText("9");
    await shot(p, "17-computer-lines-settings");
    await choices.getByText("3", { exact: true }).click();
    await click("Done");
    await expect(lines).toHaveCount(3, { timeout: 18000 });
    await localControls(p);
    const board = await p.locator("cg-board").boundingBox();
    const bar = await p.getByTestId("eval-bar").boundingBox();
    const main = await p.locator("main").boundingBox();
    assert(
      Math.abs((board.x + board.width + bar.x) / 2 - main.width / 2) < 4,
      "Board and bar centred together",
    );
    assert(bar.width >= 10 && bar.width <= 14, "Slim, readable evaluation bar");
    await expect(p.getByTestId("play-score")).toBeVisible();
    if (main.height > 650)
      assert(board.width >= Math.min(main.width - 32, main.height - 368), "Avoid mirrored eval gutter");
    await expect(lines.first()).toBeInViewport({ ratio: 0.98 });
    await expect(lines.last()).toBeInViewport({ ratio: 0.98 });
    await click("Blindfold");
    await expect(lines).toHaveCount(3);
    await expect(lines.last()).toBeInViewport({ ratio: 0.98 });
    await expect(p.getByTestId("eval-bar")).toBeVisible();
    await expect(p.locator("cg-board piece").first()).toBeHidden();
    await shot(p, "18-blindfold-three-lines");
    await click("Blindfold");
    await expect(lines.last()).toBeInViewport({ ratio: 0.98 });
    await expect(p.locator("cg-board piece").first()).toBeVisible();
    await shot(p, "18-computer-lines");
    const depth = p.getByTestId("engine-depth");
    await expect(depth).toHaveText("depth 9", { timeout: 30000 });
    await click("Computer settings");
    await p.getByRole("slider").press("ArrowRight");
    await expect(p.getByTestId("depth-value")).toHaveText("10");
    await click("Done");
    await expect(depth).toHaveText("depth 10", { timeout: 30000 });
    const best = await lines.first().locator(".mantine-Badge-label").innerText();
    await expect(p.getByTestId("play-score")).toHaveText(best);
    await lines.first().click();
    await expect(button("Close line 1")).toBeVisible();
    await expect(button("Voice move")).toHaveCount(0);
    await shot(p, "19-computer-line-preview");
    await click("Analyse position");
    await expect(p.locator("[data-node]")).not.toHaveCount(0);
    await click("Play");
    await expect(lines.first()).toBeVisible({ timeout: 18000 });
    await lines.first().click();
    await click("Close line 1");
    await expect(p.getByTestId("move-strip")).toBeEmpty();
    await click("Computer settings");
    await toggle("Eval bar");
    await toggle("Move feedback");
    await p.getByRole("radiogroup", { name: "Number of lines" }).getByText("2", { exact: true }).click();
    await click("Done");
    await expect(lines).toHaveCount(2, { timeout: 18000 });
    await expect(p.getByTestId("eval-bar")).toHaveCount(0);
    await touch("e2", "e4");
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(2, { timeout: 18000 });
    await expect(lines.first()).toContainText(/2\. /, { timeout: 18000 });
    await expect(button("Take back")).toBeEnabled();
    await lines.first().click();
    await expect(button("Take back")).toBeDisabled();
    await expect(button("Resign")).toBeDisabled();
    await click("Close line 1");
    await expect(button("Take back")).toBeEnabled();
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(2);
    await click("Back");
    await expect(lines.first()).toContainText(/1[.… ]+/, { timeout: 18000 });
    await click("Forward");
    await click("Blindfold");
    await expect(lines).toHaveCount(2);
    await expect(p.getByTestId("eval-bar")).toHaveCount(0);
    await click("Blindfold");
    await expect(lines).toHaveCount(2, { timeout: 18000 });
    await expect(button("Hide pieces")).toHaveCount(0);
    await expect(lines.first()).toBeInViewport({ ratio: 0.98 });
    await click("Friend");
    await click("Start game");
    await expect(p.getByTestId("engine-lines")).toHaveCount(0);
    await expect(button("Computer settings")).toHaveCount(0);
  },
);
await exercise(
  "computer evaluation, move feedback, review and Blindfold privacy",
  async ({ p, click, button, touch }) => {
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    const bar = p.getByTestId("eval-bar");
    const badge = p.locator('[data-quality][data-square="e4"]');
    const toggle = (name) => p.getByRole("switch", { name }).click();
    await expect(bar).toBeInViewport({ ratio: 0.98 });
    await expect(bar).toHaveAttribute("aria-valuetext", /[0-9]/, { timeout: 18000 });
    await click("Computer settings");
    await shot(p, "08-computer-display");
    await toggle("Eval bar");
    await expect(bar).toHaveCount(0);
    await toggle("Eval bar");
    await click("Done");
    await expect(bar).toBeVisible();
    await touch("e2", "e4");
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(2, { timeout: 18000 });
    await click("Back");
    await expect(badge).toHaveCount(1, { timeout: 18000 });
    await shot(p, "09-computer-feedback");
    await click("Computer settings");
    await toggle("Move feedback");
    await expect(badge).toHaveCount(0);
    await toggle("Move feedback");
    await click("Done");
    await expect(badge).toHaveCount(1);
    await click("Blindfold");
    await expect(bar).toBeVisible();
    await expect(badge).toHaveCount(0);
    await click("Blindfold");
    await expect(bar).toBeVisible();
    await click("Forward");
    await expect(button("Forward")).toBeDisabled();
    await click("Friend");
    await click("Start game");
    await expect(bar).toHaveCount(0);
    await expect(button("Computer settings")).toHaveCount(0);
    await expect.poll(engine).toBe("");
  },
);
await exercise(
  "computer starts as White, then Friend clears the board and stops Stockfish",
  async ({ p, click, button }) => {
    await click("Computer");
    await p.getByText("Black", { exact: true }).click();
    await shot(p, "05-computer-settings");
    await expect(p.getByRole("radio", { name: "Black" })).toBeChecked();
    await click("Start game");
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(1, { timeout: 18000 });
    await expect(p.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await shot(p, "06-computer-black");
    await click("Back");
    await expect(button("Back")).toBeDisabled();
    await click("Forward");
    await expect(button("Forward")).toBeDisabled();
    await click("Friend");
    await shot(p, "07-friend-settings");
    await click("Start game");
    await expect.poll(engine).toBe("");
    await expect(p.getByTestId("move-strip")).toBeEmpty();
    await expect(button("Friend")).toHaveAttribute("aria-pressed", "true");
  },
);
await exercise(
  "Board vision saves a real answer and restores progress on restart",
  async ({ p, touch, click, restart }) => {
    await click("Learn");
    await click("Board vision");
    await expect(p.getByRole("list", { name: "Board vision drills" }).getByRole("button")).toHaveCount(9);
    await expect(p.locator("cg-board")).toHaveCount(0);
    await click("Find the square");
    await shot(p, "29-vision-setup");
    await click("Start");
    const square = await p.getByTestId("vision-prompt").textContent();
    assert.match(square, /^[a-h][1-8]$/i);
    await aboveBoard(p, [p.getByTestId("vision-prompt"), p.getByTestId("vision-counter")]);
    await expect(p.getByText(/Click (the|this) square|Score: right/)).toHaveCount(0);
    await expect(p.getByTestId("vision-score")).toHaveCount(0);
    await shot(p, "30-vision-drill");
    await touch(square.toLowerCase());
    await expect(p.getByTestId("vision-score")).toContainText(/1/);
    await click("Stop the session");
    await expect(p.getByTestId("vision-result-score")).toContainText("1 / 1");
    await expect(p.getByTestId("vision-saved")).toBeVisible();
    await shot(p, "31-vision-progress");
    const restored = await restart();
    for (const name of ["Learn", "Board vision"])
      await restored.getByRole("button", { name, exact: true }).click();
    await expect(restored.getByRole("button", { name: "Find the square" })).toContainText("1/1");
    return restored;
  },
);

await exercise("all Learn directories have readable touch rows", async ({ p, click }) => {
  await click("Learn");
  await expect(p.getByRole("heading", { name: "Learn" })).toBeVisible();
  await shot(p, "20-learn");
  for (const [i, label] of [
    "Basics",
    "Tactics and mates",
    "Board vision",
    "Openings",
    "Endgames",
    "Theoretical draws",
    "Championships",
  ].entries()) {
    await click(label);
    const rows = p.getByTestId("learn-panel").locator("li button");
    await expect(rows.first()).toBeVisible({ timeout: 15000 });
    await expect(p.locator("cg-board")).toHaveCount(0);
    await shot(p, `${String(i + 21)}-${label.toLowerCase().replaceAll(" ", "-")}`);
    const broken = await rows.evaluateAll((items) =>
      items
        .filter(
          (b) =>
            b.getBoundingClientRect().height < 56 ||
            parseFloat(getComputedStyle(b).fontSize) < 16 ||
            b.scrollWidth > b.clientWidth + 1,
        )
        .map((b) => b.textContent.slice(0, 30)),
    );
    assert.deepEqual(broken, [], `${label} must show large legible rows`);
    await click("Back to Learn");
  }
});

await exercise(
  "blindfold taps, Stockfish reply, timed text and single toggle",
  async ({ p, click, touch, button }) => {
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    await click("Blindfold");
    await expect(button("Analyse position")).toBeDisabled();
    await expect(button("Repeat move")).toHaveCount(0);
    await expect(button("Voice move")).toHaveCount(0);
    const piece = p.locator("cg-board piece").first();
    await expect(piece).toBeHidden();
    const top = await p.locator("[data-board-top]").boundingBox();
    const choices = await p.getByRole("group", { name: "Play against" }).boundingBox();
    assert(choices.y - top.y >= 3, "Game modes need space below the status bar");
    await expect(button("Show pieces")).toHaveCount(0);
    await expect(button("Hide pieces")).toHaveCount(0);
    await expect(button("Blindfold")).toHaveAttribute("aria-pressed", "true");
    await click("Computer settings");
    const speech = p.getByRole("switch", { name: "Computer voice" });
    await expect(speech).not.toBeChecked();
    await speech.click();
    await expect(speech).toBeChecked();
    await shot(p, "32-computer-voice");
    await speech.click();
    await click("Done");
    await fits(p);
    await centered(p);
    await click("Flip board");
    await expect(p.locator("coords.files").first()).toBeVisible();
    await expect(piece).toBeHidden();
    await click("Flip board");
    await touch("e2");
    await expect(p.locator("cg-board square.selected")).toBeVisible();
    await expect(p.locator("cg-board square.move-dest")).toHaveCount(0);
    await shot(p, "32-blindfold-tap");
    await touch("e4");
    const moves = p.getByTestId("move-strip");
    await expect(moves).toContainText("e4");
    await expect(moves.locator("button")).toHaveCount(2, { timeout: 18000 });
    await expect(piece).toBeHidden();
    const cue = p.getByTestId("blindfold-move");
    await expect(cue.last()).toContainText("Black");
    await expect(cue.last()).toContainText((await moves.locator("button").last().textContent()).trim());
    assert(
      await cue.last().evaluate((el) => {
        const r = el.getBoundingClientRect();
        return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("cg-board");
      }),
      "A tap through a cue should reach the board",
    );
    const positions = await cue.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    if (positions.length === 2) {
      assert(positions[0].bottom < positions[1].top, "White above Black");
      assert(Math.abs(positions[0].x + positions[0].width / 2 - positions[1].x - positions[1].width / 2) < 1);
    }
    await shot(p, "33-blindfold-reply");
    await expect(cue).toHaveCount(0, { timeout: 4000 });
    await expect(moves.locator("button")).toHaveCount(2);
    await click("Blindfold");
    await expect(piece).toBeVisible();
    await shot(p, "34-blindfold-reveal");
    await click("Blindfold");
    await expect(piece).toBeHidden();
    await touch("g1", "f3");
    await expect(moves).toContainText("Nf3");
  },
);

await exercise(
  "Computer voice is opt-in, reads Blindfold without recording and stops on exit",
  async ({ p, click, touch }) => {
    const microphone = () =>
      shell(`dumpsys package ${pkg} | grep 'android.permission.RECORD_AUDIO: granted=' || true`);
    assert.match(microphone(), /granted=false/);
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    await click("Computer settings");
    const voice = p.getByRole("switch", { name: "Computer voice" });
    await expect(voice).not.toBeChecked();
    await voice.click();
    await click("Done");
    await click("Blindfold");
    await touch("e2", "e4");
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(2, { timeout: 18000 });
    // A successful event identifies the client process, even when the
    // system brokers the TTS binding. Other emulators and tests are isolated.
    const pid = shell("pidof", pkg);
    assert.match(pid, /^\d+$/);
    const spoken = () =>
      adb("logcat", "-b", "events", "-d", "-s", "tts_speak_success:I")
        .split("\n")
        .filter((line) => line.includes(`,${pid},`)).length;
    const unavailable = p.getByText(/Offline voice unavailable/);
    await expect
      .poll(async () => spoken() === 2 || (await unavailable.isVisible()), { timeout: 22000 })
      .toBe(true);
    if (await unavailable.isVisible()) {
      console.log("Offline voice unavailable, checked written fallback");
      assert(!process.env.ANDROID_REQUIRE_TTS, "This image needs offline English");
    } else {
      assert.equal(spoken(), 2);
      console.log("Android completed both Blindfold announcements");
    }
    await click("Blindfold");
    await touch("g1", "f3");
    await expect(p.getByTestId("move-strip").locator("button")).toHaveCount(4, { timeout: 18000 });
    assert(spoken() <= 2, "Leaving Blindfold must stop announcements");
    assert.match(microphone(), /granted=false/);
    await expect(p.locator("cg-board piece").first()).toBeVisible();
  },
);

if (process.env.ANDROID_LEARN_TOUR === "1") {
  const { walkLearn } = await import("./android-learn.mjs");
  await walkLearn({ exercise, shot, fits, centered });
}

// The file picker belongs to Android, outside the WebView. Touch only
// controls in the disposable emulator's DocumentsUI, never another app.
async function pickDocument(selector) {
  let rect;
  await expect
    .poll(
      () => {
        if (!/documentsui/i.test(shell("dumpsys window |grep mCurrentFocus="))) return false;
        const nodes = adb("exec-out", "uiautomator", "dump", "/dev/tty").split("<node ");
        rect = nodes.find((node) => selector.test(node))?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        return !!rect;
      },
      { timeout: 15000 },
    )
    .toBe(true);
  const [x, y, r, b] = rect.slice(1).map(Number);
  shell("input", "tap", String(Math.floor((x + r) / 2)), String(Math.floor((y + b) / 2)));
}
await exercise("Android PGN document save and load", async ({ p, click, touch }) => {
  await click("Friend");
  await click("Start game");
  // Android input can return before WebView dispatches the last touch.
  // Confirm the setup move on the board before leaving Play to export it.
  await touch("e2");
  await touch("e4");
  await expect(p.getByTestId("move-strip")).toContainText("e4");
  await click("Games");
  await click("Local Friend");
  await click("Saved game actions");
  await click("Save PGN file");
  const unique = `game${Date.now()}.pgn`;
  try {
    await pickDocument(/text="8th-Rank.pgn"/);
    shell("input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A");
    shell("input", "text", unique);
    await pickDocument(/resource-id="android:id\/button1"/);
    await expect(p.getByText("PGN saved.")).toBeVisible({ timeout: 12000 });
    await click("Analysis");
    await click("Load");
    await click("Open PGN file");
    await pickDocument(new RegExp(`text="${unique}"`));
    await expect(p.getByLabel("FEN or PGN")).toHaveValue(/1\. e4/);
    await p.getByRole("dialog").getByRole("button", { name: "Load", exact: true }).click();
    await expect(p.locator('[data-node="e2e4"]')).toBeVisible();
  } finally {
    shell("rm", "-f", `/sdcard/Download/${unique}`);
  }
});
await exercise("Draw buttons pair the icon and label", async ({ p, click, touch }) => {
  await click("Friend");
  await click("Start game");
  await touch("e2", "e4");
  await expect(p.getByTestId("move-strip")).toContainText("e4");
  await click("Game options");
  await click("Offer draw");
  await click("Accept draw");
  const card = p.getByTestId("game-over");
  await expect(card).toContainText("Draw agreed");
  await card.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await shot(p, "80-draw");
  await expect(p.getByRole("button", { name: "Game result" })).toHaveCount(0);
  for (const name of ["Rematch", "Analyse"]) {
    const action = card.getByRole("button", { name, exact: true });
    await expect(action).toBeInViewport({ ratio: 0.99 });
    const gap = await action.evaluate(
      (b) =>
        b.querySelector(".mantine-Button-label").getBoundingClientRect().left -
        b.querySelector("svg").getBoundingClientRect().right,
    );
    assert(gap >= 3 && gap <= 7, `${name} icon gap ${gap}`);
  }
  await click("Rematch");
  await expect(card).toHaveCount(0);
  await expect(p.getByTestId("move-strip")).toBeEmpty();
});
await exercise("Friend clocks and draw, game search, PGN and deletion", async ({ p, click, touch }) => {
  await click("Friend");
  await p.getByText("10+0", { exact: true }).click();
  const rotate = p.getByRole("switch", { name: "Turn the board for each player" });
  if (!(await rotate.isChecked())) await rotate.click();
  await click("Start game");
  const black = p.getByRole("timer", { name: "Black's clock" });
  const white = p.getByRole("timer", { name: "White's clock" });
  const checkTimers = async () => {
    const board = await p.locator("cg-board").boundingBox();
    const flipped = (await p.getByTestId("board").getAttribute("data-orientation")) === "black";
    const top = await (flipped ? white : black).boundingBox();
    const bottom = await (flipped ? black : white).boundingBox();
    assert(
      top.y + top.height <= board.y + 1 && bottom.y >= board.y + board.height - 1,
      "Clocks follow the board orientation",
    );
    await expect(p.getByText("Pass & play")).toHaveCount(0);
    await expect(p.getByRole("button", { name: "New game", exact: true })).toBeInViewport({ ratio: 0.99 });
  };
  await expect(black).toHaveText("10:00");
  await checkTimers();
  await click("Flip board");
  await checkTimers();
  await click("Flip board");
  await touch("e2", "e4");
  await expect(black).not.toHaveText("10:00");
  await expect(p.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  await checkTimers();
  await centered(p);
  await shot(p, "80-clock");
  await click("Game options");
  await click("Offer draw");
  await click("Accept draw");
  await expect(p.getByText(/Draw agreed/i).first()).toBeVisible();
  await click("Close");
  await expect(p.getByTestId("game-over")).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Game result" })).toHaveCount(0);
  await expect(p.getByText("Draw agreed", { exact: true })).toBeVisible();
  await shot(p, "80-draw-closed");
  await click("Games");
  await click("Local Friend");
  const search = p.getByRole("searchbox");
  await expect(p.getByRole("heading", { name: "Your games" })).toBeVisible();
  const searchTop = (await search.boundingBox()).y;
  await p.locator("[data-games]").evaluate((list) => {
    const spacer = document.createElement("div");
    spacer.dataset.testid = "scroll-probe";
    spacer.style.height = "110vh";
    list.append(spacer);
    list.scrollTop = 150;
  });
  assert((await p.locator("[data-games]").evaluate((list) => list.scrollTop)) >= 120);
  assert(Math.abs((await search.boundingBox()).y - searchTop) <= 1);
  await p.getByTestId("scroll-probe").evaluate((el) => el.remove());
  await search.fill("no-such-game");
  await expect(p.getByText("No matching games.")).toBeVisible();
  await search.fill("");
  await click("Saved game actions");
  const outcome = p.locator("[data-games] button > strong").first();
  assert((await outcome.boundingBox()).height < 30, "The draw result must fit on one line");
  await shot(p, "81-game-actions");
  await click("Copy PGN");
  await expect(p.getByText("PGN copied.")).toBeVisible();
  // Android's clipboard has it: pasted into the search, as the keyboard's Paste does.
  await search.focus();
  adb("shell", "input", "keyevent", "KEYCODE_PASTE");
  await expect(search).toHaveValue(/1\. e4.*1\/2-1\/2/);
  await search.fill("");
  await click("Saved game actions");
  await click("Delete game");
  await click("Cancel");
  await click("Saved game actions");
  await click("Delete game");
  await click("Delete");
  await expect(p.getByText("Games with a friend on this phone will appear here.")).toBeVisible();
  await click("Play");
  await expect(p.getByTestId("move-strip")).toBeEmpty();
  await expect(p.getByRole("button", { name: "Friend", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await click("Settings");
  await click("General");
  await expect(p.getByRole("combobox", { name: "Keep finished games for" })).toBeAttached();
});
async function finishedComputerActions(p) {
  const action = (name) => p.getByRole("button", { name, exact: true });
  await expect(action("Home")).toHaveText("Home");
  await expect(action("Home")).toBeInViewport({ ratio: 0.99 });
  await expect(action("New game")).toBeInViewport({ ratio: 0.99 });
  const game = await action("New game").boundingBox();
  const home = await action("Home").boundingBox();
  assert(Math.abs(game.y - home.y) < 1 && home.x >= game.x + game.width);
  assert(Math.abs(game.width - home.width) < 1 && game.height === home.height && home.height >= 44);
}

await exercise(
  "Computer training tools, take back, resign and return Home",
  async ({ p, click, button, touch }) => {
    await click("Computer");
    await p.getByText("White", { exact: true }).click();
    await click("Start game");
    await click("Computer settings");
    await p.getByRole("switch", { name: "Safety view" }).click();
    await click("Done");
    await click("Hint");
    await expect(button("Show where")).toBeEnabled({ timeout: 18000 });
    await click("Show where");
    await expect(p.locator("cg-container svg line[stroke-width]").first()).toHaveAttribute("opacity", "1");
    const moves = p.getByTestId("move-strip").locator("button");
    await touch("e2", "e4");
    await expect(moves).toHaveCount(2, { timeout: 18000 });
    await expect(button("Game options")).toHaveCount(0);
    const icons = ["Flip board", "Blindfold", "Take back", "Analyse position", "Home"];
    const boxes = await Promise.all(
      icons.map(async (name) => {
        const icon = button(name);
        await expect(icon).toHaveText("");
        await expect(icon).toBeInViewport({ ratio: 0.99 });
        return icon.boundingBox();
      }),
    );
    assert(boxes.every((b) => b.y === boxes[0].y && b.height >= 44 && b.width >= 44));
    await localControls(p);
    const newGame = await button("New game").boundingBox();
    const resign = await button("Resign").boundingBox();
    assert(newGame.y > boxes[0].y && resign.y === newGame.y && resign.x > newGame.x);
    await expect(button("Resign")).toBeInViewport({ ratio: 0.99 });
    await shot(p, "85-options");
    await click("Take back");
    await expect(moves).toHaveCount(0);
    await touch("d2", "d4");
    await expect(moves).toHaveCount(2, { timeout: 18000 });
    await click("Back");
    await expect(button("Resign")).toBeDisabled();
    await expect(button("Take back")).toBeDisabled();
    await click("Forward");
    await click("Resign");
    await click("Cancel");
    await expect(moves).toHaveCount(2);
    await click("Resign");
    await click("Confirm resignation");
    await expect(p.getByTestId("game-over")).toBeVisible();
    await expect(p.getByTestId("game-review")).toHaveCount(0);
    await shot(p, "85-computer-result");
    await expect(button("Review this game")).toHaveCount(0);
    await click("Close");
    await expect(button("Review game")).toHaveCount(0);
    await finishedComputerActions(p);
    await shot(p, "86-computer-home");
    await click("New game");
    await expect(p.getByText("Computer level", { exact: true })).toBeVisible();
    await click("Cancel");
    await finishedComputerActions(p);
    await click("Home");
    await expect(p.getByTestId("move-strip")).toBeEmpty();
    await expect(button("Game options")).toHaveCount(0);
    await expect(button("Resign")).toHaveCount(0);
  },
);

await exercise(
  "Computer result stays final on a cold start and Analyse opens the saved line",
  async ({ p, restart }) => {
    // Seed a finished game with a known line, independent of Stockfish's random move choice.
    await p.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      for (const key of ["display.evalBar", "display.moveFeedback", "display.engineLines"]) {
        await invoke("settings_set", { key, valueJson: String(key !== "display.evalBar") });
      }
      const fen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
      await invoke("games_save", {
        input: {
          id: null,
          mode: "vs_engine",
          status: "finished",
          white: "You",
          black: "Stockfish 19",
          plyCount: 2,
          engineSetupJson: JSON.stringify({ engine: "Stockfish 19", level: 3, playerColor: "white" }),
          startFen: fen,
          termination: "White resigned",
          result: "0-1",
          pgn: `[SetUp "1"]\n[FEN "${fen}"]\n[Result "0-1"]\n\n4. Qxe5+ Nxe5 0-1`,
        },
      });
    });
    const reopened = await restart();
    const press = (name) => reopened.getByRole("button", { name, exact: true }).click();
    await press("Games");
    await reopened.getByRole("button", { name: /You vs Stockfish/ }).click();
    await expect(reopened.getByTestId("eval-bar")).toHaveCount(0);
    await press("Close");
    await press("Back");
    await finishedComputerActions(reopened);
    await shot(reopened, "91-finished-history");
    const undo = reopened.getByRole("button", { name: "Take back" });
    await expect(undo).toBeDisabled();
    await expect(reopened.getByRole("button", { name: "Resign" })).toHaveCount(0);
    await press("Back");
    await expect(reopened.getByTestId("engine-line").first()).toContainText("Qxf7#", { timeout: 18000 });
    await expect(reopened.getByTestId("engine-depth")).toHaveText("depth 9", { timeout: 18000 });
    await press("Forward");
    await expect(reopened.getByRole("button", { name: "Coach explanation" })).toBeVisible({ timeout: 18000 });
    await shot(reopened, "91-history-coach");
    await fits(reopened);
    await expect(reopened.getByRole("button", { name: "Home", exact: true })).toBeInViewport({ ratio: 0.99 });
    await press("Forward");
    await expect(undo).toBeDisabled();
    await press("Home");
    await press("Games");
    await reopened.getByRole("button", { name: /You vs Stockfish/ }).click();
    await press("Analyse");
    await expect(reopened.locator('[data-node="h5e5"]')).toBeVisible();
    await expect(reopened.getByTestId("game-review")).toHaveCount(0);
    await shot(reopened, "92-analyse-result");
    return reopened;
  },
);

// The APK from GitHub installs the next one itself (UpdatesPlugin.kt). This computer stands in for
// GitHub, where the test build looks for it (src-tauri/src/online/android_release.rs): the newer
// version is this same app again, which Android takes as an update.
await exercise("Update from inside the app keeps the games", async ({ p, click, restart }) => {
  const dir = mkdtempSync(join(tmpdir(), "eighth-rank-update-"));
  // The file it was installed from, when the caller has it (android-emulators.sh): GitHub's
  // emulators lose the adb connection now and then while 250 MB are copied from the phone.
  const apk = process.env.ANDROID_APK || join(dir, "app.apk");
  if (!process.env.ANDROID_APK) {
    const installed = shell("pm", "path", pkg).replace("package:", "");
    execFileSync("adb", ["-s", serial, "pull", installed, apk], { timeout: 60000 });
  }
  const { size } = statSync(apk);
  let answer = "missing";
  let downloads = 0;
  let checks = 0;
  let held = 0; // This check waits for release().
  let release;
  let rest; // Sends the second half of a "silent" download.
  const server = createServer((request, response) => {
    if (request.url === "/latest/download/latest.json") {
      release = () => response.end('{"version":"99.0.0"}');
      if (++checks !== held) release();
      return;
    }
    downloads++;
    if (request.url !== "/download/v99.0.0/8th.Rank_99.0.0_android.apk" || answer === "missing")
      return response.writeHead(404).end();
    if (answer === "broken") return response.writeHead(200, { "Content-Length": 5000 }).end("x".repeat(5000));
    response.writeHead(200, { "Content-Length": size });
    if (answer === "whole") return createReadStream(apk).pipe(response);
    // Half of it, then the line is cut, or stays silent until the test sends the rest.
    const half = createReadStream(apk, { end: size >> 1 });
    const send = () => createReadStream(apk, { start: (size >> 1) + 1 }).pipe(response);
    // Never before the first half is through: the two would mix.
    rest = () => (half.readableEnded ? send() : half.once("end", send));
    half.on("end", () => answer === "cut" && response.destroy()).pipe(response, { end: false });
  });
  await new Promise((ready) => server.listen(18428, "127.0.0.1", ready));
  adb("reverse", "tcp:18428", "tcp:18428");
  try {
    await p.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("games_save", {
        input: {
          id: null,
          mode: "two_player",
          status: "finished",
          white: "Asha",
          black: "Ben",
          plyCount: 2,
          engineSetupJson: '{"opponent":"friend"}',
          startFen: null,
          termination: "White resigned",
          result: "0-1",
          pgn: '[Result "0-1"]\n\n1. e4 e5 0-1',
        },
      }),
    );
    await click("Settings");
    await p.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Updates" }).click();
    await click("Check for updates");
    await click("Update");
    const dialog = p.getByRole("dialog", { name: "Update 8th Rank" });
    const sessions = () =>
      shell(`dumpsys package installs | sed -E '/^(Historical|Finalized)/,$d' | grep -c "${pkg}" || true`);
    for (const [next, reason] of [
      ["missing", "The download stopped. Check your connection."],
      ["cut", "The download stopped. Check your connection."],
      ["broken", "Android did not install the update."],
    ]) {
      if (next !== "missing") {
        answer = next;
        const before = downloads;
        await dialog.getByRole("button", { name: "Try again" }).click();
        await expect.poll(() => downloads).toBe(before + 1);
      }
      await expect(dialog.getByRole("alert")).toHaveText(reason, { timeout: 60000 });
      assert.equal(sessions(), "0", `${next}: nothing of it stays on the phone`);
    }
    await shot(p, "95-update-failed");
    answer = "silent";
    await dialog.getByRole("button", { name: "Try again" }).click();
    const halfway = () =>
      expect(dialog.getByRole("status")).toContainText(/^Downloading, 50%/, { timeout: 60000 });
    await halfway();
    await shot(p, "95-update-downloading");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
    // What still comes of a cancelled download is thrown away: Android never gets it.
    rest();
    await expect.poll(sessions, { timeout: 30000 }).toBe("0");
    await p.waitForTimeout(3000);
    assert.equal(sessions(), "0", "nothing of a cancelled update stays on the phone");
    assert.match(onTop(), new RegExp(pkg.replaceAll(".", "\\.")), "Android asks nothing after a Cancel");

    // Cancelled while it still looks (each update looks twice), nothing is downloaded after it.
    const before = downloads;
    held = checks + 2;
    await click("Update");
    await expect.poll(() => checks).toBe(held);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
    release();
    await p.waitForTimeout(3000);
    assert.equal(downloads, before, "a cancelled update downloads nothing");

    // A Cancel names its update. One that comes to the app before its update is still the last word…
    const cancel = (id) =>
      p.evaluate((id) => window.__TAURI_INTERNALS__.invoke("android_update_cancel", { id }), id);
    await cancel(5);
    const refused = await p.evaluate(() => {
      const { invoke, transformCallback } = window.__TAURI_INTERNALS__;
      const onProgress = `__CHANNEL__:${transformCallback(() => {})}`;
      return invoke("android_update", { install: true, id: 5, onProgress }).catch(String);
    });
    assert.equal(refused, "cancelled");
    assert.equal(downloads, before, "an update cancelled before it began downloads nothing");

    // Android's question is left for the home screen and the app opened by its icon: Android closes
    // the question without an answer. It can be shown again, and a No to it closes the window.
    // Android 11 closes the app with its first question. Android 10 keeps a No to its first warning
    // to itself: the window stays, with the question to show again.
    const sdk = Number(shell("getprop", "ro.build.version.sdk"));
    await click("Update");
    // …and one for another update leaves this one alone: it goes on to Android's question.
    await halfway();
    await cancel(5);
    rest();
    await installerOnTop();
    answer = "whole";
    if (sdk !== 30) {
      await goHome(shell, onTop);
      launch();
      await expect.poll(onTop).toContain(pkg);
      await shot(p, "95-update-question");
      await dialog.getByRole("button", { name: "Show Android's question" }).click();
      await tapInstaller(/^Cancel$/i);
      await expect.poll(onTop).toContain(pkg);
      if (sdk === 29) await dialog.getByRole("button", { name: "Close" }).click();
      await expect(p.getByRole("dialog")).toHaveCount(0);
    }

    // Android asks once whether the app may install (tried by hand: docs/android.md). Then, from
    // Android 12, it installs without a word; before, it asks each time.
    shell("appops", "set", pkg, "REQUEST_INSTALL_PACKAGES", "allow");
    const updates = async () => {
      const page = await restart();
      await page.getByRole("button", { name: /Settings$/ }).click();
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Updates" })
        .click();
      return page;
    };
    // The app ends half-way through a download: that half is dropped when the app starts again, not
    // only at the next Update.
    answer = "silent";
    const cutOff = await updates();
    await cutOff.getByRole("button", { name: "Update", exact: true }).click();
    const downloading = cutOff.getByRole("dialog", { name: "Update 8th Rank" }).getByRole("status");
    await expect(downloading).toContainText(/^Downloading, 50%/, { timeout: 60000 });
    assert.notEqual(sessions(), "0", "half of an update is on the phone");
    answer = "whole";
    const allowed = await updates();
    await expect.poll(sessions, { timeout: 30000 }).toBe("0");
    const state = () => shell(`dumpsys package ${pkg} | grep -E "lastUpdateTime|installerPackageName"`);
    const old = state();
    const pid = shell("pidof", pkg);
    await allowed.getByRole("button", { name: "Update", exact: true }).click();
    if (sdk < 31) await tapInstaller(/^(Update|Install)$/i);
    await expect.poll(state, { timeout: 120000 }).not.toBe(old);
    assert.match(state(), new RegExp(`installerPackageName=${pkg.replaceAll(".", "\\.")}`));
    await expect.poll(() => shell(`pidof ${pkg} || true`), { timeout: 15000 }).not.toBe(pid);
    const reopened = await restart();
    await reopened.getByRole("button", { name: "Games", exact: true }).click();
    await reopened.getByRole("button", { name: "Local Friend", exact: true }).click();
    await expect(reopened.getByText(/Asha/).first()).toBeVisible();
    return reopened;
  } finally {
    adb("reverse", "--remove", "tcp:18428");
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true });
  }
});

assert(casesRun > 0, `No Android test matched ${process.env.ANDROID_CASE}`);
