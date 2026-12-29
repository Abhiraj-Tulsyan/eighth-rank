/**
 * The CI workflows keep what the repository's rules depend on.
 *
 * Required checks: main and release branches take a change only when the
 * checks named in the ruleset pass, found by their names. A job renamed or
 * split without a gate under the old name would no longer be required.
 *
 * Caches: CI's shared caches stay main's. Every branch and pull request restores
 * main's caches, and the repository has 10 GB for all of them: a Rust build
 * or the voice pack saved anywhere else pushes main's out. Runs on main are
 * never stopped by a newer push, so none saves a half-built cache.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const workflow = (name: string) => readFileSync(join(root, ".github", "workflows", name), "utf8");
/** A workflow's steps, each as its text (steps sit six spaces in). */
const steps = (text: string) => text.split(/^(?= {6}- )/m).slice(1);
const MAIN = "github.ref == 'refs/heads/main'";

describe("CI caches", () => {
  for (const name of ["ci.yml", "android.yml", "release.yml"]) {
    it(`${name}: only a run on main saves a Rust build or the voice pack`, () => {
      const saving = steps(workflow(name)).filter((s) =>
        /uses: (Swatinem\/rust-cache|actions\/cache\/save)@/.test(s),
      );
      expect(saving.length).toBeGreaterThan(0);
      for (const step of saving) {
        const rule = step.includes("Swatinem/rust-cache") ? /^\s+save-if: (.*)$/m : /^\s+if: (.*)$/m;
        const when = rule.exec(step)?.[1] ?? "";
        expect(when === "false" || when.includes(MAIN), step).toBe(true);
      }
    });
  }

  for (const name of ["ci.yml", "android.yml"]) {
    it(`${name}: a run on main is never stopped by a newer one`, () => {
      expect(workflow(name)).toContain(`cancel-in-progress: \${{ github.ref != 'refs/heads/main' }}`);
      expect(workflow(name)).toContain(`group: ${name.slice(0, -4)}-\${{ ${MAIN} && github.run_id ||`);
    });
  }
});

describe("Releases", () => {
  // The bundler uses the AppImage tools it finds in its tools folder (the GStreamer plugin when the
  // hash is its own), so the release fetches them first with retries: a CLI that pins other
  // versions or folders fails here, not as a download without retries in the middle of a release.
  it.runIf(process.platform === "linux" && process.arch === "x64")(
    "the AppImage tools fetched with retries are the ones the Tauri CLI downloads, where it looks for them",
    () => {
      const step = steps(workflow("release.yml")).find((s) => s.includes("libgsttauriasset"));
      expect(step, "the release fetches the tools itself").toBeDefined();
      const text = step ?? "";
      expect(text).toContain("--retry");
      expect(text).toContain("--max-time");
      const cli = createRequire(createRequire(import.meta.url).resolve("@tauri-apps/cli/package.json"));
      const binary = readFileSync(
        join(dirname(cli.resolve("@tauri-apps/cli-linux-x64-gnu/package.json")), "cli.linux-x64-gnu.node"),
      );
      const pins = binary.toString("latin1");
      // The pieces the CLI builds its URLs from, and the URLs it builds from them for x86_64.
      const gst =
        "https://github.com/tauri-apps/tauri-gstreamer-plugin/releases/download/gst-plugin-tauri-v0.0.2";
      const apprun = "https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-";
      const linuxdeploy = "https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-";
      const plugin =
        "https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-";
      for (const piece of [gst, "libgsttauriasset-", apprun, linuxdeploy, plugin]) {
        expect(pins.includes(piece), `the CLI pins ${piece}`).toBe(true);
      }
      const urls = [...text.matchAll(/https:\/\/github\.com\/\S+/g)].map((m) => m[0]);
      expect(urls.sort()).toEqual(
        [
          `${gst}/libgsttauriasset-x86_64.so`,
          `${apprun}x86_64`,
          `${linuxdeploy}07333c6/linuxdeploy-x86_64.AppImage`,
          `${plugin}x86_64.AppImage`,
        ].sort(),
      );
      expect(pins).toContain("07333c6");
      // Where the CLI looks for them.
      for (const name of ["gstreamer-1.0", "libgsttauriasset.so", "linuxdeploy-plugin-appimage.AppImage"]) {
        expect(pins.includes(name), name).toBe(true);
        expect(text).toContain(name);
      }
      expect(text).toContain("$tools/AppRun-x86_64");
      expect(text).toContain("$tools/linuxdeploy-07333c6-x86_64/linuxdeploy-07333c6-x86_64.AppImage");
      // A hash the CLI pins (which of its two is x86_64 the binary cannot say; the other one fails
      // the release's own sha256sum check of the x86_64 download at once).
      const hash = /\b[0-9a-f]{64}\b/.exec(text)?.[0] ?? "";
      expect(pins.includes(hash.toUpperCase()), "the CLI's SHA-256 of the plugin").toBe(true);
      expect(text).toContain(
        "tauri-gstreamer-plugin/releases/download/gst-plugin-tauri-v0.0.2/libgsttauriasset-x86_64.so",
      );
    },
  );
});

