import { Group, SegmentedControl, Slider, Switch, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { ANDROID_DEPTH, MAX_ANALYSIS_DEPTH, useSettingsStore } from "@/features/settings/settingsStore";

import { MIN_JUDGE_DEPTH, moveFeedbackEnabled } from "./moveQuality";

export function useMoveFeedback() {
  return useSettingsStore((s) => moveFeedbackEnabled(s.settings));
}

export function MoveFeedbackSwitch() {
  const { settings, update } = useSettingsStore();
  const shallow = settings.analysisDepth < MIN_JUDGE_DEPTH;
  return (
    <Switch
      label="Move feedback"
      disabled={shallow}
      description={shallow ? `Requires depth ${MIN_JUDGE_DEPTH} or higher` : undefined}
      checked={moveFeedbackEnabled(settings)}
      onChange={(e) => void update("showMoveFeedback", e.currentTarget.checked)}
    />
  );
}

/** Depth and number of lines: shared by the Play page's and the analysis board's settings. */
export function EngineSettingsFields({
  linesDisabled = false,
  phone = false,
}: {
  linesDisabled?: boolean;
  phone?: boolean;
}) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  // The slider moves freely; the analysis restarts only when it is let go.
  const [depth, setDepth] = useState(settings.analysisDepth);
  useEffect(() => setDepth(settings.analysisDepth), [settings.analysisDepth]);
  return (
    <>
      <div>
        <Group justify={phone ? "flex-start" : "space-between"} gap={phone ? 6 : undefined} mb={4}>
          <Text size="xs" c="dimmed" id="depth-label">
            Depth
          </Text>
          <Text size="xs" fw={600} data-testid="depth-value">
            {depth}
          </Text>
        </Group>
        <Slider
          aria-labelledby="depth-label"
          min={5}
          max={phone ? ANDROID_DEPTH.max : MAX_ANALYSIS_DEPTH}
          step={1}
          value={depth}
          onChange={setDepth}
          onChangeEnd={(v) => void update("analysisDepth", v)}
          marks={phone ? [{ value: 10 }] : [{ value: 10 }, { value: 20 }]}
          label={null}
        />
      </div>
      <div data-phone-lines={phone || undefined}>
        <Text size="xs" c="dimmed" mb={4} id="line-count-label">
          Number of lines
        </Text>
        <SegmentedControl
          fullWidth
          size="xs"
          aria-labelledby="line-count-label"
          disabled={linesDisabled}
          value={String(settings.engineLineCount)}
          onChange={(v) => void update("engineLineCount", Number(v))}
          data={["1", "2", "3"]}
        />
      </div>
    </>
  );
}
