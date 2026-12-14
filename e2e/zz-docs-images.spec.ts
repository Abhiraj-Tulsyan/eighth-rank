// Generates the README images. Run on demand: DOCS_IMAGES=1 pnpm exec playwright test zz-docs-images --project=chromium
import { readFileSync } from "node:fs";
import { test } from "@playwright/test";
import { openApp, playMoves } from "./helpers";

test.skip(!process.env.DOCS_IMAGES, "only when regenerating docs images");

test("README screenshots", async ({ page }) => {
  await openApp(page);
  await playMoves(page, [
    ["e2", "e4"],
    ["e7", "e5"],
    ["g1", "f3"],
    ["b8", "c6"],
    ["f1", "b5"],
    ["a7", "a6"],
    ["b5", "a4"],
    ["g8", "f6"],
    ["e1", "g1"],
  ]);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "docs/assets/screenshot-light.png" });
  await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
  await page.getByText("Dark", { exact: true }).click();
  await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "docs/assets/screenshot-dark.png" });
});

test("GitHub social preview (1280×640)", async ({ page }) => {
  const logo = readFileSync("src/assets/logo.svg", "utf8");
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.setContent(`<html><body style="margin:0;width:1280px;height:640px;display:flex;align-items:center;gap:64px;padding:0 110px;box-sizing:border-box;background:linear-gradient(135deg,#f4fbf9,#e3f4ef);font-family:Inter,system-ui,sans-serif">
    <div style="width:300px;height:300px;flex-shrink:0">${logo.replace("<svg ", '<svg style="width:300px;height:300px" ')}</div>
    <div><div style="font-size:96px;font-weight:800;color:#0b5d52;letter-spacing:-2px">8th Rank</div>
    <div style="font-size:38px;color:#234;margin-top:8px;line-height:1.25">A free chess learning app and trainer<br/>for beginners and advanced players</div>
    <div style="font-size:24px;color:#4b6b66;margin-top:28px">250,000+ puzzles · ten friends online at once · Stockfish 19</div></div></body></html>`);
  await page.screenshot({ path: "docs/assets/social-preview.png" });
});
