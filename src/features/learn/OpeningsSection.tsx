import { Alert, Button, CloseButton, Group, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import { IconChartLine, IconEye, IconPlayerPlay, IconRefresh, IconSearch } from "@tabler/icons-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Board, type BoardArrow } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  type Color,
  checkedColor,
  currentFen,
  type Game,
  legalDests,
  needsPromotion,
  positionFromFen,
  type Role,
  type SquareName,
} from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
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
import { canPractise, expectedMove, type Practice, practiceGame, practiceTurn } from "./openingPractice";
import { groupFamilies, loadOpenings, type Opening, openingGame, searchOpenings } from "./openings";

/** The app's book move comes after this pause, so the learner sees their own move land first. */
export const BOOK_REPLY_MS = 400;
/** Search results shown at most. */
const MAX_RESULTS = 100;

function OpeningRow({ opening, label, onPick }: { opening: Opening; label: string; onPick(): void }) {
  return (
    <li>
      <button
        type="button"
        className={classes.row}
        onClick={onPick}
        title={opening.name}
        aria-label={`${opening.eco} ${opening.name}`}
      >
        <span className={classes.eco}>{opening.eco}</span>
        <span className={classes.rowText}>{label}</span>
      </button>
    </li>
  );
}

/** Families, a family's openings, or search results. */
function OpeningBrowser({ openings }: { openings: readonly Opening[] }) {
  const { query, family } = useLearnStore();
  const families = useMemo(() => groupFamilies(openings), [openings]);
  const results = useMemo(() => searchOpenings(openings, query), [openings, query]);
  const pick = (opening: Opening) => useLearnStore.getState().showOpening(opening.id);
  const shownFamily = family ? families.find((f) => f.name === family) : undefined;

  let list: ReactNode;
  if (query.trim()) {
    list = (
      <ul className={classes.list} aria-label="Search results">
        {results.slice(0, MAX_RESULTS).map((o) => (
          <OpeningRow key={o.id} opening={o} label={o.name} onPick={() => pick(o)} />
        ))}
      </ul>
    );
    if (results.length === 0) {
      list = (
        <Text size="sm" c="dimmed" ta="center" p="sm">
          No opening found
        </Text>
      );
    } else if (results.length > MAX_RESULTS) {
      list = (
        <>
          {list}
          <Text size="xs" c="dimmed" ta="center" p="xs" data-testid="search-count">
            {MAX_RESULTS} of {results.length}
          </Text>
        </>
      );
    }
  } else if (shownFamily) {
    list = (
      <ul className={classes.list} aria-label={shownFamily.name}>
        {shownFamily.openings.map((o) => (
          <OpeningRow key={o.id} opening={o} label={o.variation || o.name} onPick={() => pick(o)} />
        ))}
      </ul>
    );
  } else {
    list = (
      <ul className={classes.list} aria-label="Opening families">
        {families.map((f) => (
          <li key={f.name}>
            <button
              type="button"
              className={classes.row}
              aria-label={f.name}
              onClick={() => useLearnStore.setState({ family: f.name })}
            >
              <span className={classes.rowText}>{f.name}</span>
              <span className={classes.count}>{f.openings.length}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className={classes.search}>
        <TextInput
          aria-label="Search openings"
          placeholder="Name or ECO code"
          leftSection={<IconSearch size={16} />}
          value={query}
          onChange={(e) => useLearnStore.setState({ query: e.currentTarget.value })}
          rightSection={
            query ? (
              <CloseButton
                size="sm"
                aria-label="Clear search"
                onClick={() => useLearnStore.setState({ query: "" })}
              />
            ) : null
          }
        />
      </div>
      {!query.trim() && shownFamily && (
        <PanelHeader
          title={shownFamily.name}
          backLabel="All families"
          onBack={() => useLearnStore.setState({ family: null })}
        />
      )}
      <ScrollArea className={classes.scroll} type="auto">
        {list}
      </ScrollArea>
    </>
  );
}

/** The board for practice: the learner moves their side; the book's replies come by themselves. */
function PracticeBoard({
  practice,
  sync,
  arrows,
  onMove,
}: {
  practice: Practice;
  sync: number;
  arrows: BoardArrow[];
  onMove(from: SquareName, to: SquareName): void;
}) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const game = practiceGame(practice);
  const fen = currentFen(game);
  const pos = positionFromFen(fen);
  const last = game.moves.at(-1);
  const yours = practiceTurn(practice) === "learner";
  return (
    <Board
      fen={fen}
      orientation={practice.color}
      turnColor={pos.turn}
      dests={yours ? legalDests(pos) : new Map()}
      lastMove={last ? [last.from, last.to] : undefined}
      check={checkedColor(pos)}
      coordinates={coordinates}
      interactive={yours}
      syncToken={sync}
      onMove={onMove}
      arrows={arrows}
    />
  );
}

function OpeningView({ opening, tabs }: { opening: Opening; tabs: ReactNode }) {
  const line = useMemo(() => openingGame(opening), [opening]);
  const [ply, setPly] = useState(line.moves.length);
  const [orientation, setOrientation] = useState<Color>("white");
  const practice = useLearnStore((s) => s.practice);
  const [showMove, setShowMove] = useState(false);
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const [sync, setSync] = useState(0);
  const openInAnalysis = useOpenInAnalysis();

  // The book replies after a short pause.
  useEffect(() => {
    if (!practice || practiceTurn(practice) !== "book") return;
    const timer = setTimeout(() => useLearnStore.getState().bookReply(), BOOK_REPLY_MS);
    return () => clearTimeout(timer);
  }, [practice]);

  const played = practice?.played;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new position hides the shown move
  useEffect(() => setShowMove(false), [played]);

  useStepKeys(practice === null, ply, line.moves.length, setPly);
  const practising = practice ? practiceGame(practice) : null;
  // (Browsing, the replay board plays the sounds.)
  useMoveSounds(practising ?? START);

  const attempt = (from: SquareName, to: SquareName, role?: Role) => {
    // A move that is not the book move is not played: the piece goes back.
    if (!useLearnStore.getState().practiceMove(from, to, role)) setSync((n) => n + 1);
  };
  const onMove = (from: SquareName, to: SquareName) => {
    if (!practice) return;
    if (needsPromotion(positionFromFen(currentFen(practiceGame(practice))), from, to)) {
      setPromotion({ from, to });
      return;
    }
    attempt(from, to);
  };

  const expected = practice ? expectedMove(practice) : null;
  const arrows: BoardArrow[] =
    showMove && expected ? [{ from: expected.from, to: expected.to, brush: "green" }] : [];
  const turn = practice ? practiceTurn(practice) : null;
  const practise = (color: Color) => useLearnStore.getState().practise(line, color);
  const shownGame: Game = practising ?? line;
  const shownPly = practising ? practising.moves.length : ply;

  return (
    <LearnShell
      tabs={tabs}
      board={
        practice ? (
          <PracticeBoard practice={practice} sync={sync} arrows={arrows} onMove={onMove} />
        ) : (
          <ReplayBoard game={line} ply={ply} orientation={orientation} />
        )
      }
      controls={
        practice ? undefined : (
          <StepControls
            ply={ply}
            total={line.moves.length}
            onPly={setPly}
            onFlip={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
          />
        )
      }
    >
      <PanelHeader
        title={
          <Text size="sm" fw={600} lh={1.3} data-testid="opening-name">
            <span className={classes.eco}>{opening.eco}</span> {opening.name}
          </Text>
        }
        backLabel="Back to the openings"
        onBack={() => useLearnStore.getState().showOpening(null)}
      />
      {practice?.wrong && turn === "learner" && (
        <Alert color="orange" variant="light" m="xs" py="xs" data-testid="practice-status">
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm">Not the book move — try again</Text>
            <Button
              size="compact-xs"
              variant="default"
              leftSection={<IconEye size={14} />}
              onClick={() => setShowMove(true)}
            >
              Show move
            </Button>
          </Group>
        </Alert>
      )}
      {turn === "complete" && (
        <Alert color="teal" variant="light" m="xs" py="xs" data-testid="practice-status">
          <Text size="sm" fw={600}>
            Line complete
          </Text>
        </Alert>
      )}
      <MoveList
        game={shownGame}
        shownPly={shownPly - 1}
        onSelect={practice ? undefined : (p) => setPly(p + 1)}
      />
      <Stack gap="xs" className={classes.actions}>
        {practice ? (
          <Group gap="xs" grow>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              onClick={() => practise(practice.color)}
            >
              Restart
            </Button>
            <Button size="xs" variant="default" onClick={() => useLearnStore.getState().stopPractice()}>
              Stop practice
            </Button>
          </Group>
        ) : (
          <Group gap="xs" grow>
            <Button
              size="xs"
              leftSection={<IconPlayerPlay size={14} />}
              disabled={!canPractise(line, "white")}
              onClick={() => practise("white")}
            >
              Practise as White
            </Button>
            <Button
              size="xs"
              leftSection={<IconPlayerPlay size={14} />}
              disabled={!canPractise(line, "black")}
              onClick={() => practise("black")}
            >
              Practise as Black
            </Button>
          </Group>
        )}
        <Button
          size="xs"
          variant="default"
          leftSection={<IconChartLine size={14} />}
          onClick={() => openInAnalysis(line, shownPly, practice?.color ?? orientation)}
        >
          Open in Analysis
        </Button>
      </Stack>
      <PromotionDialog
        opened={promotion !== null}
        color={practice?.color ?? "white"}
        onChoose={(role) => {
          if (promotion) attempt(promotion.from, promotion.to, role);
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

/** Openings: browse by family or search, step through a line, practise it. */
export function OpeningsSection({ tabs }: { tabs: ReactNode }) {
  const { data: openings, error } = useLoaded(loadOpenings);
  const openingId = useLearnStore((s) => s.openingId);
  const opening = openingId === null ? undefined : openings?.[openingId];

  // Keyed, so another opening starts at its position, not practising.
  if (opening) return <OpeningView key={opening.id} opening={opening} tabs={tabs} />;
  return (
    <LearnShell tabs={tabs} board={<ReplayBoard game={START} ply={0} orientation="white" />}>
      {error && (
        <Alert color="red" variant="light" m="xs">
          The openings could not be loaded: {error}
        </Alert>
      )}
      {openings ? <OpeningBrowser openings={openings} /> : !error && <Loading />}
    </LearnShell>
  );
}
