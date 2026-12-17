/** A session copies the position and line once. Only saving creates a library record. */
import {
  ActionIcon,
  Badge,
  Button,
  Center,
  Divider,
  Group,
  Modal,
  NativeSelect,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { IconBooks, IconBulb, IconBulbFilled, IconMinus, IconPlus, IconPuzzle } from "@tabler/icons-react";
import { roleToChar } from "chessops/util";
import { useEffect, useMemo, useState } from "react";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import { MAX_NAME, useCustomPuzzlesStore, useRoundEditor } from "@/features/customPuzzles/customPuzzlesStore";
import { storedProblem, toInput } from "@/features/customPuzzles/puzzleFormat";
import {
  checkedColor,
  currentFen,
  describeOutcome,
  type Game,
  gameOutcome,
  legalDests,
  needsPromotion,
  newGame,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { hintArrows, hintButtonLabel, hintSquares } from "@/features/game/hint";
import { StepControls, useStepKeys } from "@/features/learn/LearnShell";
import { errorOf } from "@/features/online/backend";
import { REPLY_DELAY_MS } from "@/features/puzzles/PuzzlePlayer";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { commands } from "@/lib/bindings";
import { usePuzzleRoom } from "./classroom";
import {
  GOALS,
  MOTIFS,
  type PreparedPuzzle,
  pointsFor,
  puzzleTime,
  ROUND_SECONDS,
  resultOf,
} from "./puzzleRoom";

const room = usePuzzleRoom.getState;
function ChoosePuzzle() {
  const [open, setOpen] = useState(false);
  const choosing = usePuzzleRoom((s) => s.choosing);
  const { puzzles, loadError, load } = useCustomPuzzlesStore();
  return (
    <Center h="100%">
      <Stack align="center" gap="md">
        <IconPuzzle size={44} stroke={1.4} color="var(--mantine-primary-color-filled)" />
        <Title order={3}>Set a puzzle</Title>
        <Group gap="xs" justify="center">
          <Button
            leftSection={<IconBooks size={18} />}
            variant="default"
            onClick={() => {
              setOpen(true);
              void load();
            }}
          >
            Made by you
          </Button>
          <Button
            leftSection={<IconPlus size={16} />}
            data-testid="round-create"
            onClick={() => useRoundEditor.getState().startNew()}
          >
            Create puzzle
          </Button>
        </Group>
        {choosing && (
          <Button variant="subtle" onClick={() => usePuzzleRoom.setState({ choosing: false })}>
            Back to puzzle
          </Button>
        )}
      </Stack>
      <Modal opened={open} onClose={() => setOpen(false)} title="Made by you" centered>
        <Stack gap="xs">
          {loadError ? (
            <Text c="red">{loadError}</Text>
          ) : !puzzles ? (
            <Text>Loading…</Text>
          ) : puzzles.length === 0 ? (
            <Text size="sm">No saved puzzles yet. Create one here in Sessions.</Text>
          ) : (
            puzzles.map((p) => {
              const problem = storedProblem(p);
              return (
                <Tooltip key={p.id} disabled={!problem} label={problem}>
                  <Button
                    variant="default"
                    justify="space-between"
                    disabled={!!problem}
                    aria-label={p.name}
                    rightSection={
                      <Text c="dimmed" size="xs">
                        {p.fen.split(" ")[1] === "w" ? "White" : "Black"} ·{" "}
                        {Math.ceil(p.solution.line.length / 2)}
                      </Text>
                    }
                    onClick={() => room().prepare({ fen: p.fen, line: p.solution.line, saved: true })}
                  >
                    <Text truncate size="sm">
                      {p.name}
                    </Text>
                  </Button>
                </Tooltip>
              );
            })
          )}
        </Stack>
      </Modal>
    </Center>
  );
}

function SavePuzzle({ source }: { source: PreparedPuzzle }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  async function save() {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      await commands.customPuzzlesCreate(toInput({ name, note: null, fen: source.fen, line: source.line }));
      if (room().source === source) usePuzzleRoom.setState({ source: { ...source, saved: true } });
      await useCustomPuzzlesStore.getState().load();
    } catch (e) {
      setError(errorOf(e).message);
      setBusy(false);
    }
  }
  return (
    <>
      <Button data-testid="round-save" size="compact-sm" variant="subtle" onClick={() => setOpen(true)}>
        Save in your puzzle
      </Button>
      <Modal
        opened={open}
        centered
        title="Save to Made by you"
        onClose={() => {
          if (!busy) setOpen(false);
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Stack>
            <TextInput
              label="Puzzle name"
              data-autofocus
              maxLength={MAX_NAME}
              error={error || undefined}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Button type="submit" disabled={!name.trim()} loading={busy} data-testid="round-confirm-save">
              Save puzzle
            </Button>
          </Stack>
        </form>
      </Modal>
    </>
  );
}

function Clock({ deadline }: { deadline: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, []);
  return (
    <Text
      fw={600}
      size="sm"
      c={deadline - now <= 10000 ? "orange" : undefined}
      style={{ fontVariantNumeric: "tabular-nums" }}
      data-testid="round-clock"
    >
      {puzzleTime(Math.max(0, deadline - now))}
    </Text>
  );
}

function Setup() {
  const { goal, motif, seconds, start } = usePuzzleRoom();
  const select = (labels: string[]) => labels.map((label, i) => ({ value: String(i), label }));
  return (
    <>
      <NativeSelect
        label="Goal"
        size="xs"
        data={select(GOALS)}
        value={goal}
        onChange={(e) => usePuzzleRoom.setState({ goal: Number(e.currentTarget.value) })}
      />
      <Group grow gap="xs" align="start">
        <NativeSelect
          label="Motif at review"
          size="xs"
          data={select(MOTIFS)}
          value={motif}
          onChange={(e) => usePuzzleRoom.setState({ motif: Number(e.currentTarget.value) })}
        />
        <NativeSelect
          label="Time"
          size="xs"
          data={ROUND_SECONDS.map((duration) => ({
            value: String(duration),
            label: duration === 60 ? "1 minute" : `${duration / 60} minutes`,
          }))}
          value={String(seconds)}
          onChange={(e) => usePuzzleRoom.setState({ seconds: Number(e.currentTarget.value) })}
        />
      </Group>
      <Button data-testid="round-start" onClick={() => start(goal, seconds, motif)}>
        Start puzzle
      </Button>
    </>
  );
}

export function RoundPanel({ teacher }: { teacher: boolean }) {
  const state = usePuzzleRoom();
  const { source, phase, motif, review, round, rounds, choosing, reveal, share, players } = state;
  if (choosing || (phase === "setup" && !source)) return null;
  const ended = phase === "ended";
  const result = rounds[round];
  const solved = Object.values(players).filter((p) => p.elapsed !== null).length;
  const choose = () => usePuzzleRoom.setState({ choosing: true });
  return (
    <>
      <Stack p="sm" gap="sm" data-round-panel="">
        <Group justify="space-between">
          <Text fw={600} size="sm">
            {phase === "setup"
              ? "Puzzle setup"
              : review
                ? "Solution"
                : ended
                  ? "Round complete"
                  : "Puzzle in progress"}
          </Text>
          {phase === "setup" ? (
            <Badge variant="light">Private preview</Badge>
          ) : teacher ? (
            <Text size="xs" c="dimmed">
              {solved} of {Object.keys(players).length} solved
            </Text>
          ) : null}
        </Group>
        {phase === "setup" && teacher && <Setup />}
        {teacher && ended && (
          <Group grow gap="xs">
            {!review && (
              <Button size="xs" variant="default" data-testid="round-reveal" onClick={() => reveal(0)}>
                Reveal solution
              </Button>
            )}
            <Button size="xs" leftSection={<IconPlus size={16} />} data-testid="round-new" onClick={choose}>
              New puzzle
            </Button>
          </Group>
        )}
        {ended && result && (teacher || result.published) && (
          <Group grow gap="xs">
            <Button
              size="xs"
              variant="default"
              data-testid="round-view"
              onClick={() => usePuzzleRoom.setState({ activeResults: round })}
            >
              View results
            </Button>
            {teacher &&
              (result.published ? (
                <Text size="xs" c="teal" fw={600} ta="center">
                  Results published
                </Text>
              ) : (
                <Button size="xs" variant="light" data-testid="round-publish" onClick={() => share()}>
                  Publish scores
                </Button>
              ))}
          </Group>
        )}
        {review && (
          <>
            {motif > 0 && (
              <Text size="sm" fw={500} c="teal">
                {MOTIFS[motif]}
              </Text>
            )}
            <Text size="sm" data-testid="round-line">
              {review.moves.map((m) => m.san).join(" ") || "Starting position"}
            </Text>
          </>
        )}
        {teacher && source && phase !== "playing" && (!ended || !source.saved) && (
          <Group gap={4} justify={ended ? "end" : "space-between"}>
            {!ended && (
              <Button size="compact-sm" variant="subtle" color="gray" onClick={choose}>
                Change puzzle
              </Button>
            )}
            {!source.saved && <SavePuzzle source={source} />}
          </Group>
        )}
      </Stack>
      <Divider />
    </>
  );
}

export function HintToggle({ id, name }: { id?: number; name?: string }) {
  const { players, phase, allow } = usePuzzleRoom();
  if (phase !== "playing") return null;
  const eligible = Object.entries(players).filter(
    ([seat, p]) => !p.left && p.elapsed === null && (id === undefined || id === Number(seat)),
  );
  const count = eligible.filter(([, p]) => p.allowed).length;
  const active = count > 0 && count === eligible.length;
  const mixed = !active && count > 0;
  const label = `${active ? "Disable" : "Enable"} hints for ${name ?? "everyone"}`;
  return (
    <Tooltip label={label} openDelay={250}>
      <ActionIcon
        size={30}
        variant={active ? "filled" : "light"}
        color={active ? "green" : "gray"}
        disabled={!eligible.length}
        aria-label={label}
        aria-pressed={mixed ? "mixed" : active}
        data-testid={`round-allow-${id ?? "all"}`}
        onClick={() => allow(!active, id)}
      >
        {active ? <IconBulbFilled size={18} /> : mixed ? <IconMinus size={18} /> : <IconBulb size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}
export function RoundProgress({ teacher, id, name }: { teacher: boolean; id: number; name: string }) {
  const { players, total, phase } = usePuzzleRoom();
  const p = players[id];
  if (!teacher || !p) return null;
  const finished = phase === "ended" || p.elapsed !== null;
  const attempts = Math.ceil(p.play.step / 2) + p.mistakes;
  return (
    <Group ml="auto" gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
      <Stack gap={0} align="end" data-testid={`round-progress-${id}`}>
        <Text size="xs" fw={600} c={p.elapsed !== null ? "teal" : undefined}>
          {finished ? resultOf(p) : `${Math.ceil(p.play.step / 2)} / ${total} moves`}
          {p.elapsed !== null && ` · ${puzzleTime(p.elapsed)}`}
        </Text>
        <Text size="xs" c="dimmed">
          {attempts} {attempts === 1 ? "attempt" : "attempts"} · {p.mistakes}{" "}
          {p.mistakes === 1 ? "mistake" : "mistakes"} · {p.hints} {p.hints === 1 ? "hint" : "hints"}
        </Text>
      </Stack>
      {!finished && <HintToggle id={id} name={name} />}
    </Group>
  );
}
export function Departures() {
  const players = usePuzzleRoom((s) => s.players);
  return (
    <>
      {Object.entries(players).map(
        ([id, p]) =>
          p.left && (
            <Text key={id} size="xs" c="dimmed" px="sm" py={4}>
              <bdi>{p.name}</bdi> · Left · {resultOf(p)}
              <br />
              {Math.ceil(p.play.step / 2) + p.mistakes} attempts · {p.mistakes} mistakes · {p.hints} hints
            </Text>
          ),
      )}
    </>
  );
}

export function RoundBoard({ teacher }: { teacher: boolean }) {
  const { source, local, review, round, choosing } = usePuzzleRoom();
  const initial = useMemo(() => (source ? newGame(source.fen) : null), [source]);
  const game = review ?? local?.game ?? initial;
  if (!game || choosing)
    return teacher ? (
      <ChoosePuzzle />
    ) : (
      <Center h="100%">
        <Text size="sm" c="dimmed">
          Waiting for the teacher to start a puzzle.
        </Text>
      </Center>
    );
  return <PuzzlePosition key={round} game={game} teacher={teacher} />;
}

// A confirmed answer contains the student's move and (if any) the scripted
// reply. Show them in order. Returning to this tab never replays old moves.
function useReply(game: Game, animate: boolean) {
  const [shown, setShown] = useState(game);
  const waiting = animate && shown.moves.length + 2 === game.moves.length;
  useEffect(() => {
    if (!waiting) {
      setShown(game);
      return;
    }
    const id = setTimeout(() => setShown(game), REPLY_DELAY_MS);
    return () => clearTimeout(id);
  }, [waiting, game]);
  return useMemo(() => (waiting ? { ...game, moves: game.moves.slice(0, -1) } : game), [waiting, game]);
}

function PuzzlePosition({ game, teacher }: { game: Game; teacher: boolean }) {
  const { phase, goal, local, deadline, review, source, reveal, request, finish, shapes, draw } =
    usePuzzleRoom();
  const playing = phase === "playing";
  const reviewing = teacher && !!review && !!source;
  const ply = review?.moves.length ?? 0;
  useStepKeys(reviewing, ply, source?.line.length ?? 0, (next) => {
    if (next !== ply) reveal(next);
  });
  const confirmed = useReply(game, playing && local?.feedback === "correct");
  // Keep the piece at its destination while the encrypted answer is in flight.
  // Only the teacher can commit this preview to the private game.
  const pending = local?.pending?.action;
  const shown = useMemo(
    () => (pending?.kind === "move" ? (playUci(confirmed, pending.uci, "fide") ?? confirmed) : confirmed),
    [pending, confirmed],
  );
  const fen = currentFen(shown);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const outcome = gameOutcome(pos);
  const solver = positionFromFen(shown.startFen).turn;
  const last = shown.moves.at(-1);
  const solved = local?.feedback === "solved";
  const points = local && phase === "ended" ? pointsFor(local) : null;
  const movable =
    !!local &&
    playing &&
    !solved &&
    !local.locked &&
    pending?.kind !== "move" &&
    shown === game &&
    pos.turn === solver;
  // A permission change must not reset the board or erase a student's circles.
  const dests = useMemo(() => (movable ? legalDests(pos) : new Map()), [movable, pos]);
  const lastMove = useMemo<[SquareName, SquareName] | undefined>(
    () => (last ? [last.from, last.to] : undefined),
    [last],
  );
  const mark = local?.mark;
  const step = !mark ? 0 : mark.length === 2 ? 1 : 2;
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const [promotion, setPromotion] = useState("");
  const [sync, resync] = useState(0);
  useMoveSounds(confirmed);
  const feedback =
    phase === "ended"
      ? resultOf(local)
      : solved
        ? "Puzzle solved!"
        : local?.locked
          ? "Time’s up"
          : local?.feedback === "wrong"
            ? "Try again"
            : local?.feedback === "correct"
              ? "Correct!"
              : "Your move";
  return (
    <div
      style={{ height: "100%" }}
      data-testid="round-board"
      data-fen={fen.split(" ")[0]}
      tabIndex={reviewing ? -1 : undefined}
      onPointerDownCapture={reviewing ? (e) => e.currentTarget.focus({ preventScroll: true }) : undefined}
    >
      <Board
        fen={fen}
        orientation={solver}
        turnColor={pos.turn}
        dests={dests}
        lastMove={lastMove}
        check={checkedColor(pos)}
        coordinates={coordinates}
        interactive={movable}
        viewOnly={!reviewing && (teacher || !playing || solved || local?.locked === true)}
        annotations={review ? shapes : undefined}
        onAnnotations={reviewing ? draw : undefined}
        syncToken={sync}
        clearSelectionOn={shown}
        arrows={hintArrows(mark, step)}
        marked={hintSquares(mark, step)}
        onMove={(from, to) => {
          if (local?.pending) {
            resync((n) => n + 1);
            return;
          }
          if (needsPromotion(pos, from, to)) {
            setPromotion(from + to);
            resync((n) => n + 1);
          } else request(from + to);
        }}
        above={
          <Group h="100%" gap="xs" wrap="nowrap">
            <Text size="sm" fw={600} truncate>
              {GOALS[goal]}
            </Text>
            <Text ml="auto" size="xs" c="dimmed">
              {outcome ? describeOutcome(outcome) : pos.turn === "white" ? "White to play" : "Black to play"}
            </Text>
            {deadline !== null && <Clock deadline={deadline} />}
          </Group>
        }
        footer={
          reviewing ? (
            <StepControls ply={ply} total={source.line.length} onPly={reveal} />
          ) : teacher && playing ? (
            <Group h={34} justify="center">
              <Button size="xs" data-testid="round-end" onClick={finish}>
                End round
              </Button>
            </Group>
          ) : local ? (
            <Group justify="space-between" wrap="nowrap" h={34}>
              <Text
                role="status"
                size="sm"
                fw={600}
                data-testid="round-feedback"
                c={solved ? "teal" : local.feedback === "wrong" && playing ? "orange" : undefined}
              >
                {feedback}
                {points !== null && ` · ${points} ${Math.abs(points) === 1 ? "pt" : "pts"}`}
              </Text>
              {local.allowed && playing && !solved && (
                <Button
                  size="xs"
                  variant="light"
                  data-testid="round-hint"
                  disabled={!movable || !!local.pending || step === 2}
                  leftSection={<IconBulb size={15} />}
                  onClick={() => request()}
                >
                  {hintButtonLabel(step)}
                </Button>
              )}
            </Group>
          ) : undefined
        }
      />
      <PromotionDialog
        opened={!!promotion && movable}
        color={solver}
        onChoose={(role) => {
          request(promotion + roleToChar(role));
          setPromotion("");
        }}
        onCancel={() => setPromotion("")}
      />
    </div>
  );
}
