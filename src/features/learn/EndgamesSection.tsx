import { Alert, Badge, Button, Group, Loader, ScrollArea, Text } from "@mantine/core";
import { IconChartLine, IconPlayerTrackNext, IconRefresh } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { errorMessage } from "@/engine/engineService";
import { createTransport } from "@/engine/engineStore";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  checkedColor,
  currentFen,
  legalDests,
  needsPromotion,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import {
  computerReply,
  computerToMove,
  describeVerdict,
  type EndgameSession,
  learnerMoves,
  learnerToMove,
  verdict,
} from "./endgameSession";
import { ENDGAMES, type EndgameGoal } from "./endgames";
import classes from "./LearnPage.module.css";
import { FlipButton, LearnShell, PanelHeader, useBoardSide, useOpenInAnalysis } from "./LearnShell";
import { bundledEngine, LearnEngine, usePauseWhenHidden } from "./learnEngine";
import { useLearnStore } from "./learnStore";

function goalLabel(goal: EndgameGoal): string {
  switch (goal.kind) {
    case "mate":
      return "Checkmate";
    case "win":
      return "Win";
    case "promotion":
      return "Promote";
    case "draw":
      return `Draw · ${goal.moves} moves`;
  }
}

function GoalBadge({ goal }: { goal: EndgameGoal }) {
  return (
    <Badge
      variant="light"
      color={goal.kind === "draw" ? "gray" : "teal"}
      size="sm"
      style={{ flexShrink: 0 }}
      data-testid="endgame-goal"
    >
      {goalLabel(goal)}
    </Badge>
  );
}

function EndgameList() {
  return (
    <LearnShell>
      <ScrollArea className={classes.scroll} type="auto">
        <ul className={classes.list} aria-label="Endgame positions">
          {ENDGAMES.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                className={classes.row}
                aria-label={e.name}
                onClick={() => useLearnStore.getState().playEndgame(e.id)}
              >
                <span className={classes.rowText}>{e.name}</span>
                <GoalBadge goal={e.goal} />
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </LearnShell>
  );
}

function EndgamePlay({ session }: { session: EndgameSession }) {
  const { position, game } = session;
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const [thinking, setThinking] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const [sync, setSync] = useState(0);
  const { side, flip } = useBoardSide(position.learner, position.id);
  const openInAnalysis = useOpenInAnalysis();
  const engine = useRef<LearnEngine | null>(null);

  // The computer's own engine while a position is open (kept for Next position and Restart).
  useEffect(() => {
    const e = new LearnEngine({
      engine: () => bundledEngine(useAppStore.getState().engines),
      createTransport,
    });
    engine.current = e;
    return () => {
      engine.current = null;
      void e.close();
    };
  }, []);
  usePauseWhenHidden(engine);

  // A fresh start (a position, Restart, Next position): the engine forgets the last one.
  useEffect(() => {
    if (session.game.moves.length === 0) void engine.current?.newGame().catch(() => undefined);
  }, [session]);

  // The computer replies whenever it is its move. A late reply to a position
  // that was restarted or left in the meantime is dropped.
  useEffect(() => {
    const e = engine.current;
    if (!e || !computerToMove(session)) return;
    let current = true;
    setThinking(true);
    computerReply(session, e)
      .then(
        (next) => useLearnStore.getState().advanceEndgame(session, next),
        (err: unknown) => {
          if (current) setEngineError(errorMessage(err));
        },
      )
      .finally(() => {
        if (current) setThinking(false);
      });
    return () => {
      current = false;
      setThinking(false);
      setEngineError(null);
      void e.stop();
    };
  }, [session]);

  useMoveSounds(game);

  const fen = currentFen(game);
  const pos = positionFromFen(fen);
  const last = game.moves.at(-1);
  const yours = learnerToMove(session);
  const result = verdict(session);

  const onMove = (from: SquareName, to: SquareName) => {
    if (needsPromotion(pos, from, to)) {
      setPromotion({ from, to });
      return;
    }
    if (!useLearnStore.getState().endgameMove(from, to)) setSync((n) => n + 1);
  };

  return (
    <LearnShell
      board={
        <Board
          fen={fen}
          orientation={side}
          turnColor={pos.turn}
          dests={yours ? legalDests(pos) : new Map()}
          lastMove={last ? [last.from, last.to] : undefined}
          check={checkedColor(pos)}
          coordinates={coordinates}
          interactive={yours}
          syncToken={sync}
          onMove={onMove}
        />
      }
      controls={<FlipButton onFlip={flip} />}
      heading={
        <PanelHeader
          title={
            <Group gap="xs" wrap="nowrap">
              <Text size="sm" fw={600} data-testid="endgame-name">
                {position.name}
              </Text>
              <GoalBadge goal={position.goal} />
            </Group>
          }
          backLabel="Back to the endgames"
          onBack={() => useLearnStore.getState().playEndgame(null)}
          right={
            position.goal.kind === "draw" && result.status === "playing" ? (
              <Text size="sm" className={classes.count} data-testid="endgame-moves">
                {learnerMoves(session)} / {position.goal.moves}
              </Text>
            ) : undefined
          }
        />
      }
    >
      {result.status !== "playing" && (
        <Alert
          color={result.status === "success" ? "teal" : "red"}
          variant="light"
          m="xs"
          py="xs"
          data-testid="endgame-status"
          data-status={result.status}
        >
          <Text size="sm" fw={600}>
            {result.status === "success" ? "Goal reached" : "Not this time"} · {describeVerdict(result)}
          </Text>
        </Alert>
      )}
      {engineError && (
        <Alert color="red" variant="light" m="xs" py="xs">
          The computer could not move: {engineError}
        </Alert>
      )}
      {thinking && !engineError && (
        <Group gap="xs" className={classes.status}>
          <Loader size="xs" />
          <Text size="sm" c="dimmed">
            Computer is thinking…
          </Text>
        </Group>
      )}
      <MoveList game={game} />
      <Group gap="xs" grow preventGrowOverflow={false} className={classes.actions}>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconRefresh size={14} />}
          onClick={() => useLearnStore.getState().playEndgame(position.id)}
        >
          Restart
        </Button>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconChartLine size={14} />}
          onClick={() => openInAnalysis(game, game.moves.length, side)}
        >
          Analyse
        </Button>
        <Button
          size="xs"
          leftSection={<IconPlayerTrackNext size={14} />}
          onClick={() => useLearnStore.getState().nextEndgame()}
        >
          Next position
        </Button>
      </Group>
      <PromotionDialog
        opened={promotion !== null}
        color={position.learner}
        onChoose={(role) => {
          if (promotion && !useLearnStore.getState().endgameMove(promotion.from, promotion.to, role)) {
            setSync((n) => n + 1);
          }
          setPromotion(null);
        }}
        onCancel={() => {
          setPromotion(null);
          setSync((n) => n + 1);
        }}
      />
    </LearnShell>
  );
}

/** Endgames: standard positions to play out against the computer. */
export function EndgamesSection() {
  const session = useLearnStore((s) => s.endgame);
  if (!session) return <EndgameList />;
  return <EndgamePlay session={session} />;
}
