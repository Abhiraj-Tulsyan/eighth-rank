import { Group, Select, Text, UnstyledButton } from "@mantine/core";
import { useEffect, useState } from "react";
import { errorMessage } from "@/engine/engineService";
import { currentFen, type Game, newGame, outcomeOf } from "@/features/game/game";
import { type HumanMove, humanMoves, MAIA_RATINGS } from "@/features/play/maia";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { lineToSan } from "./analysis";
import classes from "./HumanMoves.module.css";

/** Stepping quickly through a game asks only where it stops. */
const PAUSE_MS = 120;
const ROWS = 3;

const percent = (chance: number) => (chance < 0.005 ? "<1%" : `${Math.round(chance * 100)}%`);

/** The likeliest moves; a less likely `next` (the move played here) takes the last row. */
function rows(moves: readonly HumanMove[], next: string | undefined): HumanMove[] {
  const played = moves.findIndex((m) => m.uci === next);
  const last = played >= ROWS ? played : ROWS - 1;
  return [...moves.slice(0, ROWS - 1), ...moves.slice(last, last + 1)];
}

/**
 * What players of a chosen rating would play here: Maia's estimate, not a
 * count of games, and no judgement (Stockfish's lines judge). Only on the
 * analysis board: in a game it would be a hint.
 */
export function HumanMoves({
  game,
  next,
  onPlay,
  phone = false,
}: {
  /** The line on the board, up to the position shown. */
  game: Game;
  /** The move played from here (UCI), if there is one. */
  next: string | undefined;
  onPlay(uci: string): void;
  /** One short row, under the moves. */
  phone?: boolean;
}) {
  const rating = useSettingsStore((s) => s.settings.humanMovesRating);
  const update = useSettingsStore((s) => s.update);
  const [answer, setAnswer] = useState<{ key: string; moves?: HumanMove[]; error?: string } | null>(null);
  const fen = currentFen(game);
  const key = `${rating} ${game.startFen} ${game.moves.map((m) => m.uci).join(" ")}`;
  // Of the position alone: a recorded game can go on after a fifth repetition, and so can this board.
  const over = outcomeOf(newGame(fen), "fide") !== null;
  useEffect(() => {
    if (over) return;
    let wanted = true;
    const timer = setTimeout(() => {
      humanMoves(game, game.moves.length, rating).then(
        (moves) => wanted && setAnswer({ key, moves }),
        (err) => wanted && setAnswer({ key, error: errorMessage(err) }),
      );
    }, PAUSE_MS);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [game, rating, key, over]);
  // Never another position's moves, nor another rating's.
  const now = !over && answer?.key === key ? answer : null;

  return (
    <div className={classes.box} data-phone={phone || undefined} data-testid="human-moves">
      <Group gap={6} wrap="nowrap" className={classes.head}>
        <Text size="xs" fw={600} c="dimmed" className={classes.title}>
          Players rated
        </Text>
        <Select
          aria-label="Players rated"
          size="xs"
          className={classes.rating}
          classNames={{ input: classes.ratingInput }}
          rightSectionWidth={20}
          data={MAIA_RATINGS.map(String)}
          value={String(rating)}
          onChange={(v) => v && void update("humanMovesRating", Number(v))}
          allowDeselect={false}
        />
        <Text size="xs" fw={600} c="dimmed" className={classes.play}>
          play
        </Text>
        <Text size="xs" c="dimmed" className={classes.source}>
          Maia's estimate
        </Text>
      </Group>
      <div className={classes.rows}>
        {over ? (
          <Text size="sm" c="dimmed">
            No moves: the game is over.
          </Text>
        ) : now?.error ? (
          <Text size="sm" c="red" lineClamp={2} className={classes.error}>
            {now.error}
          </Text>
        ) : (
          now?.moves &&
          rows(now.moves, next).map(({ uci, chance }) => (
            <UnstyledButton
              key={uci}
              className={classes.row}
              data-testid="human-move"
              data-played={uci === next || undefined}
              title="Play this move on the board"
              onClick={() => onPlay(uci)}
            >
              <span className={classes.san}>{lineToSan(fen, [uci])[0]}</span>
              <span className={classes.track}>
                <span className={classes.bar} style={{ width: `${chance * 100}%` }} />
              </span>
              <span className={classes.percent}>{percent(chance)}</span>
              <span className={classes.played}>{uci === next && "played"}</span>
            </UnstyledButton>
          ))
        )}
      </div>
    </div>
  );
}
