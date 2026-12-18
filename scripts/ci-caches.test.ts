/**
 * CI's shared caches stay main's. Every branch and pull request restores
 * main's caches, and the repository has 10 GB for all of them: a Rust build
 * or the voice pack saved anywhere else pushes main's out. Runs on main are
 * never stopped by a newer push, so none saves a half-built cache.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
