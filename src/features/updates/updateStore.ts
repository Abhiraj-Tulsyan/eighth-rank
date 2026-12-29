/**
 * What the update section in Settings → Updates shows, and the
 * once-per-start check.
 *
 * - **By hand** ("Check for updates"): every result is shown, calmly when
 *   GitHub cannot be reached.
 * - **At start-up** (the setting, on by default): once per start, in the
 *   background, only when the computer is online. Silent when offline, when
 *   GitHub does not answer and when this is the newest version; when a newer
 *   version exists, a small notice appears in the status bar, and a dialog
 *   offers it (UpdateDialog.tsx: "Update now" or "Later"). After "Later" a
 *   version is not offered in a dialog again (the notice stays), unless the
 *   release is marked critical: then the dialog comes at every start until
 *   it is installed. A check by hand never opens the dialog.
 * - **Required** (docs/signing.md, "Required updates"): when any check (at
 *   start-up, by hand, or online play's version gate) finds a version marked
 *   required, it is first confirmed genuine (`updater().prepare()`: downloaded
 *   and its signature checked; for a .deb or .rpm copy the release key's
 *   signature of that version and the file on the server). Meanwhile the app
 *   stays usable. Confirmed, the app is blocked (RequiredUpdate.tsx) as soon
 *   as no game is in progress, until it is installed or the person quits. Not
 *   confirmed (offline, a failed download or signature, a build from source),
 *   the start-up check offers the critical dialog with Later instead, and the
 *   next start tries again.
 * - **The newest answer counts**: a version found by a later check, or none, takes the place of a
 *   required one found before (`newest`).
 *
 * An install puts in place the version shown when its button was pressed, or nothing: Rust refuses
 * any other (kind "superseded"), and the one on offer now is shown instead. As it closes the app, it
 * looks first at what that would cut short (`mustWait`), and once more right before the new version
 * goes in, when it is downloaded, the backup is made and nothing slow is left. Where the app closes
 * by itself (Windows), it then waits for a game without a clock too, if that was played on meanwhile.
 */
import { create } from "zustand";
import { useGameStore } from "@/features/game/gameStore";
import { onlineRestored } from "@/features/online/onlineService";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { onTestReset } from "@/lib/resettable";
import { goingOn, playedSince, savesDone, unsavedGame } from "./unsaved";
import { type AvailableUpdate, type InstalledUpdate, type PreparedUpdate, updater } from "./updater";

export type InstallStep = "downloading" | "backingUp" | "installing";

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate"; current: string }
  /** GitHub could not be reached: nothing was checked (not an error). */
  | { kind: "unreachable"; reason: string }
  | { kind: "error"; message: string }
  /** `playedOn`: it was to be installed, but a game was played on meanwhile (`playedSince`). */
  | { kind: "available"; update: AvailableUpdate; playedOn?: true }
  /** `percent` while downloading (null while the size is unknown). */
  | { kind: "installing"; update: AvailableUpdate; step: InstallStep; percent: number | null }
  | { kind: "installed"; result: InstalledUpdate }
  /** Nothing was installed. `backupFailed`: the backup of the data could not be made. */
  | { kind: "installFailed"; update: AvailableUpdate; message: string; backupFailed: boolean }
  | { kind: "restartFailed"; result: InstalledUpdate; message: string };

/** A required update, from found to confirmed (see the module comment). */
export type RequiredState =
  | { kind: "none" }
  /** Being confirmed genuine; the app stays usable meanwhile. */
  | { kind: "confirming"; update: AvailableUpdate }
  /**
   * Confirmed: the app is blocked as soon as no game is in progress.
   * `blocked`: it is, and stays so unless an online game goes on (`useRequiredBlock`).
   */
  | { kind: "ready"; update: AvailableUpdate; confirmed: PreparedUpdate["confirmed"]; blocked: boolean };

