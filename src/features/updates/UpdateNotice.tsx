import { Button } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useUpdateStore } from "./updateStore";

/** In the status bar when the start-up check found a newer version: opens Settings → About 8th Rank. */
export function UpdateNotice() {
  const notice = useUpdateStore((s) => s.notice);
  const dismiss = useUpdateStore((s) => s.dismissNotice);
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
        void navigate({ to: "/settings", hash: "about" });
      }}
    >
      Version {notice} is available
    </Button>
  );
}
