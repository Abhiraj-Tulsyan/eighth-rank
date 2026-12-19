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
  // The bundler uses a copy in its tools folder as it is when the hash is its own, so the release
  // fetches (with retries) the one the installed @tauri-apps/cli pins: a CLI that pins another
  // fails here, not as a download without retries in the middle of a release.
  it.runIf(process.platform === "linux" && process.arch === "x64")(
    "the GStreamer asset plugin fetched with retries is the one the Tauri CLI pins",
    () => {
      const step = steps(workflow("release.yml")).find((s) => s.includes("libgsttauriasset"));
      expect(step, "the release fetches the plugin itself").toBeDefined();
      expect(step).toContain("--retry");
      const url =
        /https:\/\/github\.com\/tauri-apps\/tauri-gstreamer-plugin\/releases\/download\/[^/\s]+/.exec(
          step ?? "",
        )?.[0];
      const hash = /\b[0-9a-f]{64}\b/.exec(step ?? "")?.[0];
      expect(url && hash, step).toBeTruthy();
      const cli = createRequire(createRequire(import.meta.url).resolve("@tauri-apps/cli/package.json"));
      const binary = readFileSync(
        join(dirname(cli.resolve("@tauri-apps/cli-linux-x64-gnu/package.json")), "cli.linux-x64-gnu.node"),
      );
      expect(binary.includes(url as string), "the CLI's release URL").toBe(true);
      expect(binary.includes((hash as string).toUpperCase()), "the CLI's SHA-256 for x86_64").toBe(true);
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
