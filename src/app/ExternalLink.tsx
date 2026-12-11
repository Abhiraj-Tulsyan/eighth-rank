import { Anchor, Text } from "@mantine/core";
import { IconExternalLink } from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { openLink } from "@/lib/links";

/**
 * A link that opens one of 8th Rank's web pages in the browser (src/lib/links.ts).
 * The window itself never navigates away.
 */
export function ExternalLink({
  url,
  children,
  testId,
  size = "sm",
}: {
  url: string;
  children: ReactNode;
  testId?: string;
  size?: "xs" | "sm";
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Anchor
        href={url}
        size={size}
        data-testid={testId}
        title={url}
        onClick={(event) => {
          event.preventDefault();
          setError(null);
          openLink(url).catch((err: unknown) => {
            const message =
              typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
            setError(`The browser could not be opened (${message}). The address is ${url}`);
          });
        }}
      >
        {children}
        <IconExternalLink size={12} style={{ marginLeft: 3, verticalAlign: "-1px" }} aria-hidden />
      </Anchor>
      {error && (
        <Text size="xs" c="dimmed" role="status">
          {error}
        </Text>
      )}
    </>
  );
}
