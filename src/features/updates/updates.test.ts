/**
 * The update store's rules (the start-up check, installs) and the real
 * backend's calls into Rust and the process plugin. The Settings screens are
 * tested with the whole app in src/app/App.test.tsx.
 */
import type { Channel } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/app/appStore";
import { useGameStore } from "@/features/game/gameStore";
import { useAutosaveStore } from "@/features/games/savedGames";
import { setOnlineBackend } from "@/features/online/backend";
import { useCallStore } from "@/features/online/callStore";
import { useOnlineSaves } from "@/features/online/onlineService";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type GameRecord_Serialize, mockCommands } from "@/lib/bindings";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { type BlockMoment, blockMoment } from "./RequiredUpdate";
import { type DialogMoment, dialogMoment } from "./UpdateDialog";
import {
  type AvailableUpdate,
  type DownloadProgress,
  nativeUpdater,
  setUpdaterBackend,
  type UpdateCheck,
  type UpdaterBackend,
} from "./updater";
import { isBlocked, useUpdateStore } from "./updateStore";

const OFFERED: AvailableUpdate = {
  currentVersion: "0.3.0",
  version: "0.3.1",
  notes: null,
  date: null,
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
  install: { kind: "macApp", canInstall: true, reason: null },
  critical: false,
  required: false,
};

const INSTALLED = {
  version: "0.3.1",
  previousVersion: "0.3.0",
  backupPath: "/data/backups/pre-update-0.3.0-to-0.3.1-20261220-100000-000.db",
  previousReleaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.0",
};

function fake(parts: Partial<UpdaterBackend>) {
  const counts = {
    checks: 0,
    downloads: 0,
    backUps: 0,
    installs: 0,
    restarts: 0,
    prepares: 0,
    quits: 0,
    withoutBackup: [] as boolean[],
  };
  setUpdaterBackend({
    async check() {
      counts.checks += 1;
      return (parts.check ?? (async (): Promise<UpdateCheck> => ({ kind: "upToDate", current: "0.3.0" })))();
    },
    async download(version, onProgress) {
      counts.downloads += 1;
      await parts.download?.(version, onProgress);
    },
    async backUp(version) {
      counts.backUps += 1;
      await parts.backUp?.(version);
    },
    async install(version, withoutBackup) {
      counts.installs += 1;
      counts.withoutBackup.push(withoutBackup);
      return (parts.install ?? (async () => INSTALLED))(version, withoutBackup);
    },
    async restart() {
      counts.restarts += 1;
      return (parts.restart ?? (async () => {}))();
    },
    async prepare() {
      counts.prepares += 1;
      if (!parts.prepare) throw new Error("no required update expected");
      return parts.prepare();
    },
    async quit() {
      counts.quits += 1;
      return (parts.quit ?? (async () => {}))();
    },
  });
  return counts;
}

/** The last unfinished game, as Rust reads it at the start: Black, the person, is to move. */
const LAST_GAME: GameRecord_Serialize = {
  id: "01938a6b-0000-7000-8000-0000000000bb",
  status: "in_progress",
  mode: "vs_engine",
  white: "Stockfish 19 · Level 5",
  black: "You",
  engineSetupJson: '{"engine":"Stockfish 19","level":5,"playerColor":"black"}',
  startFen: null,
  pgn: "1. d4 *",
  result: "*",
  termination: null,
  plyCount: 1,
  createdAt: 1,
  updatedAt: 2,
};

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

