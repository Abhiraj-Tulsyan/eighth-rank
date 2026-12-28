// Reset only the two disposable emulators. The phone demo uses already-open apps.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { _android as android, expect } from "@playwright/test";
import { checkAppFocus } from "./android-focus.mjs";
import { capture } from "./android-screens.mjs";
import { openAppPage } from "./android-webview.mjs";
import { startFakeRealtime } from "./online/fake-realtime.mjs";
import { startRelay } from "./online/relay.mjs";

const pkg = "org.eighthrank.chess.debug";

const target = process.argv[2];
const host = target === "--phone" ? "emulator-5580" : (process.env.ANDROID_PEER_SERIAL ?? "emulator-5584");
const guest = process.env.ANDROID_TEST_SERIAL ?? "emulator-5582";
assert(["--phone", "--emulators"].includes(target), "Specify --phone or --emulators");
const forward = "tcp:18427";
const reverse = (device, ...args) =>
  execFileSync("adb", ["-s", device.serial(), "reverse", ...args], { stdio: "pipe", timeout: 5000 });
if (target === "--emulators") {
  assert.notEqual(host, guest);
  for (const serial of [host, guest]) {
    assert.match(serial, /^emulator-\d+$/);
    const name = execFileSync("adb", ["-s", serial, "emu", "avd", "name"], { encoding: "utf8" });
    assert.equal(name.split(/\r?\n/)[0], "Eighth_Rank_UI_Tests");
  }
}
console.log("Connecting to the Android WebViews");
const devices = await android.devices();
const forwarded = [];
let relay;
let realtime;
try {
  const peers = devices.filter((d) =>
    target === "--phone" ? !d.serial().startsWith("emulator-") : d.serial() === guest,
  );
  assert.equal(peers.length, 1, "Connect exactly one opponent");
  const players = [devices.find((d) => d.serial() === host), peers[0]];
  // Complete one cold start, including the WebView, before launching the other.
  const pages = [];
  for (const d of players) {
    assert(d, "Missing Android player");
    if (target === "--emulators") {
      const serial = d.serial();
      const shell = (...args) =>
        execFileSync("adb", ["-s", serial, "shell", ...args], { encoding: "utf8", timeout: 30000 }).trim();
      console.log(`Starting the test app on ${serial}`);
      assert.equal(shell("pm", "clear", pkg), "Success");
      shell("sleep", "2"); // Android's late clean-up kills an app opened sooner.
      shell("pm", "grant", pkg, "android.permission.RECORD_AUDIO");
      shell("am", "start", "-W", "-n", `${pkg}/org.eighthrank.chess.MainActivity`);
    }
    await checkAppFocus(d, pkg, target);
    const p = await openAppPage(d, pkg);
    if (target === "--emulators") {
      await expect(p.getByText("Are you 13 or older?", { exact: true })).toBeVisible();
      await p.getByRole("button", { name: "Yes", exact: true }).click();
    }
    await expect(p.getByTestId("online-open")).toBeVisible();
    await expect(p.getByRole("dialog")).toHaveCount(0);
    pages.push(p);
  }
  console.log("Both boards ready, starting the local test services");
  if (target === "--emulators") realtime = await startFakeRealtime();
  relay = await startRelay({
    voice: realtime?.voice,
    runDir: mkdtempSync(join(tmpdir(), "8th-rank-android-")),
    port: 0,
  });
  for (const d of players) {
    reverse(d, "--no-rebind", forward, `tcp:${relay.port}`);
    forwarded.push(d);
  }
  console.log("Local relay connected to both devices");
  const [a, b] = pages;
  const snap = (p, name) =>
    target === "--emulators" ? capture(players[pages.indexOf(p)].serial(), p, name) : undefined;
  if (target === "--emulators") {
    await a.getByRole("button", { name: "Sessions" }).click();
    await expect(a.getByTestId("session-start")).toHaveCount(0);
    await expect(a.getByTestId("session-join")).toBeDisabled();
    await snap(a, "50-sessions");
    await a.getByTestId("session-code-input").fill("ABC");
    await expect(a.getByTestId("session-join")).toBeDisabled();
    const rejected = await a.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke("classroom_open", {
          start: {
            id: 31,
            code: null,
            position: {
              fen: "",
              fingerprint: "",
              last: "",
              line: "",
              flipped: false,
              proper: false,
              fivefold: false,
              bar: false,
            },
          },
          onEvent: "__CHANNEL__:123",
        });
        return "allowed";
      } catch (e) {
        return JSON.stringify(e);
      }
    });
    assert.match(rejected, /teacher.s code/i);
    await a.getByRole("button", { name: "Back to Play" }).click();
    console.log("PASS join-only Sessions including the native guard");
  }
  await a.getByTestId("online-open").click();
  await expect(a.getByText("Beta", { exact: true })).toHaveCount(0);
  await a.getByText("White", { exact: true }).click();
  await snap(a, "51-online-create");
  await a.getByTestId("online-create").click();
  const code = (await a.getByTestId("online-code-text").textContent()).trim();
  await b.getByTestId("online-open").click();
  await b.getByText("Join a game", { exact: true }).click();
  await expect(b.getByRole("textbox", { name: "Game name (optional)" })).toBeVisible();
  await snap(b, "52-online-join");
  await b.getByTestId("online-code-input").fill(code);
  await b.getByTestId("online-find").click();
  await b.getByTestId("online-join").click();
  const samePly = async (ply) =>
    Promise.all(
      pages.map((p) =>
        expect(p.getByTestId("online-game")).toHaveAttribute("data-ply-count", String(ply), {
          timeout: 12000,
        }),
      ),
    );
  await samePly(0);
  console.log("Joined. The emulator plays White.");
  const play = async (page, move, black) => {
    const board = page.locator("cg-board");
    for (const square of [move.slice(0, 2), move.slice(2)]) {
      const box = await board.boundingBox();
      const file = square.charCodeAt(0) - 97;
      const rank = 8 - Number(square[1]);
      await board.click({
        position: {
          x: (((black ? 7 - file : file) + 0.5) * box.width) / 8,
          y: (((black ? 7 - rank : rank) + 0.5) * box.height) / 8,
        },
      });
    }
  };
  const button = (p, name) =>
    name === "Chat"
      ? p.getByTestId("online-game").getByRole("button", { name, exact: true })
      : p.getByRole("button", { name, exact: true });
  if (target === "--emulators") {
    for (const p of pages) {
      await expect(p.getByTestId("phone-board-selector")).toHaveText("Board 1");
      await expect(p.getByTestId("phone-board-selector")).toBeDisabled();
      await expect(p.getByRole("navigation", { name: "Your move" })).toHaveCount(0);
      const add = button(p, "Add board");
      await expect(add).toBeEnabled();
      const width = await p.evaluate(() => innerWidth);
      const title = p.getByTestId("online-rename-board");
      await expect(title).toContainText("(10+0)");
      const time = await title.boundingBox();
      assert(Math.abs(time.x + time.width / 2 - width / 2) < 1);
      const plus = await add.boundingBox();
      assert(plus.x > width - 76 && plus.height >= 44);
      await expect(p.getByText("Your move", { exact: true })).toHaveCount(0);
      await expect(button(p, "All moves")).toHaveCount(0);
      for (const name of ["Chat", "Voice call", "Flip board", "Game menu"]) {
        await expect(button(p, name)).toHaveText("");
      }
      await expect(p.getByText(/Move \d+ of \d+/)).toHaveCount(0);
    }

    await a.getByTestId("online-rename-board").click();
    await a.getByTestId("online-rename-input").fill("Practice");
    await a.getByTestId("online-rename-save").click();
    await expect(a.getByTestId("online-board-name")).toHaveText("Practice");
    await snap(a, "87-board-selector");
    await expect(a.getByRole("dialog")).toHaveCount(0);
    console.log("PASS board selector and rename");
    // Start a second game with reversed colours. Switching must restore
    // the original board, not reuse the position or orientation of the other.
    for (const page of pages) {
      await button(page, "Add board").click();
    }
    await a.getByText("Create a game", { exact: true }).click();
    await a.getByText("Black", { exact: true }).click();
    await a.getByTestId("online-create").click();
    const next = (await a.getByTestId("online-code-text").textContent()).trim();
    assert.notEqual(next, code);
    await b.getByText("Join a game", { exact: true }).click();
    await b.getByTestId("online-code-input").fill(next);
    await b.getByTestId("online-find").click();
    await b.getByTestId("online-join").click();
    const selectBoard = async (page, number) => {
      const selector = page.getByTestId("phone-board-selector");
      const expected = "Board " + number;
      const current = await selector.textContent();
      await selector.click();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem")).toHaveCount(2);
      await expect(menu.locator('[aria-current="true"]')).toContainText(current);
      await expect(menu).not.toContainText("Practice");
      if (number === 1) await snap(page, "90-two-games");
      await menu.getByRole("menuitem", { name: new RegExp(expected + "\\b") }).click();
      await expect(selector).toHaveText(expected);
      await expect(menu).toHaveCount(0);
    };
    const turns = (p) => p.getByRole("navigation", { name: "Your move" });
    const shortcut = (p, n) => turns(p).getByRole("button", { name: "Board " + n, exact: true });
    for (const page of pages) {
      const selector = page.getByTestId("phone-board-selector");
      await expect(selector).toHaveText("Board 2");
      const side = page === a ? "black" : "white";
      await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", side);
      for (const item of [selector, button(page, "Add board"), ...(await page.getByRole("timer").all())]) {
        await expect(item).toBeInViewport({ ratio: 0.99 });
      }
      const header = page.locator("[data-board-top]");
      await expect(button(page, "Game menu")).toBeInViewport({ ratio: 0.99 });
      // At the compact layout breakpoint, both clocks grow to full height.
      const clipped = await page.locator("[data-board-panel]").evaluate((panel) => {
        const main = panel.closest("main");
        const original = main.style.cssText;
        try {
          main.style.cssText += ";width:400px;flex:0 0 645px";
          return panel.scrollHeight - panel.clientHeight;
        } finally {
          main.style.cssText = original;
        }
      });
      assert(clipped <= 1, `Multi-board controls clipped by ${clipped}px`);
      const turn = shortcut(page, page === a ? 1 : 2);
      await expect(turn).toBeInViewport({ ratio: 1 });
      await expect(turns(page).getByRole("button")).toHaveCount(1);
      const bounds = await turn.boundingBox();
      assert(bounds.y + bounds.height <= (await selector.boundingBox()).y + 1);
      assert(bounds.width >= 40 && bounds.height >= 36);
      assert(
        await header.evaluate((e) => e.scrollHeight <= e.clientHeight + 1),
        "Multi-board header clipped",
      );
      await selectBoard(page, 1);
      if (page === a) await expect(page.getByTestId("online-board-name")).toHaveText("Practice");
      await expect(page.getByTestId("board")).toHaveAttribute(
        "data-orientation",
        page === a ? "white" : "black",
      );
      await snap(page, "91-first-board");
      await selectBoard(page, 2);
      await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", side);
    }
    // Stay on the other board until the user taps the alert. Never answer for them.
    const switchGame = (p) => selectBoard(p, 1);
    const centered = async (p, name) => {
      const popup = p.getByRole("dialog", { name, exact: true });
      await expect(popup).toBeInViewport({ ratio: 0.99 });
      await expect
        .poll(() =>
          popup.evaluate((e) => {
            const r = e.getBoundingClientRect();
            return Math.abs(r.y + r.height / 2 - innerHeight / 2);
          }),
        )
        .toBeLessThan(3);
    };
    await switchGame(b);
    await button(a, "Voice call").click();
    const invite = a.getByTestId("online-call-talk");
    await centered(a, "Voice call");
    const inviteBox = await invite.boundingBox();
    assert(inviteBox.width < 156 && inviteBox.height >= 44);
    await snap(a, "96-voice-ready");
    await invite.click();
    const alert = b.getByTestId("phone-online-alert");
    await expect(alert).toContainText("calling", { timeout: 12000 });
    await expect(b.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await snap(b, "90-incoming-call");
    await button(a, "Close call controls").click();
    await selectBoard(a, 1);
    await button(a, "Voice call").click();
    const warning = a.getByTestId("online-call-blocked");
    await expect(warning).toHaveText("Cancel your call on Board 2 first.");
    await expect(warning).toHaveCSS("text-align", "center");
    await snap(a, "97-voice-other-board");
    await button(a, "Close call controls").click();
    await selectBoard(a, 2);
    await button(a, "Voice call").click();
    await alert.click();
    await expect(b.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await b.getByTestId("online-call-decline").click();
    await expect(alert).toHaveCount(0);
    for (const p of pages) await button(p, "Close call controls").click();
    await switchGame(b);
    await button(a, "Chat").click();
    await centered(a, "Game chat");
    await snap(a, "86-chat-invite");
    await a.getByTestId("online-chat-invite").click();
    await expect(alert).toContainText("wants to chat");
    await snap(a, "95-chat-waiting");
    await button(a, "Minimise").click();
    await expect(a.getByRole("dialog")).toHaveCount(0);
    await button(a, "Flip board").click();
    await expect(a.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await button(a, "Flip board").click();
    await button(a, "Chat").click();
    await expect(a.getByTestId("online-chat-waiting")).toBeVisible();
    await a.getByTestId("online-chat-cancel").click();
    await expect(alert).toHaveCount(0);
    await a.getByTestId("online-chat-invite").click();
    await expect(alert).toContainText("wants to chat");
    await alert.click();
    await expect(b.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await centered(b, "Game chat");
    await snap(b, "86-incoming-chat");
    await b.getByTestId("online-chat-decline").click();
    await expect(alert).toHaveCount(0);
    for (const p of pages) await button(p, "Close chat").click();
    console.log("PASS alerts target the inviting board and wait for acceptance");
    // White moves on Board 1 while the other player watches Board 2.
    await selectBoard(a, 1);
    await play(a, "e2e4", false);
    await expect(alert).toContainText("Your move on Board 1");
    await expect(b.getByTestId("phone-board-selector")).toHaveText("Board 2");
    await expect(turns(a)).toHaveCount(0);
    await expect(turns(b).getByRole("button")).toHaveText(["B1", "B2"]);
    await expect(turns(b)).toHaveText("B1B2");
    await expect(shortcut(b, 2)).toHaveAttribute("aria-current", "true");
    const toast = await alert.boundingBox();
    const pending = await shortcut(b, 1).boundingBox();
    assert(toast.y >= pending.y + pending.height - 1, "Alert covers a turn shortcut");
    await snap(b, "92-move-alert");
    await alert.click();
    await samePly(1);
    await expect(b.getByTestId("phone-board-selector")).toHaveText("Board 1");
    await expect(b.getByTestId("move-strip")).toContainText("e4");
    await expect(shortcut(b, 1)).toHaveAttribute("aria-current", "true");
    await snap(b, "94-your-move");
    await button(b, "Back").click();
    await expect(button(b, "Forward")).toBeEnabled();
    await shortcut(b, 1).click();
    await expect(button(b, "Forward")).toBeDisabled();
    await shortcut(b, 2).click();
    await expect(b.getByTestId("phone-board-selector")).toHaveText("Board 2");
    await selectBoard(a, 2);
    await samePly(0);
    await button(b, "Game menu").click();
    await b.getByTestId("online-abort").click();
    for (const page of pages) {
      // As with flags, abort is final only once both logs settle.
      await expect(page.getByTestId("online-card-leave")).toBeVisible({ timeout: 35000 });
      await page.getByTestId("online-card-leave").click();
      await expect(page.getByTestId("phone-board-selector")).toHaveText("Board 1");
    }
    await samePly(1);
    for (const p of pages) await expect(turns(p)).toHaveCount(0);
    console.log("PASS simultaneous games, switching and closing only the selected room");
    await button(a, "Voice call").click();
    await a.getByTestId("online-call-talk").click();
    await expect(b.getByTestId("online-call-accept")).toBeVisible({ timeout: 12000 });
    await centered(b, "Voice call");
    for (const action of ["accept", "decline"]) {
      const control = b.getByTestId("online-call-" + action);
      await expect(control).toHaveText("");
      await expect(control).toHaveAccessibleName(new RegExp(action, "i"));
      const rect = await control.boundingBox();
      assert(rect.width >= 44 && rect.width <= 52 && rect.width === rect.height);
    }
    await snap(b, "88-call-invite");
    await b.getByTestId("online-call-accept").click();
    for (const page of pages)
      await expect(page.getByTestId("online-call")).toHaveAttribute("data-phase", "inCall", {
        timeout: 35000,
      });
    const callArea = a.getByTestId("online-call");
    await expect(callArea).toBeVisible();
    await centered(a, "Voice call");
    await expect(a.getByTestId("online-call-voice").locator(".tabler-icon-microphone")).toBeVisible();
    assert((await a.getByTestId("online-call-hang-up").boundingBox()).height >= 46);
    await expect(button(a, "Hang up")).toHaveText("");
    await expect(button(a, "Voice off")).toHaveText("");
    await snap(a, "89-in-call");
    for (const page of pages) await button(page, "Close call controls").click();
    await button(a, "Chat").click();
    await a.getByTestId("online-chat-invite").click();
    await button(a, "Minimise").click();
    await expect(button(b, "Chat")).toHaveAttribute("data-unread", "true");
    await button(b, "Chat").click();
    await b.getByTestId("online-chat-accept").click();
    await expect(a.getByRole("dialog")).toHaveCount(0);
    await button(a, "Chat").click();
    await expect(alert).toHaveCount(0);
    await button(b, "Close chat").click();
    await a.getByTestId("online-chat-input").fill("Good game");
    await a.getByTestId("online-chat-send").click();
    await button(a, "Close chat").click();
    await expect(alert).toContainText("New message");
    await expect(alert).not.toContainText("Good game");
    await snap(b, "53-chat-alert");
    await expect(button(b, "Chat")).toHaveAttribute("data-unread", "true");
    await button(b, "Chat").click();
    await expect(alert).toHaveCount(0);
    await expect(b.getByTestId("online-chat-message")).toContainText("Good game");
    const chat = b.getByRole("dialog", { name: "Game chat" });
    await expect(chat.getByTestId("online-chat-toggle")).toHaveCount(0);
    await expect(chat.getByTestId("online-chat-end")).toHaveText("End");
    await centered(b, "Game chat");
    const [back, end] = await chat
      .locator('[aria-label="Close chat"], [data-testid="online-chat-end"]')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    assert(Math.abs(back.y - end.y) < 3 && back.height >= 44 && end.height >= 44 && end.width < 65);
    await expect(chat.getByTestId("online-chat-input")).toBeInViewport({ ratio: 0.98 });
    await snap(b, "53-online-chat");
    await button(b, "Close chat").click();
    await expect(button(b, "Chat")).not.toHaveAttribute("data-unread", "true");
    console.log("PASS chat invite, unread and open");
  }
  const moves = ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"];
  for (const [i, move] of moves.entries()) {
    const black = i % 2 === 1;
    const page = pages[i % 2];
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", black ? "black" : "white");
    if (i !== 0 || target === "--phone") {
      await expect(page.getByTestId("online-game")).toHaveAttribute("data-your-move", "true");
      if (target === "--phone") await wait(3000);
      await play(page, move, black);
    }
    if (target === "--emulators" && i === 6) {
      // Hidden checkmate must keep the ongoing call reachable, even at zero games.
      await expect(b.getByTestId("online-count")).toHaveCount(0, { timeout: 35000 });
      await expect(b.getByTestId("online-open")).toContainText("Call");
      await b.getByTestId("online-open").click();
    }
    await samePly(i + 1);
    if (target === "--emulators" && i === 1) {
      await button(b, "Games").click();
      // Games opens on Computer: an online game is under Online.
      await b.locator("[data-games]").getByRole("button", { name: "Online", exact: true }).click();
      await button(b, "Saved game actions").click();
      await expect(button(b, "Delete game")).toBeDisabled();
      await b.getByRole("dialog").locator(".mantine-Modal-close").click();
      await button(b, "Play").click();
      await samePly(2);
    }
    if (target === "--emulators" && i === 5) {
      await button(b, "Game menu").click();
      await b.getByTestId("online-leave").click();
      await expect(b.getByTestId("online-leave-confirm")).toContainText("stay connected");
      await b.getByTestId("online-leave-confirm-button").click();
      await expect(b.getByTestId("online-count")).toHaveText("1");
    }
    console.log(move, "on both boards");
    if (i === 4) for (const p of pages) await snap(p, "54-online-game");
    if (target === "--emulators" && i === 0) {
      for (const p of pages) {
        const strip = p.getByTestId("move-strip");
        await expect(strip).toContainText("e4");
        await expect(strip).toBeInViewport({ ratio: 0.99 });
        const board = await p.locator("cg-board").boundingBox();
        const rect = await strip.boundingBox();
        assert(board.width >= (await p.evaluate(() => innerWidth)) * 0.68, "Online board is too small");
        for (const timer of await p.getByRole("timer").all()) {
          await expect(timer).toBeInViewport({ ratio: 0.99 });
          const bounds = await timer.boundingBox();
          assert(
            bounds.y + bounds.height <= board.y + 1 || bounds.y >= board.y + board.height - 1,
            "Clock covers board",
          );
        }
        assert(rect.y + rect.height <= board.y + 1);
        for (const name of ["Back", "Forward"]) {
          const arrow = await button(p, name).boundingBox();
          assert(Math.abs(arrow.y + arrow.height / 2 - rect.y - rect.height / 2) < 2);
        }
        for (const control of ["Chat", "Flip board"]) {
          const action = button(p, control);
          await expect(action).toBeInViewport({ ratio: 0.99 });
          assert((await action.boundingBox()).y >= board.y + board.height - 1);
        }
      }
      await button(b, "Back").click();
      await expect(b.getByText(/Move \d+ of \d+/)).toHaveCount(0);
      await expect(button(b, "Return to game")).toHaveCount(0);
      for (const timer of await b.getByRole("timer").all())
        await expect(timer).toBeInViewport({ ratio: 0.99 });
      await snap(b, "54-online-review");
      await expect(button(b, "Back")).toBeDisabled();
      await expect(b.locator("cg-board piece.white.pawn")).toHaveCount(8);
      await button(b, "Forward").click();
      await expect(button(b, "Forward")).toBeDisabled();
      await button(b, "Back").click();
      await b.getByTestId("move-strip").getByText("e4", { exact: false }).click();
      await expect(button(b, "Forward")).toBeDisabled();
      await samePly(1);
      console.log("PASS review and back to play");
    }
  }
  await expect(a.getByTestId("game-over")).toContainText(/won/i);
  await expect(b.getByTestId("game-over")).toContainText(/ won/i);
  await snap(a, "55-rematch");
  console.log("PASS checkmate, both results agree");
  // End the test rooms cleanly before disconnecting the local Worker.
  // Keep the game on screen for a phone demo.
  if (target === "--emulators") {
    // The room, including its call, outlives checkmate. Keep hang up within reach.
    for (const page of pages) {
      await expect(button(page, "Voice call")).toBeVisible();
      await button(page, "Voice call").click();
      await expect(page.getByTestId("online-call")).toHaveAttribute("data-phase", "inCall");
    }
    await a.getByTestId("online-call-voice").click();
    await expect(b.getByTestId("online-call-paused")).toBeVisible();
    await expect(a.getByTestId("online-call-voice").locator(".tabler-icon-microphone-off")).toBeVisible();
    await a.getByTestId("online-call-voice").click();
    await expect(b.getByTestId("online-call-paused")).not.toBeVisible();
    await b.getByTestId("online-call-hang-up").click();
    for (const page of pages) await button(page, "Close call controls").click();
    console.log("PASS local call, accept, voice off and on, hang up");
    await a.getByTestId("online-card-rematch").click();
    await b.getByTestId("online-rematch-accept").click();
    await samePly(0);
    await expect(b.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await button(a, "Game menu").click();
    await a.getByTestId("online-leave").click();
    await a.getByTestId("online-leave-confirm-button").click();
    await expect(a.getByTestId("online-open")).toContainText("Online");
    await expect(a.getByTestId("online-count")).toHaveText("1");
    await snap(a, "56-active-game");
    await button(a, "Sessions").click();
    await expect(a.getByTestId("session-join")).toBeVisible();
    await button(b, "Chat").click();
    const input = b.getByTestId("online-chat-input");
    await input.fill("Rematch?");
    await b.getByTestId("online-chat-send").click();
    await button(b, "Close chat").click();
    await a.getByTestId("phone-online-alert").click();
    await expect(a.getByTestId("session-join")).toHaveCount(0);
    await expect(a.getByTestId("online-chat-message").last()).toContainText("Rematch?");
    await button(a, "Close chat").click();
    await button(a, "Game menu").click();
    await a.getByTestId("online-leave").click();
    await a.getByTestId("online-leave-confirm-button").click();
    await expect(a.getByTestId("session-join")).toHaveCount(0);
    console.log("PASS chat alert opens the correct game from the Sessions join form");
    await button(b, "Game menu").click();
    await b.getByTestId("online-abort").click();
    await expect(a.getByTestId("online-count")).toHaveCount(0, { timeout: 15000 });
    await expect(button(a, "Online")).toBeVisible();
    await expect(a.getByTestId("online-return")).toHaveCount(0);
    await b.getByTestId("online-card-leave").click();
    await expect(b.getByTestId("online-open")).toBeVisible();
    await button(a, "Online").click();
    await expect(a.getByTestId("online-create")).toBeVisible();
    await a.getByRole("dialog").locator(".mantine-Modal-close").click();
    console.log("PASS rematch, switch sides and no stale resume after a hidden game ends");
    console.log("PASS both apps returned to Play");
  }
} finally {
  for (const d of forwarded) {
    try {
      reverse(d, "--remove", forward);
    } catch {
      console.warn("Device disconnected during cleanup");
    }
  }
  await Promise.allSettled(devices.map((d) => d.close()));
  if (relay) {
    await relay.stop();
    relay.removeSecrets();
  }
  await realtime?.stop();
}