interface UpdateStore {
  status: UpdateStatus;
  /** The version the start-up check found, for the status bar's notice. */
  notice: string | null;
  /** The start-up check has run (or was skipped) in this start of the app. */
  startupCheckDone: boolean;
  /**
   * The update the start-up dialog offers, at most once in this start; null
   * when there is none or it was answered.
   */
  dialog: AvailableUpdate | null;
  /** A required update (see the module comment). */
  required: RequiredState;
  /** "Check for updates". */
  check(): Promise<void>;
  /** The background check, once per start (see the module comment). */
  checkOnStart(): Promise<void>;
  /**
   * "Download and install": the version the last check found. `withoutBackup`
   * ("Install without a backup") counts only right after a backup failed and
   * the person was told: the backup is still tried, and the update goes in
   * without it only if it fails again.
   */
  install(withoutBackup?: boolean): Promise<void>;
  /** "Restart now", after an install (not while the update must wait, as `install`). */
  restart(): Promise<void>;
  dismissNotice(): void;
  /**
   * "Later" (or closing the dialog): no dialog again in this start, and none
   * for this version at later starts unless it is critical. The notice stays.
   */
  later(): void;
  /** "Update now": the dialog closes and the update installs, as with "Download and install". */
  updateNow(): Promise<void>;
  /** The update is on screen in Settings → Updates already: no dialog for it in this start. */
  dialogSeen(): void;
  /**
   * What another check found (online play's version gate; null: nothing newer than this copy). A newer
   * version is offered as Settings → Updates offers it, so "Download and install" installs it.
   * Nothing changes while a check or an install is running, or when that version is in place already
   * and only waits for the restart.
   */
  offerFound(update: AvailableUpdate | null): void;
  /** Whether the confirmed required update blocks the app now (`useRequiredBlock`). */
  block(blocked: boolean): void;
  /** "Quit" in the required-update window. */
  quit(): Promise<void>;
}

function errorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

function errorKind(err: unknown): string | null {
  if (typeof err === "object" && err !== null && "kind" in err) return String(err.kind);
  return null;
}

/** Whether a check is running or an install is under way (a new check must wait). */
function busy(status: UpdateStatus): boolean {
  return status.kind === "checking" || status.kind === "installing";
}

/**
 * Whether this copy is ever stopped by `update` being required: never a build
 * from source (it cannot be updated from a release, and a developer working
 * on an older version must not be locked out of it).
 */
export function stopsThisCopy(update: AvailableUpdate): boolean {
  return update.required && update.install.kind !== "other";
}

/** A required update covers the whole app now (RequiredUpdate.tsx). */
export const isBlocked = (s: Pick<UpdateStore, "required">): boolean =>
  s.required.kind === "ready" && s.required.blocked;

/** Windows closes the app to put `update` in place; elsewhere the person presses "Restart now". */
const closesApp = ({ install: { kind } }: AvailableUpdate) =>
  kind === "windowsSetup" || kind === "windowsMsi";

/** The new version is being put in place and Windows then closes the app: nothing may begin any more. */
export const closing = ({ status }: Pick<UpdateStore, "status">) =>
  status.kind === "installing" && status.step === "installing" && closesApp(status.update);

/**
 * The confirmation running now, if any: an install of that version waits for it, so the
 * verified download is used rather than fetched twice.
 */
let confirmation: { version: string; done: Promise<boolean> } | null = null;
onTestReset(() => {
  confirmation = null;
});

