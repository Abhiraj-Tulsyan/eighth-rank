import { Button } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useUpdateStore } from "./updateStore";

/**
 * In the status bar when the start-up check found a newer version: opens
 * Settings → Updates. A required one, confirmed, says so while the app waits
 * for a game to end before it blocks.
 */
export function UpdateNotice() {
  const notice = useUpdateStore((s) => s.notice);
  const dismiss = useUpdateStore((s) => s.dismissNotice);
  // Confirmed and waiting for the game to end (then it blocks the app).
  const required = useUpdateStore(
    (s) => s.required.kind === "ready" && s.required.update.version === s.notice,
  );
  const navigate = useNavigate();
  if (!notice) return null;
  return (
    <Button
      size="compact-xs"
      variant="subtle"
      leftSection={<IconDownload size={12} />}
      data-testid="update-notice"
      onClick={() => {
        dismiss();
        void navigate({ to: "/settings", hash: "updates" });
      }}
    >
      {required ? `Version ${notice} is required` : `Version ${notice} is available`}
    </Button>
  );
}
