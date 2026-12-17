/**
 * "Review this game": the moments that cost you most in the game just
 * played, each with why, and the question "Make puzzles from these?" with a
 * tick box for each moment that makes a good puzzle.
 */
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Paper,
  Progress,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import { IconCheck, IconPuzzle } from "@tabler/icons-react";
import { QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { MiniBoard } from "./MiniBoard";
import classes from "./MyPuzzles.module.css";
import type { Moment } from "./review";
import { useReviewStore } from "./reviewStore";
import { puzzleTitle } from "./session";

function MomentCard({ moment, you, phone }: { moment: Moment; you: "white" | "black"; phone: boolean }) {
  const chosen = useReviewStore((s) => s.chosen.includes(moment.ply));
  const toggle = useReviewStore((s) => s.toggle);
  const locked = useReviewStore((s) => s.phase !== "ready");
  const label = QUALITY_LABEL[moment.quality];
  const title = `${moment.moveNumber} ${moment.move.san}`;
  return (
    <Paper withBorder p="sm" radius="md" data-testid="review-moment" data-ply={moment.ply}>
      <Group wrap="nowrap" align="flex-start" gap={phone ? "xs" : "md"}>
        <MiniBoard
          size={phone ? 104 : 148}
          fen={moment.fen}
          orientation={you}
          lastMove={moment.lastMove?.uci}
          arrow={moment.move.uci}
          label={`The position before ${title}, your move drawn as a red arrow`}
        />
        <Stack gap={6} className={classes.momentText}>
          <Group gap={phone ? 4 : "xs"} wrap={phone ? "wrap" : "nowrap"}>
            <Text fw={700}>
              {title}
              {label.symbol.startsWith("?") ? label.symbol : ""}
            </Text>
            <Badge variant="light" color={label.color} size="sm">
              {label.word}
            </Badge>
          </Group>
          <Text size="sm" data-testid="review-explanation">
            {moment.explanation.text}
          </Text>
          {!phone &&
            (moment.puzzle ? (
              <Checkbox
                mt={4}
                checked={chosen}
                disabled={locked}
                onChange={() => toggle(moment.ply)}
                label={`Make a puzzle: ${puzzleTitle(moment.puzzle.kind, moment.theme)}`}
              />
            ) : (
              <Text size="xs" c="dimmed">
                No puzzle from this one: {moment.noPuzzleReason?.replace(/^./, (c) => c.toLowerCase())}
              </Text>
            ))}
        </Stack>
      </Group>
    </Paper>
  );
}

function savedText(added: number, again: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} ${added === 1 ? "puzzle" : "puzzles"} saved`);
  if (again > 0)
    parts.push(
      `${again} ${again === 1 ? "was" : "were"} already in your puzzles (made again: ${again === 1 ? "it comes" : "they come"} back today, from the start)`,
    );
  return `${parts.join("; ")}. Find them in Puzzles → My puzzles.`;
}

export function GameReview({
  onOpenMyPuzzles,
  phone = false,
}: { phone: true; onOpenMyPuzzles?: never } | { phone?: false; onOpenMyPuzzles(): void }) {
  const review = useReviewStore();
  const offer = useSettingsStore((s) => s.settings.reviewOfferAfterGame);
  const update = useSettingsStore((s) => s.update);
  const { phase, progress, moments, chosen, error, saved, you } = review;
  const withPuzzle = moments.filter((m) => m.puzzle).length;
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <Modal
      opened={phase !== "closed"}
      onClose={review.close}
      title="Review of your game"
      size={620}
      centered
      classNames={{ title: classes.reviewTitle }}
    >
      <Stack gap="md" data-testid="game-review" data-phase={phase}>
        {phase === "analysing" && (
          <Stack gap={6}>
            <Text size="sm">
              {progress?.stage === "moments"
                ? "Looking closer at the moments that mattered…"
                : "Looking at every move of the game…"}
            </Text>
            <Progress
              value={progress?.stage === "moments" ? 100 : percent}
              animated={progress?.stage === "moments"}
              aria-label="Review progress"
            />
            {progress?.stage === "positions" && (
              <Text size="xs" c="dimmed">
                Position {progress.done} of {progress.total}
              </Text>
            )}
          </Stack>
        )}

        {phase === "error" && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}

        {phase !== "analysing" && phase !== "error" && (
          <>
            {moments.length === 0 ? (
              <Text data-testid="review-none">
                No turning points: none of your moves was a clear mistake. Well played!
              </Text>
            ) : (
              <>
                <Text size="sm" c="dimmed">
                  {moments.length === 1
                    ? "The moment that cost you most:"
                    : `The ${moments.length} moments that cost you most:`}
                </Text>
                <Stack gap="sm">
                  {moments.map((m) => (
                    <MomentCard key={m.ply} moment={m} you={you} phone={phone} />
                  ))}
                </Stack>
              </>
            )}

            {error && (
              <Alert color="red" variant="light">
                {error}
              </Alert>
            )}

            {!phone && phase === "saved" && saved ? (
              <>
                <Alert color="teal" variant="light" icon={<IconCheck size={18} />} data-testid="review-saved">
                  {savedText(saved.added, saved.again)}
                </Alert>
                <Group justify="flex-end">
                  <Button variant="default" onClick={review.close}>
                    Close
                  </Button>
                  <Button leftSection={<IconPuzzle size={16} />} onClick={onOpenMyPuzzles}>
                    Open My puzzles
                  </Button>
                </Group>
              </>
            ) : !phone && withPuzzle > 0 ? (
              <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>Make puzzles from these?</Text>
                <Group gap="xs" wrap="nowrap">
                  <Button variant="default" onClick={review.close}>
                    Not now
                  </Button>
                  <Button
                    leftSection={<IconPuzzle size={16} />}
                    disabled={chosen.length === 0}
                    loading={phase === "saving"}
                    onClick={() => void review.save()}
                  >
                    {chosen.length === 1 ? "Save 1 puzzle" : `Save ${chosen.length} puzzles`}
                  </Button>
                </Group>
              </Group>
            ) : (
              <Group justify="flex-end">
                <Button variant="default" onClick={review.close}>
                  Close
                </Button>
              </Group>
            )}
          </>
        )}

        {!phone && (
          <Switch
            size="xs"
            label="Offer this after every game against the computer"
            checked={offer}
            onChange={(e) => void update("reviewOfferAfterGame", e.currentTarget.checked)}
          />
        )}
      </Stack>
    </Modal>
  );
}