describe("the start-up dialog", () => {
  /** The app starting again: a new start-up check, with the settings as stored. */
  const restart = () =>
    useUpdateStore.setState({
      status: { kind: "idle" },
      notice: null,
      startupCheckDone: false,
      dialog: null,
    });
  const laterVersion = () => useSettingsStore.getState().settings.updatesLaterVersion;

  it("offers a newer version found at start-up once in this start; Later is remembered for that version", async () => {
    const calls = mockCommands({ settingsSet: () => null });
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().checkOnStart();
    expect(store().dialog).toEqual({ kind: "available", ...OFFERED });
    store().later();
    expect(store().dialog).toBeNull();
    // The notice stays.
    expect(store().notice).toBe("0.3.1");
    expect(laterVersion()).toBe("0.3.1");
    expect(calls.calls).toEqual([
      { command: "settingsSet", args: { key: "updates.laterVersion", valueJson: '"0.3.1"' } },
    ]);
    // Not again in this start.
    await store().checkOnStart();
    expect(store().dialog).toBeNull();
    expect(counts.checks).toBe(1);

    // The next start: the same version comes only as the notice...
    restart();
    await store().checkOnStart();
    expect(store().dialog).toBeNull();
    expect(store().notice).toBe("0.3.1");
    // ...and a newer one is offered again.
    restart();
    const newer = { ...OFFERED, version: "0.3.2" };
    fake({ check: async () => ({ kind: "available", ...newer }) });
    await store().checkOnStart();
    expect(store().dialog).toEqual({ kind: "available", ...newer });
  });

  it("a critical release is offered at every start until it is installed, Later or not", async () => {
    mockCommands({ settingsSet: () => null });
    const critical = { ...OFFERED, critical: true };
    fake({ check: async () => ({ kind: "available", ...critical }) });
    for (let start = 1; start <= 3; start++) {
      restart();
      await store().checkOnStart();
      expect(store().dialog, `start ${start}`).toEqual({ kind: "available", ...critical });
      store().later();
      expect(store().dialog).toBeNull();
      expect(laterVersion()).toBe("0.3.1");
    }
  });

  it("Update now closes the dialog and installs, as Download and install does", async () => {
    const calls = mockCommands({ settingsSet: () => null });
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().checkOnStart();
    await store().updateNow();
    expect(store().dialog).toBeNull();
    expect(counts).toMatchObject({ backUps: 1, installs: 1, withoutBackup: [false] });
    expect(store().status).toEqual({ kind: "installed", result: INSTALLED });
    // Not an answer of "Later": nothing remembered.
    expect(calls.calls).toEqual([]);
  });

  it("seen in Settings → Updates: closed for this start, nothing remembered", async () => {
    const calls = mockCommands({ settingsSet: () => null });
    fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().checkOnStart();
    store().dialogSeen();
    expect(store().dialog).toBeNull();
    expect(store().notice).toBe("0.3.1");
    expect(laterVersion()).toBeNull();
    expect(calls.calls).toEqual([]);
    // Later with no dialog does nothing.
    store().later();
    expect(calls.calls).toEqual([]);
  });

  it("is never opened by a check by hand, nor when the start-up check finds nothing, is off or offline", async () => {
    fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    await store().check();
    expect(store().status.kind).toBe("available");
    expect(store().dialog).toBeNull();

    for (const answer of [
      { kind: "upToDate", current: "0.3.0" },
      { kind: "unreachable", reason: "offline" },
    ] as UpdateCheck[]) {
      restart();
      fake({ check: async () => answer });
      await store().checkOnStart();
      expect(store().dialog).toBeNull();
    }

    restart();
    const off = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, updatesCheckOnStart: false } }));
    await store().checkOnStart();
    expect(off.checks).toBe(0);
    expect(store().dialog).toBeNull();

    restart();
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, updatesCheckOnStart: true } }));
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    try {
      await store().checkOnStart();
    } finally {
      Reflect.deleteProperty(navigator, "onLine");
    }
    expect(off.checks).toBe(0);
    expect(store().dialog).toBeNull();
  });

  it("opens only when it interrupts nothing", () => {
    const at = (moment: Partial<DialogMoment>) =>
      dialogMoment({ pathname: "/", hash: "", gameInProgress: false, otherDialog: false, ...moment });
    // The free board, or a finished game: now.
    expect(at({})).toBe("show");
    // A game against the computer being played: after it, or on another page.
    expect(at({ gameInProgress: true })).toBe("wait");
    expect(at({ pathname: "/learn/basics", gameInProgress: true })).toBe("show");
    expect(at({ pathname: "/settings", hash: "general", gameInProgress: true })).toBe("show");
    // The game review or an error report open: after it closes.
    expect(at({ otherDialog: true })).toBe("wait");
    expect(at({ pathname: "/puzzles", otherDialog: true })).toBe("wait");
    // An online game going on: installing waits until it is over, on every page (online-play.md §10).
    expect(at({ onlineGame: true })).toBe("wait");
    expect(at({ pathname: "/games", onlineGame: true })).toBe("wait");
    // Settings → Updates shows the same update: no dialog needed.
    expect(at({ pathname: "/settings", hash: "updates" })).toBe("seen");
    expect(at({ pathname: "/settings", hash: "updates", otherDialog: true })).toBe("seen");
  });
});

