// Optional review artefacts. Only the disposable AVD may be captured.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export async function capture(serial, page, name, systemDialog = false) {
  const base = process.env.ANDROID_SCREENSHOTS;
  if (!base) return;
  assert(/^emulator-\d+$/.test(serial));
  const adb = (...args) =>
    execFileSync("adb", ["-s", serial, ...args], { timeout: 10000, maxBuffer: 12 * 1024 * 1024 });
  assert.equal(String(adb("emu", "avd", "name")).split(/\r?\n/)[0], "Eighth_Rank_UI_Tests");
  const size = await page.evaluate(() => [screen.width, screen.height].join("x"));
  const dir = join(base, size);
  mkdirSync(dir, { recursive: true });
  if (!systemDialog)
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getTiming().iterations))
          .map((a) => a.finished),
      );
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
  // SurfaceFlinger can still show the previous screen after the WebView
  // reports a paint. Compare consecutive native frames. Bound the wait for
  // screens that keep changing, such as a running chess clock.
  const frame = () => adb("exec-out", "screencap", "-p");
  let image = frame();
  for (let i = 0; i < 4; i++) {
    // Sample across display refreshes even when adb returns a cached buffer.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 120)));
    const next = frame();
    if (i > 0 && image.equals(next)) break;
    image = next;
  }
  writeFileSync(join(dir, `${name}.png`), image);
}
