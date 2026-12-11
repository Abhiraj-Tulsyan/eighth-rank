import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appBinary,
  appEnvironment,
  bundledEngine,
  isListed,
  processListCommand,
  programFile,
  quitCommand,
} from "./smoke.mjs";

const root = process.cwd();
const rust = (file: string) => readFileSync(join(root, "src-tauri", "src", file), "utf8");
const config = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const PLATFORMS = ["linux", "win32", "darwin"] as const;

describe("the smoke test's app and engine", () => {
  it("are the release build by default, with .exe on Windows only", () => {
    const release = resolve(join(root, "src-tauri", "target", "release", "eighth-rank"));
    expect(appBinary(undefined, root, "linux")).toBe(release);
    expect(appBinary(undefined, root, "darwin")).toBe(release);
    expect(appBinary(undefined, root, "win32")).toBe(`${release}.exe`);
  });

  it("take the given build, adding .exe on Windows only when it is left out", () => {
    const debug = join(root, "src-tauri", "target", "debug", "eighth-rank");
    expect(appBinary(debug, root, "linux")).toBe(debug);
    expect(appBinary(debug, root, "win32")).toBe(`${debug}.exe`);
    expect(appBinary(`${debug}.exe`, root, "win32")).toBe(`${debug}.exe`);
    expect(appBinary(`${debug}.EXE`, root, "win32")).toBe(`${debug}.EXE`);
    // A relative path is taken from where the command runs.
    expect(appBinary("eighth-rank", root, "linux")).toBe(resolve("eighth-rank"));
  });

  it("find Stockfish next to the app, as Tauri places the bundled program (externalBin)", () => {
    expect(config.bundle.externalBin).toContain("binaries/stockfish");
    const app = join(root, "build", "eighth-rank");
    expect(bundledEngine(app, "linux")).toBe(join(dirname(app), "stockfish"));
    expect(bundledEngine(app, "darwin")).toBe(join(dirname(app), "stockfish"));
    expect(bundledEngine(`${app}.exe`, "win32")).toBe(join(dirname(app), "stockfish.exe"));
    expect(programFile("stockfish", "win32")).toBe("stockfish.exe");
  });
});

describe("where the app keeps its data in the smoke test", () => {
  const scratch = join(root, "smoke-scratch");

  it("on Linux, the normal folder under XDG_DATA_HOME (unchanged), named by the app's identifier", () => {
    const { env, database } = appEnvironment(scratch, "linux");
    expect(env).toEqual({
      XDG_DATA_HOME: scratch,
      WEBKIT_DISABLE_DMABUF_RENDERER: "1",
      EIGHTH_RANK_NO_UPDATE_CHECK: "1",
    });
    expect(config.identifier).toBe("org.eighthrank.chess");
    expect(database).toBe(join(scratch, config.identifier, "eighth-rank.db"));
  });

  it("on Windows and macOS, the app's own switch (DATA_DIR_ENV in lib.rs), with the database inside", () => {
    expect(rust("lib.rs")).toContain('pub const DATA_DIR_ENV: &str = "EIGHTH_RANK_DATA_DIR";');
    expect(rust(join("db", "mod.rs"))).toContain('pub const DB_FILE_NAME: &str = "eighth-rank.db";');
    for (const platform of ["win32", "darwin"] as const) {
      const { env, database } = appEnvironment(scratch, platform);
      expect(env.EIGHTH_RANK_DATA_DIR).toBe(join(scratch, "data"));
      expect(database).toBe(join(scratch, "data", "eighth-rank.db"));
      expect(env).not.toHaveProperty("XDG_DATA_HOME");
    }
  });

  it("on Windows, WebView2's own files go into the test folder too; macOS has no such switch", () => {
    expect(appEnvironment(scratch, "win32").env.WEBVIEW2_USER_DATA_FOLDER).toBe(join(scratch, "webview"));
    expect(appEnvironment(scratch, "darwin").env).not.toHaveProperty("WEBVIEW2_USER_DATA_FOLDER");
  });

  it("never asks GitHub for updates (NO_CHECK_ENV in updates.rs), and every folder is inside the test folder", () => {
    expect(rust("updates.rs")).toContain('"EIGHTH_RANK_NO_UPDATE_CHECK"');
    for (const platform of PLATFORMS) {
      const { env, database } = appEnvironment(scratch, platform);
      expect(env.EIGHTH_RANK_NO_UPDATE_CHECK).toBe("1");
      expect(database.startsWith(scratch)).toBe(true);
      for (const [key, value] of Object.entries(env)) {
        if (/DIR|HOME|FOLDER/.test(key)) expect(value.startsWith(scratch)).toBe(true);
      }
    }
  });
});

describe("finding a Stockfish left running, by its path", () => {
  it("Linux: ps lists every process with its command line; macOS: -A (its -e would add the environment), never cut", () => {
    expect(processListCommand("linux")).toEqual({ command: "ps", args: ["-eo", "args"] });
    expect(processListCommand("darwin")).toEqual({ command: "ps", args: ["-Aww", "-o", "args"] });
  });

  it("Windows: every process's program file, from PowerShell", () => {
    const { command, args } = processListCommand("win32");
    expect(command).toBe("powershell.exe");
    expect(args.at(-1)).toMatch(/; \(Get-CimInstance Win32_Process\)\.ExecutablePath$/);
    // UTF-8 without a byte-order mark, as Node reads it.
    expect(args.at(-1)).toContain("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)");
  });

  it("on Linux and macOS, a command line that starts with this build's engine", () => {
    const engine = join(root, "src-tauri", "target", "debug", "stockfish");
    const other = join(root, "elsewhere", "stockfish");
    for (const platform of ["linux", "darwin"] as const) {
      const listed = (lines: string[]) => isListed(["COMMAND", ...lines, ""].join("\n"), engine, platform);
      expect(listed(["/sbin/init", engine, "bash"])).toBe(true);
      expect(listed(["/sbin/init", other])).toBe(false); // another checkout's engine
      expect(listed([`grep ${engine}`])).toBe(false); // only named in another command
      expect(listed([])).toBe(false);
    }
  });

  it("on Windows, the same program file, in any case, with or without the \\\\?\\ prefix", () => {
    const engine = "D:\\a\\eighth-rank\\src-tauri\\target\\debug\\stockfish.exe";
    const listed = (lines: string[]) => isListed(lines.join("\r\n"), engine, "win32");
    expect(listed(["", "C:\\Windows\\System32\\svchost.exe", engine, ""])).toBe(true);
    expect(listed([engine.toUpperCase()])).toBe(true);
    expect(listed([`\\\\?\\${engine}`])).toBe(true);
    expect(listed([`${engine}  `])).toBe(true);
    expect(listed([`\uFEFF${engine}`, ""])).toBe(true);
    expect(listed(["", "C:\\other\\stockfish.exe"])).toBe(false); // another checkout's engine
    expect(listed([`${engine}.old`])).toBe(false);
    expect(listed([""])).toBe(false); // processes this user may not see
  });
});

describe("asking the app to quit", () => {
  it("Linux and macOS: SIGTERM", () => {
    expect(quitCommand(4321, "linux")).toEqual({ signal: "SIGTERM" });
    expect(quitCommand(4321, "darwin")).toEqual({ signal: "SIGTERM" });
  });

  it("Windows: taskkill without /F, which closes the window as its close button does, and only that process", () => {
    expect(quitCommand(4321, "win32")).toEqual({ command: "taskkill", args: ["/PID", "4321"] });
  });
});
