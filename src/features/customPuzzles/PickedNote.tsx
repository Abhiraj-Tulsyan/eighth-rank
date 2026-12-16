import { Button, Group, Text } from "@mantine/core";
import { type PieceCode, pieceName } from "@/features/learn/vision/positionMemory";

/** While a palette piece is picked: what a click on the board does now, and Stop. */
export function PickedNote({ picked, onStop }: { picked: PieceCode; onStop(): void }) {
  return (
    <Group gap="xs" wrap="nowrap" data-testid="editor-picked">
      <Text size="sm" fw={600}>
        Clicks put a {pieceName(picked)} on the board (click it again to take it off).
      </Text>
      {/* Never squeezed by the sentence beside it (it read "Sto": #11). */}
      <Button size="compact-xs" variant="default" onClick={onStop} style={{ flexShrink: 0 }}>
        Stop
      </Button>
    </Group>
  );
}
