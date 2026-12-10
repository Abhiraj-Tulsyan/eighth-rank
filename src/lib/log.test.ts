import { afterEach, describe, expect, it, vi } from "vitest";

const pluginCalls: string[] = [];
vi.mock("@tauri-apps/plugin-log", () => ({
  info: vi.fn(async (m: string) => void pluginCalls.push(`info:${m}`)),
  warn: vi.fn(async (m: string) => void pluginCalls.push(`warn:${m}`)),
  error: vi.fn(async () => {
    throw new Error("log file not writable");
  }),
}));
const tauri = vi.hoisted(() => ({ isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTauri: tauri.isTauri,
}));

const { log } = await import("./log");

afterEach(() => {
  pluginCalls.length = 0;
});

describe("log", () => {
  it("does nothing outside the desktop app", () => {
    tauri.isTauri.mockReturnValue(false);
    log("info", "hello");
    expect(pluginCalls).toEqual([]);
  });

  it("writes to the app log inside the desktop app", async () => {
    tauri.isTauri.mockReturnValue(true);
    log("info", "engine ready");
    log("warn", "careful");
    await Promise.resolve();
    expect(pluginCalls).toEqual(["info:engine ready", "warn:careful"]);
  });

  it("never throws when the log cannot be written", async () => {
    tauri.isTauri.mockReturnValue(true);
    expect(() => log("error", "boom")).not.toThrow();
    await new Promise((r) => setTimeout(r, 0)); // the rejection is handled
  });
});
