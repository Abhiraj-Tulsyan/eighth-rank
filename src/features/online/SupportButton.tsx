import { Button } from "@mantine/core";
import { IconHeart } from "@tabler/icons-react";
import { openLink, SUPPORT_URL } from "@/lib/links";

/** "Support 8th Rank": a donation helps raise a limit for everyone (it never lifts it for one person). */
export function SupportButton({ testId }: { testId: string }) {
  return (
    <Button
      size="compact-sm"
      variant="light"
      leftSection={<IconHeart size={14} />}
      onClick={() => void openLink(SUPPORT_URL)}
      data-testid={testId}
    >
      Support 8th Rank
    </Button>
  );
}
