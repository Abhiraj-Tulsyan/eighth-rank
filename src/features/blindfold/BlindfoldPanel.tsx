import { Button, Group, Kbd, Loader, Progress, Stack, Switch, Text, TextInput } from "@mantine/core";
import { IconEye, IconEyeOff, IconMicrophone } from "@tabler/icons-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Color, currentFen, type Game } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { lastMover, lastMoveSaid, useBlindfoldStore } from "./blindfold";
import {
  type ListenEvent,
  listening,
  listeningError,
  meterPercent,
  type VoiceModelStatus,
} from "./listening";
import { keyLabel, startsListening } from "./listenKey";
import { MicCheckDialog } from "./MicCheckDialog";
import { say, stopSpeaking } from "./speech";
import { legalMoveInfos, routePhrase, type SpokenMoveInfo, type VoiceCommand } from "./spokenMoves";
import { VoiceModelDialog } from "./VoiceModelDialog";

/** The microphone: off, or what it is doing. */
type Mic = "idle" | "starting" | "listening" | Exclude<ListenEvent["kind"], "level">;

const MIC_TEXT: Record<Exclude<Mic, "idle">, string> = {
  starting: "Listening… say your move",
  listening: "Listening… say your move",
  speaking: "Hearing you…",
  thinking: "Working it out…",
};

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

  /** A typed or heard phrase: a command, a move, or a question back. */
  const handlePhrase = (phrase: string) => {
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const phrase = text.trim();
    if (phrase) handlePhrase(phrase);
  };

  // Listening: press I (or the button), speak; it stops when you stop talking.
  const [model, setModel] = useState<VoiceModelStatus | null>(null);
  const [askDownload, setAskDownload] = useState(false);
  const [mic, setMic] = useState<Mic>("idle");
  const [heard, setHeard] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [checking, setChecking] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => {
    listening()
      .modelStatus()
      .then(setModel)
      .catch(() => setModel(null));
  }, []);

  const startListening = async () => {
    if (mic !== "idle") return;
    if (!model?.installed) {
      setAskDownload(true);
      return;
    }
    cancelled.current = false;
    setHeard(null);
    setFeedback(null);
    setMic("starting");
    try {
      await stopSpeaking(); // the microphone must not hear the app's own voice
      await listening().cue();
      setMic("listening");
      const words = await listening().listen((event) => {
        if (event.kind === "level") setLevel(meterPercent(event.level));
        else setMic(event.kind);
      });
      setMic("idle");
      setLevel(0);
      if (cancelled.current) return;
      if (!words) {
        tell(`I didn't hear anything. Press ${keyLabel(latest.current.listenKey)} and say your move.`);
        return;
      }
      setHeard(words);
      handlePhrase(words);
    } catch (err) {
      setMic("idle");
      tell(listeningError(err));
    }
  };
  const listenKey = useSettingsStore((s) => s.settings.listenKey);
  const latest = useRef({ startListening, mic, listenKey });
  latest.current = { startListening, mic, listenKey };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && latest.current.mic !== "idle") {
        cancelled.current = true;
        void listening().cancel();
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      const box = input.current;
      const inField = target?.closest("input, textarea, select, [contenteditable=true], [role=dialog]");
      const where = !inField
        ? "page"
        : box && target === box && box.value === ""
          ? "empty-move-box"
          : "other-field";
      if (!startsListening(e, latest.current.listenKey, where)) return;
      e.preventDefault();
      void latest.current.startListening();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
      <Group gap="xs" wrap="nowrap">
        <Button
          size="xs"
          variant={mic === "idle" ? "light" : "filled"}
          leftSection={mic === "idle" ? <IconMicrophone size={14} /> : <Loader size={12} color="white" />}
          onClick={() => void startListening()}
          aria-label="Speak your move"
        >
          Speak
        </Button>
        <Text size="xs" c="dimmed" data-testid="blindfold-mic" style={{ flex: 1 }}>
          {mic === "idle" ? (
            <>
              or press <Kbd size="xs">{keyLabel(listenKey)}</Kbd>
            </>
          ) : (
            MIC_TEXT[mic]
          )}
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={() => setChecking(true)}>
          Check microphone
        </Button>
      </Group>
      {mic !== "idle" && <Progress value={level} size="sm" aria-label="Microphone level" />}
      {heard && (
        <Text size="sm" data-testid="blindfold-heard">
          Heard: “{heard}”
        </Text>
      )}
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
      <MicCheckDialog opened={checking} onClose={() => setChecking(false)} />
      <VoiceModelDialog
        opened={askDownload}
        downloadMb={model?.downloadMb ?? 148}
        onClose={() => setAskDownload(false)}
        onInstalled={() => {
          setAskDownload(false);
          setModel((m) => (m ? { ...m, installed: true } : m));
          tell(`Listening is ready. Press ${keyLabel(listenKey)} and say your move.`);
        }}
      />
    </Stack>
  );
}
