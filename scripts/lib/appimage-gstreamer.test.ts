import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPIMAGE_GST_PLUGINS,
  compareGlibc,
  highestGlibc,
  missingPlugins,
  pluginFile,
} from "./appimage-gstreamer.mjs";

const root = process.cwd();
const config = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));

describe("the AppImage's sound plugins", () => {
  it("are bundled at all (0.3.2 carried none and played no sound)", () => {
    expect(config.bundle.linux.appimage.bundleMediaFramework).toBe(true);
  });

  it("include what WebKitGTK loaded to decode and play the WAV sounds, and an output for every system", () => {
    // Measured with GST_DEBUG=GST_PLUGIN_LOADING:4 while the app played its sounds.
    for (const name of [
      "coreelements",
      "app",
      "typefindfunctions",
      "playback",
      "wavparse",
      "audioconvert",
      "audioresample",
      "interleave",
      "autodetect",
      "gio",
    ]) {
      expect(APPIMAGE_GST_PLUGINS).toContain(name);
    }
    expect(APPIMAGE_GST_PLUGINS).toContain("pulseaudio"); // PulseAudio and PipeWire
    expect(APPIMAGE_GST_PLUGINS).toContain("alsa"); // no sound server
  });

  it("every shipped sound is a WAV, the format wavparse reads", () => {
    const sounds = readFileSync(join(root, "src/features/sound/sounds.ts"), "utf8");
    const files = [...sounds.matchAll(/@\/assets\/sounds\/([\w.]+)\?url/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThanOrEqual(7);
    for (const f of files) expect(f).toMatch(/\.wav$/);
  });

  it("says which are missing from a folder", () => {
    expect(pluginFile("wavparse")).toBe("libgstwavparse.so");
    const all = APPIMAGE_GST_PLUGINS.map(pluginFile);
    expect(missingPlugins(all)).toEqual([]);
    expect(missingPlugins(all.filter((f) => f !== "libgstwavparse.so"))).toEqual(["wavparse"]);
    expect(missingPlugins([])).toEqual(APPIMAGE_GST_PLUGINS);
  });
});

describe("the oldest glibc the AppImage runs on", () => {
  it("finds the newest version objdump lists", () => {
    const lines = [
      "0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.2.5) memcpy",
      "0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.34) __libc_start_main",
      "0000000000000000      DF *UND*  0000000000000000 (GLIBC_2.17) clock_gettime",
    ];
    expect(highestGlibc(lines)).toBe("2.34");
    expect(highestGlibc(["no versions here"])).toBeNull();
  });

  it("compares versions as numbers, not text (2.9 is older than 2.35)", () => {
    expect(compareGlibc("2.35", "2.35")).toBe(0);
    expect(compareGlibc("2.39", "2.35")).toBeGreaterThan(0);
    expect(compareGlibc("2.9", "2.35")).toBeLessThan(0);
    expect(compareGlibc("2.2.5", "2.2")).toBeGreaterThan(0);
  });

  it("the release builds Linux on Ubuntu 24.04 (glibc 2.39, which ONNX Runtime needs) and checks the AppImage against it", () => {
    const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
    expect(release).toMatch(/- os: ubuntu-24\.04\s+target: x86_64-unknown-linux-gnu/);
    expect(release).toContain("appimage-gstreamer.mjs check");
    expect(release).toContain("--max-glibc 2.39");
  });
});

describe("the macOS app and the microphone", () => {
  it("declares the microphone (hardened runtime) and says why it needs it", () => {
    expect(config.bundle.macOS.entitlements).toBe("Entitlements.plist");
    const entitlements = readFileSync(join(root, "src-tauri/Entitlements.plist"), "utf8");
    expect(entitlements).toMatch(/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/);
    const info = readFileSync(join(root, "src-tauri/Info.plist"), "utf8");
    expect(info).toContain("<key>NSMicrophoneUsageDescription</key>");
  });
});
