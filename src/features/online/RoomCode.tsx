import { Button, Group, Text } from "@mantine/core";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useState } from "react";
import { copyText } from "@/lib/clipboard";
import classes from "./Online.module.css";

export function RoomCode({
  code,
  prefix,
  onCopied,
}: {
  code: string;
  prefix: "online" | "session";
  onCopied?: (() => void) | undefined;
}) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const copy = () =>
    copyText(code).then(
      () => {
        setCopied("yes");
        onCopied?.();
      },
      () => setCopied("failed"),
    );

  return (
    <>
      <Group gap="sm" wrap="wrap">
        <span className={classes.code} data-testid={`${prefix}-code-text`}>
          {code}
        </span>
        <Button
          variant="default"
          leftSection={copied === "yes" ? <IconCheck size={16} /> : <IconCopy size={16} />}
          onClick={() => void copy()}
          data-testid={`${prefix}-copy-code`}
        >
          {copied === "yes" ? "Copied" : "Copy"}
        </Button>
      </Group>
      {copied === "failed" && (
        <Text size="xs" c="red">
          The code could not be copied. Select it and copy it by hand.
        </Text>
      )}
    </>
  );
}
