/**
 * The update store's rules (the start-up check, installs) and the real
 * backend's calls into Rust and the process plugin. The Settings screens are
 * tested with the whole app in src/app/App.test.tsx.
 */
import type { Channel } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  type AvailableUpdate,
  type InstallProgress,
  nativeUpdater,
  setUpdaterBackend,
  type UpdateCheck,
  type UpdaterBackend,
} from "./updater";
import { useUpdateStore } from "./updateStore";

const OFFERED: AvailableUpdate = {
  currentVersion: "0.3.0",
  version: "0.3.1",
  notes: null,
  date: null,
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
  install: { kind: "macApp", canInstall: true, reason: null },
};

const INSTALLED = {
  version: "0.3.1",
  previousVersion: "0.3.0",
  backupPath: "/data/backups/pre-update-0.3.0-to-0.3.1-20261220-100000-000.db",
  previousReleaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0",
};

function fake(parts: Partial<UpdaterBackend>) {
  const counts = { checks: 0, installs: 0, restarts: 0, installIfBackupFails: [] as boolean[] };
  setUpdaterBackend({
    async check() {
      counts.checks += 1;
      return (parts.check ?? (async (): Promise<UpdateCheck> => ({ kind: "upToDate", current: "0.3.0" })))();
    },
    async install(onProgress, installIfBackupFails) {
      counts.installs += 1;
      counts.installIfBackupFails.push(installIfBackupFails);
      return (parts.install ?? (async () => INSTALLED))(onProgress, installIfBackupFails);
    },
    async restart() {
      counts.restarts += 1;
      return (parts.restart ?? (async () => {}))();
    },
  });
  return counts;
}

const store = () => useUpdateStore.getState();

describe("the start-up check", () => {
  it("runs once per start, and a newer version raises the notice", async () => {
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().checkOnStart();
    await store().checkOnStart();
    expect(counts.checks).toBe(1);
    expect(store().notice).toBe("0.3.1");
    expect(store().status).toEqual({ kind: "available", update: { kind: "available", ...OFFERED } });
    store().dismissNotice();
    expect(store().notice).toBeNull();
  });

  it("stays silent when GitHub cannot be reached or the check fails", async () => {
    fake({ check: async () => ({ kind: "unreachable", reason: "offline" }) });
    await store().checkOnStart();
    expect(store().status).toEqual({ kind: "idle" });
    expect(store().notice).toBeNull();

    useUpdateStore.setState({ startupCheckDone: false });
    fake({
      check: async () => {
        throw { kind: "update", message: "bad file" };
      },
    });
    await store().checkOnStart();
    expect(store().status).toEqual({ kind: "idle" });
  });

  it("does nothing when the setting is off", async () => {
    const counts = fake({});
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, updatesCheckOnStart: false } }));
    await store().checkOnStart();
    expect(counts.checks).toBe(0);
    expect(store().startupCheckDone).toBe(true);
  });

  it("leaves the last word to a check made by hand meanwhile", async () => {
    let answer!: (r: UpdateCheck) => void;
    fake({ check: () => new Promise<UpdateCheck>((done) => (answer = done)) });
    const startup = store().checkOnStart();
    // The person presses "Check for updates" and gets "up to date"...
    fake({ check: async () => ({ kind: "upToDate", current: "0.3.0" }) });
    await store().check();
    // ...then the slower start-up check finds an update: it changes nothing.
    answer({ kind: "available", ...OFFERED });
    await startup;
    expect(store().status).toEqual({ kind: "upToDate", current: "0.3.0" });
    expect(store().notice).toBeNull();
  });
});

