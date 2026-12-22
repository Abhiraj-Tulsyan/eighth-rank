// The check of Android's Stockfish programs (scripts/check-android-stockfish.sh), run on fake
// programs: each copy must pick the code Stockfish's own check scripts expect for its processor,
// search Stockfish 19's bench signature, exit without an error and finish within 10 minutes. The
// script runs on Linux only (CI's Android job; it runs a Linux x86-64 program directly).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts", "check-android-stockfish.sh");

/** qemu-user as the script runs it (`-cpu CPU PROGRAM ARGS...`): the program learns its processor. */
const QEMU = `#!/bin/sh
cpu=$2; shift 2; CPU=$cpu exec "$@"
`;

/**
 * Stockfish 19 as `compiler` and `bench` answer, picking its code by the processor qemu plays
 * ($CPU; unset when run directly on this computer, where it picks a Haswell's level). LEVEL and
 * NODES change its answers, FAKE_EXIT its exit status. HANG ("PROCESSOR COMMAND") makes that one
 * run hang; with HANG_KIND=stubborn it also ignores the stop.
 */
const program = (levels: string) => `#!/bin/sh
case "$CPU" in
${levels}
*) exit 132 ;;
esac
if [ -n "$HANG" ] && [ "$HANG" = "$CPU $1" ]; then
  echo $$ > "$HUNG_PID"
  [ "$HANG_KIND" = stubborn ] && trap '' TERM
  exec sleep 600
fi
case "$1" in
compiler) printf 'Stockfish 19 by the Stockfish developers (see AUTHORS file)\\n\\nCompilation architecture   : %s\\n' "\${LEVEL:-$level}" ;;
bench) printf 'Nodes searched  : %s\\n' "\${NODES:-2497913}" >&2 ;;
esac
exit "\${FAKE_EXIT:-0}"
`;
const ARM = program(`cortex-a53 | cortex-a72) level=armv8 ;;
cortex-a55 | cortex-a76 | max) level=armv8-dotprod ;;`);
const X86 = program(`Nehalem) level=x86-64-sse41-popcnt ;;
Haswell | "") level=x86-64-bmi2 ;;`);

/** What the script prints for programs that answer right. */
const RIGHT = [
  "cortex-a53: armv8, bench 2497913",
  "cortex-a72: armv8",
  "cortex-a55: armv8-dotprod",
  "cortex-a76: armv8-dotprod",
  "max: armv8-dotprod, bench 2497913",
  "Nehalem: x86-64-sse41-popcnt, bench 2497913",
  "Haswell: x86-64-bmi2, bench 2497913",
  "this computer: x86-64-bmi2, bench 2497913",
];
/** The levels the x86-64 program may pick on this computer. */
const THIS_COMPUTER_LEVELS =
  "x86-64-sse41-popcnt|x86-64-avx2|x86-64-bmi2|x86-64-avxvnni|x86-64-avx512|x86-64-vnni512|x86-64-avx512icl";
const FAIL = "FAIL an Android Stockfish program answered wrongly, failed or ran out of time (see above)\n";

