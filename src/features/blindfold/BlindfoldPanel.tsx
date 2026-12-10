import { Button, Group, Stack, Switch, Text, TextInput } from "@mantine/core";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Color, currentFen, type Game } from "@/features/game/game";
import { lastMover, lastMoveSaid, useBlindfoldStore } from "./blindfold";
import { say } from "./speech";
import { legalMoveInfos, routePhrase, type SpokenMoveInfo, type VoiceCommand } from "./spokenMoves";

interface BlindfoldPanelProps {
  game: Game;
  /** Who played a move of this colour, as it is announced: "You", "Stockfish 19", "White". */
  playedBy: (color: Color) => string;
  /** Whether a move by this colour is said out loud (the computer's are; yours are not). */
  speakMove: (color: Color) => boolean;
  /** The player may move now (their turn, and the game is not over). */
  canMove: boolean;
  /** Said when a move is typed out of turn, e.g. "Wait for Stockfish 19's move." */
  notYourTurn: string;
  onMove: (move: SpokenMoveInfo) => void;
  /** Take back, new game, resign. Returns what to tell the player. */
  onCommand: (command: Exclude<VoiceCommand, "reveal" | "hide" | "repeat">) => string;
}

/**
 * The blindfold side panel: what was just played, in words, and a box to type
 * a move the way it would be said ("knight f3", "e takes d5", "castles short")
 * or in notation ("Nf3"). The phrase is matched against the legal moves only.
 */
export function BlindfoldPanel({
  game,
  playedBy,
  speakMove,
  canMove,
  notYourTurn,
  onMove,
  onCommand,
}: BlindfoldPanelProps) {
  const { revealed, setRevealed, speak, setSpeak } = useBlindfoldStore();
  const [text, setText] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fen = currentFen(game);
  const legal = useMemo(() => legalMoveInfos(fen), [fen]);
  // Only the move is said ("knight f6"); who played it is shown, not spoken.
  const last = lastMoveSaid(game);
  const mover = last ? playedBy(lastMover(game)) : null;

  /** Shows a message, and says it when speaking is on. */
  const tell = (message: string) => {
    setFeedback(message);
    if (speak) void say(message);
  };

  // A move played (by anyone) clears the last message, and the move is said; a
  // take-back or a reset keeps the message ("Taken back.") until then.
  const plies = game.moves.length;
  const lastPlies = useRef(plies);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per new move
  useEffect(() => {
    if (plies > lastPlies.current) {
      setFeedback(null);
      if (speak && last && speakMove(lastMover(game))) void say(last.spoken);
    }
    lastPlies.current = plies;
  }, [plies]);
  // The cursor goes back to the box whenever it is the player's move.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus on every new position
  useEffect(() => {
    if (canMove) input.current?.focus();
  }, [fen, canMove]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const phrase = text.trim();
    if (!phrase) return;
    const heard = routePhrase(canMove ? legal : [], phrase);
    if (heard.kind === "command") {
      setText("");
      if (heard.command === "reveal" || heard.command === "hide") {
        setRevealed(heard.command === "reveal");
        setFeedback(null);
      } else if (heard.command === "repeat") {
        setFeedback(last?.written ?? "No moves yet.");
        if (speak) void say(last?.spoken ?? "No moves yet.");
      } else {
        tell(onCommand(heard.command));
      }
      return;
    }
    if (!canMove) {
      tell(notYourTurn);
      return;
    }
    if (heard.kind === "move") {
      setText("");
      onMove(heard.move);
    } else if (heard.kind === "ambiguous") {
      tell(`Which one: ${heard.candidates.map((m) => m.san).join(" or ")}?`);
    } else {
      const offer = heard.suggestion ? ` Did you mean ${heard.suggestion.san}?` : "";
      tell(`"${phrase}" is not a legal move here.${offer}`);
    }
  };

  return (
    <Stack gap="xs" p="sm" data-testid="blindfold-panel">
      <div>
        {mover && (
          <Text size="xs" c="dimmed" data-testid="blindfold-mover">
            {mover} played
          </Text>
        )}
        <Text size="xl" fw={700} data-testid="blindfold-announcement">
          {last?.written ?? "No moves yet."}
        </Text>
      </div>
      <form onSubmit={submit}>
        <TextInput
          ref={input}
          aria-label="Your move"
          placeholder="e4, Nf3, knight f3, castles short…"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </form>
      {feedback && (
        <Text size="sm" c="orange" data-testid="blindfold-feedback">
          {feedback}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Also: take back, new game, resign, show board, repeat
      </Text>
      <Group justify="space-between" wrap="nowrap">
        <Switch
          size="xs"
          label="Say moves out loud"
          checked={speak}
          onChange={(e) => setSpeak(e.currentTarget.checked)}
        />
        <Button
          size="compact-xs"
          variant="default"
          leftSection={revealed ? <IconEyeOff size={14} /> : <IconEye size={14} />}
          onClick={() => setRevealed(!revealed)}
        >
          {revealed ? "Hide pieces" : "Show pieces"}
        </Button>
      </Group>
    </Stack>
  );
}
