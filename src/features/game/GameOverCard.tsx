import { Button, CloseButton, Group, Paper, Text, Title } from "@mantine/core";
import { IconChartLine, IconListSearch, IconPlayerPlay, IconRefresh } from "@tabler/icons-react";
import classes from "./GameOverCard.module.css";
import { type Color, type GameOutcome, outcomeReason, resultOf, winnerOf } from "./game";

export interface GameOverText {
  title: string;
  reason: string;
  /** "win" / "loss" for the person against the computer, otherwise "neutral". */
  tone: "win" | "loss" | "neutral";
}

/** Who won and why, as the person reads it. */
export function gameOverText(
  outcome: GameOutcome,
  vsComputer: boolean,
  playerColor: Color,
  engineName: string,
): GameOverText {
  const winner = winnerOf(outcome);
  const result = resultOf(outcome).replace("1/2-1/2", "½-½");
  if (!vsComputer) {
    const title = winner === null ? "Draw" : `${winner === "white" ? "White" : "Black"} wins`;
    return { title, reason: `${outcomeReason(outcome)} · ${result}`, tone: "neutral" };
  }
  const youResigned = outcome.kind === "resignation" && outcome.winner !== playerColor;
  const reason = `${youResigned ? "You resigned" : outcomeReason(outcome)} · ${result}`;
  if (winner === null) return { title: "Draw", reason, tone: "neutral" };
  return winner === playerColor
    ? { title: "You won!", reason, tone: "win" }
    : { title: `${engineName} won`, reason, tone: "loss" };
}

export interface GameOverCardProps {
  text: GameOverText;
  /** On the free board: back to the start (Reset board). Against the computer, Play again takes its place. */
  onNewGame(): void;
  /** Only against the computer: a new game with the same choices, at once. */
  onPlayAgain?: () => void;
  /** The finished game on the analysis board. */
  onAnalyse(): void;
  /** Only after a game against the computer: its turning points, which can become puzzles. */
  onReview?: () => void;
  onClose(): void;
}

/** Shown over the board when the game ends: play again (or a new game), analyse it, or review it. */
export function GameOverCard({
  text,
  onNewGame,
  onPlayAgain,
  onAnalyse,
  onReview,
  onClose,
}: GameOverCardProps) {
  return (
    <Paper
      className={classes.card}
      data-tone={text.tone}
      shadow="xl"
      radius="md"
      p="lg"
      role="alertdialog"
      aria-labelledby="game-over-title"
      data-testid="game-over"
    >
      <CloseButton className={classes.close} size="sm" aria-label="Close" onClick={onClose} />
      <Title order={2} id="game-over-title" ta="center" className={classes.title}>
        {text.title}
      </Title>
      <Text ta="center" c="dimmed" mt={4}>
        {text.reason}
      </Text>
      <Group justify="center" mt="lg" gap="sm">
        {onPlayAgain ? (
          <Button leftSection={<IconPlayerPlay size={16} />} onClick={onPlayAgain}>
            Play again
          </Button>
        ) : (
          <Button leftSection={<IconRefresh size={16} />} onClick={onNewGame}>
            Reset board
          </Button>
        )}
        <Button variant="default" leftSection={<IconChartLine size={16} />} onClick={onAnalyse}>
          Analyse
        </Button>
      </Group>
      {onReview && (
        <Button
          fullWidth
          mt="sm"
          variant="light"
          leftSection={<IconListSearch size={16} />}
          onClick={onReview}
        >
          Review this game
        </Button>
      )}
    </Paper>
  );
}
