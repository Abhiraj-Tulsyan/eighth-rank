/**
 * Architecture rule (docs/architecture.md, "Engine-agnostic layers"): move
 * judging works on evaluations only and never talks to an engine, so any UCI
 * engine can be used without changing the rules.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const importsOf = (file: string) =>
  [...readFileSync(join(process.cwd(), file), "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map(
    (m) => m[1],
  );

describe("engine-agnostic layers", () => {
  it("move judging imports no engine code: only the score type and the winning-chance curve", () => {
    const imports = importsOf("src/features/analysis/moveQuality.ts");
    expect(imports.length).toBeGreaterThan(0);
    const engine = imports.filter((i) => i?.startsWith("@/engine/") && i !== "@/engine/uciInfo");
    expect(engine).toEqual([]);
    expect(imports.filter((i) => i?.includes("tauri") || i?.includes("bindings"))).toEqual([]);
  });

  it.each([
    "src/features/coach/coach.ts",
    "src/features/coach/motifs.ts",
    "src/features/coach/see.ts",
    "src/features/coach/threats.ts",
    "src/features/coach/safetyView.ts",
    "src/features/coach/moveCoach.ts",
  ])("the coach and the safety view (%s) use evaluations only, like move judging", (file) => {
    const imports = importsOf(file);
    expect(imports.length).toBeGreaterThan(0);
    const engine = imports.filter((i) => i?.startsWith("@/engine/") && i !== "@/engine/uciInfo");
    expect(engine).toEqual([]);
    expect(imports.filter((i) => i?.includes("tauri") || i?.includes("bindings"))).toEqual([]);
  });

  it("the score helpers it uses are pure: uciInfo imports no engine connection either", () => {
    const imports = importsOf("src/engine/uciInfo.ts");
    expect(imports.filter((i) => /engineService|engineStore|transport|tauri|bindings/.test(i ?? ""))).toEqual(
      [],
    );
  });
});
