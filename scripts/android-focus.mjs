import { strict as assert } from "node:assert";
import { expect } from "@playwright/test";

export async function checkAppFocus(device, pkg, target, timeout = 15000) {
  const focus = async () => String(await device.shell("dumpsys window | grep mCurrentFocus="));
  const component = ` ${pkg}/`;
  if (target !== "--emulators") {
    // A user-owned phone must already be unlocked and showing the app.
    assert(
      (await focus()).includes(component),
      "Unlock both devices and bring the debug app to the foreground",
    );
    return;
  }
  // A cold emulator can report a null or launcher window just after am start -W.
  await expect
    .poll(
      async () => {
        const current = await focus();
        assert(
          !current.includes(`Application Not Responding: ${pkg}`),
          `Android ANR on ${device.serial()} - ${current}`,
        );
        // Another app's hang (the emulator's launcher, on a busy 2-core machine) puts its
        // dialog over ours, and a touch then goes to it (#63): close it and look again.
        if (current.includes("Application Not Responding:")) {
          await device.shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS");
        }
        return current;
      },
      { timeout, message: `Waiting for app focus on ${device.serial()}` },
    )
    .toContain(component);
}