describe("installing", () => {
  it("installs a version another check found (online play's gate) as if found here", async () => {
    const counts = fake({});
    store().offerFound(OFFERED);
    expect(store().status).toEqual({ kind: "available", update: OFFERED });
    expect(store().notice).toBe("0.3.1");
    await store().install();
    expect(counts.installs).toBe(1);
    expect(counts.checks).toBe(0);
    expect(store().status).toEqual({ kind: "installed", result: INSTALLED });
    // Nothing changes during an install or a check.
    useUpdateStore.setState({ status: { kind: "checking" } });
    store().offerFound(OFFERED);
    expect(store().status).toEqual({ kind: "checking" });
  });

  it("a version installed already and not restarted yet is not downloaded again when online play finds it", async () => {
    const counts = fake({
      restart: async () => {
        throw new Error("no permission");
      },
    });
    const press = async (update: AvailableUpdate) => {
      store().offerFound(update);
      await store().install();
    };
    await press(OFFERED);
    await press(OFFERED);
    expect(store().status).toEqual({ kind: "installed", result: INSTALLED });
    await store().restart();
    await press(OFFERED);
    expect(store().status).toMatchObject({ kind: "restartFailed", result: INSTALLED });
    expect(counts).toMatchObject({ downloads: 1, installs: 1 });
    // A newer one still is.
    await press({ ...OFFERED, version: "0.3.2" });
    expect(counts).toMatchObject({ downloads: 2, installs: 2 });
  });

  describe("a game without a clock that is played on while it downloads", () => {
    const game = useGameStore.getState();
    const playOn = async (
      kind: AvailableUpdate["install"]["kind"],
      download: () => unknown = () => game.tryMove("e2", "e4"),
    ) => {
      game.startFriendGame({ timeControl: null, turnBoard: false });
      const install = { ...OFFERED.install, kind };
      const counts = fake({
        check: async () => ({ kind: "available", ...OFFERED, install }),
        download: async () => void (await download()),
      });
      await store().check();
      await store().install();
      return counts;
    };

    it.each(["windowsSetup", "windowsMsi"] as const)("holds it: %s closes the app", async (kind) => {
      const counts = await playOn(kind);
      expect(counts.installs).toBe(0);
      expect(store().status).toMatchObject({ kind: "available", playedOn: true });
      expect(store().notice).toBe("0.3.1");
      // Pressed again with nothing played since, it goes in: the unfinished game is saved.
      fake({});
      await store().install();
      expect(store().status.kind).toBe("installed");
    });

    it.each(["macApp", "appImage"] as const)(
      "does not hold %s, which goes on until Restart now",
      async (kind) => {
        const counts = await playOn(kind);
        expect(counts.installs).toBe(1);
        await store().restart();
        expect(counts.restarts).toBe(1);
      },
    );

    it.each<[string, () => unknown]>([
      [
        "a game that ended meanwhile",
        () => {
          game.tryMove("e2", "e4");
          game.resign("black");
        },
      ],
      [
        "the free board",
        () => {
          game.newBoard();
          game.tryMove("e2", "e4");
        },
      ],
    ])("is not held by %s: nothing there is cut short", async (_, download) => {
      expect((await playOn("windowsSetup", download)).installs).toBe(1);
      expect(store().status.kind).toBe("installed");
    });

    it.each([
      ["is not held by the last game, which the app itself puts on the board after a slow start", false],
      ["is held by a move in that game", true],
    ])("%s", async (_, moves) => {
      let answer = (_: GameRecord_Serialize) => {};
      mockCommands({
        appInfo: () => ({
          version: "0.3.0",
          dataDir: "",
          database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
        }),
        settingsGetAll: () => [],
        enginesList: () => [],
        gamesLatestUnfinished: () =>
          new Promise((read) => {
            answer = read;
          }),
      });
      const install = { ...OFFERED.install, kind: "windowsSetup" as const };
      const counts = fake({
        check: async () => ({ kind: "available", ...OFFERED, install }),
        async download() {
          answer(LAST_GAME);
          await starting;
          expect(useGameStore.getState().savedId).toBe(LAST_GAME.id);
          if (moves) expect(game.tryMove("d7", "d5")).toBe("played");
        },
      });
      const starting = useAppStore.getState().start();
      await vi.waitFor(() => expect(store().notice).toBe("0.3.1"));
      await store().install();
      expect(counts.installs).toBe(moves ? 0 : 1);
    });
  });

  it("follows the steps and ends ready to restart, with the notice gone", async () => {
    const seen: string[] = [];
    const versions: string[] = [];
    fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      async download(version, onProgress) {
        versions.push(version);
        for (const percent of [null, 50]) onProgress({ percent });
      },
      backUp: async (version) => void versions.push(version),
      async install(version) {
        versions.push(version);
        return INSTALLED;
      },
    });
    await store().checkOnStart();
    const stop = useUpdateStore.subscribe(({ status: s }) => {
      const line = s.kind === "installing" ? `${s.step} ${s.percent}` : s.kind;
      if (seen.at(-1) !== line && s.kind === "installing") seen.push(line);
    });
    await store().install();
    stop();
    // Every step names the version whose button was pressed.
    expect(versions).toEqual(["0.3.1", "0.3.1", "0.3.1"]);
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
    const counts = fake({
      check: async () => ({ kind: "available", ...OFFERED }),
      backUp: async () => {
        throw { kind: "backup", message: "disk full" };
      },
    });
    await store().check();
    await store().install();
    expect(store().status).toMatchObject({ kind: "installFailed", backupFailed: true, message: "disk full" });
    expect(counts.installs).toBe(0);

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
    expect(counts.withoutBackup).toEqual([false]);

    const full = async () => {
      throw { kind: "backup", message: "disk full" };
    };
    fake({ check: async () => ({ kind: "available", ...OFFERED }), backUp: full });
    await store().check();
    await store().install();
    expect(store().status).toMatchObject({ kind: "installFailed", backupFailed: true });

    const noBackup = { ...INSTALLED, backupPath: null };
    const after = fake({ backUp: full, install: async () => noBackup });
    await store().install(true); // "Install without a backup": it is tried once more all the same
    expect(after).toMatchObject({ backUps: 1, withoutBackup: [true] });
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
    expect(counts.withoutBackup).toEqual([false]);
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

  describe("a game that is not saved", () => {
    /** On the board, an earlier game of the board, or an online game. */
    const UNSAVED = {
      board: () => useAutosaveStore.setState({ error: "The game could not be saved: disk full" }),
      previous: () => useAutosaveStore.setState({ unsavedPrevious: 1 }),
      online: () => useOnlineSaves.setState({ unsaved: 1 }),
    };
    const saved = () => {
      useAutosaveStore.setState({ error: null, unsavedPrevious: 0 });
      useOnlineSaves.setState({ unsaved: 0 });
    };
    const kinds = ["board", "previous", "online"] as const;

    it.each(kinds)("keeps an update from installing until it is saved (%s)", async (kind) => {
      const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
      await store().check();
      UNSAVED[kind]();
      await store().install();
      expect(counts.installs).toBe(0);
      expect(store().status).toEqual({ kind: "available", update: { kind: "available", ...OFFERED } });
      saved();
      await store().install();
      expect(counts.installs).toBe(1);
    });

    it.each(kinds)("keeps the app from restarting until it is saved (%s)", async (kind) => {
      const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
      await store().check();
      await store().install();
      UNSAVED[kind]();
      await store().restart();
      expect(counts.restarts).toBe(0);
      expect(store().status.kind).toBe("installed");
      saved();
      await store().restart();
      expect(counts.restarts).toBe(1);
    });

    it.each(["saved", "failed"] as const)("a save that is running ends first (%s)", async (end) => {
      const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
      await store().check();
      useAutosaveStore.setState({ saving: true });
      const installing = store().install();
      await new Promise((later) => setTimeout(later));
      expect(counts.installs).toBe(0);
      useAutosaveStore.setState({ saving: false, unsavedPrevious: end === "failed" ? 1 : 0 });
      await installing;
      expect(counts.installs).toBe(end === "failed" ? 0 : 1);
    });

    it.each(["saved", "failed"] as const)("so does one that runs at the restart (%s)", async (end) => {
      const counts = fake({ check: async () => ({ kind: "available", ...OFFERED }) });
      await store().check();
      await store().install();
      useOnlineSaves.setState({ saving: true });
      const restarting = store().restart();
      await new Promise((later) => setTimeout(later));
      expect(counts.restarts).toBe(0);
      useOnlineSaves.setState({ saving: false, unsaved: end === "failed" ? 1 : 0 });
      await restarting;
      expect(counts.restarts).toBe(end === "failed" ? 0 : 1);
    });
  });

  describe("what the update would cut short", () => {
    /** An online game, a session or a call, begun and over again. */
    const GOING_ON = {
      "an online game": {
        begin: async () => {
          const { backend } = installOnlineMock(new URLSearchParams("online=running"));
          setOnlineBackend(backend);
          await useOnlineStore.getState().loadSaved();
          await vi.waitFor(() => expect(onlineGameInProgress(useOnlineStore.getState())).toBe(true));
        },
        end: () => useOnlineStore.setState({ boards: {}, order: [] }),
      },
      "a game with a clock running": {
        begin: async () => {
          const game = useGameStore.getState();
          game.startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
          game.tryMove("e2", "e4");
        },
        end: () => useGameStore.getState().resign("black"),
      },
      "a session": {
        begin: async () => useClassroom.setState({ phase: "live" }),
        end: () => useClassroom.setState({ phase: "idle" }),
      },
      "a call": {
        begin: async () =>
          useCallStore.setState({ calls: { game: { view: { phase: "ringing" } } } } as never),
        end: () => useCallStore.setState({ calls: {} }),
      },
    };
    const kinds = Object.entries(GOING_ON);
    const check = async (): Promise<UpdateCheck> => ({ kind: "available", ...OFFERED });

    it.each(kinds)("%s that begins during the download holds the install", async (_, { begin, end }) => {
      const counts = fake({ check, download: begin });
      await store().check();
      await store().install();
      expect(counts).toMatchObject({ downloads: 1, installs: 0 });
      // Offered again, as before; it installs once that is over.
      expect(store().status).toEqual({ kind: "available", update: { kind: "available", ...OFFERED } });
      end();
      const later = fake({});
      await store().install();
      expect(later.installs).toBe(1);
    });

    it.each(kinds)("%s holds an install before anything is downloaded", async (_, { begin }) => {
      const counts = fake({ check });
      await store().check();
      await begin();
      await store().install();
      expect(counts).toMatchObject({ downloads: 0, installs: 0 });
    });

    it.each(kinds)("%s that began after the install holds the restart", async (_, { begin, end }) => {
      const counts = fake({ check });
      await store().check();
      await store().install();
      await begin();
      await store().restart();
      expect(counts.restarts).toBe(0);
      expect(store().status.kind).toBe("installed");
      end();
      await store().restart();
      expect(counts.restarts).toBe(1);
    });

    it("a game that ends unsaved during the download holds it too; one still being saved ends first", async () => {
      let saved = () => {};
      const counts = fake({
        check,
        download: async () => {
          useAutosaveStore.setState({ saving: true });
          saved = () => useAutosaveStore.setState({ saving: false, unsavedPrevious: 1 });
        },
      });
      await store().check();
      const installing = store().install();
      await vi.waitFor(() => expect(counts.downloads).toBe(1));
      saved();
      await installing;
      expect(counts.installs).toBe(0);
      expect(store().status.kind).toBe("available");
    });

    it("a download that fails is an install that failed: nothing is installed", async () => {
      const counts = fake({
        check,
        download: async () => {
          throw { kind: "update", message: "signature verification failed" };
        },
      });
      await store().check();
      await store().install();
      expect(counts.installs).toBe(0);
      expect(store().status).toMatchObject({
        kind: "installFailed",
        backupFailed: false,
        message: "signature verification failed",
      });
    });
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
    await vi.waitFor(() => expect(counts.installs).toBe(1));
    finish();
    await installing;
  });
});

