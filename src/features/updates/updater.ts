/**
 * In-app updates, the window's side (docs/architecture.md, "Updates"). Rust
 * does the work: `update_check` asks GitHub's latest.json for a newer version,
 * `update_install` downloads it, checks its signature, backs up the database
 * and installs it. Restarting uses tauri-plugin-process.
 */
import { Channel } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  type AvailableUpdate_Serialize,
  commands,
  type InstalledUpdate_Serialize,
  type InstallProgress_Serialize,
  type UpdateCheck_Serialize,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type UpdateCheck = UpdateCheck_Serialize;
export type AvailableUpdate = AvailableUpdate_Serialize;
export type InstallProgress = InstallProgress_Serialize;
/** `backupPath` is null when the person chose to install without the backup. */
export type InstalledUpdate = InstalledUpdate_Serialize;

export interface UpdaterBackend {
  /** Asks GitHub for the newest version. Network trouble comes back as `unreachable`, not an error. */
  check(): Promise<UpdateCheck>;
  /**
   * Installs what the last check found: download (verified), backup, install.
   * Nothing is installed if the backup fails, unless `installIfBackupFails`
   * (the person's choice after being told it failed).
   */
  install(
    onProgress: (step: InstallProgress) => void,
    installIfBackupFails: boolean,
  ): Promise<InstalledUpdate>;
  /** Closes the app and opens the newly installed version. */
  restart(): Promise<void>;
}

export const nativeUpdater: UpdaterBackend = {
  check: () => commands.updateCheck(),
  install(onProgress, installIfBackupFails) {
    const channel = new Channel<InstallProgress>();
    channel.onmessage = onProgress;
    return commands.updateInstall(installIfBackupFails, channel);
  },
  restart: () => relaunch(),
};

let backend: UpdaterBackend = nativeUpdater;

onTestReset(() => setUpdaterBackend(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the real one. */
export function setUpdaterBackend(next: UpdaterBackend | undefined): void {
  backend = next ?? nativeUpdater;
}

export function updater(): UpdaterBackend {
  return backend;
}
