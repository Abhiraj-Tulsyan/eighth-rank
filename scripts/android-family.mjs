// Only use the disposable test AVDs. This clears the debug app in both.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _android as android, expect } from "@playwright/test";
import { capture } from "./android-screens.mjs";
import { startFakeRealtime } from "./online/fake-realtime.mjs";
import { startRelay } from "./online/relay.mjs";

const pkg = "org.eighthrank.chess.debug";
const devices = await android.devices();
const forwarded = [];
let realtime, relay;
const adb = (serial, ...args) =>
  execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 15000 });
const button = (p, name) => p.getByRole("button", { name, exact: true });
const child = process.env.ANDROID_TEST_SERIAL ?? "emulator-5582";
const adult = process.env.ANDROID_PEER_SERIAL ?? "emulator-5584";
assert.match(child, /^emulator-\d+$/);
assert.match(adult, /^emulator-\d+$/);
assert.notEqual(child, adult);
const snap = (p, name) => capture(child, p, name);
const open = async (serial, reset = true) => {
  assert.equal(adb(serial, "emu", "avd", "name").split(/\r?\n/)[0], "Eighth_Rank_UI_Tests");
  if (reset) assert.equal(adb(serial, "shell", "pm", "clear", pkg).trim(), "Success");
  else {
    adb(serial, "shell", "am", "force-stop", pkg);
    await expect
      .poll(() =>
        devices
          .find((d) => d.serial() === serial)
          .webViews()
          .some((v) => v.pkg() === pkg),
      )
      .toBe(false);
  }
  adb(serial, "shell", "am", "start", "-W", "-n", `${pkg}/org.eighthrank.chess.MainActivity`);
  const d = devices.find((d) => d.serial() === serial);
  // After pm clear, Playwright can still list the previous game's WebView.
  // Connect only to the process Android just launched for this profile.
  const pid = adb(serial, "shell", "pidof", pkg).trim();
  assert.match(pid, /^\d+$/);
  const view = await d.webView({ socketName: `webview_devtools_remote_${pid}` }, { timeout: 15000 });
  assert.equal(view.pkg(), pkg);
  const page = await view.page();
  page.setDefaultTimeout(10000);
  await page.getByRole("navigation").waitFor();
  return page;
};
const safe = async (p) => {
  await expect(button(p, "Continue")).toBeDisabled();
  await p.getByLabel("I understand").check();
  await button(p, "Continue").click();
};
try {
  let b = await open(child);
  await expect(button(b, "No")).toBeVisible();
  await snap(b, "01-age");
  await button(b, "No").click();
  await button(b, "Settings").click();
  await expect(button(b, "Manage")).toBeVisible();
  await expect(b.getByLabel("Your name")).toBeVisible();
  await snap(b, "02-settings-off");
  await button(b, "Manage").click();
  await snap(b, "03-parent-setup");
  await b.getByRole("dialog").getByRole("button").first().click();
  await button(b, "Play").click();
  await button(b, "Sessions").click();
  await expect(button(b, "Continue")).toBeVisible();
  await snap(b, "04-safety");
  await safe(b);
  await expect(b.getByTestId("session-join")).toBeVisible();
  b = await open(child, false);
  await expect(button(b, "No")).toHaveCount(0);
  await button(b, "Sessions").click();
  await expect(b.getByTestId("session-join")).toBeVisible();
  await expect(b.getByText(/Chat and Talk are off/)).toBeVisible();
  await snap(b, "05-notice");
  await button(b, "Back to Play").click();
  console.log("PASS one age question and safety message remembered across restart");
  await button(b, "Settings").click();
  await button(b, "Manage").click();
  await expect(b.locator('input[type="date"]')).toHaveCount(0);
  await b.getByLabel("Create parent PIN").fill("546328");
  await b.getByLabel("Confirm PIN").fill("546328");
  await button(b, "Allow communication").click();
  await expect(b.getByText("Communication is on.")).toBeVisible();
  await snap(b, "06-settings-on");
  await button(b, "Play").click();
  await button(b, "Sessions").click();
  await expect(b.getByTestId("session-join")).toBeVisible();
  await expect(b.getByText(/Chat and Talk are off/)).toHaveCount(0);
  await button(b, "Back to Play").click();
  await b.getByTestId("online-open").click();
  await expect(b.getByText("Join a game", { exact: true })).toBeVisible();
  await expect(b.getByText(/Chat and Talk are off/)).toHaveCount(0);
  b = await open(child, false);
  await button(b, "Settings").click();
  await expect(b.getByText("Communication is on.")).toBeVisible();
  await button(b, "Manage").click();
  await snap(b, "07-parent-pin");
  await b.getByLabel("Parent PIN").fill("111111");
  await button(b, "Turn off communication").click();
  await expect(b.getByText("Incorrect PIN.")).toBeVisible();
  await b.getByLabel("Parent PIN").fill("546328");
  await button(b, "Turn off communication").click();
  await expect(b.getByText("Communication is off.")).toBeVisible();
  console.log("PASS PIN, persisted grant, wrong PIN and revoke");
  await button(b, "Play").click();
  const a = await open(adult);
  await expect(a.getByRole("dialog").getByRole("button")).toHaveCount(2);
  await button(a, "Yes").click();
  await button(a, "Sessions").click();
  await expect(a.getByTestId("session-join")).toBeVisible();
  await expect(a.getByText("Play safely")).toHaveCount(0);
  await expect(a.getByText(/Chat and Talk are off/)).toHaveCount(0);
  await button(a, "Back to Play").click();
  await button(a, "Settings").click();
  await expect(a.getByText("Parent controls")).toHaveCount(0);
  await capture(adult, a, "12-older-settings");
  await button(a, "Play").click();
  realtime = await startFakeRealtime();
  relay = await startRelay({
    voice: realtime.voice,
    runDir: mkdtempSync(join(tmpdir(), "8th-family-")),
    port: 0,
  });
  for (const serial of [child, adult]) {
    adb(serial, "reverse", "--no-rebind", "tcp:18427", `tcp:${relay.port}`);
    forwarded.push(serial);
  }
  adb(adult, "shell", "pm", "grant", pkg, "android.permission.RECORD_AUDIO");
  await a.getByTestId("online-open").click();
  await expect(a.getByText("Play safely")).toHaveCount(0);
  await expect(a.getByText(/Chat and Talk are off/)).toHaveCount(0);
  await a.getByText("White", { exact: true }).click();
  await a.getByTestId("online-create").click();
  const code = (await a.getByTestId("online-code-text").textContent()).trim();
  await b.getByTestId("online-open").click();
  await b.getByText("Join a game", { exact: true }).click();
  await expect(b.getByText(/Chat and Talk are off/)).toBeVisible();
  await snap(b, "11-online");
  await b.getByTestId("online-code-input").fill(code);
  await b.getByTestId("online-find").click();
  await b.getByTestId("online-join").click();
  await expect(button(b, "Chat")).toBeDisabled();
  await expect(button(b, "Voice call")).toBeDisabled();
  await snap(b, "08-game");
  await button(a, "Chat").click();
  await a.getByTestId("online-chat-invite").click();
  await b.getByTestId("phone-online-alert").click();
  await expect(button(b, "Decline")).toBeVisible();
  await expect(b.getByTestId("online-chat-accept")).toHaveCount(0);
  await snap(b, "09-chat");
  await button(b, "Decline").click();
  await button(a, "Close chat").click();
  await button(a, "Voice call").click();
  await a.getByTestId("online-call-talk").click();
  await expect(b.getByText("Incoming call")).toBeVisible({ timeout: 12000 });
  await expect(b.getByTestId("online-call-accept")).toHaveCount(0);
  await snap(b, "10-call");
  await button(b, "Decline").click();
  await expect(button(b, "Voice call")).toBeDisabled();
  assert(
    !adb(child, "shell", "dumpsys", "package", pkg).includes("android.permission.RECORD_AUDIO: granted=true"),
  );
  console.log("PASS two apps, invited but unable to accept, microphone stays off");
  await button(a, "Close call controls").click();
  await button(b, "Settings").click();
  await button(b, "Manage").click();
  await b.getByLabel("Parent PIN").fill("546328");
  await button(b, "Allow communication").click();
  await expect(b.getByText("Communication is on.")).toBeVisible();
  await button(b, "Play").click();
  await expect(button(b, "Chat")).toBeEnabled();
  await expect(button(b, "Voice call")).toBeEnabled();
  await snap(b, "13-enabled");
  await button(b, "Chat").click();
  await b.getByTestId("online-chat-invite").click();
  await button(a, "Chat").click();
  await a.getByTestId("online-chat-accept").click();
  for (const [from, to, text] of [
    [b, a, "Good game"],
    [a, b, "Rematch?"],
  ]) {
    await from.getByTestId("online-chat-input").fill(text);
    await from.getByTestId("online-chat-send").click();
    await expect(to.getByTestId("online-chat-message").last()).toContainText(text);
  }
  await snap(b, "14-chat-allowed");
  for (const page of [a, b]) await button(page, "Close chat").click();
  adb(child, "shell", "pm", "grant", pkg, "android.permission.RECORD_AUDIO");
  await button(b, "Voice call").click();
  await b.getByTestId("online-call-talk").click();
  await a.getByTestId("online-call-accept").click();
  for (const page of [a, b])
    await expect(page.getByTestId("online-call")).toHaveAttribute("data-phase", "inCall", { timeout: 35000 });
  await snap(b, "15-call-allowed");
  await button(b, "Hang up").click();
  console.log("PASS child with permission and 13+ peer exchange chat and connect a voice call");
} finally {
  for (const serial of forwarded) adb(serial, "reverse", "--remove", "tcp:18427");
  await Promise.allSettled(devices.map((d) => d.close()));
  if (relay) {
    await relay.stop();
    relay.removeSecrets();
  }
  await realtime?.stop();
}
