#!/usr/bin/env node
// Renders src/assets/logo.svg (the master logo) to PNG files with Playwright's Chromium.
//
//   node scripts/render-logo.mjs <out-dir> [size ...]
//
// Default sizes: 1024 512 128 64 32. Used for previews, the README and the
// GitHub social image; app icons are generated with `pnpm tauri icon`.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const svg = readFileSync(join(root, "src", "assets", "logo.svg"), "utf8");
const [outDir = join(root, "docs", "assets"), ...rawSizes] = process.argv.slice(2);
const sizes = rawSizes.length > 0 ? rawSizes.map(Number) : [1024, 512, 128, 64, 32];

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
try {
  for (const size of sizes) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${svg.replace(
        "<svg ",
        `<svg style="display:block;width:${size}px;height:${size}px" `,
      )}</body></html>`,
    );
    const file = join(outDir, `logo-${size}.png`);
    await page.screenshot({ path: file, omitBackground: true });
    console.log(`wrote ${file}`);
    await page.close();
  }
} finally {
  await browser.close();
}