describe("a required update", () => {
  const REQUIRED: AvailableUpdate = {
    ...OFFERED,
    version: "0.7.1",
    critical: true,
    required: true,
    notes: "### Required\n\n- Fixes a way to cheat in online games.",
  };
  const found = async (): Promise<UpdateCheck> => ({ kind: "available", ...REQUIRED });
  const confirmed =
    (confirmed: "downloaded" | "published" = "downloaded") =>
    async () => ({
      version: "0.7.1",
      confirmed,
    });
  const restart = () =>
    useUpdateStore.setState({
      status: { kind: "idle" },
      notice: null,
      startupCheckDone: false,
      dialog: null,
      required: { kind: "none" },
    });

  it("found at start-up, it is confirmed genuine first, then blocks: no dialog with Later", async () => {
    const counts = fake({ check: found, prepare: confirmed() });
    await store().checkOnStart();
    expect(counts.prepares).toBe(1);
    expect(store().required).toEqual({
      kind: "ready",
      update: { kind: "available", ...REQUIRED },
      confirmed: "downloaded",
      blocked: false,
    });
    expect(store().dialog).toBeNull();
    expect(store().notice).toBe("0.7.1");
    expect(store().status).toMatchObject({ kind: "available" });
    // Blocked once (when no game is in progress), it stays so.
    store().block(true);
    expect(store().required).toMatchObject({ kind: "ready", blocked: true });
  });

  it("while it is confirmed the app stays usable: nothing blocks yet", async () => {
    let answer!: (prepared: { version: string; confirmed: "downloaded" }) => void;
    fake({ check: found, prepare: () => new Promise((done) => (answer = done)) });
    const startup = store().checkOnStart();
    await vi.waitFor(() => expect(store().required.kind).toBe("confirming"));
    expect(store().dialog).toBeNull();
    store().block(true); // not ready: nothing happens
    expect(store().required.kind).toBe("confirming");
    answer({ version: "0.7.1", confirmed: "downloaded" });
    await startup;
    expect(store().required.kind).toBe("ready");
  });

  for (const [what, failure] of [
    [
      "the download fails",
      { kind: "update", message: "update error: Download request failed with status: 404" },
    ],
    [
      "the signature does not match",
      { kind: "update", message: "update error: signature verification failed" },
    ],
    [
      "GitHub cannot be reached for the download",
      { kind: "update", message: "update error: error sending request" },
    ],
  ] as const) {
    it(`when ${what}, nothing blocks: the critical dialog with Later, and the next start tries again`, async () => {
      mockCommands({ settingsSet: () => null });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const counts = fake({
        check: found,
        prepare: async () => {
          throw failure;
        },
      });
      for (const start of [1, 2]) {
        restart();
        await store().checkOnStart();
        expect(counts.prepares, `start ${start}`).toBe(start);
        expect(store().required).toEqual({ kind: "none" });
        expect(store().dialog).toEqual({ kind: "available", ...REQUIRED });
        expect(store().dialog?.critical).toBe(true);
        store().later();
        expect(store().dialog).toBeNull();
      }
      expect(warn).toHaveBeenCalledWith("the required update 0.7.1 could not be confirmed:", failure.message);
    });
  }

  it("offline or unreachable: nothing is checked or confirmed, nothing blocks", async () => {
    const counts = fake({
      check: async () => ({ kind: "unreachable", reason: "dns error" }),
      prepare: confirmed(),
    });
    await store().checkOnStart();
    expect(counts.prepares).toBe(0);
    expect(store().required).toEqual({ kind: "none" });

    restart();
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    try {
      const offline = fake({ check: found, prepare: confirmed() });
      await store().checkOnStart();
      expect(offline.checks).toBe(0);
      expect(offline.prepares).toBe(0);
      expect(store().required).toEqual({ kind: "none" });
    } finally {
      Reflect.deleteProperty(navigator, "onLine");
    }
  });

  it("a build from source is never stopped: the critical dialog only", async () => {
    const source = { ...REQUIRED, install: { kind: "other" as const, canInstall: false, reason: "built" } };
    const counts = fake({ check: async () => ({ kind: "available", ...source }), prepare: confirmed() });
    await store().checkOnStart();
    expect(counts.prepares).toBe(0);
    expect(store().required).toEqual({ kind: "none" });
    expect(store().dialog).toEqual({ kind: "available", ...source });
  });

  it("a .deb or .rpm copy is confirmed by the signed version and the file on the server", async () => {
    for (const kind of ["deb", "rpm"] as const) {
      restart();
      const update = { ...REQUIRED, install: { kind, canInstall: false, reason: `use the .${kind}` } };
      const counts = fake({
        check: async () => ({ kind: "available", ...update }),
        prepare: confirmed("published"),
      });
      await store().checkOnStart();
      expect(counts.prepares).toBe(1);
      expect(store().required).toMatchObject({ kind: "ready", confirmed: "published" });
    }
  });

  it("a check by hand, or online play's version gate, finds it too: confirmed, then it blocks", async () => {
    const counts = fake({ check: found, prepare: confirmed() });
    await store().check();
    expect(counts.prepares).toBe(1);
    expect(store().required.kind).toBe("ready");
    // Found again: not confirmed twice.
    await store().check();
    expect(counts.prepares).toBe(1);

    restart();
    const gate = fake({ prepare: confirmed() });
    store().offerFound(REQUIRED);
    await vi.waitFor(() => expect(store().required.kind).toBe("ready"));
    expect(gate.prepares).toBe(1);
  });

  it("a check by hand that cannot confirm it opens no dialog (Settings → Updates shows it)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fake({
      check: found,
      prepare: async () => {
        throw new Error("offline");
      },
    });
    await store().check();
    expect(store().required).toEqual({ kind: "none" });
    expect(store().dialog).toBeNull();
    expect(store().status).toMatchObject({ kind: "available" });
  });

  it("an install started while it is confirmed waits, and uses the verified download", async () => {
    const order: string[] = [];
    let answer!: () => void;
    fake({
      prepare: () =>
        new Promise((done) => {
          answer = () => {
            order.push("confirmed");
            done({ version: "0.7.1", confirmed: "downloaded" });
          };
        }),
      install: async () => {
        order.push("install");
        return { ...INSTALLED, version: "0.7.1" };
      },
    });
    // Online play's gate: "Update" offers it and installs at once.
    store().offerFound(REQUIRED);
    const installing = store().install();
    await vi.waitFor(() => expect(store().status).toMatchObject({ kind: "installing", step: "downloading" }));
    expect(order).toEqual([]);
    answer();
    await installing;
    expect(order).toEqual(["confirmed", "install"]);
    expect(store().status).toMatchObject({ kind: "installed" });
  });

  describe("blocking the app", () => {
    async function blocked(parts: Partial<UpdaterBackend> = {}) {
      const counts = fake({ check: found, prepare: confirmed(), ...parts });
      await store().checkOnStart();
      store().block(true);
      expect(isBlocked(store())).toBe(true);
      return counts;
    }

    it("does not wait for a session it hides, but for a game that is not saved", async () => {
      const counts = await blocked();
      useClassroom.setState({ phase: "live" });
      useAutosaveStore.setState({ unsavedPrevious: 1 });
      await store().install();
      expect(counts.installs).toBe(0);
      useAutosaveStore.setState({ unsavedPrevious: 0 });
      await store().install();
      expect(counts.installs).toBe(1);
      await store().restart();
      expect(counts.restarts).toBe(1);
    });

    it.each([
      [
        "could not reach GitHub",
        async (): Promise<UpdateCheck> => ({ kind: "unreachable", reason: "offline" }),
      ],
      ["failed", () => Promise.reject(new Error("bad file"))],
    ])("it installs after a check by hand that %s", async (_, check) => {
      await blocked();
      const counts = fake({ check });
      await store().check();
      expect(isBlocked(store())).toBe(true);
      await store().install();
      expect(counts.installs).toBe(1);
      // Pressed once more: installed already.
      await store().install();
      expect(counts.installs).toBe(1);
    });

    it("is over when a check finds that it was taken back: Rust has nothing to install then", async () => {
      await blocked();
      fake({});
      await store().check();
      expect(store().required).toEqual({ kind: "none" });
      expect(store().status.kind).toBe("upToDate");
    });

    it("is over when the install finds that it was taken back meanwhile (seen by online play's check, say)", async () => {
      await blocked();
      const none = () => Promise.reject({ kind: "update", message: "no update to install" });
      // Still published, or GitHub does not answer: the block stays, with the reason.
      for (const check of [found, async (): Promise<UpdateCheck> => ({ kind: "unreachable", reason: "" })]) {
        fake({ check, download: none });
        await store().install();
        expect(store().status).toMatchObject({ kind: "installFailed", message: "no update to install" });
        expect(isBlocked(store())).toBe(true);
      }
      const counts = fake({ download: none });
      await store().install();
      expect(counts.installs).toBe(0);
      expect(isBlocked(store())).toBe(false);
      expect(store().status).toEqual({ kind: "upToDate", current: "0.3.0" });
    });

    it("says at once that the backup failed, also when GitHub does not answer; what is pressed then goes on", async () => {
      await blocked();
      let answer = (_: UpdateCheck) => {};
      const counts = fake({
        check: () =>
          new Promise((done) => {
            answer = done;
          }),
        backUp: () => Promise.reject({ kind: "backup", message: "disk full" }),
      });
      const failing = store().install();
      await new Promise((later) => setTimeout(later));
      expect(store().status).toMatchObject({
        kind: "installFailed",
        backupFailed: true,
        message: "disk full",
      });
      await store().install(true);
      expect(counts.withoutBackup).toEqual([true]);
      answer({ kind: "upToDate", current: "0.3.0" });
      await failing;
      expect(store().status.kind).toBe("installed");
    });

    it("does not begin when it was taken back while it was being confirmed", async () => {
      let confirm = () => {};
      const checks: UpdateCheck[] = [await found(), { kind: "upToDate", current: "0.3.0" }];
      fake({
        check: async () => checks.shift() as UpdateCheck,
        prepare: () =>
          new Promise((done) => {
            confirm = () => done({ version: "0.7.1", confirmed: "downloaded" });
          }),
      });
      const starting = store().checkOnStart();
      await vi.waitFor(() => expect(store().required.kind).toBe("confirming"));
      await store().check();
      confirm();
      await starting;
      expect(store().required).toEqual({ kind: "none" });
      expect(store().dialog).toBeNull();
    });

    it.each(["0.7.1", "0.7.2"])(
      "does not begin when the newest one, %s, is not required any more",
      async (version) => {
        let confirm = () => {};
        const newest = { ...REQUIRED, version, critical: false, required: false };
        const checks: UpdateCheck[] = [await found(), { kind: "available", ...newest }];
        fake({
          check: async () => checks.shift() as UpdateCheck,
          prepare: () =>
            new Promise((done) => {
              confirm = () => done({ version: "0.7.1", confirmed: "downloaded" });
            }),
        });
        const first = store().check();
        await vi.waitFor(() => expect(store().required.kind).toBe("confirming"));
        store().dialogSeen();
        useUpdateStore.setState({ status: { kind: "idle" } });
        await store().check();
        confirm();
        await first;
        expect(store().required).toEqual({ kind: "none" });
        expect(store().status).toMatchObject({ kind: "available", update: { version, required: false } });
      },
    );

    it("an install that fails once a newer version is out shows and installs the newer one", async () => {
      const newer = { ...OFFERED, version: "0.7.2" };
      await blocked();
      const installed: string[] = [];
      fake({
        check: async () => ({ kind: "available", ...newer }),
        install: async (version) => {
          installed.push(version);
          if (version === "0.7.1") throw new Error("the installer failed");
          return { ...INSTALLED, version };
        },
      });
      await store().install();
      expect(store().status).toEqual({ kind: "available", update: { kind: "available", ...newer } });
      expect(store().required).toEqual({ kind: "none" });
      await store().install();
      expect(installed).toEqual(["0.7.1", "0.7.2"]);
    });

    it.each([
      [
        "could not reach GitHub",
        (done: (answer: UpdateCheck) => void) => done({ kind: "unreachable", reason: "" }),
      ],
      ["failed", (_: unknown, fail: (err: Error) => void) => fail(new Error("bad file"))],
    ])("it installs while a check by hand runs, which then %s: that changes nothing", async (_, end) => {
      await blocked();
      let answer = () => {};
      const counts = fake({
        check: () =>
          new Promise((done, fail) => {
            answer = () => end(done, fail);
          }),
      });
      const checking = store().check();
      // Waiting for a game that is not saved, it is still offered, not "checking" for ever.
      useAutosaveStore.setState({ unsavedPrevious: 1 });
      await store().install();
      expect(store().status).toMatchObject({ kind: "available", update: { version: "0.7.1" } });
      useAutosaveStore.setState({ unsavedPrevious: 0 });
      await store().install();
      answer();
      await checking;
      expect(counts.installs).toBe(1);
      expect(store().status.kind).toBe("installed");
    });
  });

  it("a confirmation for another version than the one found does not count", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fake({ check: found, prepare: async () => ({ version: "0.7.2", confirmed: "downloaded" }) });
    await store().checkOnStart();
    expect(store().required).toEqual({ kind: "none" });
    expect(store().dialog).toEqual({ kind: "available", ...REQUIRED });
  });

  it("not marked required: never confirmed ahead, the dialogs as before", async () => {
    const counts = fake({ check: async () => ({ kind: "available", ...OFFERED, critical: true }) });
    await store().checkOnStart();
    expect(counts.prepares).toBe(0);
    expect(store().required).toEqual({ kind: "none" });
    expect(store().dialog).toMatchObject({ version: "0.3.1", critical: true });
  });

  it("Quit closes the app", async () => {
    const counts = fake({});
    await store().quit();
    expect(counts.quits).toBe(1);
  });
});

