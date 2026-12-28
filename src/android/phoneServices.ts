import { Channel, invoke } from "@tauri-apps/api/core";
import { nativeOnline, type OnlineBackend } from "@/features/online/backend";
import { canCommunicate, lockedMessage } from "@/lib/family";

export type UpdateStatus = "current" | "available" | "preview";
// Rust disables both send commands in Android debug builds (offline.rs).
export const directReports =
  import.meta.env.VITE_ANDROID_RELEASE === "1" && import.meta.env.VITE_ANDROID_LOCAL !== "1";

/** `progress`: the percentage downloaded, 100 once Android has the file, 101 once it has a question. */
export const androidUpdate =
  (progress: (percent: number) => void = () => {}) =>
  (install: boolean) =>
    invoke<UpdateStatus>("android_update", { install, onProgress: new Channel(progress) });

export async function requestUpdate(
  install: boolean,
  blocked: () => boolean,
  query = androidUpdate(),
): Promise<UpdateStatus> {
  if (install && blocked()) return "available";
  const status = await query(false);
  // Recheck after the GitHub check. The user may have joined a game.
  if (!install || status !== "available" || blocked()) return status;
  return query(true);
}

export function phoneOnline(
  base: OnlineBackend = nativeOnline,
  permission = () => invoke<void>("call_permission"),
  allowed = canCommunicate,
): OnlineBackend {
  return {
    ...base,
    async chat(id, action) {
      if (!allowed() && (action === "invite" || action === "accept")) throw Error(lockedMessage);
      return base.chat(id, action);
    },
    async send(id, message) {
      if (message.type === "chat" && !allowed()) throw Error(lockedMessage);
      return base.send(id, message);
    },
    async call(id, action) {
      if (action === "talk" || action === "accept" || action === "voiceOn") {
        if (!allowed()) throw Error(lockedMessage);
        await permission();
        if (!allowed()) throw Error(lockedMessage);
      }
      return base.call(id, action);
    },
  };
}
