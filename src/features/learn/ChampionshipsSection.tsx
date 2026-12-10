import { Alert, Badge, Button, ScrollArea, Stack, Text } from "@mantine/core";
import { IconChartLine } from "@tabler/icons-react";
import { type ReactNode, useMemo, useState } from "react";
import type { Color } from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import {
  type ChampionshipGame,
  championshipGame,
  isTiebreak,
  loadChampionships,
  type Match,
  matchLabel,
  surname,
} from "./championships";
import classes from "./LearnPage.module.css";
import {
  LearnShell,
  Loading,
  PanelHeader,
  ReplayBoard,
  START,
  StepControls,
  useLoaded,
  useOpenInAnalysis,
  useStepKeys,
} from "./LearnShell";
import { useLearnStore } from "./learnStore";

/** "1-0", "0-1", "½-½" */
const score = (result: string) => (result === "1/2-1/2" ? "½-½" : result);

/** "Zukertort – Steinitz" */
const players = (g: ChampionshipGame) => `${surname(g.white)} – ${surname(g.black)}`;

function MatchList({ matches }: { matches: readonly Match[] }) {
  return (
    <ScrollArea className={classes.scroll} type="auto">
      <ul className={classes.list} aria-label="World Championship matches">
        {matches.map((m, index) => (
          <li key={`${m.year} ${m.title}`}>
            <button
              type="button"
              className={classes.row}
              aria-label={matchLabel(m)}
              onClick={() => useLearnStore.setState({ match: index, game: null })}
            >
              <span className={classes.rowText}>{matchLabel(m)}</span>
              <span className={classes.count}>{m.games.length}</span>
            </button>
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}

function GameList({ match }: { match: Match }) {
  return (
    <>
      <PanelHeader
        title={
          <Text size="sm" fw={600}>
            {matchLabel(match)}
          </Text>
        }
        backLabel="All matches"
        onBack={() => useLearnStore.setState({ match: null, game: null })}
      />
      <ScrollArea className={classes.scroll} type="auto">
        <ul className={classes.list} aria-label="Games">
          {match.games.map((g, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the games of a match never change order
            <li key={index}>
              <button
                type="button"
                className={classes.row}
                aria-label={`Game ${g.round}: ${players(g)}, ${score(g.result)}${isTiebreak(match, g) ? ", tiebreak" : ""}`}
                onClick={() => useLearnStore.setState({ game: index })}
              >
                <span className={classes.round}>{g.round}</span>
                <span className={classes.rowText}>
                  {players(g)}{" "}
                  {isTiebreak(match, g) && (
                    <Badge size="xs" variant="light" color="gray">
                      Tiebreak
                    </Badge>
                  )}
                </span>
                <span className={classes.count}>{score(g.result)}</span>
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </>
  );
}

function GameView({ game, tabs }: { game: ChampionshipGame; tabs: ReactNode }) {
  const moves = useMemo(() => championshipGame(game), [game]);
  const [ply, setPly] = useState(0);
  const [orientation, setOrientation] = useState<Color>("white");
  const openInAnalysis = useOpenInAnalysis();
  useStepKeys(true, ply, moves.moves.length, setPly);

  return (
    <LearnShell
      tabs={tabs}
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
              {players(game)} · {score(game.result)}
            </Text>
            <Text size="xs" c="dimmed">
              Round {game.round} · {game.event} · {game.site} · {game.date.replace(/\.\?\?/g, "")}
            </Text>
          </Stack>
        }
        backLabel="Back to the games"
        onBack={() => useLearnStore.setState({ game: null })}
      />
      <MoveList game={moves} shownPly={ply - 1} onSelect={(p) => setPly(p + 1)} />
      <Stack gap="xs" className={classes.actions}>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconChartLine size={14} />}
          onClick={() => openInAnalysis(moves, ply, orientation)}
        >
          Open in Analysis
        </Button>
      </Stack>
    </LearnShell>
  );
}

/** World Championship games: matches by year, their games, each game move by move. */
export function ChampionshipsSection({ tabs }: { tabs: ReactNode }) {
  const { data: matches, error } = useLoaded(loadChampionships);
  const { match: matchIndex, game: gameIndex } = useLearnStore();
  const match = matchIndex === null ? undefined : matches?.[matchIndex];
  const game = gameIndex === null ? undefined : match?.games[gameIndex];

  // Keyed, so another game starts at its first move.
  if (match && game) return <GameView key={`${matchIndex}/${gameIndex}`} game={game} tabs={tabs} />;
  return (
    <LearnShell tabs={tabs} board={<ReplayBoard game={START} ply={0} orientation="white" />}>
      {error && (
        <Alert color="red" variant="light" m="xs">
          The games could not be loaded: {error}
        </Alert>
      )}
      {!matches && !error && <Loading />}
      {matches && (match ? <GameList match={match} /> : <MatchList matches={matches} />)}
    </LearnShell>
  );
}