describe("when a required update blocks", () => {
  const at = (moment: Partial<BlockMoment>) =>
    blockMoment({
      pathname: "/games",
      gameInProgress: false,
      onlineGame: false,
      otherDialog: false,
      ...moment,
    });

  it("blocks at once when no game is in progress", () => {
    expect(at({})).toBe("block");
    expect(at({ pathname: "/" })).toBe("block");
    expect(at({ pathname: "/settings" })).toBe("block");
  });

  it("waits while an online game goes on (on any page) or a game is played on the Play page", () => {
    expect(at({ onlineGame: true })).toBe("wait");
    expect(at({ pathname: "/", onlineGame: true })).toBe("wait");
    expect(at({ pathname: "/", gameInProgress: true })).toBe("wait");
    // The unfinished game is saved; on another page nothing is interrupted.
    expect(at({ pathname: "/analysis", gameInProgress: true })).toBe("block");
  });

  it("waits while a dialog the app opened by itself is open", () => {
    expect(at({ otherDialog: true })).toBe("wait");
  });
});

describe("the real backend", () => {
  it("checks, downloads and installs with progress through a channel, and restarts through the process plugin", async () => {
    const calls: string[] = [];
    mockIPC((cmd, args) => {
      calls.push(cmd);
      if (cmd === "update_check") return { kind: "upToDate", current: "0.3.0" };
      if (cmd === "update_prepare") return { version: "0.3.1", confirmed: "downloaded" };
      if (cmd === "update_download") {
        const { version, onProgress } = args as { version: string; onProgress: Channel<DownloadProgress> };
        calls.push(version);
        onProgress.onmessage({ percent: 10 });
        return null;
      }
      if (cmd === "update_back_up" || cmd === "update_install") calls.push(JSON.stringify(args));
      if (cmd === "update_install") return INSTALLED;
      return null;
    });
    expect(await nativeUpdater.check()).toEqual({ kind: "upToDate", current: "0.3.0" });
    const steps: DownloadProgress[] = [];
    await nativeUpdater.download("0.3.1", (s) => steps.push(s));
    expect(steps).toEqual([{ percent: 10 }]);
    await nativeUpdater.backUp("0.3.1");
    expect(await nativeUpdater.install("0.3.1", false)).toEqual(INSTALLED);
    await nativeUpdater.restart();
    expect(await nativeUpdater.prepare()).toEqual({ version: "0.3.1", confirmed: "downloaded" });
    await nativeUpdater.quit();
    expect(calls).toEqual([
      "update_check",
      "update_download",
      "0.3.1",
      "update_back_up",
      '{"version":"0.3.1"}',
      "update_install",
      '{"version":"0.3.1","withoutBackup":false}',
      "plugin:process|restart",
      "update_prepare",
      "update_quit",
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
