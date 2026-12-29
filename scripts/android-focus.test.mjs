import { strict as assert } from "node:assert";
import { test } from "node:test";
import { checkAppFocus, goHome } from "./android-focus.mjs";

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

test("another app's hang over ours is closed, then the app has focus (#63)", async () => {
  const launcher =
    "mCurrentFocus=Window{b042412 u0 Application Not Responding: com.google.android.apps.nexuslauncher}";
  const windows = [launcher, launcher, app];
  const sent = [];
  const device = {
    serial: () => "emulator-5582",
    shell: (command) => {
      if (command.startsWith("am broadcast")) {
        sent.push(command);
        return "";
      }
      return windows.shift();
    },
  };
  await checkAppFocus(device, pkg, "--emulators");
  assert.equal(windows.length, 0);
  assert.deepEqual(sent, [
    "am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS",
    "am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS",
  ]);
});

test("an Android hang fails even if the app would regain focus next", async () => {
  const windows = [`mCurrentFocus=Window{90e0846 u0 Application Not Responding: ${pkg}}`, app];
  const device = { serial: () => "emulator-5584", shell: () => windows.shift() };
  await assert.rejects(checkAppFocus(device, pkg, "--emulators"), /Android ANR on emulator-5584/);
  assert.equal(windows.length, 1);
});

test("an app opened after Home stays in front, however late a busy phone handles the key (#161)", async () => {
  // The key is handled at the third look at the phone; `input` has come back long before.
  const screens = ["com.google.android.packageinstaller/.InstallStart"];
  let looks = 0;
  const onTop = () => {
    if (++looks === 3) screens.push("com.google.android.apps.nexuslauncher/.NexusLauncherActivity");
    return `topResumedActivity=ActivityRecord{1 u0 ${screens.at(-1)} t2}`;
  };
  const keys = [];
  await goHome((...command) => keys.push(command.join(" ")), onTop);
  screens.push(`${pkg}/org.eighthrank.chess.MainActivity`); // The app is opened.
  for (let i = 0; i < 3; i++) onTop();
  assert.deepEqual(keys, ["input keyevent KEYCODE_HOME"]);
  assert.match(onTop(), new RegExp(pkg));
});
