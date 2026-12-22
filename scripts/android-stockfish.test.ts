// The Android Stockfish build (scripts/android-stockfish.sh) builds inside 8th Rank's work tree
// (src-tauri/target), and Stockfish's Makefile asks git for its version, from its source folder:
// `git rev-parse HEAD`, `git show`, `git update-index --refresh`. That git must find no
// repository: it found 8th Rank's and rewrote its index. Run here in a copy of the work tree
// with fake build tools: a `make` that runs those git commands and records what git answered.
// The script runs on Linux only (CI's Android job; it uses the NDK's Linux tools).
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts", "android-stockfish.sh");

/**
 * The NDK's `make` as Stockfish's Makefile uses it: it asks git which repository its folder is
 * in (recorded with the build's ARCH) and refreshes that repository's index, as the Makefile
 * does, then leaves a program behind.
 */
const MAKE = `#!/bin/sh
for arg; do case $arg in ARCH=*) arch=\${arg#ARCH=} ;; esac; done
echo "$arch: $(git rev-parse --show-toplevel 2>/dev/null || echo no repository)" >> "$MAKE_LOG"
git update-index --refresh > /dev/null 2>&1
printf '#!/bin/sh\\n' > stockfish
`;

describe.skipIf(process.platform !== "linux")("the Android Stockfish build", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "android-stockfish-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("asks git about Stockfish's sources only, never about 8th Rank's repository", () => {
    // The environment without git settings of its own (a git hook sets GIT_DIR, for example).
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
    );
    const write = (path: string, text: string, mode = 0o644) => writeFileSync(path, text, { mode });

    // 8th Rank's work tree: the script, and a file in the index whose recorded times are out of
    // date, so a `git update-index --refresh` run in this repository rewrites its index.
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    copyFileSync(SCRIPT, join(repo, "scripts", "android-stockfish.sh"));
    execFileSync("git", ["init", "-q", repo], { env });
    write(join(repo, "README.md"), "8th Rank\n");
    execFileSync("git", ["-C", repo, "add", "README.md"], { env });
    utimesSync(join(repo, "README.md"), new Date(), new Date(Date.now() + 60_000));
    const index = readFileSync(join(repo, ".git", "index"));

    // The downloads, already there: Stockfish's sources and the network.
    const out = join(repo, "src-tauri", "target", "android-stockfish", "19-universal");
    mkdirSync(out, { recursive: true });
    const sources = join(dir, "sources", "stockfish");
    mkdirSync(join(sources, "src"), { recursive: true });
    mkdirSync(join(sources, "scripts"));
    write(join(sources, "src", "Makefile"), "# Stockfish's sources\n");
    write(join(sources, "scripts", "net.sh"), "");
    execFileSync("tar", ["-czf", join(out, "sf19.tar.gz"), "-C", join(dir, "sources"), "stockfish"]);
    write(join(out, "nn-1a298aa575a0.nnue"), "");
    // The folder the builds happen in is in 8th Rank's work tree: there git finds its repository.
    expect(
      execFileSync("git", ["-C", out, "rev-parse", "--show-toplevel"], { env, encoding: "utf8" }).trim(),
    ).toBe(realpathSync(repo));

    // The NDK's tools; sha256sum takes the downloads as they are, and nothing is downloaded. It
    // reads its input: the script pipes into it under pipefail, so an echo to a reader already
    // gone would fail.
    const ndk = join(dir, "ndk");
    const bin = join(ndk, "toolchains", "llvm", "prebuilt", "linux-x86_64", "bin");
    mkdirSync(bin, { recursive: true });
    write(join(bin, "make"), MAKE, 0o755);
    write(join(bin, "llvm-strip"), "#!/bin/sh\n", 0o755);
    write(join(bin, "sha256sum"), "#!/bin/sh\ncat > /dev/null\n", 0o755);
    write(
      join(bin, "curl"),
      "#!/bin/sh\necho 'curl: nothing is downloaded in this test' >&2\nexit 1\n",
      0o755,
    );

    const log = join(dir, "make.log");
    const run = spawnSync("bash", [join(repo, "scripts", "android-stockfish.sh")], {
      // As from a git hook, which names 8th Rank's repository in the environment.
      env: { ...env, NDK_HOME: ndk, MAKE_LOG: log, GIT_DIR: join(repo, ".git"), GIT_WORK_TREE: repo },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      "arm64-universal: no repository",
      "x86-64-universal: no repository",
    ]);
    // 8th Rank's index is as it was, and both programs were built.
    expect(readFileSync(join(repo, ".git", "index")).equals(index)).toBe(true);
    for (const abi of ["arm64-v8a", "x86_64"]) {
      expect(existsSync(join(out, "jniLibs", abi, "libstockfish.so")), abi).toBe(true);
    }
  });
});