export const useUpdateStore = create<UpdateStore>()((set, get) => {
  /**
   * Confirms a required `update` (once per version): true when it was
   * confirmed genuine (the app may now be blocked), false otherwise.
   */
  function confirmRequired(update: AvailableUpdate): Promise<boolean> {
    if (!stopsThisCopy(update)) return Promise.resolve(false);
    const current = get().required;
    if (current.kind !== "none" && current.update.version === update.version) {
      return current.kind === "ready"
        ? Promise.resolve(true)
        : (confirmation?.done ?? Promise.resolve(false));
    }
    set({ required: { kind: "confirming", update } });
    const still = () => {
      const now = get().required;
      return now.kind === "confirming" && now.update.version === update.version;
    };
    const run = updater()
      .prepare()
      .then(
        (prepared) => {
          if (!still()) return false;
          if (prepared.version !== update.version) {
            // Another check found another version meanwhile: not this one.
            set({ required: { kind: "none" } });
            return false;
          }
          set({ required: { kind: "ready", update, confirmed: prepared.confirmed, blocked: false } });
          return true;
        },
        (err: unknown) => {
          console.warn(`the required update ${update.version} could not be confirmed:`, errorMessage(err));
          if (still()) set({ required: { kind: "none" } });
          return false;
        },
      );
    confirmation = { version: update.version, done: run };
    return run;
  }

  /**
   * Installing or restarting closes the app: a save that is running ends first, and at the start the
   * online games come back to their boards. True when the update must still wait: for a game that
   * could not be saved, or for what goes on (`goingOn`; a required update that blocks the app waits
   * only for an online game). Settings → Updates says so.
   */
  async function mustWait(): Promise<boolean> {
    await onlineRestored();
    // A game lost on time while another page was open is saved as lost.
    useGameStore.getState().checkFlag();
    await savesDone();
    if (unsavedGame()) return true;
    return isBlocked(get()) ? onlineGameInProgress(useOnlineStore.getState()) : goingOn() !== null;
  }

  /** What is shown once no newer version is published. */
  const upToDate = (current: string): Partial<UpdateStore> => ({
    status: { kind: "upToDate", current },
    notice: null,
  });

  /**
   * The newest answer about what is published (null: nothing newer than this copy): another version
   * required before, or this one if it is not required any more, stops nobody.
   */
  function newest(update: AvailableUpdate | null) {
    const { required } = get();
    if (required.kind === "none") return;
    if (update && stopsThisCopy(update) && update.version === required.update.version) return;
    set({ required: { kind: "none" } });
  }

  /** Offers `update` in a dialog too; a required one is confirmed first, with no dialog meanwhile. */
  async function offer(update: AvailableUpdate, dialog: AvailableUpdate | null) {
    const required = stopsThisCopy(update);
    set({
      status: { kind: "available", update },
      notice: update.version,
      dialog: required ? null : dialog,
    });
    if (!required || (await confirmRequired(update))) return;
    // Not confirmed genuine: the critical dialog, with Later (if that update is still the one on offer).
    const { status } = get();
    if (status.kind === "available" && status.update.version === update.version) set({ dialog: update });
  }

  return {
    status: { kind: "idle" },
    notice: null,
    startupCheckDone: false,
    dialog: null,
    required: { kind: "none" },

    async check() {
      if (busy(get().status)) return;
      set({ status: { kind: "checking" } });
      // A required update that blocks the app can be installed meanwhile: then this check is over.
      const over = () => get().status.kind !== "checking";
      try {
        const result = await updater().check();
        if (over()) return;
        if (result.kind === "available") {
          newest(result);
          set({ status: { kind: "available", update: result } });
          await confirmRequired(result);
        } else if (result.kind === "upToDate") {
          newest(null);
          set(upToDate(result.current));
        } else set({ status: { kind: "unreachable", reason: result.reason } });
      } catch (err) {
        if (!over()) set({ status: { kind: "error", message: errorMessage(err) } });
      }
    },

    async checkOnStart() {
      if (get().startupCheckDone) return;
      set({ startupCheckDone: true });
      if (!useSettingsStore.getState().settings.updatesCheckOnStart) return;
      // Offline: no request at all.
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (get().status.kind !== "idle") return; // a check by hand got there first
      try {
        const result = await updater().check();
        // A check by hand may have started meanwhile: it has the last word.
        if (get().status.kind !== "idle") return;
        if (result.kind === "available") {
          const answered = useSettingsStore.getState().settings.updatesLaterVersion === result.version;
          await offer(result, result.critical || !answered ? result : null);
        } else if (result.kind === "upToDate") set({ status: { kind: "upToDate", current: result.current } });
        // Unreachable: silent, as if no check had been made.
      } catch (err) {
        console.warn("the start-up update check did not work:", errorMessage(err));
      }
    },

    async install(withoutBackup = false) {
      const { status, required } = get();
      if (status.kind === "installing" || status.kind === "installed" || status.kind === "restartFailed")
        return;
      const offered = status.kind === "available" || status.kind === "installFailed" ? status.update : null;
      // The one that blocks the app stays there to install, whatever a later check answered (offline, say).
      const update = offered ?? (required.kind === "ready" && required.blocked ? required.update : null);
      if (!update) return;
      if (!update.install.canInstall) return;
      const { version } = update;
      const { acts } = useGameStore.getState();
      const installIfBackupFails = withoutBackup && status.kind === "installFailed" && status.backupFailed;
      const show = (step: InstallStep, percent: number | null = 100) =>
        set({ status: { kind: "installing", update, step, percent } });
      show("downloading", null);
      // A required update being confirmed: its verified download is used, not fetched again.
      if (confirmation?.version === version) await confirmation.done;
      // What it goes back to while the update waits (a check may have been running, under the block).
      const waiting: UpdateStatus = offered ? status : { kind: "available", update };
      try {
        if (await mustWait()) return set({ status: waiting });
        await updater().download(version, ({ percent }) => show("downloading", percent ?? null));
        show("backingUp");
        let backedUp = true;
        try {
          await updater().backUp(version);
        } catch (err) {
          if (!installIfBackupFails || errorKind(err) !== "backup") throw err;
          backedUp = false;
        }
        // That took minutes: a game or a call may have begun (Rust keeps the download). From here on
        // nothing is waited for, and on Windows nothing can begin (`closing`).
        if (await mustWait()) return set({ status: waiting });
        if (closesApp(update) && !isBlocked(get()) && playedSince(acts))
          return set({ status: { kind: "available", update, playedOn: true }, notice: version });
        show("installing");
        const result = await updater().install(version, !backedUp);
        set({ status: { kind: "installed", result }, notice: null });
      } catch (err) {
        const failed: UpdateStatus = {
          kind: "installFailed",
          update,
          message: errorMessage(err),
          backupFailed: errorKind(err) === "backup",
        };
        // Another version is on offer now. Or the app is blocked, with no "Check for updates": ask, so
        // that a required version that was taken back, or replaced, does not block it until it is closed.
        // GitHub's answer can take 20 seconds: why it failed is said first, and what is pressed then counts.
        const superseded = errorKind(err) === "superseded";
        if (!superseded) set({ status: failed });
        if (!superseded && !isBlocked(get())) return;
        const now = await updater()
          .check()
          .catch(() => null);
        if (!superseded && get().status !== failed) return;
        if (now?.kind === "upToDate") {
          newest(null);
          return set(upToDate(now.current));
        }
        if (now?.kind !== "available") return set({ status: failed });
        newest(now);
        if (now.version === version) return set({ status: { ...failed, update: now } });
        await offer(now, now);
      }
    },

    async restart() {
      const status = get().status;
      if (status.kind !== "installed" && status.kind !== "restartFailed") return;
      if (await mustWait()) return;
      try {
        await updater().restart();
      } catch (err) {
        set({ status: { kind: "restartFailed", result: status.result, message: errorMessage(err) } });
      }
    },

    dismissNotice() {
      set({ notice: null });
    },

    later() {
      const { dialog } = get();
      if (!dialog) return;
      set({ dialog: null });
      void useSettingsStore.getState().update("updatesLaterVersion", dialog.version);
    },

    async updateNow() {
      set({ dialog: null });
      await get().install();
    },

    dialogSeen() {
      set({ dialog: null });
    },

    offerFound(update) {
      const { status } = get();
      if (busy(status)) return;
      const done = status.kind === "installed" || status.kind === "restartFailed";
      if (done && status.result.version === update?.version) return;
      newest(update);
      if (!update) return;
      set({ status: { kind: "available", update }, notice: update.version });
      void confirmRequired(update);
    },

    block(blocked) {
      const required = get().required;
      if (required.kind === "ready" && required.blocked !== blocked)
        set({ required: { ...required, blocked } });
    },

    async quit() {
      await updater().quit();
    },
  };
});
