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
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { onTestReset } from "@/lib/resettable";
import { goingOn, savesDone, unsavedGame } from "./unsaved";
import {
  type AvailableUpdate,
  type InstalledUpdate,
  type InstallProgress,
  type PreparedUpdate,
  updater,
} from "./updater";

export type InstallStep = InstallProgress["step"];

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate"; current: string }
  /** GitHub could not be reached: nothing was checked (not an error). */
  | { kind: "unreachable"; reason: string }
  | { kind: "error"; message: string }
  | { kind: "available"; update: AvailableUpdate }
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
   * `blocked`: it has been, and stays so for the rest of this start.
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
   * A newer version found by another check (online play's version gate): it
   * is offered as Settings → Updates offers it, so "Download and install"
   * installs it. Nothing changes while a check or an install is running.
   */
  offerFound(update: AvailableUpdate): void;
  /** The confirmed required update now blocks the app, for the rest of this start. */
  block(): void;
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

/**
 * The confirmation running now, if any: an install waits for it, so the
 * verified download is used rather than fetched twice.
 */
let confirmation: Promise<boolean> | null = null;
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
      return current.kind === "ready" ? Promise.resolve(true) : (confirmation ?? Promise.resolve(false));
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
    confirmation = run;
    return run;
  }

  /**
   * Installing or restarting closes the app: a save that is running ends first. True when the update
   * must still wait: for a game that could not be saved, or for an online game, a session or a call
   * (unless a required update hides them already: they go on after the restart). Settings → Updates
   * says so.
   */
  async function mustWait(): Promise<boolean> {
    await savesDone();
    return unsavedGame() || (!isBlocked(get()) && goingOn() !== null);
  }

  /** What is shown once no newer version is published. */
  const upToDate = (current: string): Partial<UpdateStore> => ({
    status: { kind: "upToDate", current },
    notice: null,
    required: { kind: "none" },
  });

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
          set({ status: { kind: "available", update: result } });
          await confirmRequired(result);
        } else if (result.kind === "upToDate")
          // One that was required has been taken back: Rust has forgotten it, so nothing may block for it.
          set(upToDate(result.current));
        else set({ status: { kind: "unreachable", reason: result.reason } });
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
          const offered = result.critical || !answered ? result : null;
          // A required update is confirmed first: no dialog meanwhile.
          const required = stopsThisCopy(result);
          set({
            status: { kind: "available", update: result },
            notice: result.version,
            dialog: required ? null : offered,
          });
          if (required && !(await confirmRequired(result))) {
            // Not confirmed genuine: the critical dialog, with Later (if that update is still the one on offer).
            const status = get().status;
            if (status.kind === "available" && status.update.version === result.version)
              set({ dialog: result });
          }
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
      const installIfBackupFails = withoutBackup && status.kind === "installFailed" && status.backupFailed;
      set({ status: { kind: "installing", update, step: "downloading", percent: null } });
      // A required update being confirmed: its verified download is used, not fetched again.
      if (confirmation) await confirmation;
      // What it goes back to while the update waits (a check may have been running, under the block).
      const waiting: UpdateStatus = offered ? status : { kind: "available", update };
      if (await mustWait()) return set({ status: waiting });
      const show = (step: InstallProgress) =>
        set({
          status: {
            kind: "installing",
            update,
            step: step.step,
            percent: step.step === "downloading" ? (step.percent ?? null) : 100,
          },
        });
      try {
        await updater().download(show);
        // It took minutes: a rematch, a session or a call may have begun. Rust keeps the download.
        if (await mustWait()) return set({ status: waiting });
        const result = await updater().install(show, installIfBackupFails);
        set({ status: { kind: "installed", result }, notice: null });
      } catch (err) {
        // The blocked app has no "Check for updates": ask once more, so that a required version that
        // was taken back meanwhile does not block it until it is closed.
        const now = isBlocked(get())
          ? await updater()
              .check()
              .catch(() => null)
          : null;
        if (now?.kind === "upToDate") return set(upToDate(now.current));
        set({
          status: {
            kind: "installFailed",
            update,
            message: errorMessage(err),
            backupFailed: errorKind(err) === "backup",
          },
        });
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
      if (busy(get().status)) return;
      set({ status: { kind: "available", update }, notice: update.version });
      void confirmRequired(update);
    },

    block() {
      const required = get().required;
      if (required.kind === "ready" && !required.blocked) set({ required: { ...required, blocked: true } });
    },

    async quit() {
      await updater().quit();
    },
  };
});
