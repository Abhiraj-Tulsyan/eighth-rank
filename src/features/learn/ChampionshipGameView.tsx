import { Button, Stack, Text } from "@mantine/core";
import { IconChartLine } from "@tabler/icons-react";
import { type ReactNode, useContext, useMemo, useState } from "react";
import type { Color } from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { PhoneMoveStrip } from "@/features/game/PhoneBoard";
import { type ChampionshipGame, championshipGame } from "./championships";
import classes from "./LearnPage.module.css";
import {
  LearnShell,
  PanelHeader,
  ReplayBoard,
  StepControls,
  TouchLessons,
  useOpenInAnalysis,
  useStepKeys,
} from "./LearnShell";
import { scoreText } from "./rapidBlitz";

/**
 * A championship game move by move: the board, the moves, and Analyse. Used
 * by the matches and by World Rapid and World Blitz.
 */
export function ChampionshipGameView({
  game,
  title,
  detail,
  phoneDetail,
  backLabel,
  onBack,
}: {
  game: ChampionshipGame;
  title: ReactNode;
  detail: ReactNode;
  phoneDetail: string;
  backLabel: string;
  onBack(): void;
}) {
  const moves = useMemo(() => championshipGame(game), [game]);
  const [ply, setPly] = useState(0);
  const [orientation, setOrientation] = useState<Color>("white");
  const openInAnalysis = useOpenInAnalysis();
  useStepKeys(true, ply, moves.moves.length, setPly);

  const phone = useContext(TouchLessons);
  const steps = (
    <StepControls
      ply={ply}
      total={moves.moves.length}
      onPly={setPly}
      onFlip={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
    />
  );
  return (
    <LearnShell
      board={<ReplayBoard game={moves} ply={ply} orientation={orientation} />}
      controls={phone ? <PhoneMoveStrip game={moves} ply={ply} onSelect={setPly} /> : steps}
      heading={
        <PanelHeader
          title={
            <Stack gap={0}>
              <Text size="sm" lineClamp={phone ? 2 : undefined} fw={600} data-testid="wcc-game">
                {title} · <span style={{ whiteSpace: "nowrap" }}>{scoreText(game.result)}</span>
              </Text>
              <Text size="xs" c="dimmed" data-testid="wcc-game-detail">
                {phone ? phoneDetail : detail}
              </Text>
            </Stack>
          }
          backLabel={backLabel}
          onBack={onBack}
        />
      }
    >
      {phone ? (
        <div className={classes.replaySteps}>{steps}</div>
      ) : (
        <MoveList game={moves} shownPly={ply - 1} onSelect={(p) => setPly(p + 1)} />
      )}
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
