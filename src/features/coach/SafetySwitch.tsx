import { ActionIcon, Tooltip } from "@mantine/core";
import { IconShieldCheck } from "@tabler/icons-react";
import { useSettingsStore } from "@/features/settings/settingsStore";

/**
 * The safety view's one-click switch next to the board (a setting: it stays
 * as chosen, for every game and the analysis board).
 */
export function SafetySwitch() {
  const on = useSettingsStore((s) => s.settings.showSafetyView);
  const update = useSettingsStore((s) => s.update);
  return (
    <Tooltip
      // What a click does: "Safety view off" read like the state while the view was on.
      label={
        on
          ? "Turn the safety view off"
          : "Safety view: mark your pieces that can be taken for free, and show the opponent's threats"
      }
      openDelay={400}
      multiline
      w={240}
    >
      <ActionIcon
        variant={on ? "filled" : "default"}
        size="lg"
        aria-label="Safety view"
        aria-pressed={on}
        onClick={() => void update("showSafetyView", !on)}
      >
        <IconShieldCheck size={18} />
      </ActionIcon>
    </Tooltip>
  );
}
