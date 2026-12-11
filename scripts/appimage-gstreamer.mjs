#!/usr/bin/env node
/**
 * The sound plugins of the Linux AppImage (scripts/lib/appimage-gstreamer.mjs
 * says which and why).
 *
 *   node scripts/appimage-gstreamer.mjs prepare <folder>
 *     Copies the plugins from this system into <folder>; the AppImage build
 *     takes them from there (GSTREAMER_PLUGINS_DIR=<folder>), so it carries
 *     exactly these, whatever else is installed.
 *   node scripts/appimage-gstreamer.mjs check <file.AppImage> [--max-glibc 2.39]
 *     Opens the AppImage and checks that every plugin is inside, that each
 *     finds its libraries, and that the AppImage points GStreamer at them;
 *     with --max-glibc, that nothing in it needs a newer glibc (the oldest
 *     system it is meant to run on: the release builds on Ubuntu 24.04).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  APPIMAGE_GST_PLUGINS,
  compareGlibc,
  GST_PACKAGES,
  highestGlibc,
  missingPlugins,
  pluginFile,
} from "./lib/appimage-gstreamer.mjs";

const [command, target, ...options] = process.argv.slice(2);
const maxGlibc = options[0] === "--max-glibc" ? options[1] : null;
const fail = (message) => {
  console.error(`✖ ${message}`);
  process.exit(1);
};
if (!target || !["prepare", "check"].includes(command)) {
  fail("usage: appimage-gstreamer.mjs prepare <folder> | check <file.AppImage>");
}

if (command === "prepare") {
  const arch = spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim();
  const system = `/usr/lib/${arch}-linux-gnu/gstreamer-1.0`;
  const missing = existsSync(system) ? missingPlugins(readdirSync(system)) : APPIMAGE_GST_PLUGINS;
  if (missing.length > 0) {
    fail(`missing on this system: ${missing.join(", ")} (install ${GST_PACKAGES.join(" ")})`);
  }
  const folder = resolve(target);
  mkdirSync(folder, { recursive: true });
  for (const name of APPIMAGE_GST_PLUGINS)
    copyFileSync(join(system, pluginFile(name)), join(folder, pluginFile(name)));
  console.log(`✔ ${APPIMAGE_GST_PLUGINS.length} plugins in ${folder}`);
} else {
  const appimage = resolve(target);
  if (!existsSync(appimage)) fail(`not found: ${appimage}`);
  const dir = mkdtempSync(join(tmpdir(), "eighth-rank-appimage-"));
  try {
    const extract = spawnSync(appimage, ["--appimage-extract"], { cwd: dir, stdio: "ignore" });
    if (extract.status !== 0) fail(`could not open ${appimage}`);
    const root = join(dir, "squashfs-root");
    const plugins = join(root, "usr/lib/gstreamer-1.0");
    const missing = existsSync(plugins) ? missingPlugins(readdirSync(plugins)) : APPIMAGE_GST_PLUGINS;
    if (missing.length > 0) fail(`sound plugins missing from the AppImage: ${missing.join(", ")}`);
    // Each plugin finds the libraries it needs (in the AppImage or on every system).
    for (const name of APPIMAGE_GST_PLUGINS) {
      const ldd = spawnSync("ldd", [join(plugins, pluginFile(name))], {
        encoding: "utf8",
        env: { ...process.env, LD_LIBRARY_PATH: join(root, "usr/lib") },
      });
      const notFound = ldd.stdout.split("\n").filter((line) => line.includes("not found"));
      if (notFound.length > 0)
        fail(`${pluginFile(name)} cannot find: ${notFound.map((l) => l.trim()).join("; ")}`);
    }
    // The AppImage tells GStreamer to use its own plugins.
    const hooks = join(root, "apprun-hooks");
    const hook = existsSync(hooks)
      ? readdirSync(hooks)
          .map((f) => readFileSync(join(hooks, f), "utf8"))
          .join("\n")
      : "";
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the hook's own shell text, ${APPDIR} included
    if (!hook.includes('GST_PLUGIN_SYSTEM_PATH_1_0="${APPDIR}/usr/lib/gstreamer-1.0"')) {
      fail("the AppImage does not point GStreamer at its own plugins (apprun-hooks)");
    }
    if (maxGlibc) {
      // Every program and library in it: the glibc each asks for.
      const files = spawnSync(
        "find",
        [root, "-type", "f", "(", "-name", "*.so*", "-o", "-perm", "-u+x", ")"],
        {
          encoding: "utf8",
        },
      ).stdout.split("\n");
      let highest = null;
      let worst = "";
      for (const file of files.filter(Boolean)) {
        const dump = spawnSync("objdump", ["-T", file], { encoding: "utf8" });
        if (dump.status !== 0) continue; // not an ELF file
        const v = highestGlibc(dump.stdout.split("\n"));
        if (v && (!highest || compareGlibc(v, highest) > 0)) {
          highest = v;
          worst = file.slice(root.length + 1);
        }
      }
      if (highest && compareGlibc(highest, maxGlibc) > 0) {
        fail(`${worst} needs glibc ${highest}, newer than ${maxGlibc}: it will not start on older systems`);
      }
      console.log(`✔ nothing needs a glibc newer than ${highest ?? "(none)"} (at most ${maxGlibc})`);
    }
    console.log(`✔ ${APPIMAGE_GST_PLUGINS.length} sound plugins in ${appimage}, each with its libraries`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
