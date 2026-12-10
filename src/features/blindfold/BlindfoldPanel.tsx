import { Button, Group, Kbd, Loader, Modal, Progress, Stack, Switch, Text, TextInput } from "@mantine/core";
import { IconEye, IconEyeOff, IconMicrophone } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Color, currentFen, type Game } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { lastMover, lastMoveSaid, useBlindfoldStore, writtenMove } from "./blindfold";
import {
  type ListenEvent,
  listening,
  listeningError,
  meterPercent,
  useVoiceStore,
  voicePackInstalled,
} from "./listening";
import { keyLabel, startsListening } from "./listenKey";
import { useRoomCheck } from "./roomCheck";
import { matchBySound, type SoundVerdict } from "./soundMatch";
import { say, stopSpeaking } from "./speech";
import {
  legalMoveInfos,
  moveNamed,
  namedMoveSaid,
  routePhrase,
  type SpokenMoveInfo,
  spokenMove,
  type VoiceCommand,
} from "./spokenMoves";

/** The microphone: off, or what it is doing. */
type Mic = "idle" | "starting" | "listening" | Exclude<ListenEvent["kind"], "level">;

const MIC_TEXT: Record<Exclude<Mic, "idle">, string> = {
  starting: "Listening… say your move",
  listening: "Listening… say your move",
  speaking: "Hearing you…",
  thinking: "Working it out…",
};

