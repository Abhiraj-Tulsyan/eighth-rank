#!/usr/bin/env node
// Writes the list of open-source libraries the app is built from, shown under
// "All open-source libraries" on the Credits page:
//
//   node scripts/credits-libraries.mjs           write src/features/credits/libraries.json
//   node scripts/credits-libraries.mjs --check   fail if that file is not up to date (pnpm check)
//
// Rust: every crate the app depends on through normal dependencies (not
// build or dev dependencies), on any system it is built for, as `cargo
// metadata` resolves Cargo.lock. JavaScript: every package reached from
// package.json's "dependencies" (not devDependencies), as installed in
// node_modules. Each with its version and the licence its package states.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "src", "features", "credits", "libraries.json");

function rustCrates() {
  const meta = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--format-version",
        "1",
        "--locked",
        "--manifest-path",
        join(root, "src-tauri", "Cargo.toml"),
      ],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const stack = [meta.resolve.root];
  while (stack.length > 0) {
    const node = nodes.get(stack.pop());
    for (const dep of node.deps) {
      // A normal dependency has a kind of null (dev and build dependencies are not in the app).
      if (!dep.dep_kinds.some((k) => k.kind === null) || seen.has(dep.pkg)) continue;
      seen.add(dep.pkg);
      stack.push(dep.pkg);
    }
  }
  return [...seen].map((id) => {
    const p = packages.get(id);
    return [p.name, p.version, p.license ?? (p.license_file ? "see its licence file" : "not stated")];
  });
}

/** The folder of package `name` as Node.js finds it from `from` (pnpm links each package's own dependencies beside it). */
function packageDir(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

function licenceOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return "not stated";
}

function javascriptPackages() {
  const top = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const found = new Map();
  const visit = (name, from) => {
    const dir = packageDir(name, from);
    if (!dir) return; // an optional dependency not installed on this system
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const key = `${pkg.name}@${pkg.version}`;
    if (found.has(key)) return;
    found.set(key, [pkg.name, pkg.version, licenceOf(pkg)]);
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(dep, dir);
  };
  for (const name of Object.keys(top.dependencies ?? {})) visit(name, root);
  return [...found.values()];
}

const byName = (a, b) => a[0].localeCompare(b[0], "en") || a[1].localeCompare(b[1], "en");
const list = {
  $comment:
    "Written by scripts/credits-libraries.mjs (do not edit): [name, version, licence]. `pnpm check` fails when it is out of date.",
  rust: rustCrates().sort(byName),
  javascript: javascriptPackages().sort(byName),
};
const text = `{\n  "$comment": ${JSON.stringify(list.$comment)},\n${["rust", "javascript"]
  .map((k) => `  "${k}": [\n${list[k].map((row) => `    ${JSON.stringify(row)}`).join(",\n")}\n  ]`)
  .join(",\n")}\n}\n`;

if (process.argv.includes("--check")) {
  const current = existsSync(out) ? readFileSync(out, "utf8") : "";
  if (current.replace(/\r\n/g, "\n") !== text) {
    console.error(
      "src/features/credits/libraries.json is out of date: run `node scripts/credits-libraries.mjs` and commit it.",
    );
    process.exit(1);
  }
  console.log(
    `credits: ${list.rust.length} Rust crates and ${list.javascript.length} JavaScript packages listed`,
  );
} else {
  writeFileSync(out, text);
  console.log(`${list.rust.length} Rust crates, ${list.javascript.length} JavaScript packages → ${out}`);
}
