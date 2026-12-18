import { strict as assert } from "node:assert";
import { test } from "node:test";
import { checkAppFocus } from "./android-focus.mjs";

const pkg = "org.eighthrank.chess.debug";
const app = `mCurrentFocus=Window{123 u0 ${pkg}/org.eighthrank.chess.MainActivity}`;
const other = `mCurrentFocus=Window{456 u0 ${pkg}.other/.MainActivity}`;

test("the emulator waits for the app after the launcher loses focus", async () => {
  const windows = ["mCurrentFocus=null", other, app];
  await checkAppFocus({ serial: () => "emulator-5582", shell: () => windows.shift() }, pkg, "--emulators");
  assert.equal(windows.length, 0);
});

test("a similarly named app on an emulator never qualifies", async () => {
  const device = { serial: () => "emulator-5582", shell: () => other };
  await assert.rejects(
    checkAppFocus(device, pkg, "--emulators", 100),
    /Waiting for app focus on emulator-5582/,
  );
});

test("a phone must already show the app on the first check", async () => {
  const windows = [other, app];
  await assert.rejects(
    checkAppFocus({ shell: () => windows.shift() }, pkg, "--phone"),
    /Unlock both devices/,
  );
  assert.equal(windows.length, 1);
});

test("an Android hang fails even if the app would regain focus next", async () => {
  const windows = [`mCurrentFocus=Window{90e0846 u0 Application Not Responding: ${pkg}}`, app];
  const device = { serial: () => "emulator-5584", shell: () => windows.shift() };
  await assert.rejects(checkAppFocus(device, pkg, "--emulators"), /Android ANR on emulator-5584/);
  assert.equal(windows.length, 1);
});
