import { create } from "zustand";
import { DEFAULT_LISTEN_KEY, isAllowedListenKey } from "@/features/blindfold/listenKey";
import { parseTimeControl, type TimeControl } from "@/features/game/clock";
import { type BasicsProgress, NO_PROGRESS, parseProgress } from "@/features/learn/basics/progress";
import {
  NO_TACTICS_PROGRESS,
  parseTacticsProgress,
  type TacticsProgress,
} from "@/features/learn/tactics/progress";
import { commands, type SettingEntry } from "@/lib/bindings";

export type ColorSchemeSetting = "auto" | "light" | "dark";

export interface Settings {
  colorScheme: ColorSchemeSetting;
  boardCoordinates: boolean;
  soundEnabled: boolean;
  /** 0–100. */
  soundVolume: number;
  /** Keep finished games this many years; 0 = forever. */
  gamesKeepYears: number;
  /** The last choices in the "Play the computer" dialog. */
  newGameColor: "white" | "black" | "random";
  newGameLevel: number;
  /** The last choices in the "Play a friend here" dialog: the time control (null: no clock)… */
  friendTimeControl: TimeControl | null;
  /** …and whether the board turns for each player. */
  friendTurnBoard: boolean;
  /** The last choices for a game made in "Play a friend online": the time control (always one)… */
  onlineTimeControl: TimeControl;
  /** …and the colour asked for. */
  onlineColor: "white" | "black" | "random";
  /**
   * The Games row of the online game going on, so a game returned to after a
   * restart keeps its row: the game's start (ms) and number in its room, and
   * the row's id. Null when none.
   */
  onlineSavedGame: { startedAt: number; game: number; id: string } | null;
  /**
   * The same for each online game Rust runs, by the game's id (0.8.0: several
   * games), so each keeps its own row. `onlineSavedGame` stays the one a
   * game from 0.7.0 is found by.
   */
  onlineSavedGames: Record<string, { startedAt: number; game: number; id: string }>;
  /** Display only: shown or hidden at any time, never part of a game. */
  showEvalBar: boolean;
  showEngineLines: boolean;
  /** How many engine lines to show (1–5). */
  engineLineCount: number;
  /** How deep the analysis searches (5–40 plies). */
  analysisDepth: number;
  /** The engine the analysis uses (an id in the Engines list); null = the bundled Stockfish. */
  analysisEngineId: number | null;
  /** Mark your moves as best / good / inaccuracy / mistake / blunder (and say why a move was bad). */
  showMoveFeedback: boolean;
  /** Safety view: mark your pieces that can be taken for free and draw the opponent's threats. */
  showSafetyView: boolean;
  /** Blindfold: the key that starts listening (KeyboardEvent.key, single characters in lower case). */
  listenKey: string;
  /** Blindfold: voice setup was completed (downloaded, microphone checked, voice heard). */
  voiceReady: boolean;
  /** The one-time voice download was offered at first start (taken or not): never asked again. */
  voiceOffered: boolean;
  /** Ask GitHub for a newer version once each time the app starts (only when online). */
  updatesCheckOnStart: boolean;
  /**
   * The version whose start-up dialog was answered "Later": not offered in a
   * dialog again (the status bar's notice still is), unless it is critical.
   */
  updatesLaterVersion: string | null;
  /** Send error reports without asking each time (off until the person turns it on). */
  errorReportsAutoSend: boolean;
  /** Learn → Basics: the lessons and steps done (kept as a setting, so no database change is needed). */
  basicsProgress: BasicsProgress;
  /** Learn → Tactics and mates: the rounds played and the topics done (a setting: no database change). */
  tacticsProgress: TacticsProgress;
  /** Learn → Theoretical draws: the lessons and steps done (the same shape as the Basics'). */
  drawsProgress: BasicsProgress;
  /** Open the review (turning points, puzzles from your mistakes) by itself when a game against the computer ends. */
  reviewOfferAfterGame: boolean;
  /**
   * Voice calls: the microphone and speaker to use, by the id the app lists
   * them by (`call_devices`); null: the system's default. Read by Rust when a
   * call starts (src-tauri/src/commands.rs, CALL_MICROPHONE_SETTING).
   */
  callMicrophone: string | null;
  callSpeaker: string | null;
}

