/**
 * The online-play harness's pure parts: the game codes the tests make, the
 * chaos command line, the launcher's app settings and guide, and the relay's
 * local configuration (which must never reach the owner's Cloudflare account).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  appEnv,
  DEFAULT_PORTS,
  guide,
  launchWindows,
  localWindows,
  primaryMonitor,
  sideBySide,
} from "../online-local.mjs";
import { HELP, requestFor, summary } from "./chaos.mjs";
import { normalFaults } from "./chaos-proxy.mjs";
import { codeValid, codeValues, wrongCodeFor } from "./codes.mjs";
import { GROUPS_FILE_ENV, groupMembers, startGroup, stopRecordedGroups } from "./processes.mjs";
import { devConfig, RELAY_DIR, readVoiceKeys, voiceVars, wranglerEnv } from "./relay.mjs";
import { onlineTestFiles } from "./suites.mjs";

describe("real-app test groups", () => {
  it("runs every local file once and leaves only the multi-board suite for manual CI", () => {
    const games = onlineTestFiles("games");
    const sessions = onlineTestFiles("sessions");
    const boards = onlineTestFiles("boards");
    expect(games).toEqual(["e2e-app/online.test.ts", "e2e-app/onlineVersions.test.ts"]);
    expect(sessions).toEqual(["e2e-app/onlineSessions.test.ts", "e2e-app/onlineVoice.test.ts"]);
    expect(boards).toEqual(["e2e-app/onlineBoards.test.ts"]);
    expect(onlineTestFiles(undefined).sort()).toEqual([...games, ...sessions, ...boards].sort());
  });

  it("rejects a misspelled suite instead of silently losing tests", () => {
    expect(() => onlineTestFiles("session")).toThrow("Unknown E2E_ONLINE_SUITE");
  });
});

describe("game codes", () => {
  it("agree with the codes Rust made (docs/online-bindings.md)", () => {
    for (const code of [
      "0000-0000-0000",
      "ZZZZ-ZZZZ-ZZZB",
      "0000-1000-001W",
      "03RJ-0XDW-T5HA",
      "o3rj 0xdw t5ha",
    ])
      expect(codeValid(code), code).toBe(true);
    for (const code of [
      "0000-1000-001V",
      "03RJ-0XDW-T5HB",
      "03RJ-0XEW-T5HA",
      "03RJ-0XDW-T5H",
      "03RJ-0XDW-T5HU",
    ])
      expect(codeValid(code), code).toBe(false);
  });

  it("a wrong code keeps the room, changes the secret and passes the typing check", () => {
    for (const code of ["03RJ-0XDW-T5HA", "0000-0000-0000", "ZZZZ-ZZZZ-ZZZB"]) {
      const wrong = wrongCodeFor(code);
      expect(codeValid(wrong), wrong).toBe(true);
      const [a, b] = [codeValues(code), codeValues(wrong)];
      expect(b?.slice(0, 5)).toEqual(a?.slice(0, 5));
      expect(b?.slice(5, 11)).not.toEqual(a?.slice(5, 11));
    }
  });
});

describe("pnpm online:chaos", () => {
  it("turns each command into its control request", () => {
    expect(requestFor("drop", [])).toEqual({ method: "POST", path: "/drop", body: { mode: "reset" } });
    expect(requestFor("drop", ["close"]).body).toEqual({ mode: "close" });
    expect(requestFor("offline", ["20"])).toEqual({
      method: "POST",
      path: "/offline",
      body: { seconds: 20, silent: false },
    });
    expect(requestFor("offline", ["5", "silent"]).body).toEqual({ seconds: 5, silent: true });
    // One board only: its room, by the board's default name (the code's first group).
    expect(requestFor("offline", ["20", "board", "7KQ2"]).body).toEqual({
      seconds: 20,
      silent: false,
      room: "7KQ2",
    });
    expect(requestFor("slow", ["800"]).body).toEqual({ both: { delayMs: 800, jitterMs: 0 } });
    expect(requestFor("delay", ["300", "50"]).body).toEqual({ both: { delayMs: 300, jitterMs: 50 } });
    expect(requestFor("bandwidth", ["2000"]).body).toEqual({ both: { bytesPerSecond: 2000 } });
    expect(requestFor("loss", ["10"]).body).toEqual({ both: { lossPercent: 10 } });
    expect(requestFor("slice", ["1"]).body).toEqual({ both: { sliceBytes: 1 } });
    expect(requestFor("blackhole", ["down"]).body).toEqual({ down: { blackhole: true } });
    expect(requestFor("halfopen", []).path).toBe("/halfopen");
    expect(requestFor("stall", []).body).toEqual({ seconds: null });
    expect(requestFor("stall", ["3"]).body).toEqual({ seconds: 3 });
    expect(requestFor("random-drops", ["6"]).body).toEqual({ randomDropsPerMinute: 6 });
    expect(requestFor("cut-after-send", []).body).toEqual({ when: "after-send" });
    expect(requestFor("cut-before-send", []).body).toEqual({ when: "before-send" });
    expect(requestFor("refuse", []).body).toEqual({ on: true });
    expect(requestFor("accept", []).body).toEqual({ on: false });
    expect(requestFor("clear", []).path).toBe("/clear");
    expect(requestFor("status", [])).toEqual({ method: "GET", path: "/status" });
    expect(requestFor("kill", []).path).toBe("/kill");
    expect(requestFor("reopen", []).path).toBe("/reopen");
  });

  it("says what is missing", () => {
    expect(() => requestFor("offline", [])).toThrow("offline needs a number of seconds");
    expect(() => requestFor("slow", ["fast"])).toThrow("slow needs milliseconds");
    expect(() => requestFor("blackhole", ["sideways"])).toThrow("up or down");
    expect(() => requestFor("explode", [])).toThrow("unknown command explode");
    for (const command of ["drop", "offline", "slow", "halfopen", "cut-after-send", "kill", "reopen"])
      expect(HELP).toContain(command);
  });

  it("sums up a proxy's state in one line", () => {
    const status = (over: Record<string, unknown> = {}) => ({
      name: "A",
      faults: normalFaults(),
      stalled: false,
      refusing: false,
      offlineMs: 0,
      pendingCut: null,
      links: [{ silent: false, up: { dead: false }, down: { dead: false } }],
      ...over,
    });
    expect(summary(status())).toBe("A: normal; 1 connection");
    const slow = normalFaults();
    slow.up.delayMs = 800;
    slow.down.delayMs = 800;
    slow.up.blackhole = true;
    expect(summary(status({ faults: slow }))).toBe("A: slow: 800 ms each way; blackhole up; 1 connection");
    expect(summary(status({ refusing: true, offlineMs: 12_300, links: [] }))).toBe(
      "A: offline 13 s more; 0 connections",
    );
    expect(
      summary(
        status({
          pendingCut: "after-send",
          links: [{ silent: true, up: { dead: true }, down: { dead: true } }],
        }),
      ),
    ).toBe("A: cut armed: after-send; 0 connections (+1 broken)");
    expect(summary({ done: "window B was killed" })).toBe("window B was killed");
  });
});

describe("pnpm online:local", () => {
  it("stopping during startup cancels the remaining windows", async () => {
    vi.useFakeTimers();
    try {
      const opened: string[] = [];
      let stopping = false;
      const run = launchWindows(
        localWindows(true),
        (label: string) => opened.push(label),
        () => stopping,
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect(opened).toEqual(["A", "B"]);
      stopping = true;
      await vi.runAllTimersAsync();
      await run;
      expect(opened).toEqual(["A", "B"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prepares a teacher and two independent student profiles for manual testing", () => {
    const windows = localWindows(true);
    expect(Object.keys(windows)).toEqual(["A", "B", "C"]);
    expect(Object.values(windows)).toEqual(["Teacher", "Student 1", "Student 2"]);
    expect(localWindows(false)).toEqual({ A: "A", B: "B" });
    const text = guide({ runDir: "run", ports: DEFAULT_PORTS, binaries: { A: "app", B: "app", C: "app" } });
    expect(text).toContain("Sessions");
    expect(text).toContain("Join session");
    expect(text).toContain("Ctrl-C");
  });

  it("gives each app its own folders, its proxy as the relay, and no version check", () => {
    const home = join("scratch", "app-a");
    const env = appEnv("A", home, 8801, { PATH: "/bin", HOME: "/home/owner" });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/home/owner",
      EIGHTH_RANK_DATA_DIR: join(home, "data"),
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: join(home, "cache"),
      EIGHTH_RANK_ONLINE_RELAY: "ws://127.0.0.1:8801",
      EIGHTH_RANK_ONLINE_SKIP_GATE: "1",
      EIGHTH_RANK_NO_UPDATE_CHECK: "1",
      EIGHTH_RANK_WINDOW_LABEL: "A",
    });
  });

  it("places A on the left half of the primary monitor and B on the right", () => {
    // The owner's three screens: the primary one in the middle.
    const xrandr = [
      "Screen 0: minimum 8 x 8, current 5760 x 1080, maximum 32767 x 32767",
      "DP-3 connected primary 1920x1080+1920+0 (normal left inverted right x axis y axis) 526mm x 296mm",
      "   1920x1080     60.00*+",
      "DP-7 connected 1920x1080+0+0 (normal left inverted right x axis y axis) 479mm x 260mm",
      "HDMI-1-2 connected 1920x1080+3840+0 (normal left inverted right x axis y axis) 476mm x 268mm",
      "DP-1 disconnected (normal left inverted right x axis y axis)",
    ].join("\n");
    expect(primaryMonitor(xrandr)).toEqual({ x: 1920, y: 0, width: 1920, height: 1080 });
    expect(sideBySide(primaryMonitor(xrandr))).toEqual({ A: "1920,0,960,1040", B: "2880,0,960,1040" });
    // No primary: the first connected one; none at all: no placement.
    expect(primaryMonitor("eDP-1 connected 2560x1600+0+0 (normal)")).toEqual({
      x: 0,
      y: 0,
      width: 2560,
      height: 1600,
    });
    expect(primaryMonitor("")).toBeNull();
    expect(sideBySide(null)).toBeNull();
    expect(appEnv("B", "home", 8802, {}, "2880,0,960,1040").EIGHTH_RANK_WINDOW_GEOMETRY).toBe(
      "2880,0,960,1040",
    );
    expect(appEnv("B", "home", 8802, {})).not.toHaveProperty("EIGHTH_RANK_WINDOW_GEOMETRY");
  });

  it("says how to play several boards between the two windows", () => {
    const text = guide({ runDir: "run", ports: DEFAULT_PORTS, binaries: { A: "app", B: "app" } });
    expect(text).toContain(
      "More boards: in A, Add board → Create; in B, Add board → Join a game with that code.",
    );
    expect(text).toContain("pnpm online:chaos A offline 20 board 7KQ2");
  });

  it("prints which window is which, how to break them and how to stop", () => {
    const text = guide({ runDir: "run", ports: DEFAULT_PORTS, binaries: { A: "app", B: "app" } });
    expect(text).toContain(
      "Create a game in window A (Play → Play a friend online → Create), copy the code,\n  then in window B: Join → paste → Join.",
    );
    expect(text).toContain("Window A");
    expect(text).toContain("Window B");
    expect(text).toContain("pnpm online:chaos A drop");
    expect(text).toContain("pnpm online:chaos A offline 20");
    expect(text).toContain("pnpm online:chaos A slow 800");
    expect(text).toContain("Ctrl-C");
    expect(guide({ runDir: "run", ports: DEFAULT_PORTS, binaries: { A: "old", B: "new" } })).toContain(
      "B: new",
    );
  });
});

describe("the local relay's settings", () => {
  const toml = readFileSync(join(RELAY_DIR, "wrangler.toml"), "utf8");

  it("runs the relay's own wrangler.toml, with only `main` made absolute", () => {
    const config = devConfig(toml);
    expect(config.replace(/^main = ".*"$/m, 'main = "src/index.ts"')).toBe(toml);
    expect(config).toContain(`main = "${join(RELAY_DIR, "src", "index.ts").replaceAll("\\", "/")}"`);
  });

  it("can raise the per-address limit for a soak, and nothing else", () => {
    const config = devConfig(toml, { connectionsPerMinute: 600 });
    expect(config).toMatch(/\[ratelimits\.simple\]\s+limit = 600/);
    expect(
      config.replace("limit = 600", "limit = 30").replace(/^main = ".*"$/m, 'main = "src/index.ts"'),
    ).toBe(toml);
  });

  it("never lets wrangler see the owner's Cloudflare login or account", () => {
    const env = wranglerEnv(join("run"), {
      PATH: "/bin",
      HOME: "/home/owner",
      XDG_CONFIG_HOME: "/home/owner/.config",
      CLOUDFLARE_API_TOKEN: "secret",
      CLOUDFLARE_ACCOUNT_ID: "account",
      CF_API_TOKEN: "old",
      WRANGLER_LOG: "debug",
    });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: join("run", "home"),
      USERPROFILE: join("run", "home"),
      XDG_CONFIG_HOME: join("run", "config"),
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_HIDE_BANNER: "true",
    });
  });
});

describe("voice settings for the local relay", () => {
  const appId = "a".repeat(32);
  const secret = "S3cr3t-".repeat(9);

  it("go into .dev.vars as the relay reads them, with a made-up limit", () => {
    expect(voiceVars({ appId, secret })).toEqual([
      `REALTIME_APP_ID=${appId}`,
      `REALTIME_APP_SECRET=${secret}`,
      "VOICE_MONTHLY_LIMIT_GB=1",
    ]);
    expect(voiceVars({ appId, secret, limitGb: "0.5", apiBase: "http://127.0.0.1:9000/v1" })).toEqual([
      `REALTIME_APP_ID=${appId}`,
      `REALTIME_APP_SECRET=${secret}`,
      "VOICE_MONTHLY_LIMIT_GB=0.5",
      "REALTIME_API_BASE=http://127.0.0.1:9000/v1",
    ]);
  });

  it("refuse keys that do not look like keys, without showing them", () => {
    for (const bad of ["", "short", "has space in it", "line\nbreak-1234", "é".repeat(20)]) {
      let message = "";
      try {
        voiceVars({ appId: bad, secret });
      } catch (err) {
        message = String(err);
      }
      expect(message).toContain("not shown");
      if (bad) expect(message).not.toContain(bad);
      expect(message).not.toContain(secret);
    }
    expect(() => voiceVars({ appId, secret, limitGb: "lots" })).toThrow("number of GB");
  });

  it("are read from <prefix>-app-id and <prefix>-app-secret, trimmed; a missing file is named, not shown", () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-keys-"));
    try {
      const prefix = join(dir, "realtime-test");
      writeFileSync(`${prefix}-app-id`, `${appId}\n`);
      writeFileSync(`${prefix}-app-secret`, ` ${secret} \n`);
      expect(readVoiceKeys(prefix)).toEqual({ appId, secret });
      rmSync(`${prefix}-app-secret`);
      expect(() => readVoiceKeys(prefix)).toThrow(`cannot read ${prefix}-app-secret: ENOENT`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never sit in wrangler.toml's [vars] (a var there would replace the secret)", () => {
    const toml = readFileSync(join(RELAY_DIR, "wrangler.toml"), "utf8");
    const vars = /\[vars\]\n([\s\S]*?)\n\[/.exec(toml)?.[1] ?? "";
    for (const name of ["REALTIME_APP_ID", "REALTIME_APP_SECRET", "VOICE_MONTHLY_LIMIT_GB"])
      expect(vars).not.toMatch(new RegExp(`^${name}\\s*=`, "m"));
  });
});

describe("what a test run leaves running", () => {
  it.runIf(process.platform !== "win32")(
    "every group a test starts is noted, and the run stops the ones still running at its end",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "eighth-rank-groups-"));
      const file = join(dir, "groups");
      vi.stubEnv(GROUPS_FILE_ENV, file);
      try {
        // A driver a test never got to stop (the run was interrupted), and one it did stop.
        const left = startGroup("sleep", ["60"], { stdio: "ignore" });
        const stopped = startGroup("sleep", ["60"], { stdio: "ignore" });
        expect(readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number)).toEqual([
          left.pid,
          stopped.pid,
        ]);
        process.kill(-(stopped.pid as number), "SIGKILL");
        await new Promise<void>((done) => stopped.once("exit", () => done()));

        expect(stopRecordedGroups(file)).toEqual([left.pid]);
        await new Promise<void>((done) =>
          left.exitCode !== null || left.signalCode ? done() : left.once("exit", () => done()),
        );
        expect(left.signalCode).toBe("SIGKILL");
        if (process.platform === "linux") expect(groupMembers(left.pid as number)).toEqual([]);
        // Nothing is left to stop the second time, and no file means nothing to do.
        expect(stopRecordedGroups(file)).toEqual([]);
        expect(stopRecordedGroups(undefined)).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
