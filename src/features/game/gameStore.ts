import { opposite } from "chessops/util";
import { create } from "zustand";
import { DEFAULT_LEVEL } from "@/features/play/levels";
import {
  type Clock,
  flagFallen,
  newClock,
  pressClock,
  resumeClock,
  stopClock,
  type TimeControl,
} from "./clock";
import {
  agreeDraw,
  type Color,
  currentPosition,
  flag,
  type Game,
  needsPromotion,
  newGame,
  outcomeOf,
  playMove,
  playUci,
  positionFromFen,
  type Role,
  resign,
  type SquareName,
  takeBack,
} from "./game";

export type MoveAttempt = "played" | "promotion" | "illegal";
/**
 * - "vs_engine": a game against the computer;
 * - "vs_friend": a game between two people taking turns on this computer, with a clock or none;
 * - "two_player": the free board (anyone moves either side; not a game, nothing is saved).
 */
export type GameMode = "vs_engine" | "two_player" | "vs_friend";
export type ColorChoice = Color | "random";

/** Choices for a game between two people on this computer. */
export interface FriendGameSettings {
  /** Null: no clock. */
  timeControl: TimeControl | null;
  /** Turn the board after each move, so the player to move sees it from their side. */
  turnBoard: boolean;
}

const NO_FRIEND_GAME: FriendGameSettings = { timeControl: null, turnBoard: false };

/** Choices for a game against the computer. */
export interface ComputerGameSettings {
  color: ColorChoice;
  /** Stockfish's level. */
  level: number;
  /** Maia's rating, when Maia plays instead of Stockfish. */
  maia?: number | null;
}

/** A game loaded from the database (to continue or look at). */
export interface LoadedGame {
  id: string;
  game: Game;
  mode: GameMode;
  playerColor: Color;
  level: number;
  maia?: number | null;
  startedAt: number;
  /** A game between two people: its settings and the clock after each move (from the PGN). */
  friend?: FriendGameSettings & { clocks: (number | null)[] };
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
  /** Stockfish's level (when `maia` is null). */
  level: number;
  /** The computer is Maia, playing like people of this rating; null: Stockfish. */
  maia: number | null;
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
  /**
   * Counts what is done on the board: a move, a take-back, a resignation, a draw offer or its
   * answer, another game. Not the computer's moves, a flag that falls, nor the last game that is back
   * at the start. A saved game still being read is for the board as it was when it was asked for
   * (`askForBoard`, deleteGame.ts).
   */
  acts: number;
  thinking: boolean;
  engineError: string | null;
  /** The settings of the game between two people (mode "vs_friend"). */
  friend: FriendGameSettings;
  /** That game's chess clock; null without one (and in every other mode). */
  clock: Clock | null;
  /** The side that offered a draw, waiting for the other's answer. */
  drawOffer: Color | null;

  tryMove(from: SquareName, to: SquareName): MoveAttempt;
  promote(role: Role): boolean;
  cancelPromotion(): void;
  /** A fresh free board (the start screen of Play). */
  newBoard(): void;
  /** A new game against the computer. */
  startGame(settings: ComputerGameSettings, random?: () => number): void;
  /** A new game between two people on this computer. */
  startFriendGame(settings: FriendGameSettings): void;
  /** Another game with the same choices as this one (against the computer or a friend). */
  playAgain(random?: () => number): void;
  loadGame(loaded: LoadedGame): void;
  /** Takes back your last move. After the end of a game, a new game goes on from there. */
  takeBack(): void;
  /**
   * Ends the game: `color` resigns (by default the person against the computer, or
   * the side to move).
   */
  resign(color?: Color): void;
  /** Ends the game if the running clock has run out (true if it did, now or before). */
  checkFlag(): boolean;
  /** The side to move offers a draw (a game between two people). */
  offerDraw(): void;
  /** The other side accepts the draw offered, or declines it. */
  answerDraw(accept: boolean): void;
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
  return s.mode !== "vs_engine" || currentPosition(s.game).turn === s.playerColor;
}

