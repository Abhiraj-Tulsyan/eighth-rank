import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { MAX_WAITING, useErrorReportStore } from "./errorReportStore";
import { type ErrorReport, type ErrorReportBackend, setErrorReportBackend } from "./errorReports";

function report(message: string, kind: ErrorReport["error"]["kind"] = "js"): ErrorReport {
  return {
    schema: 1,
    app: {
      version: "0.3.1",
      os: "linux",
      osVersion: "ubuntu 24.04",
      arch: "x86_64",
      installKind: "appImage",
    },
    error: {
      kind,
      module: "analysis",
      message,
      stack: "",
      fingerprint: message.padEnd(16, "0").slice(0, 16),
    },
    test: false,
  };
}

/** A fake backend: `prepare` makes a report per message; everything is recorded. */
function fake(parts: Partial<ErrorReportBackend> = {}) {
  const calls = { prepared: [] as string[], sent: [] as string[], forgotten: [] as string[] };
  setErrorReportBackend({
    async prepare(kind, module, message, stack) {
      calls.prepared.push(`${kind} ${module} ${message} | ${stack}`);
      return parts.prepare ? parts.prepare(kind, module, message, stack) : report(message, kind);
    },
    async send(r) {
      calls.sent.push(r.error.message);
      return parts.send
        ? parts.send(r)
        : { issue: 1, url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/1", repeat: false };
    },
    pending: parts.pending ?? (async () => []),
    async forget(fingerprint) {
      calls.forgotten.push(fingerprint);
    },
    onPending: async () => () => {},
    testMode: async () => false,
    testPanic: async () => {},
  });
  return calls;
}

const store = () => useErrorReportStore.getState();

describe("error reports", () => {
  it("an error is offered with its message and the frames of its stack", async () => {
    const calls = fake();
    const error = new TypeError("x is undefined");
    error.stack = "TypeError: x is undefined\n    at f (src/a.ts:1:2)\n    at g (src/b.ts:3:4)";
    await store().capture("js", "analysis", error);
    expect(calls.prepared).toEqual([
      "js analysis TypeError: x is undefined |     at f (src/a.ts:1:2)\n    at g (src/b.ts:3:4)",
    ]);
    expect(store().status).toMatchObject({ kind: "offer", waiting: false });
  });

  it("the same error is offered once per start; several wait in line, at most a few", async () => {
    fake();
    await store().capture("js", "analysis", new Error("one"));
    await store().capture("js", "analysis", new Error("one"));
    for (let i = 0; i < MAX_WAITING + 3; i++)
      await store().capture("js", "analysis", new Error(`other ${i}`));
    expect(store().status).toMatchObject({ kind: "offer", report: { error: { message: "one" } } });
    expect(store().queue).toHaveLength(MAX_WAITING);
    await store().dismiss();
    expect(store().status).toMatchObject({ kind: "offer", report: { error: { message: "other 0" } } });
  });

  it("an error already sent from this version is not offered", async () => {
    fake({ prepare: async () => null });
    await store().capture("js", "analysis", new Error("old"));
    expect(store().status).toEqual({ kind: "idle" });
  });

  it("sending shows the issue; a failure says why and can be tried again", async () => {
    let fail = true;
    const calls = fake({
      async send() {
        if (fail) throw { kind: "errorReport", message: "the report could not be sent (offline)" };
        return { issue: 9, url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/9", repeat: false };
      },
    });
    await store().capture("js", "analysis", new Error("boom"));
    await store().send();
    expect(store().status).toMatchObject({
      kind: "failed",
      message: "the report could not be sent (offline)",
    });
    fail = false;
    await store().send(); // "Try again"
    expect(store().status).toMatchObject({ kind: "sent", sent: { issue: 9 } });
    expect(calls.sent).toEqual(["boom", "boom"]);
  });

  it("a waiting panic declined is forgotten; an error of this start is just closed", async () => {
    const panic = report("panic!", "panic");
    const calls = fake({ pending: async () => [panic] });
    await store().loadWaiting();
    expect(store().status).toMatchObject({ kind: "offer", waiting: true });
    await store().dismiss();
    expect(calls.forgotten).toEqual([panic.error.fingerprint]);

    await store().capture("js", "analysis", new Error("now"));
    await store().dismiss();
    expect(calls.forgotten).toEqual([panic.error.fingerprint]);
    expect(store().status).toEqual({ kind: "idle" });
  });

  it("'send automatically' sends without asking, and falls back to asking when it cannot", async () => {
    const calls = fake();
    const saved: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd === "settings_set") saved.push(args);
      return null;
    });
    await store().capture("js", "analysis", new Error("first"));
    await store().send(true); // ticked "from now on"
    expect(saved).toEqual([{ key: "errorReports.autoSend", valueJson: "true" }]);
    expect(useSettingsStore.getState().settings.errorReportsAutoSend).toBe(true);
    await store().dismiss();

    await store().capture("js", "analysis", new Error("second"));
    expect(store().status).toEqual({ kind: "idle" });
    expect(store().autoSent).toMatchObject({ report: { error: { message: "second" } } });
    expect(calls.sent).toEqual(["first", "second"]);

    fake({
      async send() {
        throw { kind: "errorReport", message: "offline" };
      },
    });
    await store().capture("js", "analysis", new Error("third"));
    expect(store().status).toMatchObject({ kind: "offer", report: { error: { message: "third" } } });
  });

  it("a failure while making a report is never reported in turn", async () => {
    let made = 0;
    fake({
      async prepare() {
        made += 1;
        throw new Error("Rust is unavailable");
      },
    });
    await store().capture("js", "analysis", new Error("boom"));
    expect(made).toBe(1);
    expect(store().status).toEqual({ kind: "idle" });
  });
});
