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
        return current;
      },
      { timeout, message: `Waiting for app focus on ${device.serial()}` },
    )
    .toContain(component);
}
