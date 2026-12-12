import { Anchor, Group, Indicator, Text, Tooltip } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { engineStatusLabel, useEngineStore } from "@/engine/engineStore";
import { VoiceDownloadStatus } from "@/features/blindfold/VoiceOffer";
import { UpdateNotice } from "@/features/updates/UpdateNotice";
import { useAppStore } from "./appStore";

const DOT: Record<string, string> = { ready: "teal", starting: "yellow", error: "red", idle: "gray" };

export function StatusBar() {
  const status = useEngineStore((s) => s.status);
  const info = useAppStore((s) => s.info);
  const label = engineStatusLabel(status);

  return (
    <Group justify="space-between" h="100%" px="sm" gap="xs" wrap="nowrap">
      <Group gap={8} wrap="nowrap" miw={0}>
        <Indicator
          color={DOT[status.kind]}
          size={8}
          position="middle-center"
          processing={status.kind === "starting"}
        >
          <span />
        </Indicator>
        <Tooltip label={label} disabled={label.length < 60}>
          <Text size="xs" truncate data-testid="engine-status">
            {label}
          </Text>
        </Tooltip>
      </Group>
      <Group gap="md" wrap="nowrap">
        <UpdateNotice />
        <VoiceDownloadStatus />
        {info && (
          <Text size="xs" c="dimmed" data-testid="app-version" style={{ whiteSpace: "nowrap" }}>
            Data schema v{info.database.schemaVersion} · v{info.version}
          </Text>
        )}
        {/* What the app is built from and ships, with licences (CC BY-SA asks for the credit to be reachable). */}
        <Anchor
          component={Link}
          to="/credits"
          size="xs"
          c="dimmed"
          underline="hover"
          data-testid="link-credits"
          style={{ whiteSpace: "nowrap" }}
        >
          Credits
        </Anchor>
      </Group>
    </Group>
  );
}
