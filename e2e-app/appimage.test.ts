/**
 * The Linux AppImage plays its sounds with the GStreamer plugins inside it
 * (0.3.2 carried none: every sound failed to decode and the app was silent).
 * Runs when the app under test is an AppImage:
 *   APP_BINARY=<file.AppImage> pnpm e2e:app --no-build
 * Silent: the sounds are decoded, never played.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_BINARY, type App, closeApp, launchApp } from "./driver";

/** The sound files of the build (Vite names them with a hash). */
const FILES = readdirSync(join(process.cwd(), "dist", "assets")).filter((f) => f.endsWith(".wav"));
let app: App;

describe.runIf(APP_BINARY.endsWith(".AppImage"))("the AppImage", () => {
  beforeEach(async () => {
    app = await launchApp();
  });
  afterEach(async () => {
    await closeApp(app);
  });

  it("decodes every shipped sound with its own plugins", async () => {
    expect(FILES.length).toBeGreaterThanOrEqual(7);
    const result = (await app.execute(async (files: string[]) => {
      const out: Record<string, string> = {};
      for (const f of files) {
        try {
          const bytes = await (await fetch(`/assets/${f}`)).arrayBuffer();
          const audio = await new OfflineAudioContext(1, 4800, 48000).decodeAudioData(bytes);
          out[f] = `ok ${audio.duration.toFixed(3)} s`;
        } catch (err) {
          out[f] = `FAILED ${String(err)}`;
        }
      }
      return out;
    }, FILES)) as Record<string, string>;
    expect(Object.entries(result).filter(([, v]) => !v.startsWith("ok "))).toEqual([]);
  });
});
