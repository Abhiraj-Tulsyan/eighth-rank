/**
 * Create a puzzle (or change one), in two steps:
 * 1. the position: pieces dragged on and off the board (EditorBoard), the
 *    side to play, castling and en passant where they apply, and what is
 *    wrong with the position in plain words until it is fixed;
 * 2. the solution, played on the board for both sides with the engine's help
 *    (eval bar, engine lines, move marks; each can be switched off), then a
 *    name and a note, and Save.
 */
import {
  ActionIcon,
  Alert,
  Button,
  Checkbox,
  Divider,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowBack,
  IconArrowsUpDown,
  IconChevronDown,
  IconDeviceFloppy,
  IconEraser,
  IconFileImport,
  IconPlayerSkipBack,
  IconPlayerTrackNext,
} from "@tabler/icons-react";
import { createContext, type FocusEvent, type ReactNode, useContext, useMemo, useState } from "react";
import { useAnalysisStore, useEngineHelp } from "@/features/analysis/analysis";
import { EngineLines } from "@/features/analysis/EngineLines";
import { EvalBar } from "@/features/analysis/EvalBar";
import { moveKey, QUALITY_LABEL } from "@/features/analysis/moveQuality";
import { Board, type BoardBadge } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  checkedColor,
  currentFen,
  gameOutcome,
  legalDests,
  needsPromotion,
  positionFromFen,
  type Role,
  type SquareName,
} from "@/features/game/game";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import own from "./CustomPuzzles.module.css";
import { type Draft, MAX_NAME, MAX_NOTE, useCustomPuzzlesStore, useRoundEditor } from "./customPuzzlesStore";
import { EditorBoard } from "./EditorBoard";
import { type CastlingRight, castlingOptions, editorFen, epOptions, problems } from "./editor";
import { PickedNote } from "./PickedNote";
import { MAX_SOLUTION_PLIES, solutionGame, solutionProblem } from "./solution";

const EditorContext = createContext(useCustomPuzzlesStore);
type EditorProps = {
  tabs: ReactNode;
  phone?: boolean;
  onUse?: ((fen: string, line: string[]) => void) | undefined;
};
const SIDE = { white: "White", black: "Black" } as const;
const PROMOTION_LETTER: Partial<Record<Role, string>> = { queen: "q", rook: "r", bishop: "b", knight: "n" };
const CASTLING_LABEL: Record<CastlingRight, string> = {
  K: "White can castle short (O-O)",
  Q: "White can castle long (O-O-O)",
  k: "Black can castle short (O-O)",
  q: "Black can castle long (O-O-O)",
};

export function PuzzleEditor({ tabs, onUse, phone = false }: EditorProps) {
  const useEditor = onUse ? useRoundEditor : useCustomPuzzlesStore;
  const draft = useEditor((s) => s.draft);
  if (!draft) return null;
  return (
    <EditorContext.Provider value={useEditor}>
      {draft.stage === "position" ? (
        <PositionStep phone={phone} tabs={tabs} draft={draft} allowAnalysis={!onUse} />
      ) : (
        <SolutionStep phone={phone} tabs={tabs} draft={draft} onUse={onUse} />
      )}
    </EditorContext.Provider>
  );
}

/** The editor's title, which step this is, and Cancel (asking first when something was changed). */
function EditorHeader({ draft, step, phone = false }: { draft: Draft; step: string; phone?: boolean }) {
  const store = useContext(EditorContext).getState;
  const [confirm, setConfirm] = useState(false);
  return (
    <div className={own.header}>
      <Group justify="space-between" wrap="nowrap" mih={32}>
        {(!phone || !confirm) && (
          <Title order={4}>
            {phone
              ? draft.stage === "position"
                ? "1. Set the position"
                : "2. Play the solution"
              : draft.id
                ? "Edit puzzle"
                : "New puzzle"}
          </Title>
        )}
        {confirm ? (
          <Group gap={4} wrap="nowrap">
            <Text size="xs">Leave without saving?</Text>
            <Button size="compact-xs" color="red" onClick={() => store().close()}>
              Leave
            </Button>
            <Button size="compact-xs" variant="default" onClick={() => setConfirm(false)}>
              Stay
            </Button>
          </Group>
        ) : (
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            onClick={() => (draft.changed ? setConfirm(true) : store().close())}
          >
            Cancel
          </Button>
        )}
      </Group>
      {!phone && (
        <Text size="xs" c="dimmed" fw={600} data-testid="editor-step">
          {step}
        </Text>
      )}
    </div>
  );
}