describe.skipIf(process.platform !== "linux")("the check of Android's Stockfish programs", () => {
  let dir: string;
  const realTimeout = () => execFileSync("sh", ["-c", "command -v timeout"]).toString().trim();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "check-android-stockfish-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const write = (path: string, text: string) => writeFileSync(path, text, { mode: 0o755 });
    write(join(bin, "qemu-aarch64-static"), QEMU);
    write(join(bin, "qemu-x86_64-static"), QEMU);
    // The script's own limits, shortened for the test: the stop comes after 2 s, not 10 minutes,
    // and the kill 1 s after the stop, not 10 s. Every run is recorded; other limits are refused.
    write(
      join(bin, "timeout"),
      `#!/bin/sh
echo "$*" >> "${join(dir, "timeout.log")}"
[ "$1 $2 $3" = "-k 10 600" ] || { echo "timeout: unexpected limits $*" >&2; exit 99; }
shift 3
exec "${realTimeout()}" -k 1 2 "$@"
`,
    );
    // Taken out of an APK, the programs have mode 644: the script runs copies with mode 755.
    writeFileSync(join(dir, "arm64"), ARM, { mode: 0o644 });
    writeFileSync(join(dir, "x86_64"), X86, { mode: 0o644 });
  });

  afterEach(() => {
    try {
      process.kill(Number(readFileSync(join(dir, "hung.pid"), "utf8")), "SIGKILL");
    } catch {
      // No program hung, or it is gone already.
    }
    rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the script on the fake programs, with these settings for them. */
  function check(fake: Record<string, string> = {}) {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: join(dir, "bin") + delimiter + process.env.PATH,
      TMPDIR: dir,
      HUNG_PID: join(dir, "hung.pid"),
      ...fake,
    };
    delete env.CPU;
    const run = spawnSync("bash", [SCRIPT, join(dir, "arm64"), join(dir, "x86_64")], {
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    return { status: run.status, lines: run.stdout.trim().split("\n"), stderr: run.stderr };
  }

  const timeoutCalls = () => readFileSync(join(dir, "timeout.log"), "utf8").trim().split("\n");

  it("passes programs that answer as Stockfish 19 does, each run limited to 10 minutes", () => {
    const run = check();
    expect(run.stderr).toBe("");
    expect(run.lines).toEqual([
      ...RIGHT,
      `PASS ${join(dir, "arm64")} picks armv8 or armv8-dotprod by processor; ${join(dir, "x86_64")} picks its x86-64 level; every tested copy searches 2497913 nodes`,
    ]);
    expect(run.status).toBe(0);
    // 5 ARM processors and 2 bench, 2 x86-64 processors with bench each, this computer with bench.
    const calls = timeoutCalls();
    expect(calls).toHaveLength(13);
    for (const call of calls) expect(call).toMatch(/^-k 10 600 \S+ /);
    expect(calls.filter((c) => / -cpu cortex-a53 \S+\/stockfish-arm64-v8a bench$/.test(c))).toHaveLength(1);
    expect(calls.filter((c) => /^-k 10 600 \S+\/stockfish-x86_64 bench$/.test(c))).toHaveLength(1);
  });

  for (const status of [1, 139]) {
    it(`fails programs that answer right but then exit with status ${status}`, () => {
      const run = check({ FAKE_EXIT: String(status) });
      const failed = `(exit status ${status})`;
      const bench = `bench 2497913 ${failed} (expected 2497913)`;
      expect(run.lines).toEqual([
        `cortex-a53: armv8 ${failed} (expected armv8), ${bench}`,
        `cortex-a72: armv8 ${failed} (expected armv8)`,
        `cortex-a55: armv8-dotprod ${failed} (expected armv8-dotprod)`,
        `cortex-a76: armv8-dotprod ${failed} (expected armv8-dotprod)`,
        `max: armv8-dotprod ${failed} (expected armv8-dotprod), ${bench}`,
        `Nehalem: x86-64-sse41-popcnt ${failed} (expected x86-64-sse41-popcnt), ${bench}`,
        `Haswell: x86-64-bmi2 ${failed} (expected x86-64-bmi2), ${bench}`,
        `this computer: x86-64-bmi2 ${failed} (expected ${THIS_COMPUTER_LEVELS}), ${bench}`,
      ]);
      expect(run.stderr).toBe(FAIL);
      expect(run.status).toBe(1);
    });
  }

  it("fails a program that picks the wrong code or searches a different number of nodes", () => {
    const wrongCode = check({ LEVEL: "armv8-dotprod" });
    expect(wrongCode.lines.slice(0, 3)).toEqual([
      "cortex-a53: armv8-dotprod (expected armv8), bench 2497913",
      "cortex-a72: armv8-dotprod (expected armv8)",
      "cortex-a55: armv8-dotprod",
    ]);
    expect(wrongCode.stderr).toBe(FAIL);
    expect(wrongCode.status).toBe(1);

    const wrongNodes = check({ NODES: "2497914" });
    expect(wrongNodes.lines[0]).toBe("cortex-a53: armv8, bench 2497914 (expected 2497913)");
    expect(wrongNodes.lines[1]).toBe("cortex-a72: armv8");
    expect(wrongNodes.stderr).toBe(FAIL);
    expect(wrongNodes.status).toBe(1);
  });

  // GNU timeout's exit status: 124 when the program stopped, 137 (128 + SIGKILL) when it had to
  // be killed.
  for (const [kind, hang, line] of [
    [
      "stops when told",
      "max bench",
      "max: armv8-dotprod, bench no answer (exit status 124) (expected 2497913)",
    ],
    [
      "ignores the stop",
      "cortex-a76 compiler",
      "cortex-a76: no answer (exit status 137) (expected armv8-dotprod)",
    ],
  ] as const) {
    it(`fails a program that hangs and ${kind}: it is stopped, and the other runs still checked`, () => {
      const run = check({ HANG: hang, HANG_KIND: kind === "ignores the stop" ? "stubborn" : "" });
      const hung = Number(readFileSync(join(dir, "hung.pid"), "utf8"));
      const cpu = hang.split(" ")[0];
      expect(run.lines).toEqual(RIGHT.map((right) => (right.startsWith(`${cpu}:`) ? line : right)));
      expect(run.stderr).toBe(FAIL);
      expect(run.status).toBe(1);
      // Nothing is left running.
      expect(() => process.kill(hung, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    });
  }
});
