/**
 * In-app updates, the window's side (docs/architecture.md, "Updates"). Rust
 * does the work: `update_check` asks GitHub's latest.json for a newer version,
 * `update_download` downloads it and checks its signature, `update_back_up` backs up the database,
 * `update_install` puts it in place. A required update is confirmed genuine first by
 * `update_prepare` (docs/signing.md, "Required updates"); `update_quit`
 * closes the app. Restarting uses tauri-plugin-process.
 */
import { Channel } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  type AvailableUpdate_Serialize,
  commands,
  type DownloadProgress_Serialize,
  type InstalledUpdate_Serialize,
  type PreparedUpdate,
  type UpdateCheck_Serialize,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type UpdateCheck = UpdateCheck_Serialize;
export type AvailableUpdate = AvailableUpdate_Serialize;
export type DownloadProgress = DownloadProgress_Serialize;
/** `backupPath` is null when the person chose to install without the backup. */
export type InstalledUpdate = InstalledUpdate_Serialize;
/** A required update confirmed genuine: "downloaded" (and verified), or "published" (.deb and .rpm). */
export type { PreparedUpdate };

export interface UpdaterBackend {
  /** Asks GitHub for the newest version. Network trouble comes back as `unreachable`, not an error. */
  check(): Promise<UpdateCheck>;
  /**
   * The three steps of an update, in this order. Each names the version on screen, and fails with
   * the kind "superseded" once a check has found another one. This one downloads it and checks its
   * signature: kept for `install`.
   */
  download(version: string, onProgress: (step: DownloadProgress) => void): Promise<void>;
  /** Backs up the database. Fails with the kind "backup". */
  backUp(version: string): Promise<unknown>;
  /**
   * Puts it in place. Refused without a backup, unless `withoutBackup` (the person's choice after
   * being told it failed). On Windows the app closes.
   */
  install(version: string, withoutBackup: boolean): Promise<InstalledUpdate>;
  /** Closes the app and opens the newly installed version. */
  restart(): Promise<void>;
  /**
   * A required update found by the last check: confirms it is genuine before
   * the window blocks (downloads it and checks its signature, keeping the
   * download for `install`; a .deb or .rpm copy checks the signed version and
   * that the file is there). Fails when offline, when the download or the
   * signature fails, and for a build from source: the window then stays usable.
   */
  prepare(): Promise<PreparedUpdate>;
  /** "Quit" in the required-update window: closes 8th Rank. */
  quit(): Promise<void>;
}

export const nativeUpdater: UpdaterBackend = {
  check: () => commands.updateCheck(),
  async download(version, onProgress) {
    const channel = new Channel<DownloadProgress>();
    channel.onmessage = onProgress;
    await commands.updateDownload(version, channel);
  },
  backUp: (version) => commands.updateBackUp(version),
  install: (version, withoutBackup) => commands.updateInstall(version, withoutBackup),
  restart: () => relaunch(),
  prepare: () => commands.updatePrepare(),
  quit: async () => {
    await commands.updateQuit();
  },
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
