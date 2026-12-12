import { Alert, Badge, ScrollArea, Tabs, Text } from "@mantine/core";
import { ChampionshipGameView } from "./ChampionshipGameView";
import {
  type ChampionshipGame,
  isTiebreak,
  loadChampionships,
  type Match,
  matchLabel,
  surname,
} from "./championships";
import classes from "./LearnPage.module.css";
import { LearnShell, Loading, PanelHeader, ReplayBoard, START, useLoaded } from "./LearnShell";
import { type ChampionshipPart, useLearnStore } from "./learnStore";
import { scoreText } from "./rapidBlitz";
import { SwissPart } from "./SwissSection";

/** "Zukertort – Steinitz" */
const players = (g: ChampionshipGame) => `${surname(g.white)} – ${surname(g.black)}`;

/** The parts of Championships, as their tabs name them. */
export const CHAMPIONSHIP_PARTS: { value: ChampionshipPart; label: string }[] = [
  { value: "matches", label: "Matches" },
  { value: "rapid", label: "World Rapid" },
  { value: "blitz", label: "World Blitz" },
];

/** The tabs over the panel: World Championship matches, World Rapid, World Blitz. */
function PartTabs() {
  const part = useLearnStore((s) => s.championship);
  return (
    <Tabs
      value={part}
      onChange={(value) => value && useLearnStore.setState({ championship: value as ChampionshipPart })}
    >
      <Tabs.List aria-label="Championships" grow>
        {CHAMPIONSHIP_PARTS.map((p) => (
          <Tabs.Tab key={p.value} value={p.value} className={classes.tab}>
            {p.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs>
  );
}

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
                aria-label={`Game ${g.round}: ${players(g)}, ${scoreText(g.result)}${isTiebreak(match, g) ? ", tiebreak" : ""}`}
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
                <span className={classes.count}>{scoreText(g.result)}</span>
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </>
  );
}

/** "2026.11.24" without the unknown parts ("1886.01.??" → "1886.01"). */
const dateText = (date: string) => date.replace(/\.\?\?/g, "");

/** The World Championship matches: matches by year, their games, each game move by move. */
function MatchesPart() {
  const { data: matches, error } = useLoaded(loadChampionships);
  const { match: matchIndex, game: gameIndex } = useLearnStore();
  const match = matchIndex === null ? undefined : matches?.[matchIndex];
  const game = gameIndex === null ? undefined : match?.games[gameIndex];

  // Keyed, so another game starts at its first move.
  if (match && game) {
    return (
      <ChampionshipGameView
        key={`${matchIndex}/${gameIndex}`}
        game={game}
        title={`${players(game)} · ${scoreText(game.result)}`}
        detail={`Round ${game.round} · ${game.event} · ${game.site} · ${dateText(game.date)}`}
        backLabel="Back to the games"
        onBack={() => useLearnStore.setState({ game: null })}
      />
    );
  }
  return (
    <LearnShell board={<ReplayBoard game={START} ply={0} orientation="white" />}>
      <PartTabs />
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

/**
 * Championships: the World Championship matches, World Rapid and World Blitz,
 * each a tab over the panel, each keeping its place when another is shown.
 */
export function ChampionshipsSection() {
  const part = useLearnStore((s) => s.championship);
  if (part === "matches") return <MatchesPart />;
  return <SwissPart key={part} kind={part} tabs={<PartTabs />} />;
}
