import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";

/** Wait for the current process's first document before Playwright attaches. */
export async function openAppPage(device, pkg) {
  const adb = (...args) =>
    execFileSync("adb", ["-s", device.serial(), ...args], { encoding: "utf8", timeout: 15000 });
  // The debug socket can appear before the first page on cold boot.
  // Playwright's WebView.page() otherwise waits without a timeout.
  const pid = adb("shell", "pidof", pkg).trim();
  assert.match(pid, /^\d+$/);
  const socketName = `webview_devtools_remote_${pid}`;
  const view = await device.webView({ socketName }, { timeout: 15000 });
  assert.equal(view.pkg(), pkg);
  const port = adb("forward", "tcp:0", `localabstract:${socketName}`).trim();
  try {
    await expect
      .poll(
        async () => {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
              signal: AbortSignal.timeout(1500),
            });
            return (await response.json()).some(
              (entry) => entry.url.startsWith("http://tauri.localhost/") && entry.title === "8th Rank",
            );
          } catch {
            return false;
          }
        },
        { timeout: 15000 },
      )
      .toBe(true);
  } finally {
    adb("forward", "--remove", `tcp:${port}`);
  }
  const p = await view.page();
  p.setDefaultTimeout(10000);
  await p.getByRole("navigation").waitFor();
  return p;
}
