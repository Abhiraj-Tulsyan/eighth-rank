// The emulator script (scripts/android-emulators.sh) on fake Android tools: a smoke case that hangs is
// stopped, and the script still says why the phone may have done so (#41). It runs on Linux only.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

it.skipIf(process.platform !== "linux")("a smoke case that hangs ends the run with its reasons", () => {
  const dir = mkdtempSync(join(tmpdir(), "android-emulators-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const fake = (name: string, text: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  fake("avdmanager", "cat > /dev/null"); // it is asked a question: an answer nobody reads breaks the pipe
  fake("emulator", "exec sleep 60");
  fake(
    "adb",
    `case "$*" in
    *"getprop sys.boot_completed") echo 1 ;;
    *"emu avd name") echo Eighth_Rank_UI_Tests ;;
    *"logcat -d -b main,system") echo "ANR in com.example.launcher" ;;
    esac`,
  );
  // The second case's page stops answering.
  fake("pnpm", `echo "case $ANDROID_CASE"; [ "$ANDROID_CASE" != "native Stockfish" ] || exec sleep 60`);
  // The script's limits, shortened to 1 s; its short ones, for reading the logs, stay as they are.
  const timeout = execFileSync("sh", ["-c", "command -v timeout"], { encoding: "utf8" }).trim();
  fake("timeout", `[ "$3" != 8m ] || { shift 3; set -- 1 "$@"; }\nexec "${timeout}" "$@"`);
  const apk = join(dir, "local.apk");
  writeFileSync(apk, "");

  const run = spawnSync("bash", [join(process.cwd(), "scripts", "android-emulators.sh"), "smoke", apk], {
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, TMPDIR: dir },
    encoding: "utf8",
    timeout: 15_000,
  });
  expect(run.stdout).toContain("case centered Play\ncase native Stockfish\n");
  expect(run.stdout).not.toContain("case Update from inside");
  expect(run.stdout).toContain("Android crash and lifecycle events on emulator-5582");
  expect(run.stdout).toContain("ANR in com.example.launcher");
  expect(run.status).toBe(124); // GNU timeout's status for a program it stopped
});
