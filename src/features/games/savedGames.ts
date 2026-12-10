/**
 * Converting between the game being played and its database record, and
 * saving it automatically after every move.
 */
import { create } from "zustand";
import { describeOutcome, INITIAL_FEN, outcomeOf, resultOf } from "@/features/game/game";
import { type GameMode, type LoadedGame, useGameStore } from "@/features/game/gameStore";
import { gameFromPgn, gameToPgn, type PgnPlayers } from "@/features/game/pgn";
import { computerLevel, DEFAULT_LEVEL } from "@/features/play/levels";
import { commands, type GameInput, type GameRecord } from "@/lib/bindings";

type PlaySession = Pick<
  ReturnType<typeof useGameStore.getState>,
  "game" | "mode" | "playerColor" | "level" | "savedId" | "startedAt"
>;

export function playerNames(
  mode: GameMode,
  playerColor: "white" | "black",
  level: number,
  engineName: string,
): PgnPlayers {
  if (mode === "two_player") return { white: "White", black: "Black" };
  const computer = `${engineName} · Level ${level}`;
  return playerColor === "white" ? { white: "You", black: computer } : { white: computer, black: "You" };
}

export function toGameInput(s: PlaySession, engineName: string): GameInput {
  const outcome = outcomeOf(s.game);
  const players = playerNames(s.mode, s.playerColor, s.level, engineName);
  return {
    id: s.savedId,
    status: outcome ? "finished" : "in_progress",
    mode: s.mode,
    white: players.white,
    black: players.black,
    engineSetupJson:
      s.mode === "vs_engine"
        ? JSON.stringify({ engine: engineName, level: s.level, playerColor: s.playerColor })
        : null,
    startFen: s.game.startFen === INITIAL_FEN ? null : s.game.startFen,
    pgn: gameToPgn(s.game, players, new Date(s.startedAt)),
    result: resultOf(outcome),
    termination: outcome ? describeOutcome(outcome) : null,
    plyCount: s.game.moves.length,
  };
}

/** Rebuilds a playable game from its record. Throws if the PGN cannot be read. */
export function fromRecord(record: GameRecord): LoadedGame {
  let setup: { level?: unknown; playerColor?: unknown } = {};
  try {
    setup = record.engineSetupJson ? JSON.parse(record.engineSetupJson) : {};
  } catch {
    setup = {};
  }
  const level =
    typeof setup.level === "number" && Number.isInteger(setup.level) && setup.level >= 1 && setup.level <= 8
      ? computerLevel(setup.level).level
      : DEFAULT_LEVEL;
  return {
    id: record.id,
    game: gameFromPgn(record.pgn),
    mode: record.mode === "vs_engine" ? "vs_engine" : "two_player",
    playerColor: setup.playerColor === "black" ? "black" : "white",
    level,
    startedAt: record.createdAt,
  };
}

/** The last automatic save's problem, if any, for the UI. */
export const useAutosaveStore = create<{ error: string | null }>()(() => ({ error: null }));

export interface AutosaveDeps {
  save?: (input: GameInput) => Promise<string>;
  engineName: () => string;
}

/**
 * Saves the game whenever it changes (a move, take-back, resignation or the
 * end). Saves run one at a time; changes made during a save are saved right
 * after it. A game with no moves is not saved until its first move, and moves
 * on the free board are not saved at all.
 */
export function startAutosave(deps: AutosaveDeps): () => void {
  const save = deps.save ?? ((input: GameInput) => commands.gamesSave(input));
  let saving = false;
  let pending = false;
  let lastSaved: unknown = null;

  async function flush(): Promise<void> {
    if (saving) {
      pending = true;
      return;
    }
    const s = useGameStore.getState();
    if (s.game === lastSaved) return;
    if (s.game.moves.length === 0 && s.savedId === null) return;
    // The free board is a scratch pad, not a game to keep (a free-board game
    // loaded from an older version is still kept up to date).
    if (s.mode === "two_player" && s.savedId === null) return;
    saving = true;
    const serial = s.gameSerial;
    const snapshot = s.game;
    try {
      const id = await save(toGameInput(s, deps.engineName()));
      lastSaved = snapshot;
      const now = useGameStore.getState();
      if (now.gameSerial === serial && now.savedId === null) now.setSavedId(id);
      useAutosaveStore.setState({ error: null });
    } catch (err) {
      const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
      useAutosaveStore.setState({ error: `The game could not be saved: ${message}` });
    } finally {
      saving = false;
      if (pending) {
        pending = false;
        void flush();
      }
    }
  }

  const unsubscribe = useGameStore.subscribe((state, previous) => {
    if (state.gameSerial !== previous.gameSerial) {
      // A different game: a loaded one is already saved as it is.
      lastSaved = state.savedId !== null ? state.game : null;
      return;
    }
    if (state.game !== previous.game) void flush();
  });
  return unsubscribe;
}
