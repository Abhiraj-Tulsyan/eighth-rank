/**
 * An update takes minutes, and anything can happen meanwhile. The rule (updateStore.ts): what goes in
 * is the version whose button was pressed, only after its backup, and only when that closes nothing
 * that is not saved or still goes on. Here every order of what can happen, at every step.
 */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { useGameStore } from "@/features/game/gameStore";
import { startAutosave, useAutosaveStore } from "@/features/games/savedGames";
import { setOnlineBackend } from "@/features/online/backend";
import { startOnlineService } from "@/features/online/onlineService";
import { useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { isolate } from "@/test/setup";
import { goingOn, savesDone, unsavedGame } from "./unsaved";
import { type AvailableUpdate, setUpdaterBackend } from "./updater";
import { isBlocked, useUpdateStore } from "./updateStore";

const store = useUpdateStore.getState;
const saves = useAutosaveStore;
const game = useGameStore.getState;

const offer = (version: string, required = false): AvailableUpdate => ({
  currentVersion: "0.1.0",
  version,
  notes: null,
  date: null,
  releaseUrl: "",
  install: { kind: "windowsSetup", canInstall: true, reason: null },
  critical: required,
  required,
});

/** Rust, with its rules (src-tauri/src/updates.rs): it takes only the version on offer, in its three steps. */
function rust(required: boolean, during: (step: "download" | "backup") => unknown) {
  const state = {
    published: offer("0.2.0", required) as AvailableUpdate | null,
    pending: null as string | null,
    kept: null as string | null,
    backedUp: null as string | null,
    backupFails: false,
    /** A person moved on the board since the button was pressed. */
    playedOn: false,
    /** What the app looked like at each install: it closes there. */
    closed: [] as object[],
  };
  /** Any check, also online play's own, which can come while an update is under way. */
  const check = () => {
    state.pending = state.published?.version ?? null;
    if (state.kept !== state.pending) state.kept = null;
    return state.published
      ? { kind: "available" as const, ...state.published }
      : { kind: "upToDate" as const, current: "0.1.0" };
  };
  const only = (version: string) => {
    if (state.pending !== version) throw { kind: "superseded", message: "another version" };
  };
  setUpdaterBackend({
    check: async () => check(),
    prepare: async () => {
      state.kept = state.pending;
      return { version: state.pending as string, confirmed: "downloaded" };
    },
    async download(version) {
      only(version);
      await during("download");
      only(version);
      state.kept = version;
    },
    async backUp(version) {
      only(version);
      await during("backup");
      if (state.backupFails) throw { kind: "backup", message: "disk full" };
      state.backedUp = version;
    },
    async install(version) {
      only(version);
      if (state.kept !== version || state.backedUp !== version)
        throw new Error("not downloaded and backed up");
      const { status } = store();
      const { saving } = saves.getState();
      state.closed.push({
        version,
        shown: status.kind === "installing" && status.update.version,
        safe: !saving && !unsavedGame() && (isBlocked(store()) || (goingOn() === null && !state.playedOn)),
      });
      return { version, previousVersion: "0.1.0", backupPath: "", previousReleaseUrl: "" };
    },
    restart: async () => {},
    quit: async () => {},
  });
  return { state, check };
}
type World = ReturnType<typeof rust>;

let running = 0;
/** A save that takes a while: as in savedGames.ts, `saving` lasts until the last one has ended. */
function save(fails: boolean) {
  running++;
  saves.setState({ saving: true });
  setImmediate(() =>
    setImmediate(() => {
      running--;
      saves.setState({ saving: running > 0, ...(fails && { unsavedPrevious: 1 }) });
    }),
  );
}

/** What can happen, and how it is over again. `holds`: the update must wait for it. */
const EVENTS: Record<string, { begin: (w: World) => unknown; end?: (w: World) => void; holds?: boolean }> = {
  "a newer version is found": {
    begin: ({ state, check }) => {
      state.published = offer("0.3.0");
      const found = check();
      if (found.kind === "available") store().offerFound(found);
    },
  },
  "the version is taken back": {
    begin: ({ state, check }) => {
      state.published = null;
      check();
    },
  },
  "the computer moves in the game on the board": {
    begin: () => game().applyComputerMove("e7e5", game().generation),
  },
  "the game on the board is played on": {
    begin: ({ state }) => {
      game().applyComputerMove("e7e5", game().generation);
      game().tryMove("g1", "f3");
      state.playedOn = true;
    },
    // Nothing: it stays unfinished, and only what is played after the next press counts.
    end: ({ state }) => {
      state.playedOn = false;
    },
    holds: true,
  },
  "a timed game starts": {
    begin: () => {
      game().startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
      game().tryMove("e2", "e4");
    },
    end: () => game().resign("black"),
    holds: true,
  },
  "a session starts": {
    begin: () => useClassroom.setState({ phase: "live" }),
    end: () => useClassroom.setState({ phase: "idle" }),
    holds: true,
  },
  "a result cannot be saved": {
    begin: () => saves.setState({ unsavedPrevious: 1 }),
    end: () => saves.setState({ unsavedPrevious: 0 }),
    holds: true,
  },
  "the backup fails": {
    begin: ({ state }) => {
      state.backupFails = true;
    },
    end: ({ state }) => {
      state.backupFails = false;
    },
    holds: true,
  },
  "a save runs a while": {
    begin: () => save(false),
  },
  "a save runs a while and fails": {
    begin: () => save(true),
    end: () => saves.setState({ unsavedPrevious: 0 }),
    holds: true,
  },
};
const NAMES = Object.keys(EVENTS);

/** Up to two of them, each while it downloads or while the backup is made, in every order. */
function orders() {
  const steps = ["download", "backup"] as const;
  const one = NAMES.flatMap((name) => steps.map((step) => [{ step, name }]));
  const two = one.flatMap(([a]) =>
    one.flatMap(([b]) =>
      a && b && a.name !== b.name && !(a.step === "backup" && b.step === "download") ? [[a, b]] : [],
    ),
  );
  return [[], ...one, ...two];
}

describe.each([
  ["an update", false],
  ["a required update that covers the app", true],
])("%s, whatever happens while it downloads and backs up", (_, required) => {
  it("closes the app only for the version shown, with nothing lost; and it never gets stuck", async () => {
    const all = orders();
    expect(all.length).toBeGreaterThan(100);
    for (const order of all) {
      isolate();
      const names = order.map((o) => o.name);
      const left = [...order];
      const at = `${order.map((o) => `${o.step}: ${o.name}`).join(", ") || "nothing"}`;
      const world: World = rust(required, async (step) => {
        while (left[0]?.step === step) await EVENTS[left.shift()?.name as string]?.begin(world);
      });
      const { state } = world;
      // An unfinished game against the computer, as after every start: that alone never holds an update.
      game().startGame({ color: "white", level: 1 });
      game().tryMove("e2", "e4");
      await store().check();
      if (required) store().block(true);
      await store().install();

      const other = names.includes("a newer version is found") || names.includes("the version is taken back");
      // The window hides a session, and nothing can be played under it: only what is not saved counts there.
      const hidden = ["a session starts", "a timed game starts", "the game on the board is played on"];
      const holds = names.some((n) => EVENTS[n]?.holds && !(required && hidden.includes(n)));
      expect(state.closed, at).toEqual(
        other || holds ? [] : [{ version: "0.2.0", shown: "0.2.0", safe: true }],
      );
      expect(["available", "installed", "installFailed", "upToDate"], at).toContain(store().status.kind);

      // All of it over, the button installs what is published then, and shows that version.
      left.length = 0; // A step that was not reached any more.
      await savesDone();
      for (const name of names) EVENTS[name]?.end?.(world);
      const { published } = state;
      if (state.closed.length === 0) await store().install();
      if (state.closed.length === 0) await store().install(); // The first only found the other version.
      expect(state.closed, `${at}; then pressed again`).toEqual(
        published ? [{ version: published.version, shown: published.version, safe: true }] : [],
      );
      expect(store().status.kind, at).toBe(published ? "installed" : "upToDate");
      if (published?.version !== "0.2.0") expect(isBlocked(store()), at).toBe(false);
    }
  });
});

it("a required update that covers the app waits for an online game that comes back", async () => {
  const { backend } = installOnlineMock(new URLSearchParams("online=running"));
  setOnlineBackend(backend);
  const { state } = rust(true, () => useOnlineStore.getState().loadSaved());
  await store().check();
  store().block(true);
  await store().install();
  expect(goingOn()).toBe("until your online game is over");
  expect(state.closed).toEqual([]);
  expect(store().status).toMatchObject({ kind: "available", update: { version: "0.2.0" } });
});

it("an update pressed at the start waits until the online games are back on their boards", async () => {
  const { backend } = installOnlineMock(new URLSearchParams("online=running"));
  let read = () => {};
  const reading = new Promise<void>((done) => {
    read = done;
  });
  setOnlineBackend({ ...backend, games: () => reading.then(() => backend.games()) });
  onTestFinished(startOnlineService({ save: async () => "id" }));
  const { state } = rust(true, () => {});
  await store().check();
  store().block(true);
  const installing = store().install();
  await new Promise((later) => setTimeout(later));
  expect(state.closed).toEqual([]);
  read();
  await installing;
  expect(goingOn()).toBe("until your online game is over");
  expect(state.closed).toEqual([]);
});

it("a game whose time ran out while the computer slept is saved as lost before the app closes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const saved: string[] = [];
  onTestFinished(
    startAutosave({
      save: async ({ result }) => {
        saved.push(result);
        return "id";
      },
      engineName: () => "",
    }),
  );
  EVENTS["a timed game starts"]?.begin(rust(false, () => {}));
  await savesDone();
  expect(saved).toEqual(["*"]);
  vi.setSystemTime(Date.now() + 301_000);
  const { state } = rust(false, () => {});
  await store().check();
  await store().install();
  expect(state.closed).toEqual([{ version: "0.2.0", shown: "0.2.0", safe: true }]);
  expect(saved).toEqual(["*", "1-0"]);
});
