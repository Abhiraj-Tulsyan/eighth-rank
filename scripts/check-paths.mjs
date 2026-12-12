#!/usr/bin/env node
/**
 * Part of `pnpm check`: every Unix-style absolute path written into the Rust
 * code says why it is fine on Windows (scripts/lib/path-literals.mjs says why).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { unmarkedPathLiterals } from "./lib/path-literals.mjs";

const root = join(import.meta.dirname, "..");
const rustFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? rustFiles(join(dir, e.name)) : e.name.endsWith(".rs") ? [join(dir, e.name)] : [],
  );

const problems = [join(root, "src-tauri", "src"), join(root, "src-tauri", "crates")]
  .flatMap(rustFiles)
  .flatMap((file) =>
    unmarkedPathLiterals(readFileSync(file, "utf8")).map(
      (p) => `${relative(root, file)}:${p.line}: ${p.text}`,
    ),
  );
if (problems.length > 0) {
  console.error(
    "✖ Unix-style paths in Rust code without a reason. On Windows a joined path is written with \\, so a\n" +
      "  test expecting /home/… fails there. Build expected paths with Path::join, or add\n" +
      "  `// path-ok: <why it is fine on Windows>` on the line or up to 5 lines above:\n" +
      problems.map((p) => `  ${p}`).join("\n"),
  );
  process.exit(1);
}
console.log("✔ every Unix-style path in the Rust code says why it is fine on Windows");
