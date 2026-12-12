import { Group, NumberInput, Radio, SimpleGrid, Text } from "@mantine/core";
import {
  MAX_INCREMENT,
  MAX_MINUTES,
  MIN_MINUTES,
  parseTimeControl,
  sameTimeControl,
  TIME_PRESETS,
  type TimeControl,
  timeControlKind,
  timeControlName,
} from "@/features/game/clock";
import classes from "./FriendGameDialog.module.css";

export const CUSTOM = "custom";
export const NO_CLOCK = "none";

/** The tile chosen for a time control: a preset's name, "custom" or "none". */
export function choiceFor(control: TimeControl | null): string {
  if (!control) return NO_CLOCK;
  return TIME_PRESETS.some((p) => sameTimeControl(p, control)) ? timeControlName(control) : CUSTOM;
}

/** The time control a choice stands for: null for no clock, undefined while the custom one is not valid. */
export function controlFor(
  choice: string,
  minutes: number | string,
  increment: number | string,
): TimeControl | null | undefined {
  if (choice === NO_CLOCK) return null;
  if (choice === CUSTOM) return parseTimeControl({ minutes, increment });
  return TIME_PRESETS.find((p) => timeControlName(p) === choice);
}

export interface TimeControlTilesProps {
  choice: string;
  onChoice(choice: string): void;
  minutes: number | string;
  onMinutes(value: number | string): void;
  increment: number | string;
  onIncrement(value: number | string): void;
  /** Offer "No clock" (a game on this computer; online games always have a clock). */
  noClock: boolean;
  /** Ties the tiles to their label. */
  labelId: string;
  label: string;
}

/**
 * The time for each player: the common time controls as rectangles (name and
 * kind of game), "Custom" with minutes and seconds, and "No clock" where a
 * game may have none. Used by "Play a friend here" and "Play a friend online".
 */
export function TimeControlTiles(props: TimeControlTilesProps) {
  const { choice, minutes, increment } = props;
  const custom = parseTimeControl({ minutes, increment });
  const tile = (value: string, name: string, caption: string) => (
    <Radio.Card key={value} value={value} radius="sm" className={classes.tile}>
      <Text fw={700} className={classes.name}>
        {name}
      </Text>
      <Text size="xs" c="dimmed">
        {caption}
      </Text>
    </Radio.Card>
  );
  return (
    <div>
      <Text size="sm" fw={600} mb={6} id={props.labelId}>
        {props.label}
      </Text>
      <Radio.Group value={choice} onChange={props.onChoice} aria-labelledby={props.labelId}>
        <SimpleGrid cols={3} spacing="xs">
          {TIME_PRESETS.map((p) => tile(timeControlName(p), timeControlName(p), timeControlKind(p)))}
          {tile(CUSTOM, "Custom", "Your own")}
          {props.noClock && tile(NO_CLOCK, "No clock", "Take your time")}
        </SimpleGrid>
      </Radio.Group>
      <Text size="xs" c="dimmed" mt={6}>
        Minutes each + seconds added per move. The clocks start after White's first move.
      </Text>
      {choice === CUSTOM && (
        <Group grow mt="sm" align="flex-start">
          <NumberInput
            label="Minutes"
            min={MIN_MINUTES}
            max={MAX_MINUTES}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="strict"
            value={minutes}
            onChange={props.onMinutes}
            error={custom ? undefined : `${MIN_MINUTES}–${MAX_MINUTES}`}
          />
          <NumberInput
            label="Seconds per move"
            min={0}
            max={MAX_INCREMENT}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="strict"
            value={increment}
            onChange={props.onIncrement}
            error={custom ? undefined : `0–${MAX_INCREMENT}`}
          />
        </Group>
      )}
    </div>
  );
}
