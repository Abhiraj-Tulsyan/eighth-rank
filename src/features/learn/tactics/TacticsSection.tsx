/**
 * Learn → Tactics and mates: the beginner puzzle path and the checkmate
 * patterns, one of the Learn sections in the menu (/learn/tactics).
 *
 * List → a topic's explanation and example → its round of puzzles (played
 * with Puzzles' own player) → the round's score. Topics open in any order;
 * the first one not done yet is suggested, done ones are ticked.
 */
import { Alert, Button, Group, ScrollArea, SegmentedControl, Stack, Text } from "@mantine/core";
import { IconBulb, IconCheck, IconEye, IconPlayerTrackNext, IconX } from "@tabler/icons-react";
import { useContext, useEffect, useMemo, useState } from "react";
import { Board, type BoardArrow } from "@/features/board/Board";
import {
  type Color,
  checkedColor,
  type Game,
  newGame,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { hintButtonLabel } from "@/features/game/hint";
import { PuzzleBoard, PuzzleFeedback, PuzzleSteps, usePuzzlePlay } from "@/features/puzzles/PuzzlePlayer";
import { solvedAtFirstTry } from "@/features/puzzles/puzzleSession";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import basics from "../basics/Basics.module.css";
import learn from "../LearnPage.module.css";
import { FlipButton, LearnShell, PanelHeader, StepControls, TouchLessons, useBoardSide } from "../LearnShell";
import { isDone, PASS_MARK, progressOf, ROUND_SIZE, score, suggestedTopic } from "./progress";
import own from "./Tactics.module.css";
import { firstPly, useTacticsStore } from "./tacticsStore";
import { type Part, TOPICS, type Topic, topicById } from "./topics";

const tactics = useTacticsStore.getState;

/** What a topic is called in each part. */
const NOUN: Record<Part, { one: string; many: string }> = {
  path: { one: "step", many: "steps" },
  patterns: { one: "pattern", many: "patterns" },
};

const INTRO: Record<Part, string> = {
  path:
    "Tactics one at a time, from the easiest: read the idea, see it on the board, then solve 10 puzzles " +
    "of that kind. Start anywhere; the suggested next step is marked.",
  patterns:
    "The checkmates that come up again and again. See each final position, learn how to spot it coming, " +
    "then find it in 10 puzzles.",
};

const RULE = `Solve ${PASS_MARK} of ${ROUND_SIZE} at the first try (no wrong move, no hint, no solution shown) to finish`;

/** Learn → Tactics and mates. */
export function TacticsSection() {
  const id = useTacticsStore((s) => s.topic);
  const view = useTacticsStore((s) => s.view);
  const found = id === null ? undefined : topicById(id);
  if (!found) return <TopicList />;
  if (view === "puzzles") return <RoundPlay topic={found.topic} part={found.part} />;
  if (view === "result") return <RoundScore topic={found.topic} part={found.part} />;
  return <TopicIntro topic={found.topic} part={found.part} />;
}

function TopicList() {
  const part = useTacticsStore((s) => s.part);
  const progress = useSettingsStore((s) => s.settings.tacticsProgress);
  const topics = TOPICS[part];
  const next = suggestedTopic(progress, topics);
  const finished = topics.filter((t) => isDone(progress, t.id)).length;
  const noun = NOUN[part];
  return (
    <LearnShell>
      <div className={own.part}>
        <SegmentedControl
          fullWidth
          aria-label="Tactics and mates"
          classNames={{ label: own.partLabel }}
          value={part}
          onChange={(value) => tactics().setPart(value as Part)}
          data={[
            { value: "path", label: "Puzzle path" },
            { value: "patterns", label: "Checkmate patterns" },
          ]}
        />
      </div>
      <ScrollArea className={learn.scroll} type="auto">
        <Text data-lesson-intro="" size="sm" c="dimmed" px="sm" pt="sm">
          {INTRO[part]}
        </Text>
        <Text size="sm" px="sm" pt={6} data-testid="tactics-overall">
          {finished === topics.length
            ? `All ${topics.length} ${noun.many} done.`
            : `${finished} of ${topics.length} ${noun.many} done.`}
        </Text>
        <ol className={learn.list} aria-label={part === "path" ? "Puzzle path steps" : "Checkmate patterns"}>
          {topics.map((t, i) => {
            const done = isDone(progress, t.id);
            const at = progressOf(progress, t.id);
            const suggested = next?.id === t.id;
            const standing = done ? " · done" : at.best > 0 ? ` · best ${at.best} of ${ROUND_SIZE}` : "";
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className={`${learn.row} ${basics.lessonRow}`}
                  aria-label={t.title}
                  aria-describedby={`tactics-topic-${t.id}`}
                  data-finished={done ? "" : undefined}
                  data-suggested={suggested ? "" : undefined}
                  onClick={() => tactics().open(t.id)}
                >
                  <span className={basics.number} aria-hidden>
                    {done ? <IconCheck size={16} stroke={3} /> : i + 1}
                  </span>
                  <span className={learn.rowText}>
                    {t.title}
                    <span className={basics.summary} id={`tactics-topic-${t.id}`}>
                      {t.summary}
                      {standing}
                    </span>
                  </span>
                  {suggested && <span className={basics.nextBadge}>Next</span>}
                  {!done && at.results.length > 0 && (
                    <span className={learn.count} title="Puzzles played in this round">
                      {at.results.length}/{ROUND_SIZE}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </ScrollArea>
    </LearnShell>
  );
}

/** The example's moves as a game, from its position. */
function exampleGame(topic: Topic): Game {
  let game = newGame(topic.example.fen);
  for (const uci of topic.example.line) game = playUci(game, uci, "fide") ?? game;
  return game;
}

const NO_DESTS = new Map<SquareName, SquareName[]>();

/** The side the example is seen from: the one that makes its first move. */
const exampleSide = (topic: Topic): Color => positionFromFen(topic.example.fen).turn;

/** The example after `ply` of its moves; before a move to find, a green arrow shows it. */
function ExampleBoard({ topic, ply, side }: { topic: Topic; ply: number; side: Color }) {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const game = useMemo(() => exampleGame(topic), [topic]);
  const move = game.moves[ply - 1];
  const fen = move?.fenAfter ?? game.startFen;
  const pos = positionFromFen(fen);
  const shown = useMemo(() => ({ startFen: game.startFen, moves: game.moves.slice(0, ply) }), [game, ply]);
  useMoveSounds(shown);
  const coming = game.moves[ply];
  const arrows = useMemo<BoardArrow[]>(
    () =>
      coming && topic.example.show === "start" ? [{ from: coming.from, to: coming.to, brush: "green" }] : [],
    [coming, topic],
  );
  return (
    <Board
      fen={fen}
      orientation={side}
      turnColor={pos.turn}
      dests={NO_DESTS}
      lastMove={move ? [move.from, move.to] : undefined}
      check={checkedColor(pos)}
      coordinates={coordinates}
      interactive={false}
      syncToken={0}
      onMove={() => undefined}
      arrows={arrows}
    />
  );
}

function TopicIntro({ topic, part }: { topic: Topic; part: Part }) {
  const touch = useContext(TouchLessons);
  const ply = useTacticsStore((s) => s.ply);
  const loading = useTacticsStore((s) => s.loading);
  const error = useTacticsStore((s) => s.error);
  const progress = useSettingsStore((s) => s.settings.tacticsProgress);
  const at = progressOf(progress, topic.id);
  const done = isDone(progress, topic.id);
  const number = TOPICS[part].findIndex((t) => t.id === topic.id) + 1;
  const total = topic.example.line.length;
  const noun = NOUN[part];
  const standing = done
    ? `Done. Your best round: ${at.best} of ${ROUND_SIZE} at the first try.`
    : at.round > 0
      ? `Your best round so far: ${at.best} of ${ROUND_SIZE}.`
      : null;
  const start =
    at.results.length > 0
      ? `Carry on: puzzle ${at.results.length + 1} of ${ROUND_SIZE}`
      : at.round > 0
        ? `Solve ${ROUND_SIZE} new puzzles`
        : `Solve ${ROUND_SIZE} puzzles`;
  const { side, flip } = useBoardSide(exampleSide(topic), topic.id);
  // On a phone they share a line with the title, which needs its room.
  const controls = (
    <StepControls ply={ply} total={total} onPly={(p) => tactics().setPly(p)} onFlip={flip} short={touch} />
  );
  return (
    <LearnShell
      board={<ExampleBoard topic={topic} ply={ply} side={side} />}
      controls={!touch && controls}
      heading={
        <PanelHeader
          right={touch && controls}
          title={<span data-testid="tactics-topic">{`${number}. ${topic.title}`}</span>}
          backLabel={`Back to the ${noun.many}`}
          onBack={() => tactics().open(null)}
        />
      }
    >
      <ScrollArea className={learn.scroll} type="auto">
        <Stack gap="sm" p="sm">
          <Text className={basics.text} data-testid="tactics-explanation">
            {topic.explanation}
          </Text>
          {topic.recognise && (
            <Text size="sm" data-testid="tactics-recognise">
              <strong>How to spot it:</strong> {topic.recognise}
            </Text>
          )}
          <Text size="sm" data-testid="tactics-example">
            <strong>{topic.example.show === "end" ? "The final position" : "The example"}:</strong>{" "}
            {topic.example.caption}
          </Text>
          <Text size="sm" c="dimmed" data-testid="tactics-rule">
            {RULE} the {noun.one}. The easiest puzzles come first.
          </Text>
          {standing && (
            <Text size="sm" fw={600} c={done ? "teal" : undefined} data-testid="tactics-standing">
              {standing}
            </Text>
          )}
          {error && (
            <Alert color="red" variant="light" py="xs" data-testid="tactics-error">
              {error}
            </Alert>
          )}
        </Stack>
      </ScrollArea>
      <div className={learn.actions}>
        <Button fullWidth loading={loading} onClick={() => void tactics().startPuzzles()}>
          {start}
        </Button>
      </div>
    </LearnShell>
  );
}

const BOX_LABEL = {
  right: "solved at the first try",
  missed: "not at the first try",
  current: "playing now",
  open: "to come",
} as const;

/** The places in a round: 0 to ROUND_SIZE - 1. */
const PLACES = Array.from({ length: ROUND_SIZE }, (_, i) => i);

/** The round: one box per puzzle, ticked when solved at the first try, crossed when not. */
function RoundBoxes({
  results,
  current,
  retry,
}: {
  results: readonly boolean[];
  current: number | null;
  retry: (index: number) => void;
}) {
  return (
    <ol className={own.boxes} aria-label="This round">
      {PLACES.map((i) => {
        const r = results[i];
        const state = r === undefined ? (i === current ? "current" : "open") : r ? "right" : "missed";
        return (
          <li
            key={i}
            className={own.box}
            data-result={state}
            aria-current={i === current ? "step" : undefined}
          >
            {r === false ? (
              <button
                type="button"
                aria-label={`Retry puzzle ${i + 1}`}
                className={own.retry}
                onClick={() => retry(i)}
              >
                <IconX size={14} stroke={3} aria-hidden />
              </button>
            ) : (
              <span role="img" className={own.boxMark} aria-label={`Puzzle ${i + 1}: ${BOX_LABEL[state]}`}>
                {r === true ? <IconCheck size={14} stroke={3} aria-hidden /> : i + 1}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

type TopicProps = { topic: Topic; part: Part };

function RoundPlay(props: TopicProps) {
  const round = useTacticsStore((s) => s.round);
  const index = useTacticsStore((s) => s.index);
  const [retry, setRetry] = useState<number | null>(null);
  // Keep the current exercise mounted so returning restores its position and hints.
  const play = usePuzzlePlay();
  const { start, session } = play;
  const puzzle = round?.puzzles[index] ?? null;

  useEffect(() => {
    start(puzzle);
  }, [puzzle, start]);

  // A finished puzzle is counted once (the store ignores it after that).
  useEffect(() => {
    if (!session || session.status === "playing" || session.puzzle.id !== puzzle?.id) return;
    void tactics().finishPuzzle(session.puzzle.id, solvedAtFirstTry(session), session.status === "solved");
  }, [session, puzzle]);

  return retry === null ? (
    <Exercise {...props} index={index} play={play} retry={setRetry} />
  ) : (
    <Practice {...props} key={retry} index={retry} retry={setRetry} />
  );
}

// Practice never calls finishPuzzle or changes the next puzzle in the round.
function Practice(props: TopicProps & { index: number; retry: (index: number | null) => void }) {
  const puzzle = useTacticsStore((s) => s.round?.puzzles[props.index] ?? null);
  const play = usePuzzlePlay();
  const { start } = play;
  useEffect(() => start(puzzle), [start, puzzle]);
  return <Exercise {...props} play={play} practice />;
}

function Exercise({
  topic,
  part,
  index,
  play,
  retry,
  practice = false,
}: TopicProps & {
  index: number;
  play: ReturnType<typeof usePuzzlePlay>;
  retry: (index: number | null) => void;
  practice?: boolean;
}) {
  const { round, counted, results, saveError, index: current, view } = useTacticsStore();
  const touch = useContext(TouchLessons);
  const { session } = play;
  const total = round?.puzzles.length ?? ROUND_SIZE;
  const over = (!practice && counted) || play.finished;
  const returnLabel = view === "result" ? "Return to score" : `Return to puzzle ${current + 1}`;
  const goBack = () => (practice ? retry(null) : tactics().backToIntro());
  const hinted = session?.status === "solved" && session.hinted;
  const { side, flip } = useBoardSide(session?.you ?? "white", session?.puzzle.id ?? "");
  const flipButton = <FlipButton onFlip={flip} />;
  return (
    <LearnShell
      board={<PuzzleBoard play={play} orientation={side} />}
      controls={!touch && flipButton}
      heading={
        <>
          <PanelHeader
            title={topic.title}
            backLabel={
              practice ? "Back to round" : part === "path" ? "Back to the step" : "Back to the pattern"
            }
            onBack={goBack}
            right={
              <>
                <span className={own.counter} data-testid="tactics-counter">
                  {practice ? "Practice" : "Puzzle"} {index + 1} of {total}
                </span>
                {touch && flipButton}
              </>
            }
          />
          <RoundBoxes
            results={results}
            current={practice || !counted ? index : null}
            retry={(i) => (practice && index === i ? play.start(round?.puzzles[i] ?? null) : retry(i))}
          />
        </>
      }
    >
      <ScrollArea className={learn.scroll} type="auto">
        <Stack gap={touch ? 2 : "sm"} px="sm" py={touch ? 0 : "sm"}>
          <PuzzleFeedback play={play} compact={touch} />
          {session && play.finished && (
            <PuzzleSteps phone={touch} game={session.game} ply={play.ply} onPly={play.showPly} />
          )}
          {hinted && (
            <Text size="sm" c="dimmed" data-testid="tactics-hinted">
              Solved with the hint: only puzzles solved at the first try count here.
            </Text>
          )}
          {saveError && (
            <Alert color="red" variant="light" py="xs">
              Your progress could not be saved: {saveError}
            </Alert>
          )}
        </Stack>
      </ScrollArea>
      <div className={learn.actions} data-tactics-actions="">
        <Group gap="xs">
          {!over && (
            <>
              <Button
                data-tactics-help=""
                variant="light"
                leftSection={<IconBulb size={16} />}
                disabled={!play.yourTurn || play.hintStep === 2}
                onClick={play.showHint}
              >
                {hintButtonLabel(play.hintStep)}
              </Button>
              <Button
                data-tactics-help=""
                variant="default"
                leftSection={<IconEye size={16} />}
                onClick={play.revealSolution}
              >
                Solution
              </Button>
            </>
          )}
          {practice ? (
            <Button size="sm" variant="subtle" onClick={goBack}>
              {returnLabel}
            </Button>
          ) : (
            counted && (
              <Button leftSection={<IconPlayerTrackNext size={16} />} onClick={() => tactics().nextPuzzle()}>
                {index + 1 >= total ? "See your score" : "Next puzzle"}
              </Button>
            )
          )}
        </Group>
      </div>
    </LearnShell>
  );
}

function RoundScore({ topic, part }: { topic: Topic; part: Part }) {
  const results = useTacticsStore((s) => s.results);
  const [retry, setRetry] = useState<number | null>(null);
  const last = useTacticsStore((s) => s.last);
  const loading = useTacticsStore((s) => s.loading);
  const error = useTacticsStore((s) => s.error);
  const progress = useSettingsStore((s) => s.settings.tacticsProgress);
  const next = suggestedTopic(progress, TOPICS[part]);
  const noun = NOUN[part];
  const points = last?.score ?? score(results);
  const passed = last?.passed ?? false;
  if (retry !== null)
    return <Practice topic={topic} part={part} key={retry} index={retry} retry={setRetry} />;
  const verdict = passed
    ? next
      ? `${noun.one === "step" ? "Step" : "Pattern"} done!`
      : `${noun.one === "step" ? "Step" : "Pattern"} done, and with it all the ${noun.many}!`
    : `${PASS_MARK} are needed to finish the ${noun.one}. The next ${ROUND_SIZE} puzzles are new ones.`;
  return (
    <LearnShell
      board={<ExampleBoard topic={topic} ply={firstPly(topic)} side={exampleSide(topic)} />}
      heading={
        <>
          <PanelHeader
            title={topic.title}
            backLabel={part === "path" ? "Back to the step" : "Back to the pattern"}
            onBack={() => tactics().backToIntro()}
          />
          <RoundBoxes results={results} current={null} retry={setRetry} />
        </>
      }
    >
      <ScrollArea className={learn.scroll} type="auto">
        <Stack gap="xs" p="sm">
          <Text size="xl" fw={700} data-testid="tactics-score">
            {points} of {ROUND_SIZE} at the first try
          </Text>
          <Text
            size="sm"
            c={passed ? "teal" : undefined}
            fw={passed ? 600 : undefined}
            data-testid="tactics-verdict"
          >
            {verdict}
          </Text>
          {error && (
            <Alert color="red" variant="light" py="xs">
              {error}
            </Alert>
          )}
        </Stack>
      </ScrollArea>
      <div className={learn.actions}>
        <Stack gap="xs">
          {passed && next && (
            <Button onClick={() => tactics().open(next.id)}>
              Next {noun.one}: {next.title}
            </Button>
          )}
          <Button
            variant={passed && next ? "default" : "filled"}
            loading={loading}
            onClick={() => void tactics().startPuzzles()}
          >
            Solve {ROUND_SIZE} more puzzles
          </Button>
          <Button variant="subtle" onClick={() => tactics().open(null)}>
            Back to the {noun.many}
          </Button>
        </Stack>
      </div>
    </LearnShell>
  );
}
