import { invoke } from "@tauri-apps/api/core";
import { nativeOnline, type OnlineBackend } from "@/features/online/backend";

export type UpdateStatus = "current" | "available" | "preview";
// Rust disables both send commands in Android debug builds (offline.rs).
export const directReports =
  import.meta.env.VITE_ANDROID_RELEASE === "1" && import.meta.env.VITE_ANDROID_LOCAL !== "1";

export async function requestUpdate(
  install: boolean,
  blocked: () => boolean,
  query = (apply: boolean) => invoke<UpdateStatus>("play_update", { install: apply }),
): Promise<UpdateStatus> {
  if (install && blocked()) return "available";
  const status = await query(false);
  // Recheck after the store round trip. The user may have joined a game.
  if (!install || status !== "available" || blocked()) return status;
  return query(true);
}

export function phoneOnline(
  base: OnlineBackend = nativeOnline,
  permission = () => invoke<void>("call_permission"),
): OnlineBackend {
  return {
    ...base,
    async call(id, action) {
      if (action === "talk" || action === "accept" || action === "voiceOn") await permission();
      return base.call(id, action);
    },
  };
}