// The keyboard and bottom navigation reduce the usable part of the form.
// Wait until WebView has performed its own focus scroll before centering.
function revealField({ target }: FocusEvent<HTMLDivElement>) {
  if (!target.matches("input[type=text], input:not([type]), textarea")) return;
  requestAnimationFrame(() => {
    if (target === document.activeElement) target.scrollIntoView({ block: "center" });
  });
}

function FenLoader() {
  const store = useContext(EditorContext).getState;
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = (control: HTMLElement) => {
    const why = store().loadFen(text);
    setError(why);
    if (!why) {
      setText("");
      // A phone has one scroll area for the board and the form.
      const editor = control.closest("[data-phone-editor]");
      if (editor) {
        control.blur();
        editor.scrollTop = 0;
      }
    }
  };
  return (
    <Stack gap={4}>
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <TextInput
          size="xs"
          flex={1}
          aria-label="FEN"
          placeholder="Paste a FEN"
          value={text}
          error={error}
          onChange={(e) => {
            setText(e.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") load(e.currentTarget);
          }}
        />
        <Button
          size="xs"
          variant="default"
          leftSection={<IconFileImport size={14} />}
          onClick={(e) => load(e.currentTarget)}
        >
          Load
        </Button>
      </Group>
    </Stack>
  );
}

function PositionStep({
  phone,
  tabs,
  draft,
  allowAnalysis,
}: {
  tabs: ReactNode;
  draft: Draft;
  phone: boolean;
  allowAnalysis: boolean;
}) {
  const store = useContext(EditorContext).getState;
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const { setup } = draft;
  const found = useMemo(() => problems(setup), [setup]);
  const castling = castlingOptions(setup.placement);
  const enPassant = useMemo(() => epOptions(setup), [setup]);
  const fen = editorFen(setup);

  return (
    <div
      className={classes.page}
      data-phone-editor={phone ? "setup" : undefined}
      onFocusCapture={phone ? revealField : undefined}
    >
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <EditorBoard
            placement={setup.placement}
            orientation={draft.orientation}
            coordinates={coordinates}
            picked={draft.picked}
            onChange={(placement) => store().setPlacement(placement)}
            onPlace={(square) => store().place(square)}
            onPick={(code) => store().pick(code)}
            tools={
              phone ? (
                <>
                  <Button
                    variant="subtle"
                    color="gray"
                    leftSection={<IconArrowBack size={18} />}
                    disabled={!draft.past.length}
                    onClick={() => store().undoSetup()}
                  >
                    Undo
                  </Button>
                  <Button
                    variant="subtle"
                    color="gray"
                    aria-label="Clear board"
                    leftSection={<IconEraser size={18} />}
                    onClick={() => store().clear()}
                  >
                    Clear
                  </Button>
                  <Button
                    variant="subtle"
                    color="gray"
                    aria-label="Flip board"
                    leftSection={<IconArrowsUpDown size={18} />}
                    onClick={() => store().flip()}
                  >
                    Flip
                  </Button>
                  <ActionIcon
                    data-show-setup
                    aria-label="Show setup"
                    variant="light"
                    onClick={(e) => {
                      const editor = e.currentTarget.closest("[data-phone-editor]");
                      editor
                        ?.querySelector('[data-testid="puzzle-editor"]')
                        ?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <IconChevronDown size={20} />
                  </ActionIcon>
                </>
              ) : (
                <>
                  <Tooltip label="Undo" openDelay={400}>
                    <ActionIcon
                      variant="default"
                      size={30}
                      aria-label="Undo"
                      disabled={!draft.past.length}
                      onClick={() => store().undoSetup()}
                    >
                      <IconArrowBack size={16} />
                    </ActionIcon>
                  </Tooltip>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconEraser size={14} />}
                    onClick={() => store().clear()}
                  >
                    Clear board
                  </Button>
                  <Tooltip label="Flip board" openDelay={400}>
                    <ActionIcon
                      variant="default"
                      size={30}
                      aria-label="Flip board"
                      onClick={() => store().flip()}
                    >
                      <IconArrowsUpDown size={16} />
                    </ActionIcon>
                  </Tooltip>
                </>
              )
            }
          />
        </div>
      </div>

      <Paper className={`${classes.panel} ${own.panel}`} withBorder radius={0} data-testid="puzzle-editor">
        {tabs}
        <EditorHeader phone={phone} draft={draft} step="Step 1 of 2: set up the position" />
        <div className={own.content}>
          <Stack gap="sm" p="sm">
            {!phone && (
              <Text size="sm">
                Drag pieces onto the board from above and under it; drag a piece off the board to take it
                away. Or pick a piece, then click squares.
              </Text>
            )}
            {draft.picked && <PickedNote picked={draft.picked} onStop={() => store().pick(null)} />}
            {allowAnalysis && (
              <Group gap="xs">
                <Button size="xs" variant="default" onClick={() => store().startFrom("analysis")}>
                  From the Analysis board
                </Button>
              </Group>
            )}
            <FenLoader />

            <div>
              <Text size="xs" fw={600} c="dimmed" mb={4}>
                Side to play (the one who solves the puzzle)
              </Text>
              <SegmentedControl
                fullWidth
                size="xs"
                aria-label="Side to play"
                value={setup.turn}
                onChange={(turn) => store().setTurn(turn as "white" | "black")}
                data={[
                  { value: "white", label: "White to play" },
                  { value: "black", label: "Black to play" },
                ]}
              />
            </div>
            {castling.length > 0 && (
              <Stack gap={6} data-testid="editor-castling">
                {castling.map((right) => (
                  <Checkbox
                    key={right}
                    size="xs"
                    label={CASTLING_LABEL[right]}
                    checked={setup.castling[right]}
                    onChange={(e) => store().setCastling(right, e.currentTarget.checked)}
                  />
                ))}
              </Stack>
            )}
            {enPassant.length > 0 && (
              <Stack gap={6} data-testid="editor-en-passant">
                {enPassant.map((option) => (
                  <Checkbox
                    key={option.square}
                    size="xs"
                    label={`${SIDE[setup.turn === "white" ? "black" : "white"]}'s last move was ${option.from}–${option.to}: ${SIDE[setup.turn]} may take it en passant on ${option.square}`}
                    checked={setup.epSquare === option.square}
                    onChange={(e) => store().setEpSquare(e.currentTarget.checked ? option.square : null)}
                  />
                ))}
              </Stack>
            )}

            {found.length > 0 ? (
              <Alert
                color="orange"
                variant="light"
                py="xs"
                title="Fix this first"
                data-testid="editor-problems"
              >
                <ul className={own.problems}>
                  {found.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Alert>
            ) : (
              <Text size="sm" c="teal" fw={600} data-testid="editor-ready">
                The position is ready.
              </Text>
            )}
            {draft.solutionCleared ? (
              <Text size="xs" c="dimmed" data-testid="editor-solution-cleared">
                The position changed, so the solution you played was cleared.
              </Text>
            ) : (
              draft.fen &&
              draft.solution.length > 0 &&
              draft.fen === fen && (
                <Text size="xs" c="dimmed">
                  Changing the position clears the solution you played.
                </Text>
              )
            )}
            <Button
              rightSection={<IconPlayerTrackNext size={16} />}
              disabled={found.length > 0}
              onClick={() => store().toSolution()}
            >
              Next: play the solution
            </Button>
            <Text size="xs" c="dimmed" data-testid="editor-fen">
              {fen}
            </Text>
          </Stack>
        </div>
      </Paper>
    </div>
  );
}

function SolutionStep({ tabs, draft, onUse, phone = false }: EditorProps & { draft: Draft }) {
  const useEditor = useContext(EditorContext);
  const store = useEditor.getState;
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const help = useEditor((s) => s.help);
  const analysis = useAnalysisStore();
  const [promotion, setPromotion] = useState<{ from: SquareName; to: SquareName } | null>(null);
  const [sync, setSync] = useState(0);
  const startFen = draft.fen as string;
  const game = useMemo(() => solutionGame(startFen, draft.solution), [startFen, draft.solution]);
  const fen = currentFen(game);
  const pos = useMemo(() => positionFromFen(fen), [fen]);
  const ended = gameOutcome(pos);
  const full = draft.solution.length >= MAX_SOLUTION_PLIES;
  const solver = positionFromFen(startFen).turn;
  useMoveSounds(game);
  useEngineHelp(help.evalBar || help.lines || help.marks, game.startFen, draft.solution, fen);

  const qualityOf = (i: number) => {
    const move = game.moves[i];
    if (!help.marks || !move) return null;
    const before = i === 0 ? game.startFen : (game.moves[i - 1]?.fenAfter ?? "");
    return analysis.judgements[moveKey(before, move.uci)] ?? null;
  };
  const last = game.moves.at(-1);
  const lastQuality = qualityOf(game.moves.length - 1);
  // The same array while the mark stays, so the board does not redraw its shapes on every engine line.
  const badges = useMemo<BoardBadge[]>(
    () =>
      last && lastQuality
        ? [
            {
              square: last.to,
              text: QUALITY_LABEL[lastQuality].symbol,
              color: QUALITY_LABEL[lastQuality].color,
              name: lastQuality,
            },
          ]
        : [],
    [last, lastQuality],
  );
  const best = analysis.fen === fen ? analysis.lines[0] : undefined;

  const onMove = (from: SquareName, to: SquareName) => {
    if (needsPromotion(pos, from, to)) {
      setPromotion({ from, to });
      return;
    }
    if (!store().play(`${from}${to}`)) setSync((n) => n + 1);
  };

  const unfinished = solutionProblem(startFen, draft.solution);
  const start = positionFromFen(startFen);
  const blackFirst = start.turn === "black";

  return (
    <div
      className={classes.page}
      data-phone-editor={phone ? "solution" : undefined}
      onFocusCapture={phone ? revealField : undefined}
    >
      <div className={classes.boardArea}>
        <div className={classes.boardFrame}>
          <Board
            fen={fen}
            orientation={draft.orientation}
            turnColor={pos.turn}
            dests={ended || full ? new Map() : legalDests(pos)}
            lastMove={last ? [last.from, last.to] : undefined}
            check={checkedColor(pos)}
            coordinates={coordinates}
            interactive={!ended && !full}
            syncToken={sync}
            onMove={onMove}
            badges={badges}
            aside={
              help.evalBar ? (
                <EvalBar
                  score={best?.score ?? null}
                  turn={pos.turn}
                  orientation={draft.orientation}
                  outcome={ended}
                />
              ) : undefined
            }
          />
        </div>
        <Group gap={6} justify="center" data-solution-tools="">
          <Button
            variant="default"
            leftSection={<IconArrowBack size={16} />}
            disabled={draft.solution.length === 0}
            onClick={() => store().takeBack()}
          >
            {phone ? "Undo" : "Take back"}
          </Button>
          <Button
            variant="default"
            leftSection={<IconPlayerSkipBack size={16} />}
            disabled={draft.solution.length === 0}
            onClick={() => store().restart()}
          >
            {phone ? "Restart" : "Start again"}
          </Button>
          {phone ? (
            <Button
              variant="subtle"
              color="gray"
              leftSection={<IconArrowsUpDown size={18} />}
              aria-label="Flip board"
              onClick={() => store().flip()}
            >
              Flip
            </Button>
          ) : (
            <Tooltip label="Flip board" openDelay={400}>
              <ActionIcon
                variant="default"
                size="lg"
                aria-label="Flip board"
                onClick={() => store().flip()}
                ml="sm"
              >
                <IconArrowsUpDown size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </div>

      <Paper className={`${classes.panel} ${own.panel}`} withBorder radius={0} data-testid="puzzle-editor">
        {tabs}
        <EditorHeader
          phone={phone}
          draft={draft}
          step={
            onUse ? "Step 2 of 2 · Play the solution" : "Step 2 of 2: play the solution, then name the puzzle"
          }
        />
        <div className={own.content}>
          <Stack gap="sm" p="sm">
            <Text size="sm">
              {phone ? (
                `Play both sides. Finish with ${SIDE[solver]}.`
              ) : (
                <>
                  Play the solution on the board: {SIDE[solver]}'s moves and the replies. It ends with{" "}
                  {SIDE[solver]}'s move.
                </>
              )}
            </Text>
            <Group gap="md">
              <Switch
                size="xs"
                label="Eval bar"
                checked={help.evalBar}
                onChange={(e) => store().setHelp({ evalBar: e.currentTarget.checked })}
              />
              <Switch
                size="xs"
                label="Engine lines"
                checked={help.lines}
                onChange={(e) => store().setHelp({ lines: e.currentTarget.checked })}
              />
              <Switch
                size="xs"
                label="Move marks"
                checked={help.marks}
                onChange={(e) => store().setHelp({ marks: e.currentTarget.checked })}
              />
            </Group>
            {help.lines && (
              <EngineLines
                fen={fen}
                selected={null}
                onSelect={(line) => line.pv[0] && store().play(line.pv[0])}
                lineTitle="Play this line's first move"
              />
            )}

            {draft.solution.length === 0 ? (
              <Text size="sm" c="dimmed" data-testid="solution-empty">
                No moves yet.
              </Text>
            ) : (
              <ol className={own.solution} aria-label="Solution" data-testid="solution-moves">
                {game.moves.map((move, i) => {
                  const ply = i + (blackFirst ? 1 : 0);
                  const number = start.fullmoves + Math.floor(ply / 2);
                  const white = ply % 2 === 0;
                  const quality = qualityOf(i);
                  const prefix = white ? `${number}.` : i === 0 ? `${number}…` : null;
                  return (
                    <li key={move.fenAfter} data-uci={move.uci}>
                      {prefix && <span className={own.moveNumber}>{prefix}</span>}
                      <span className={i % 2 === 0 ? undefined : own.reply}>{move.san}</span>
                      {quality && (
                        <span
                          className={own.quality}
                          style={{ color: QUALITY_LABEL[quality].color }}
                          title={QUALITY_LABEL[quality].name}
                          data-quality={quality}
                          data-testid="move-quality"
                        >
                          {QUALITY_LABEL[quality].symbol}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
            {unfinished && (
              <Text size="xs" c="dimmed" data-testid="solution-problem">
                {unfinished}
              </Text>
            )}
            {full && (
              <Text size="xs" c="dimmed">
                That is as long as a solution can be.
              </Text>
            )}
            <Button
              variant="default"
              size="xs"
              w="fit-content"
              onClick={() => store().toPosition()}
              data-testid="change-position"
            >
              Change the position
            </Button>

            {onUse ? (
              <Button
                data-testid="round-use"
                disabled={!!unfinished}
                onClick={() => {
                  onUse(startFen, draft.solution);
                  store().close();
                }}
              >
                Use puzzle
              </Button>
            ) : (
              <>
                <Divider />
                <TextInput
                  label="Name"
                  withAsterisk
                  description={`Up to ${MAX_NAME} characters. Names may repeat.`}
                  placeholder="Mate in two on the back rank"
                  maxLength={MAX_NAME}
                  value={draft.name}
                  onChange={(e) => store().setName(e.currentTarget.value)}
                />
                <Textarea
                  label="Note"
                  description="Optional, shown with the puzzle: a hint, or where it comes from."
                  maxLength={MAX_NOTE}
                  autosize
                  minRows={2}
                  maxRows={4}
                  value={draft.note}
                  onChange={(e) => store().setNote(e.currentTarget.value)}
                />
                {draft.error && (
                  <Alert color="red" variant="light" py="xs" data-testid="editor-error">
                    {draft.error}
                  </Alert>
                )}
                <Button
                  leftSection={<IconDeviceFloppy size={16} />}
                  loading={draft.saving}
                  onClick={() => void store().save()}
                >
                  Save puzzle
                </Button>
              </>
            )}
          </Stack>
        </div>
      </Paper>

      <PromotionDialog
        opened={promotion !== null}
        color={pos.turn}
        onChoose={(role) => {
          if (promotion) store().play(`${promotion.from}${promotion.to}${PROMOTION_LETTER[role] ?? ""}`);
          setPromotion(null);
        }}
        onCancel={() => {
          setPromotion(null);
          setSync((n) => n + 1);
        }}
      />
    </div>
  );
}