describe("installing", () => {
  it("follows the steps and ends ready to restart, with the notice gone", async () => {
    const seen: string[] = [];
    fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      async install(onProgress) {
        for (const step of [
          { step: "downloading", percent: null },
          { step: "downloading", percent: 50 },
          { step: "backingUp" },
          { step: "installing" },
        ] as InstallProgress[]) {
          onProgress(step);
          const s = store().status;
          if (s.kind === "installing") seen.push(`${s.step} ${s.percent}`);
        }
        return INSTALLED;
      },
    });
    await store().checkOnStart();
    await store().install();
    expect(seen).toEqual(["downloading null", "downloading 50", "backingUp 100", "installing 100"]);
    expect(store().status).toEqual({ kind: "installed", result: INSTALLED });
    expect(store().notice).toBeNull();
  });

  it("is not started for a copy that cannot update itself, or with nothing found", async () => {
    const counts = fake({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: { kind: "deb", canInstall: false, reason: "use the package" },
      }),
    });
    await store().install(); // nothing found yet
    await store().check();
    await store().install();
    expect(counts.installs).toBe(0);
  });

  it("a failed backup is told apart from other failures", async () => {
    fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      install: async () => {
        throw { kind: "backup", message: "disk full" };
      },
    });
    await store().check();
    await store().install();
    expect(store().status).toMatchObject({ kind: "installFailed", backupFailed: true, message: "disk full" });

    fake({
      install: async () => {
        throw new Error("signature verification failed");
      },
    });
    await store().install(); // "Try again"
    expect(store().status).toMatchObject({
      kind: "installFailed",
      backupFailed: false,
      message: "signature verification failed",
    });
  });

  it("after a failed backup, the person may install without one; never before being told", async () => {
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().check();
    // Not offered yet: a plain install always stops if the backup fails.
    await store().install(true);
    expect(counts.installIfBackupFails).toEqual([false]);

    fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      install: async () => {
        throw { kind: "backup", message: "disk full" };
      },
    });
    await store().check();
    await store().install();
    expect(store().status).toMatchObject({ kind: "installFailed", backupFailed: true });

    const noBackup = { ...INSTALLED, backupPath: null };
    const after = fake({ install: async () => noBackup });
    await store().install(true); // "Install without a backup"
    expect(after.installIfBackupFails).toEqual([true]);
    expect(store().status).toEqual({ kind: "installed", result: noBackup });
  });

  it("after another kind of failure, installing without a backup is not offered", async () => {
    fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      install: async () => {
        throw new Error("signature verification failed");
      },
    });
    await store().check();
    await store().install();
    expect(store().status).toMatchObject({ kind: "installFailed", backupFailed: false });
    const counts = fake({});
    await store().install(true);
    expect(counts.installIfBackupFails).toEqual([false]);
  });

  it("restarts only after an install", async () => {
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().restart();
    expect(counts.restarts).toBe(0);
    await store().check();
    await store().install();
    await store().restart();
    expect(counts.restarts).toBe(1);
  });

  it("no second check while a check or an install runs", async () => {
    let finish!: () => void;
    const counts = fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      install: () =>
        new Promise((done) => {
          finish = () => done(INSTALLED);
        }),
    });
    await store().check();
    const installing = store().install();
    await store().check();
    expect(counts.checks).toBe(1);
    finish();
    await installing;
  });
});

describe("the real backend", () => {
  it("checks, installs with progress through a channel, and restarts through the process plugin", async () => {
    const calls: string[] = [];
    mockIPC((cmd, args) => {
      calls.push(cmd);
      if (cmd === "update_check") return { kind: "upToDate", current: "0.3.0" };
      if (cmd === "update_install") {
        calls.push(
          `installIfBackupFails=${(args as { installIfBackupFails: boolean }).installIfBackupFails}`,
        );
        const channel = (args as { onProgress: Channel<InstallProgress> }).onProgress;
        channel.onmessage({ step: "downloading", percent: 10 });
        channel.onmessage({ step: "backingUp" });
        return INSTALLED;
      }
      return null;
    });
    expect(await nativeUpdater.check()).toEqual({ kind: "upToDate", current: "0.3.0" });
    const steps: InstallProgress[] = [];
    expect(await nativeUpdater.install((s) => steps.push(s), false)).toEqual(INSTALLED);
    expect(steps).toEqual([{ step: "downloading", percent: 10 }, { step: "backingUp" }]);
    await nativeUpdater.install(() => {}, true);
    await nativeUpdater.restart();
    expect(calls).toEqual([
      "update_check",
      "update_install",
      "installIfBackupFails=false",
      "update_install",
      "installIfBackupFails=true",
      "plugin:process|restart",
    ]);
  });
});

describe("release notes", () => {
  it("are shown as plain text with headings, list items and paragraphs", async () => {
    const { noteLines } = await import("./notes");
    const notes = [
      "### Added",
      "",
      "- **Updates from inside the app**: see [the README](https://example.com) and `latest.json`.",
      "  - Nested, _gently_.",
      "",
      "A paragraph with <b>tags</b> stays text.",
    ].join("\n");
    expect(noteLines(notes)).toEqual([
      { id: 0, kind: "heading", text: "Added" },
      { id: 1, kind: "item", depth: 0, text: "Updates from inside the app: see the README and latest.json." },
      { id: 2, kind: "item", depth: 1, text: "Nested, gently." },
      { id: 3, kind: "text", text: "A paragraph with <b>tags</b> stays text." },
    ]);
  });
});
