import { Button, Group, Modal, Text } from "@mantine/core";
import { type Color, PROMOTION_ROLES, type Role } from "@/features/game/game";

const GLYPHS: Record<Color, Partial<Record<Role, string>>> = {
  white: { queen: "♕", rook: "♖", bishop: "♗", knight: "♘" },
  black: { queen: "♛", rook: "♜", bishop: "♝", knight: "♞" },
};

const NAMES: Partial<Record<Role, string>> = {
  queen: "Queen",
  rook: "Rook",
  bishop: "Bishop",
  knight: "Knight",
};

export interface PromotionDialogProps {
  opened: boolean;
  color: Color;
  onChoose(role: Role): void;
  onCancel(): void;
}

export function PromotionDialog({ opened, color, onChoose, onCancel }: PromotionDialogProps) {
  return (
    <Modal opened={opened} onClose={onCancel} title="Promote pawn to…" centered size="auto">
      <Group gap="sm" justify="center">
        {PROMOTION_ROLES.map((role) => (
          <Button
            key={role}
            variant="default"
            size="xl"
            h="auto"
            py="xs"
            aria-label={`Promote to ${NAMES[role]?.toLowerCase()}`}
            onClick={() => onChoose(role)}
          >
            <div>
              <Text fz={40} lh={1}>
                {GLYPHS[color][role]}
              </Text>
              <Text size="xs" c="dimmed">
                {NAMES[role]}
              </Text>
            </div>
          </Button>
        ))}
      </Group>
    </Modal>
  );
}
