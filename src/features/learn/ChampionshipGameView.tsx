import { Button, Stack, Text } from "@mantine/core";
import { IconChartLine } from "@tabler/icons-react";
import { type ReactNode, useMemo, useState } from "react";
import type { Color } from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { type ChampionshipGame, championshipGame } from "./championships";
import classes from "./LearnPage.module.css";
import {
  LearnShell,
  PanelHeader,
  ReplayBoard,
  StepControls,
  useOpenInAnalysis,
  useStepKeys,
} from "./LearnShell";

/**
 * A championship game move by move: the board, the moves, and Analyse. Used
 * by the matches and by World Rapid and World Blitz.
 */
export function ChampionshipGameView({
  game,
  title,
  detail,
  backLabel,
  onBack,
}: {
  game: ChampionshipGame;
  title: ReactNode;
  detail: ReactNode;
  backLabel: string;
  onBack(): void;
}) {
  const moves = useMemo(() => championshipGame(game), [game]);
  const [ply, setPly] = useState(0);
  const [orientation, setOrientation] = useState<Color>("white");
  const openInAnalysis = useOpenInAnalysis();
  useStepKeys(true, ply, moves.moves.length, setPly);

  return (
    <LearnShell
      board={<ReplayBoard game={moves} ply={ply} orientation={orientation} />}
      controls={
        <StepControls
          ply={ply}
          total={moves.moves.length}
          onPly={setPly}
          onFlip={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
        />
      }
    >
      <PanelHeader
        title={
          <Stack gap={0}>
            <Text size="sm" fw={600} data-testid="wcc-game">
              {title}
            </Text>
            <Text size="xs" c="dimmed" data-testid="wcc-game-detail">
              {detail}
            </Text>
          </Stack>
        }
        backLabel={backLabel}
        onBack={onBack}
      />
      <MoveList game={moves} shownPly={ply - 1} onSelect={(p) => setPly(p + 1)} />
      <Stack gap="xs" className={classes.actions}>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconChartLine size={14} />}
          onClick={() => openInAnalysis(moves, ply, orientation)}
        >
          Analyse
        </Button>
      </Stack>
    </LearnShell>
  );
}