/** "knight takes e5" → "Knight takes e5": a move at the start of a sentence. */
const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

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

  /** Shows a message, and says it when speaking is on (`spoken`: the same with squares spaced, "e 4"). */
  const tell = (message: string, spoken = message) => {
    setFeedback(message);
    if (speak) void say(spoken);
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

  /** A single move offered back ("Did you mean rook h8?"): "yes" plays it. */
  const suggestion = useRef<SpokenMoveInfo | null>(null);
  const said = (m: SpokenMoveInfo) => writtenMove(spokenMove(m));

  /** A typed or heard phrase: a command, a move, or a question back. */
  const handlePhrase = (phrase: string) => {
    suggestion.current = null;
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
      if (heard.suggestion) suggestion.current = heard.suggestion;
      tell(`"${phrase}" is not a legal move here.${offer}`);
    }
  };

  /**
   * "<move> is not a legal move here." and/or "Did you mean X?" (then "yes"
   * plays X) or "Did you mean X or Y?". `illegal` is the move as said, spaced
   * ("knight takes e 5").
   */
  const askBack = (illegal: string | null, options: readonly SpokenMoveInfo[]) => {
    const [a, b] = options;
    suggestion.current = a && !b ? a : null;
    const question = (name: (m: SpokenMoveInfo) => string) =>
      a ? `Did you mean ${name(a)}${b ? ` or ${name(b)}` : ""}?` : "";
    const lead = (move: string) => (illegal ? `${capitalised(move)} is not a legal move here.` : "");
    const sentence = (move: string, name: (m: SpokenMoveInfo) => string) =>
      [lead(move), question(name)].filter(Boolean).join(" ");
    tell(sentence(writtenMove(illegal ?? ""), said), sentence(illegal ?? "", spokenMove));
  };

  /**
   * What the microphone heard. "Yes" answers "Did you mean…?". Clear words go
   * through the same rules as typing, and are taken as said: a clearly named
   * move that is not legal is reported, with the nearest legal move offered
   * back, never played in its place. Only words that are not chess ("Rook
   * etched.") are matched to the legal moves by sound, and played only when
   * one move is clearly the closest; otherwise the player is asked.
   */
  const handleHeard = async (words: string) => {
    const offered = suggestion.current;
    suggestion.current = null;
    if (offered && /^\s*(yes|yeah|yep|correct|right|that one)\b/i.test(words)) {
      onMove(offered);
      return;
    }
    const byWords = routePhrase(canMove ? legal : [], words);
    if (byWords.kind === "command" || byWords.kind === "move" || !canMove) {
      handlePhrase(words);
      return;
    }
    let verdict: SoundVerdict = { kind: "none" };
    try {
      verdict = await matchBySound(words, legal, (texts) => listening().sounds(texts));
    } catch {
      // no sounds on this computer: words only
    }
    const named = byWords.kind === "unknown" ? moveNamed(words) : null;
    if (named) {
      // Heard clearly, and not legal: say so; the sounds only pick what to offer.
      const bySound =
        verdict.kind === "ask"
          ? verdict.options
          : verdict.kind === "move"
            ? [verdict.move]
            : verdict.kind === "illegal" && verdict.nearest
              ? [verdict.nearest]
              : [];
      const byTypo = byWords.kind === "unknown" && byWords.suggestion ? [byWords.suggestion] : [];
      askBack(namedMoveSaid(named), bySound.length > 0 ? bySound : byTypo);
      return;
    }
    if (verdict.kind === "move") {
      setHeard(`${words} → ${said(verdict.move)}`);
      onMove(verdict.move);
    } else if (verdict.kind === "ask") {
      askBack(null, verdict.options);
    } else if (verdict.kind === "illegal") {
      askBack(verdict.phrase, verdict.nearest ? [verdict.nearest] : []);
    } else {
      handlePhrase(words);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const phrase = text.trim();
    if (phrase) handlePhrase(phrase);
  };

  // Listening: press I (or the button), speak; it stops when you stop talking.
  // It needs the voice set up once (Settings → Blindfold → Voice setup).
  const navigate = useNavigate();
  const status = useVoiceStore((s) => s.status);
  const refreshVoice = useVoiceStore((s) => s.refresh);
  const voiceReady = useSettingsStore((s) => s.settings.voiceReady) && voicePackInstalled(status);
  const [mic, setMic] = useState<Mic>("idle");
  const [heard, setHeard] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const cancelled = useRef(false);
  const openSetup = () => void navigate({ to: "/settings", hash: "blindfold" });
  useEffect(() => {
    void refreshVoice();
  }, [refreshVoice]);

  // Each time blindfold starts with voice set up: two seconds of the room, so
  // the noise removal knows it before the first move.
  const room = useRoomCheck();
  const [roomOpen, setRoomOpen] = useState(false);
  const roomChecked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when voice is known to be ready
  useEffect(() => {
    if (!voiceReady || roomChecked.current) return;
    roomChecked.current = true;
    setRoomOpen(true);
    void room.run().then((result) => {
      if (result.kind === "done") {
        setRoomOpen(false);
        tell(`Ready. Press ${keyLabel(listenKey)} and say your move.`);
      }
    });
  }, [voiceReady]);

  const startListening = async () => {
    if (mic !== "idle") return;
    if (!voiceReady) {
      tell("Set up voice first: Settings, Blindfold, Voice setup.");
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
      await handleHeard(words);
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
      {voiceReady ? (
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
          <Button size="compact-xs" variant="subtle" onClick={openSetup}>
            Voice setup
          </Button>
        </Group>
      ) : (
        <Group gap="xs" wrap="nowrap" data-testid="blindfold-voice-off">
          <Text size="xs" c="dimmed" style={{ flex: 1 }}>
            Speak your moves instead of typing: set up voice once (a download and a microphone check).
          </Text>
          <Button size="xs" variant="light" leftSection={<IconMicrophone size={14} />} onClick={openSetup}>
            Set up voice
          </Button>
        </Group>
      )}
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
      <Modal opened={roomOpen} onClose={() => setRoomOpen(false)} title="Getting ready" centered size="sm">
        <Stack gap="sm" data-testid="room-check">
          <Text size="sm">Stay quiet for 2 seconds while the microphone learns the room.</Text>
          <Progress value={room.meter} aria-label="Room level" color="gray" animated={room.busy} />
          {room.result?.kind === "error" && (
            <Text size="sm" c="red">
              {room.result.message}
            </Text>
          )}
          {room.result?.kind === "error" && (
            <Group justify="flex-end">
              <Button size="xs" variant="default" onClick={openSetup}>
                Voice setup
              </Button>
              <Button size="xs" onClick={() => setRoomOpen(false)}>
                Close
              </Button>
            </Group>
          )}
        </Stack>
      </Modal>
    </Stack>
  );
}
