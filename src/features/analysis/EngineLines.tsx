import { Badge, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { formatScore, type InfoLine } from "@/engine/uciInfo";
import { positionFromFen } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { lineToSan, numberLine, useAnalysisStore } from "./analysis";
import classes from "./EngineLines.module.css";

export interface EngineLinesProps {
  /** The position the lines are for (the live game position). */
  fen: string;
  /** The line open on the board, if any. */
  selected: number | null;
  onSelect(line: InfoLine): void;
  /** What a click on a line does, for the pointer's tooltip (default: shows it on the board). */
  lineTitle?: string;
}

/** The analysis engine's best lines for the current position, under its name. Click one to play it through on the board. */
export function EngineLines({
  fen,
  selected,
  onSelect,
  lineTitle = "Show this line on the board",
}: EngineLinesProps) {
  const { status, error, lines, finished, engineName } = useAnalysisStore();
  const current = useAnalysisStore((s) => s.fen === fen);
  const count = useSettingsStore((s) => s.settings.engineLineCount);
  const shown = current ? lines.slice(0, count) : [];
  const turn = positionFromFen(fen).turn;
  const depth = shown[0]?.depth;

  return (
    <div className={classes.box} data-testid="engine-lines">
      <Group justify="space-between" mb={4}>
        <Group gap={6} wrap="nowrap">
          <Text size="xs" fw={600} c="dimmed" tt="uppercase">
            Engine lines
          </Text>
          {engineName && (
            <Text size="xs" c="dimmed" data-testid="engine-name">
              · {engineName}
            </Text>
          )}
        </Group>
        <Group gap={6}>
          {status === "running" && !finished && <Loader size={10} />}
          {depth !== undefined && (
            <Text size="xs" c="dimmed" data-testid="engine-depth">
              depth {depth}
            </Text>
          )}
        </Group>
      </Group>
      {status === "error" ? (
        <Text size="sm" c="red">
          {error}
        </Text>
      ) : shown.length === 0 ? (
        <Text size="sm" c="dimmed">
          {finished ? "No moves: the game is over." : "Thinking…"}
        </Text>
      ) : (
        <Stack gap={2}>
          {shown.map((line) => (
            <UnstyledButton
              key={line.multipv}
              className={classes.line}
              data-selected={selected === line.multipv || undefined}
              data-testid="engine-line"
              onClick={() => onSelect(line)}
              title={lineTitle}
            >
              <Group gap={8} wrap="nowrap" align="flex-start">
                <Badge variant="light" color="gray" radius="sm" className={classes.score}>
                  {formatScore(line.score, turn)}
                </Badge>
                <Text size="sm" className={classes.moves}>
                  {numberLine(fen, lineToSan(fen, line.pv))}
                </Text>
              </Group>
            </UnstyledButton>
          ))}
        </Stack>
      )}
    </div>
  );
}