describe("When CI runs", () => {
  it("a push runs CI on main only: a branch is tested once, through its pull request", () => {
    expect(workflow("ci.yml")).toMatch(/^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n/m);
  });
});

/** The required checks of the ruleset "Changes through pull requests with CI passing". */
const REQUIRED = [
  "Test (ubuntu-24.04)",
  "Test (windows-latest)",
  "Test (macos-latest)",
  "Browser (ubuntu-24.04)",
  "Real app (ubuntu-24.04)",
];

describe("Required checks", () => {
  const ci = workflow("ci.yml");

  it("ci.yml still has a job under every required check's name", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub's ${{ }} expression, as written in ci.yml
    expect(ci).toContain("    name: Test (${{ matrix.os }})");
    expect(ci).toContain("        os: [ubuntu-24.04, windows-latest, macos-latest]");
    for (const name of REQUIRED.filter((n) => !n.startsWith("Test ("))) {
      expect(ci).toContain(`    name: ${name}\n`);
    }
  });

  it("the Browser and Real app checks pass only when every part of them does", () => {
    for (const [gate, parts] of [
      ["Browser (ubuntu-24.04)", "browser-parts"],
      ["Real app (ubuntu-24.04)", "real-app-tests"],
    ]) {
      const job = ci.slice(ci.indexOf(`    name: ${gate}\n`)).split(/^ {2}\S/m)[0];
      expect(job).toContain("    if: always()");
      expect(job).toContain(`    needs: ${parts}`);
      expect(job).toContain(`test "\${{ needs.${parts}.result }}" = success`);
    }
  });
});

describe("Android builds", () => {
  it("android.yml: every Gradle build runs again after a refusal for rate (Maven Central's 429)", () => {
    const gradle = steps(workflow("android.yml")).filter((s) =>
      /pnpm android:local|tauri android build|gradlew /.test(s),
    );
    expect(gradle.length).toBe(3);
    for (const step of gradle) {
      expect(step, step).toMatch(
        /retry-rate-limited\.mjs -- (pnpm android:local|pnpm tauri android build|\.\/gradlew )/,
      );
    }
  });

  // The script unpacks a qemu-user-static it downloads only where none is installed (no root,
  // for local use): on CI it is installed from fresh package lists, never fetched from stale ones.
  it("android.yml: the packaged Stockfish check runs with qemu-user-static installed first", () => {
    const step = steps(workflow("android.yml")).find((s) => s.includes("scripts/check-android-stockfish.sh"));
    expect(step, "the build job checks the packaged Stockfish programs").toBeDefined();
    const text = step ?? "";
    const update = text.indexOf("sudo apt-get update\n");
    const install = text.indexOf("sudo apt-get install -y qemu-user-static\n");
    expect(update, text).toBeGreaterThan(-1);
    expect(install, text).toBeGreaterThan(update);
    expect(text.indexOf("bash scripts/check-android-stockfish.sh"), text).toBeGreaterThan(install);
  });
});

describe("Real app (Windows)", () => {
  it("its last step always says what else the machine was busy with, and never fails the run (#105)", () => {
    const last = steps(workflow("real-app-windows.yml")).at(-1) ?? "";
    expect(last).toContain("        if: always()\n        continue-on-error: true\n");
    for (const needed of [
      "LastBootUpTime",
      "'Microsoft-Windows-WindowsUpdateClient'",
      "'Microsoft-Windows-Windows Defender'",
      "KernelModeTime",
    ]) {
      expect(last).toContain(needed);
    }
  });
});