/** Used for any setting that was never stored (or is unreadable). */
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  colorScheme: "auto",
  boardCoordinates: true,
  soundEnabled: true,
  soundVolume: 70,
  gamesKeepYears: 0,
  newGameColor: "white",
  newGameLevel: 3,
  friendTimeControl: Object.freeze({ minutes: 10, increment: 0 }),
  friendTurnBoard: false,
  onlineTimeControl: Object.freeze({ minutes: 10, increment: 0 }),
  onlineColor: "random",
  onlineSavedGame: null,
  onlineSavedGames: Object.freeze({}),
  showEvalBar: true,
  showEngineLines: false,
  engineLineCount: 3,
  analysisDepth: 22,
  analysisEngineId: null,
  showMoveFeedback: true,
  showSafetyView: false,
  listenKey: DEFAULT_LISTEN_KEY,
  voiceReady: false,
  voiceOffered: false,
  updatesCheckOnStart: true,
  updatesLaterVersion: null,
  errorReportsAutoSend: false,
  basicsProgress: NO_PROGRESS,
  tacticsProgress: NO_TACTICS_PROGRESS,
  drawsProgress: NO_PROGRESS,
  // On: the review is how mistakes become practice, and a learner who never
  // finds the button gets nothing from it. One click closes it, and it can be
  // switched off right there.
  reviewOfferAfterGame: true,
  callMicrophone: null,
  callSpeaker: null,
});

type Definitions = {
  [K in keyof Settings]: { key: string; parse: (value: unknown) => Settings[K] | undefined };
};

