import { Badge, ThemeIcon } from "@mantine/core";
import { IconCheck, IconEqual, IconX } from "@tabler/icons-react";
import type { outcomeFor } from "./chesscomGames";

const LOOK = {
  won: { color: "green", label: "Won", Icon: IconCheck },
  lost: { color: "red", label: "Lost", Icon: IconX },
  drawn: { color: "gray", label: "Drawn", Icon: IconEqual },
} as const;

/**
 * "Won" (green), "Lost" (red) or "Drawn" (grey): how a game went for the account's player.
 * `iconOnly` shows just the tick, cross or equals sign (the phone's game list).
 */
export function OutcomeMark({
  outcome,
  size = "sm",
  iconOnly = false,
}: {
  outcome: ReturnType<typeof outcomeFor>;
  size?: "xs" | "sm";
  iconOnly?: boolean;
}) {
  if (!outcome) return null;
  const { color, label, Icon } = LOOK[outcome];
  if (iconOnly)
    return (
      <ThemeIcon
        size={26}
        radius="xl"
        variant="light"
        color={color}
        role="img"
        aria-label={label}
        data-testid="chesscom-outcome"
        data-outcome={outcome}
      >
        <Icon size={16} stroke={3} aria-hidden />
      </ThemeIcon>
    );
  return (
    <Badge
      size={size}
      variant="light"
      color={color}
      leftSection={<Icon size={12} stroke={2.5} aria-hidden />}
      data-testid="chesscom-outcome"
      data-outcome={outcome}
    >
      {label}
    </Badge>
  );
}
