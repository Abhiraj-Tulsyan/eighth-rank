import { TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { commands } from "@/lib/bindings";
import { cleanName, MAX_NAME_CHARS } from "./playerName";
import { useSettingsStore } from "./settingsStore";

/** What can be typed: at most 20 characters (code points, as the name counts them). */
export const typedName = (value: string): string => [...value].slice(0, MAX_NAME_CHARS).join("");

/**
 * Saves your name, cleaned as friends see it ("": none), and tells every
 * online game running (Rust sends it to each friend whose app takes names).
 * False when the setting could not be saved.
 */
export async function savePlayerName(raw: string): Promise<boolean> {
  const name = cleanName(raw) ?? "";
  const { settings, update } = useSettingsStore.getState();
  if (name === settings.playerName) return true;
  if (!(await update("playerName", name))) return false;
  // Games that are not running get it when they start (Rust reads the setting then).
  await commands.onlineMyName(name === "" ? null : name).catch(() => undefined);
  return true;
}

/** Settings → General → Your name: saved when the field is left or Enter is pressed. */
export function PlayerNameSetting() {
  const stored = useSettingsStore((s) => s.settings.playerName);
  const [draft, setDraft] = useState(stored);
  useEffect(() => setDraft(stored), [stored]);
  const save = () => {
    const name = cleanName(draft) ?? "";
    setDraft(name);
    void savePlayerName(name);
  };
  return (
    <TextInput
      label="Your name"
      description={`What your friends see when you play online. Up to ${MAX_NAME_CHARS} characters; left empty, they see "Friend".`}
      placeholder="Your name"
      maw={360}
      value={draft}
      onChange={(e) => setDraft(typedName(e.currentTarget.value))}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
      }}
      data-testid="settings-player-name"
    />
  );
}