/** Database keys and validators. Keys are stable forever once released. */
export const SETTING_DEFINITIONS: Definitions = {
  colorScheme: {
    key: "appearance.colorScheme",
    parse: (v) => (v === "auto" || v === "light" || v === "dark" ? v : undefined),
  },
  boardCoordinates: {
    key: "board.coordinates",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  soundEnabled: {
    key: "sound.enabled",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  soundVolume: {
    key: "sound.volume",
    parse: (v) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100 ? v : undefined),
  },
  gamesKeepYears: {
    // Read by the Rust backend too (src-tauri/src/db/games.rs).
    key: "games.keepYears",
    parse: (v) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100 ? v : undefined),
  },
  newGameColor: {
    key: "play.color",
    parse: (v) => (v === "white" || v === "black" || v === "random" ? v : undefined),
  },
  newGameLevel: {
    key: "play.level",
    parse: (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 8 ? v : undefined),
  },
  friendTimeControl: {
    key: "play.friend.timeControl",
    parse: parseTimeControl,
  },
  friendTurnBoard: {
    key: "play.friend.turnBoard",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  onlineTimeControl: {
    key: "play.online.timeControl",
    parse: (v) => parseTimeControl(v) ?? undefined,
  },
  onlineColor: {
    key: "play.online.color",
    parse: (v) => (v === "white" || v === "black" || v === "random" ? v : undefined),
  },
  onlineSavedGame: {
    key: "play.online.savedGame",
    parse: parseOnlineSavedGame,
  },
  onlineSavedGames: {
    key: "play.online.savedGames",
    parse: parseOnlineSavedGames,
  },
  // Retired keys must never be reused (an old stored value would be misread):
  // "play.opponent".
  showEvalBar: {
    key: "display.evalBar",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  showEngineLines: {
    key: "display.engineLines",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  engineLineCount: {
    key: "analysis.lines",
    parse: (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5 ? v : undefined),
  },
  analysisDepth: {
    key: "analysis.depth",
    parse: (v) => (typeof v === "number" && Number.isInteger(v) && v >= 5 && v <= 40 ? v : undefined),
  },
  analysisEngineId: {
    key: "analysis.engine",
    parse: (v) => (v === null || (typeof v === "number" && Number.isInteger(v) && v > 0) ? v : undefined),
  },
  showMoveFeedback: {
    key: "display.moveFeedback",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  showSafetyView: {
    key: "display.safetyView",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  listenKey: {
    key: "blindfold.listenKey",
    parse: (v) => (typeof v === "string" && isAllowedListenKey(v) ? v : undefined),
  },
  voiceReady: {
    key: "blindfold.voiceReady",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  voiceOffered: {
    key: "blindfold.voiceOffered",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  updatesCheckOnStart: {
    key: "updates.checkOnStart",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  updatesLaterVersion: {
    key: "updates.laterVersion",
    parse: (v) => (v === null || (typeof v === "string" && v !== "" && v.length <= 64) ? v : undefined),
  },
  errorReportsAutoSend: {
    key: "errorReports.autoSend",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  basicsProgress: {
    key: "learn.basics",
    parse: parseProgress,
  },
  tacticsProgress: {
    key: "learn.tactics",
    parse: parseTacticsProgress,
  },
  drawsProgress: {
    key: "learn.draws",
    parse: parseProgress,
  },
  reviewOfferAfterGame: {
    key: "review.offerAfterGame",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
  callMicrophone: {
    // Read by the Rust backend too (src-tauri/src/commands.rs).
    key: "call.microphone",
    parse: parseDeviceId,
  },
  callSpeaker: {
    key: "call.speaker",
    parse: parseDeviceId,
  },
};

/** A device id as `call_devices` gives them (or null: the default). */
function parseDeviceId(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" && v !== "" && v.length <= 512 ? v : undefined;
}

function parseOnlineSavedGame(v: unknown): Settings["onlineSavedGame"] | undefined {
  if (v === null) return null;
  if (typeof v !== "object") return undefined;
  const { startedAt, game, id } = v as Record<string, unknown>;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return undefined;
  if (typeof game !== "number" || !Number.isInteger(game) || game < 1) return undefined;
  if (typeof id !== "string" || id === "" || id.length > 64) return undefined;
  return { startedAt, game, id };
}

/** The rows by game id: only well-formed entries are kept. */
function parseOnlineSavedGames(v: unknown): Settings["onlineSavedGames"] | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const rows: Settings["onlineSavedGames"] = {};
  for (const [game, row] of Object.entries(v)) {
    const parsed = parseOnlineSavedGame(row);
    if (/^[0-9a-f]{32}$/.test(game) && parsed) rows[game] = parsed;
  }
  return rows;
}

/**
 * Builds settings from stored entries. Unknown keys are ignored (they may come
 * from a newer app version) and unreadable values fall back to the default,
 * so a bad value can never stop the app from starting.
 */
export function settingsFromEntries(entries: SettingEntry[]): Settings {
  const stored = new Map(entries.map((e) => [e.key, e.valueJson]));
  const result: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const [name, def] of Object.entries(SETTING_DEFINITIONS) as [
    keyof Settings,
    Definitions[keyof Settings],
  ][]) {
    const raw = stored.get(def.key);
    if (raw === undefined) continue;
    let value: unknown;
    try {
      value = def.parse(JSON.parse(raw));
    } catch {
      value = undefined;
    }
    if (value === undefined) console.warn(`ignoring unreadable setting ${def.key}: ${raw}`);
    else result[name] = value;
  }
  return result as unknown as Settings;
}

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  /** The last save that failed, for the UI to show. */
  saveError: string | null;
  load(): Promise<void>;
  update<K extends keyof Settings>(name: K, value: Settings[K]): Promise<boolean>;
}

export const useSettingsStore = create<SettingsStore>()((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  loaded: false,
  saveError: null,

  async load() {
    const entries = await commands.settingsGetAll();
    set({ settings: settingsFromEntries(entries), loaded: true });
  },

  async update(name, value) {
    const previous = get().settings;
    set({ settings: { ...previous, [name]: value }, saveError: null });
    try {
      await commands.settingsSet(SETTING_DEFINITIONS[name].key, JSON.stringify(value));
      return true;
    } catch (err) {
      const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
      // Revert only this setting; others may have changed meanwhile.
      set((s) => ({ settings: { ...s.settings, [name]: previous[name] }, saveError: message }));
      return false;
    }
  },
}));
