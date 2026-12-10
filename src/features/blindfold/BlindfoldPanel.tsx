import { Button, Group, Stack, Text, TextInput } from "@mantine/core";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Color, currentFen, type Game } from "@/features/game/game";
import { announcement, useBlindfoldStore } from "./blindfold";
import { legalMoveInfos, routePhrase, type SpokenMoveInfo, type VoiceCommand } from "./spokenMoves";

interface BlindfoldPanelProps {
  game: Game;
  /** Who played a move of this colour, as it is announced: "You", "Stockfish 19", "White". */
  playedBy: (color: Color) => string;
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
  canMove,
  notYourTurn,
  onMove,
  onCommand,
}: BlindfoldPanelProps) {
  const { revealed, setRevealed } = useBlindfoldStore();
  const [text, setText] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fen = currentFen(game);
  const legal = useMemo(() => legalMoveInfos(fen), [fen]);
  const said = announcement(game, playedBy);

  // A move played (by anyone) clears the last message; a take-back or a reset keeps
  // it ("Taken back.") until then.
  const plies = game.moves.length;
  const lastPlies = useRef(plies);
  useEffect(() => {
    if (plies > lastPlies.current) setFeedback(null);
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
        setFeedback(said ?? "No moves yet.");
      } else {
        setFeedback(onCommand(heard.command));
      }
      return;
    }
    if (!canMove) {
      setFeedback(notYourTurn);
      return;
    }
    if (heard.kind === "move") {
      setText("");
      onMove(heard.move);
    } else if (heard.kind === "ambiguous") {
      setFeedback(`Which one: ${heard.candidates.map((m) => m.san).join(" or ")}?`);
    } else {
      const offer = heard.suggestion ? ` Did you mean ${heard.suggestion.san}?` : "";
      setFeedback(`"${phrase}" is not a legal move here.${offer}`);
    }
  };

  return (
    <Stack gap="xs" p="sm" data-testid="blindfold-panel">
      <Text size="lg" fw={700} data-testid="blindfold-announcement">
        {said ?? "No moves yet."}
      </Text>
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
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed">
          Also: take back, new game, resign, show board, repeat
        </Text>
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
