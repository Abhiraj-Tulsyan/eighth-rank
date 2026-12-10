import { Group, SegmentedControl, Slider, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useSettingsStore } from "@/features/settings/settingsStore";

/** Depth and number of lines: shared by the Play page's and the analysis board's settings. */
export function EngineSettingsFields({ linesDisabled = false }: { linesDisabled?: boolean }) {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  // The slider moves freely; the analysis restarts only when it is let go.
  const [depth, setDepth] = useState(settings.analysisDepth);
  useEffect(() => setDepth(settings.analysisDepth), [settings.analysisDepth]);
  return (
    <>
      <div>
        <Group justify="space-between" mb={4}>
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
          max={40}
          step={1}
          value={depth}
          onChange={setDepth}
          onChangeEnd={(v) => void update("analysisDepth", v)}
          marks={[{ value: 10 }, { value: 20 }, { value: 30 }]}
          label={null}
        />
      </div>
      <div>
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
          data={["1", "2", "3", "4", "5"]}
        />
      </div>
    </>
  );
}
