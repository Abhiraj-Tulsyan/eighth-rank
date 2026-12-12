/**
 * Championships → World Rapid and World Blitz: the editions, a section's
 * rounds (or every game of a player), a round's boards, and a game move by
 * move. A section's games load when it is opened.
 */
import { Alert, CloseButton, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { type ReactNode, useMemo } from "react";
import { ChampionshipGameView } from "./ChampionshipGameView";
import classes from "./LearnPage.module.css";
import { LearnShell, Loading, PanelHeader, ReplayBoard, START, useLoaded } from "./LearnShell";
import { SWISS_START, type SwissPlace, useLearnStore } from "./learnStore";
import {
  GROUP_LABEL,
  KIND_LABEL,
  loadRapidBlitzIndex,
  playerGames,
  type SwissEdition,
  type SwissGame,
  type SwissKind,
  type SwissSection,
  type SwissSectionInfo,
  scoreText,
  sectionLabel,
  sectionLoader,
  shortName,
} from "./rapidBlitz";

/** "1,586" */
const count = (n: number) => n.toLocaleString("en-GB");

/** "Carlsen, M. – Nepomniachtchi, I." */
const pairing = (g: SwissGame) => `${shortName(g.white)} – ${shortName(g.black)}`;

/** "Round 5, board 1" */
const where = (g: SwissGame) => `${g.roundName}, board ${g.board}`;

function EditionList({ kind, editions }: { kind: SwissKind; editions: readonly SwissEdition[] }) {
  return (
    <ScrollArea className={classes.scroll} type="auto">
      <ul className={classes.list} aria-label={`${KIND_LABEL[kind]} editions`}>
        {editions.map((e) => {
          const sections = e.sections.filter((s) => s.kind === kind);
          if (sections.length === 0) return null;
          return (
            <li key={e.year}>
              <Text size="sm" fw={600} className={classes.groupTitle}>
                {e.year} · {e.site}
              </Text>
              <ul className={classes.subList}>
                {sections.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      className={classes.row}
                      aria-label={sectionLabel(e.year, s)}
                      onClick={() =>
                        useLearnStore.getState().swissTo(kind, { ...SWISS_START, section: s.id })
                      }
                    >
                      <span className={classes.rowText}>
                        {GROUP_LABEL[s.group]}
                        <Text span size="xs" c="dimmed" ml={8}>
                          {s.champion}
                        </Text>
                      </span>
                      <span className={classes.count}>{count(s.games)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <Text size="xs" c="dimmed" p="sm" data-testid="swiss-editions-note">
        The games of the official broadcasts, board by board, with the official results. Earlier editions are
        not in the app yet.
      </Text>
    </ScrollArea>
  );
}

/** One game in a list: board (or round and board), the players, the result. */
function GameRow({ game, withRound, onPick }: { game: SwissGame; withRound: boolean; onPick(): void }) {
  const result = scoreText(game.result);
  return (
    <li>
      <button
        type="button"
        className={classes.row}
        aria-label={`${withRound ? `${where(game)}: ` : `Board ${game.board}: `}${game.white} – ${game.black}, ${result}`}
        title={`${game.white} – ${game.black}`}
        onClick={onPick}
      >
        {!withRound && <span className={classes.round}>{game.board}</span>}
        <span className={classes.rowText}>
          {pairing(game)}
          {withRound && (
            <Text span size="xs" c="dimmed" display="block">
              {where(game)}
            </Text>
          )}
        </span>
        <span className={classes.count}>{result}</span>
      </button>
    </li>
  );
}

function SectionView({
  kind,
  year,
  section,
  place,
}: {
  kind: SwissKind;
  year: number;
  section: SwissSection;
  place: SwissPlace;
}) {
  const go = (to: Partial<SwissPlace>) => useLearnStore.getState().swissTo(kind, to);
  const found = useMemo(() => playerGames(section, place.query), [section, place.query]);
  const searching = place.query.trim().length > 0;
  const gameAt = (g: SwissGame) => {
    const round = section.rounds.findIndex((r) => r.name === g.roundName);
    return { round, index: section.rounds[round]?.games.indexOf(g) ?? -1 };
  };

  let list: ReactNode;
  if (searching) {
    list =
      found.length > 0 ? (
        <>
          <Text size="xs" c="dimmed" px="sm" pt="xs" data-testid="swiss-found">
            {found.length === 1 ? "1 game" : `${count(found.length)} games`}
          </Text>
          <ul className={classes.list} aria-label="Games of the player">
            {found.map((g) => (
              <GameRow
                key={`${g.roundName} ${g.board}`}
                game={g}
                withRound
                onPick={() => go({ game: gameAt(g) })}
              />
            ))}
          </ul>
        </>
      ) : (
        <Text size="sm" c="dimmed" ta="center" p="sm" data-testid="swiss-found">
          {place.query.trim().length < 2 ? "Type at least two letters of a name" : "No player of that name"}
        </Text>
      );
  } else {
    list = (
      <ul className={classes.list} aria-label="Rounds">
        {section.rounds.map((r, index) => (
          <li key={r.name}>
            <button
              type="button"
              className={classes.row}
              aria-label={`${r.name}, ${r.games.length === 1 ? "1 game" : `${r.games.length} games`}`}
              onClick={() => go({ round: index })}
            >
              <span className={classes.rowText}>{r.name}</span>
              <span className={classes.count}>{count(r.games.length)}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <PanelHeader
        title={
          <Stack gap={0}>
            <Text size="sm" fw={600} data-testid="swiss-section">
              {sectionLabel(year, section)}
            </Text>
            <Text size="xs" c="dimmed" data-testid="swiss-champion">
              Champion: {section.champion}
            </Text>
          </Stack>
        }
        backLabel="All editions"
        onBack={() => go(SWISS_START)}
      />
      <div className={classes.search}>
        <TextInput
          aria-label="Find a player"
          placeholder="Find a player"
          leftSection={<IconSearch size={16} />}
          value={place.query}
          onChange={(e) => go({ query: e.currentTarget.value })}
          rightSection={
            place.query ? (
              <CloseButton size="sm" aria-label="Clear search" onClick={() => go({ query: "" })} />
            ) : null
          }
        />
      </div>
      <ScrollArea className={classes.scroll} type="auto">
        {list}
      </ScrollArea>
    </>
  );
}

function RoundView({
  kind,
  year,
  section,
  round,
}: {
  kind: SwissKind;
  year: number;
  section: SwissSection;
  round: number;
}) {
  const shown = section.rounds[round];
  const go = (to: Partial<SwissPlace>) => useLearnStore.getState().swissTo(kind, to);
  if (!shown) return null;
  return (
    <>
      <PanelHeader
        title={
          <Stack gap={0}>
            <Text size="sm" fw={600} data-testid="swiss-round">
              {shown.name}
            </Text>
            <Text size="xs" c="dimmed">
              {sectionLabel(year, section)}
            </Text>
          </Stack>
        }
        backLabel="All rounds"
        onBack={() => go({ round: null })}
      />
      <ScrollArea className={classes.scroll} type="auto">
        <ul className={classes.list} aria-label="Boards">
          {shown.games.map((g, index) => (
            <GameRow key={g.board} game={g} withRound={false} onPick={() => go({ game: { round, index } })} />
          ))}
        </ul>
      </ScrollArea>
    </>
  );
}

/** A section once its games are loaded: its rounds (or a player's games), a round, or a game. */
function LoadedSection({
  kind,
  year,
  info,
  place,
  tabs,
}: {
  kind: SwissKind;
  year: number;
  info: SwissSectionInfo;
  place: SwissPlace;
  tabs: ReactNode;
}) {
  const { data: section, error } = useLoaded(sectionLoader(info));
  const game = place.game && section?.rounds[place.game.round]?.games[place.game.index];
  if (section && game) {
    return (
      <ChampionshipGameView
        key={`${info.id} ${game.roundName} ${game.board}`}
        game={game}
        title={`${game.white} – ${game.black} · ${scoreText(game.result)}`}
        detail={`${where(game)} · ${game.event} · ${game.site} · ${game.date}`}
        backLabel="Back to the games"
        onBack={() => useLearnStore.getState().swissTo(kind, { game: null })}
      />
    );
  }
  return (
    <LearnShell board={<ReplayBoard game={START} ply={0} orientation="white" />}>
      {tabs}
      {error && (
        <Alert color="red" variant="light" m="xs">
          The games could not be loaded: {error}
        </Alert>
      )}
      {!section && !error && <Loading />}
      {section &&
        (place.round !== null && !place.query.trim() ? (
          <RoundView kind={kind} year={year} section={section} round={place.round} />
        ) : (
          <SectionView kind={kind} year={year} section={section} place={place} />
        ))}
    </LearnShell>
  );
}

/** World Rapid or World Blitz: its editions, then a section, a round, a game. */
export function SwissPart({ kind, tabs }: { kind: SwissKind; tabs: ReactNode }) {
  const { data: index, error } = useLoaded(loadRapidBlitzIndex);
  const place = useLearnStore((s) => s.swiss[kind]);
  const edition = index?.editions.find((e) => e.sections.some((s) => s.id === place.section));
  const info = edition?.sections.find((s) => s.id === place.section);

  if (edition && info) {
    return (
      <LoadedSection key={info.id} kind={kind} year={edition.year} info={info} place={place} tabs={tabs} />
    );
  }
  return (
    <LearnShell board={<ReplayBoard game={START} ply={0} orientation="white" />}>
      {tabs}
      {error && (
        <Alert color="red" variant="light" m="xs">
          The games could not be loaded: {error}
        </Alert>
      )}
      {!index && !error && <Loading />}
      {index && <EditionList kind={kind} editions={index.editions} />}
    </LearnShell>
  );
}