/** What changes after a person's move `next`: in a game between two people, the clock, the offer and the board. */
function afterMove(s: GameStore, next: Game): Partial<GameStore> {
  const acts = s.acts + 1;
  if (s.mode !== "vs_friend") return { game: next, acts };
  const now = Date.now();
  const mover = currentPosition(s.game).turn;
  const over = outcomeOf(next) !== null;
  let clock = s.clock && pressClock(s.clock, mover, now);
  if (clock && over) clock = stopClock(clock, now);
  return {
    game: next,
    acts,
    clock,
    // An offer stands until the other player answers it or makes a move (FIDE 9.1.2).
    drawOffer: !over && s.drawOffer === mover ? s.drawOffer : null,
    orientation: s.friend.turnBoard && !over ? opposite(mover) : s.orientation,
  };
}

/** Everything a game in progress leaves behind, cleared for another one. */
const FRESH = { pendingPromotion: null, thinking: false, engineError: null, clock: null, drawOffer: null };

export const useGameStore = create<GameStore>()((set, get) => ({
  game: newGame(),
  mode: "two_player",
  playerColor: "white",
  level: DEFAULT_LEVEL,
  maia: null,
  lastSettings: null,
  savedId: null,
  startedAt: Date.now(),
  orientation: "white",
  pendingPromotion: null,
  boardSync: 0,
  generation: 0,
  gameSerial: 0,
  acts: 0,
  thinking: false,
  engineError: null,
  friend: NO_FRIEND_GAME,
  clock: null,
  drawOffer: null,

  tryMove(from, to) {
    // A move made after the time ran out does not count: the game is lost on time.
    if (get().checkFlag()) return "illegal";
    const state = get();
    if (!isHumanTurn(state)) {
      set((s) => ({ boardSync: s.boardSync + 1 }));
      return "illegal";
    }
    if (needsPromotion(currentPosition(state.game), from, to)) {
      set({ pendingPromotion: { from, to }, acts: state.acts + 1 });
      return "promotion";
    }
    const next = playMove(state.game, from, to);
    if (!next) {
      set((s) => ({ boardSync: s.boardSync + 1 }));
      return "illegal";
    }
    set(afterMove(state, next));
    return "played";
  },

  promote(role) {
    if (get().checkFlag()) return false;
    const state = get();
    const { game, pendingPromotion } = state;
    if (!pendingPromotion) return false;
    const next = playMove(game, pendingPromotion.from, pendingPromotion.to, role);
    if (!next) {
      set((s) => ({ pendingPromotion: null, boardSync: s.boardSync + 1 }));
      return false;
    }
    set({ ...afterMove(state, next), pendingPromotion: null });
    return true;
  },

  cancelPromotion() {
    set((s) => ({ pendingPromotion: null, boardSync: s.boardSync + 1 }));
  },

  newBoard() {
    set((s) => ({
      ...FRESH,
      game: newGame(),
      mode: "two_player",
      playerColor: "white",
      savedId: null,
      startedAt: Date.now(),
      orientation: "white",
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      acts: s.acts + 1,
    }));
  },

  startGame(settings, random = Math.random) {
    const playerColor: Color =
      settings.color === "random" ? (random() < 0.5 ? "white" : "black") : settings.color;
    set((s) => ({
      ...FRESH,
      game: newGame(),
      mode: "vs_engine",
      playerColor,
      level: settings.level,
      maia: settings.maia ?? null,
      lastSettings: { ...settings },
      savedId: null,
      startedAt: Date.now(),
      orientation: playerColor,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      acts: s.acts + 1,
    }));
  },

  startFriendGame(settings) {
    const friend = { timeControl: settings.timeControl, turnBoard: settings.turnBoard };
    set((s) => ({
      ...FRESH,
      game: newGame(),
      mode: "vs_friend",
      playerColor: "white",
      friend,
      clock: friend.timeControl ? newClock(friend.timeControl) : null,
      savedId: null,
      startedAt: Date.now(),
      orientation: "white",
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      acts: s.acts + 1,
    }));
  },

  playAgain(random = Math.random) {
    const s = get();
    if (s.mode === "vs_friend") {
      get().startFriendGame(s.friend);
      return;
    }
    get().startGame(s.lastSettings ?? { color: s.playerColor, level: s.level, maia: s.maia }, random);
  },

  loadGame(loaded) {
    const friend = loaded.mode === "vs_friend" ? loaded.friend : undefined;
    const pos = currentPosition(loaded.game);
    const over = outcomeOf(loaded.game) !== null;
    const control = friend?.timeControl ?? null;
    // The clock of the side to move runs from now (the time while the game was closed is not counted).
    let clock =
      friend && control
        ? resumeClock(
            control,
            friend.clocks,
            positionFromFen(loaded.game.startFen).turn,
            over ? null : pos.turn,
            Date.now(),
          )
        : null;
    // A game lost (or drawn) on time shows the clock that ran out at zero.
    const flagged = loaded.game.flagged;
    if (clock && flagged) clock = { ...clock, left: { ...clock.left, [flagged]: 0 } };
    const orientation: Color =
      loaded.mode === "vs_engine"
        ? loaded.playerColor
        : friend?.turnBoard && !over && loaded.game.moves.length > 0
          ? pos.turn
          : "white";
    set((s) => ({
      ...FRESH,
      game: loaded.game,
      mode: loaded.mode,
      playerColor: loaded.playerColor,
      level: loaded.level,
      maia: loaded.maia ?? null,
      lastSettings: null,
      friend: friend ? { timeControl: control, turnBoard: friend.turnBoard } : NO_FRIEND_GAME,
      clock,
      savedId: loaded.id,
      startedAt: loaded.startedAt,
      orientation,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      gameSerial: s.gameSerial + 1,
      acts: s.acts + 1,
    }));
  },

  takeBack() {
    const { game, mode, playerColor } = get();
    // A game between two people has no take-backs: a move made is played, as over the board.
    if (game.moves.length === 0 || mode === "vs_friend") return;
    let back = takeBack(game, 1);
    // Against the computer, go back to the person's own turn.
    if (mode === "vs_engine" && back.moves.length > 0 && currentPosition(back).turn !== playerColor) {
      back = takeBack(back, 1);
    }
    // A finished game keeps its result in Games: going on from an earlier move is a new game.
    const over = outcomeOf(game) !== null;
    set((s) => ({
      game: back,
      acts: s.acts + 1,
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
      thinking: false,
      engineError: null,
      ...(over && { savedId: null, startedAt: Date.now(), gameSerial: s.gameSerial + 1 }),
    }));
  },

  resign(color) {
    if (get().checkFlag()) return;
    const { game, mode, playerColor } = get();
    if (outcomeOf(game)) return;
    const who = color ?? (mode === "vs_engine" ? playerColor : currentPosition(game).turn);
    set((s) => ({
      game: resign(game, who),
      acts: s.acts + 1,
      pendingPromotion: null,
      generation: s.generation + 1,
      thinking: false,
      drawOffer: null,
      clock: s.clock && stopClock(s.clock, Date.now()),
    }));
  },

  checkFlag() {
    const { mode, clock, game } = get();
    if (mode !== "vs_friend" || !clock) return false;
    if (game.flagged) return true;
    const now = Date.now();
    if (outcomeOf(game) || flagFallen(clock, now) === null) return false;
    set((s) => ({
      game: flag(game),
      clock: stopClock(clock, now),
      pendingPromotion: null,
      drawOffer: null,
      boardSync: s.boardSync + 1,
    }));
    return true;
  },

  offerDraw() {
    if (get().checkFlag()) return;
    const { mode, game, drawOffer, acts } = get();
    if (mode !== "vs_friend" || drawOffer || outcomeOf(game)) return;
    set({ drawOffer: currentPosition(game).turn, acts: acts + 1 });
  },

  answerDraw(accept) {
    if (get().checkFlag()) return;
    const { game, drawOffer, acts } = get();
    if (!drawOffer) return;
    if (!accept) {
      set({ drawOffer: null, acts: acts + 1 });
      return;
    }
    set((s) => ({
      game: agreeDraw(game),
      acts: acts + 1,
      drawOffer: null,
      pendingPromotion: null,
      clock: s.clock && stopClock(s.clock, Date.now()),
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
