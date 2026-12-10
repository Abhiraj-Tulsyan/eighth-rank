import { create } from "zustand";
import { DEFAULT_LEVEL } from "@/features/play/levels";
import {
  type Color,
  currentPosition,
  type Game,
  needsPromotion,
  newGame,
  outcomeOf,
  playMove,
  playUci,
  type Role,
  resign,
  type SquareName,
  takeBack,
} from "./game";

export type MoveAttempt = "played" | "promotion" | "illegal";
export type GameMode = "vs_engine" | "two_player";
export type ColorChoice = Color | "random";

/** Choices for a game against the computer. */
export interface ComputerGameSettings {
  color: ColorChoice;
  level: number;
}

/** A game loaded from the database (to continue or look at). */
export interface LoadedGame {
  id: string;
  game: Game;
  mode: GameMode;
  playerColor: Color;
  level: number;
  startedAt: number;
}

interface GameStore {
  game: Game;
  /**
   * "two_player" is the free board: anyone moves either side. (The name is
   * what the database stores for such games.)
   */
  mode: GameMode;
  /** The human's colour against the computer (white on the free board). */
  playerColor: Color;
  level: number;
  /**
   * The choices the last computer game was started with ("random" stays
   * random), for Play again. Null for a game loaded from the database: Play
   * again then keeps its colour and level.
   */
  lastSettings: ComputerGameSettings | null;
  /** Database id once the game has been saved. */
  savedId: string | null;
  startedAt: number;
  orientation: Color;
  /** A pawn move waiting for the player to choose a piece. */
  pendingPromotion: { from: SquareName; to: SquareName } | null;
  /** Bumped when the board must be redrawn though the position did not change. */
  boardSync: number;
  /**
   * Bumped by anything that invalidates a running computer search: a new
   * game, a take-back, a resignation. Answers for an old generation are dropped.
   */
  generation: number;
  /** Bumped only when a different game starts (the engine gets `ucinewgame`). */
  gameSerial: number;
  thinking: boolean;
  engineError: string | null;

  tryMove(from: SquareName, to: SquareName): MoveAttempt;
  promote(role: Role): boolean;
  cancelPromotion(): void;
  /** A fresh free board (the start screen of Play). */
  newBoard(): void;
  /** A new game against the computer. */
  startGame(settings: ComputerGameSettings, random?: () => number): void;
  /** Another game against the computer with the same choices as this one. */
  playAgain(random?: () => number): void;
  loadGame(loaded: LoadedGame): void;
  takeBack(): void;
  resign(): void;
  flip(): void;
  setSavedId(id: string): void;
  /** Called by the computer opponent with its move for `generation`. */
  applyComputerMove(uci: string, generation: number): boolean;
  setThinking(thinking: boolean): void;
  setEngineError(message: string | null): void;
}

/** Whether a person may move now (not the computer's turn, game not over). */
export function isHumanTurn(s: Pick<GameStore, "game" | "mode" | "playerColor">): boolean {
  if (outcomeOf(s.game)) return false;
  return s.mode === "two_player" || currentPosition(s.game).turn === s.playerColor;
}

export const useGameStore = create<GameStore>()((set, get) => ({
  game: newGame(),
  mode: "two_player",
  playerColor: "white",
  level: DEFAULT_LEVEL,
  lastSettings: null,
  savedId: null,
  startedAt: Date.now(),
  orientation: "white",
  pendingPromotion: null,
  boardSync: 0,
  generation: 0,
  gameSerial: 0,
  thinking: false,
  engineError: null,

  tryMove(from, to) {
    const state = get();
    if (!isHumanTurn(state)) {
      set((s) => ({ boardSync: s.boardSync + 1 }));
      return "illegal";
    }
    if (needsPromotion(currentPosition(state.game), from, to)) {
      set({ pendingPromotion: { from, to } });
      return "promotion";
    }
    const next = playMove(state.game, from, to);
    if (!next) {
      set((s) => ({ boardSync: s.boardSync + 1 }));
      return "illegal";
    }
    set({ game: next });
    return "played";
  },

  promote(role) {
    const { game, pendingPromotion } = get();
    if (!pendingPromotion) return false;
    const next = playMove(game, pendingPromotion.from, pendingPromotion.to, role);
    if (!next) {
      set((s) => ({ pendingPromotion: null, boardSync: s.boardSync + 1 }));
      return false;
    }
    set({ game: next, pendingPromotion: null });
    return true;
  },

  cancelPromotion() {
    set((s) => ({ pendingPromotion: null, boardSync: s.boardSync + 1 }));
  },

  newBoard() {
    set((s) => ({
      game: newGame(),
      mode: "two_player",
      playerColor: "white",
      savedId: null,
      startedAt: Date.now(),
      orientation: "white",
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      thinking: false,
      engineError: null,
    }));
  },

  startGame(settings, random = Math.random) {
    const playerColor: Color =
      settings.color === "random" ? (random() < 0.5 ? "white" : "black") : settings.color;
    set((s) => ({
      game: newGame(),
      mode: "vs_engine",
      playerColor,
      level: settings.level,
      lastSettings: { color: settings.color, level: settings.level },
      savedId: null,
      startedAt: Date.now(),
      orientation: playerColor,
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      thinking: false,
      engineError: null,
    }));
  },

  playAgain(random = Math.random) {
    const s = get();
    get().startGame(s.lastSettings ?? { color: s.playerColor, level: s.level }, random);
  },

  loadGame(loaded) {
    set((s) => ({
      game: loaded.game,
      mode: loaded.mode,
      playerColor: loaded.playerColor,
      level: loaded.level,
      lastSettings: null,
      savedId: loaded.id,
      startedAt: loaded.startedAt,
      orientation: loaded.mode === "vs_engine" ? loaded.playerColor : "white",
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      thinking: false,
      engineError: null,
    }));
  },

  takeBack() {
    const { game, mode, playerColor } = get();
    if (game.moves.length === 0) return;
    let back = takeBack(game, 1);
    // Against the computer, go back to the person's own turn.
    if (mode === "vs_engine" && back.moves.length > 0 && currentPosition(back).turn !== playerColor) {
      back = takeBack(back, 1);
    }
    set((s) => ({
      game: back,
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      thinking: false,
      engineError: null,
    }));
  },

  resign() {
    const { game, mode, playerColor } = get();
    if (outcomeOf(game)) return;
    const who = mode === "vs_engine" ? playerColor : currentPosition(game).turn;
    set((s) => ({
      game: resign(game, who),
      pendingPromotion: null,
      generation: s.generation + 1,
      thinking: false,
    }));
  },

  flip() {
    set((s) => ({ orientation: s.orientation === "white" ? "black" : "white" }));
  },

  setSavedId(id) {
    set({ savedId: id });
  },

  applyComputerMove(uci, generation) {
    if (generation !== get().generation) return false;
    const next = playUci(get().game, uci);
    if (!next) {
      set({ engineError: `the engine suggested an impossible move (${uci})` });
      return false;
    }
    set({ game: next });
    return true;
  },

  setThinking(thinking) {
    set({ thinking });
  },

  setEngineError(message) {
    set({ engineError: message });
  },
}));
