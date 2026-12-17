import { Button, Group } from "@mantine/core";
import { IconHeart } from "@tabler/icons-react";
import { openLink, SUPPORT_URL } from "@/lib/links";
import { useOnlineStore } from "./onlineStore";

/** "Support 8th Rank": a donation helps raise a limit for everyone (it never lifts it for one person). */
export function DailyLimitActions() {
  const close = useOnlineStore((s) => s.closeDialog);
  return (
    <Group justify="center" gap="sm">
      <Button
        size="compact-sm"
        variant="light"
        leftSection={<IconHeart size={14} />}
        onClick={() => void openLink(SUPPORT_URL)}
        data-testid="online-full-support"
      >
        Support 8th Rank
      </Button>
      <Button size="compact-sm" variant="default" onClick={close}>
        Close
      </Button>
    </Group>
  );
}
