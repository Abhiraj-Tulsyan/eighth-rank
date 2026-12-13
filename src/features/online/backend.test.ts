// The window's side of the Rust commands (docs/online-bindings.md): their names and arguments
// through Tauri's IPC, the channel's events, and the errors.
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it } from "vitest";
import {
  CLOSE_REQUESTED_EVENT,
  errorOf,
  nativeOnline,
  ONLINE_COMMANDS_READY,
  type OnlineBackend,
  online,
  setOnlineBackend,
} from "./backend";

/** The game the calls name (0.8.0: every command names its game). */
const ID = "0123456789abcdef0123456789abcdef";

describe("the commands", () => {
  it("calls each command by its Rust name with the doc's arguments", async () => {
    const seen: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      seen.push({ cmd, args });
      if (cmd === "online_gate") return { kind: "ok", version: "0.6.0" };
      if (cmd === "online_send") return { game: 1, seq: 4 };
      if (cmd === "online_diagnostics") return "8th Rank 0.6.0";
      return null;
    });
    const events: unknown[] = [];
    await expect(nativeOnline.gate()).resolves.toEqual({ kind: "ok", version: "0.6.0" });
    await nativeOnline.create({ timeControl: { minutes: 5, increment: 3 }, color: "random" }, (e) =>
      events.push(e),
    );
    await nativeOnline.join("03RJ-0XDW-T5HA", (e) => events.push(e));
    await nativeOnline.accept(ID);
    await expect(nativeOnline.send(ID, { type: "resign" })).resolves.toEqual({ game: 1, seq: 4 });
    await nativeOnline.call(ID, "talk");
    await nativeOnline.chat(ID, "invite");
    await nativeOnline.leave(ID);
    await nativeOnline.resume(ID, (e) => events.push(e));
    await expect(nativeOnline.diagnostics(ID)).resolves.toBe("8th Rank 0.6.0");
    expect(seen.map((s) => s.cmd)).toEqual([
      "online_gate",
      "online_create",
      "online_join",
      "online_accept",
      "online_send",
      "online_call",
      "online_chat",
      "online_leave",
      "online_resume",
      "online_diagnostics",
    ]);
    expect(seen[1]?.args).toMatchObject({
      setup: { timeControl: { minutes: 5, increment: 3 }, color: "random" },
    });
    expect(seen[2]?.args).toMatchObject({ code: "03RJ-0XDW-T5HA" });
    expect(seen[4]?.args).toEqual({ id: ID, message: { type: "resign" } });
    expect(seen[5]?.args).toEqual({ id: ID, action: "talk" });
    expect(seen[6]?.args).toEqual({ id: ID, action: "invite" });
    // Each session's events come on a channel of its own.
    for (const i of [1, 2, 8])
      expect((seen[i]?.args as { onEvent?: unknown } | undefined)?.onEvent).toBeDefined();
  });

  it("is offered now that the commands are in this build, and asks Rust for a saved game", async () => {
    expect(ONLINE_COMMANDS_READY).toBe(true);
    expect(nativeOnline.available).toBe(true);
    const seen: string[] = [];
    mockIPC((cmd) => {
      seen.push(cmd);
      return null;
    });
    await expect(nativeOnline.games()).resolves.toBeNull();
    expect(seen).toEqual(["online_games"]);
  });

  it("is swapped by tests and put back", () => {
    const fake = { ...nativeOnline, available: true } as OnlineBackend;
    setOnlineBackend(fake);
    expect(online()).toBe(fake);
    setOnlineBackend(undefined);
    expect(online()).toBe(nativeOnline);
  });
});

describe("closing the window during a game", () => {
  it("listens for Rust's online-close-requested and asks online_close_window to close", async () => {
    const seen: string[] = [];
    mockIPC(
      (cmd) => {
        seen.push(cmd);
        return null;
      },
      { shouldMockEvents: true },
    );
    let asked = 0;
    const stop = await nativeOnline.onCloseRequested(() => {
      asked += 1;
    });
    await emit(CLOSE_REQUESTED_EVENT);
    expect(asked).toBe(1);
    stop();
    await new Promise((done) => setTimeout(done, 0));
    await emit(CLOSE_REQUESTED_EVENT);
    expect(asked).toBe(1);
    await nativeOnline.closeWindow();
    expect(seen).toContain("online_close_window");
    expect(CLOSE_REQUESTED_EVENT).toBe("online-close-requested");
  });

  it("stops listening quietly where the event system is gone", async () => {
    mockIPC(() => null); // no event mocking: stopping fails inside Tauri's own code
    const stop = await nativeOnline.onCloseRequested(() => undefined);
    expect(() => stop()).not.toThrow();
    await new Promise((done) => setTimeout(done, 0));
  });
});

describe("errors", () => {
  it("reads a command's error, or anything thrown", () => {
    expect(errorOf({ kind: "online", message: "online: one game at a time" })).toEqual({
      kind: "online",
      message: "online: one game at a time",
    });
    expect(errorOf(new Error("boom"))).toEqual({ kind: null, message: "boom" });
    expect(errorOf({ kind: "invalidInput" })).toEqual({ kind: "invalidInput", message: "[object Object]" });
    expect(errorOf("plain")).toEqual({ kind: null, message: "plain" });
  });

  it("names the game in every command, hands back the id of a new game, and sends no name yet", async () => {
    const seen: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      seen.push({ cmd, args });
      return cmd === "online_create" || cmd === "online_join" ? ID : null;
    });
    const setup = { timeControl: { minutes: 5, increment: 3 }, color: "random" } as const;
    await expect(nativeOnline.create(setup, () => undefined)).resolves.toBe(ID);
    await expect(nativeOnline.join("03RJ-0XDW-T5HA", () => undefined)).resolves.toBe(ID);
    await nativeOnline.accept(ID);
    await nativeOnline.leave(ID);
    await nativeOnline.resume(ID, () => undefined);
    await nativeOnline.diagnostics(ID);
    expect(seen[0]?.args).toMatchObject({ setup, name: null });
    expect(seen[1]?.args).toMatchObject({ code: "03RJ-0XDW-T5HA", name: null });
    expect(seen[2]?.args).toEqual({ id: ID });
    expect(seen[3]?.args).toEqual({ id: ID });
    expect((seen[4]?.args as { id?: unknown } | undefined)?.id).toBe(ID);
    expect(seen[5]?.args).toEqual({ id: ID });
  });
});
