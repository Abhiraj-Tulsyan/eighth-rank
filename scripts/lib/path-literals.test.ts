import { describe, expect, it } from "vitest";
import { unmarkedPathLiterals } from "./path-literals.mjs";

describe("Unix-style paths in Rust code", () => {
  it("are found when they give no reason (the 0.4.0 Windows failure)", () => {
    const code = [
      'let expected = "/home/learner/.cache/eighth-rank/registry.bin";',
      "assert_eq!(file.display().to_string(), expected);",
    ].join("\n");
    expect(unmarkedPathLiterals(code)).toEqual([
      { line: 1, text: 'let expected = "/home/learner/.cache/eighth-rank/registry.bin";' },
    ]);
  });

  it("pass with a reason on the line or up to five lines above", () => {
    expect(unmarkedPathLiterals('let p = Path::new("/usr/bin/x"); // path-ok: an input')).toEqual([]);
    const above = [
      "// path-ok: macOS paths as input",
      "a();",
      "b();",
      "c();",
      "d();",
      'f("/Applications/x");',
    ];
    expect(unmarkedPathLiterals(above.join("\n"))).toEqual([]);
    const tooFar = ["// path-ok: too far", "a();", "b();", "c();", "d();", "e();", 'f("/Applications/x");'];
    expect(unmarkedPathLiterals(tooFar.join("\n"))).toHaveLength(1);
  });

  it("a reason must say something; comments and relative paths are not paths in code", () => {
    expect(unmarkedPathLiterals('f("/tmp/x"); // path-ok:')).toHaveLength(1);
    expect(unmarkedPathLiterals('// e.g. "/home/someone/file"')).toEqual([]);
    expect(unmarkedPathLiterals('f("relative/engine"); f("/x");')).toEqual([]);
  });

  it("a whole file may give one reason, but it must say something", () => {
    const file = [
      "//! path-ok-file: environment text inside an AppImage, Linux only",
      'f("/tmp/.mount_x/usr/lib");',
    ];
    expect(unmarkedPathLiterals(file.join("\n"))).toEqual([]);
    const empty = ["// path-ok-file:", 'f("/tmp/.mount_x/usr/lib");'];
    expect(unmarkedPathLiterals(empty.join("\n"))).toHaveLength(1);
  });
});
