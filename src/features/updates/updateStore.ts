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
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type AvailableUpdate, type InstalledUpdate, type InstallProgress, updater } from "./updater";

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
  /** "Restart now", after an install. */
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

export const useUpdateStore = create<UpdateStore>()((set, get) => ({
  status: { kind: "idle" },
  notice: null,
  startupCheckDone: false,
  dialog: null,

  async check() {
    if (busy(get().status)) return;
    set({ status: { kind: "checking" } });
    try {
      const result = await updater().check();
      if (result.kind === "available") set({ status: { kind: "available", update: result } });
      else if (result.kind === "upToDate")
        set({ status: { kind: "upToDate", current: result.current }, notice: null });
      else set({ status: { kind: "unreachable", reason: result.reason } });
    } catch (err) {
      set({ status: { kind: "error", message: errorMessage(err) } });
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
        set({
          status: { kind: "available", update: result },
          notice: result.version,
          dialog: result.critical || !answered ? result : null,
        });
      } else if (result.kind === "upToDate") set({ status: { kind: "upToDate", current: result.current } });
      // Unreachable: silent, as if no check had been made.
    } catch (err) {
      console.warn("the start-up update check did not work:", errorMessage(err));
    }
  },

  async install(withoutBackup = false) {
    const status = get().status;
    if (status.kind !== "available" && status.kind !== "installFailed") return;
    const update = status.update;
    if (!update.install.canInstall) return;
    const installIfBackupFails = withoutBackup && status.kind === "installFailed" && status.backupFailed;
    set({ status: { kind: "installing", update, step: "downloading", percent: null } });
    try {
      const result = await updater().install(
        (step) =>
          set({
            status: {
              kind: "installing",
              update,
              step: step.step,
              percent: step.step === "downloading" ? (step.percent ?? null) : 100,
            },
          }),
        installIfBackupFails,
      );
      set({ status: { kind: "installed", result }, notice: null });
    } catch (err) {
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
  },
}));
