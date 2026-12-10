import { useMantineColorScheme } from "@mantine/core";
import { useEffect } from "react";
import { useSettingsStore } from "@/features/settings/settingsStore";

/** Applies the stored colour-scheme setting to Mantine. */
export function ColorSchemeSync() {
  const scheme = useSettingsStore((s) => s.settings.colorScheme);
  const { setColorScheme } = useMantineColorScheme();
  useEffect(() => {
    setColorScheme(scheme);
  }, [scheme, setColorScheme]);
  return null;
}
