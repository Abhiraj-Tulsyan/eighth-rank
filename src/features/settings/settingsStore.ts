import { create } from "zustand";
import { DEFAULT_LISTEN_KEY, isAllowedListenKey } from "@/features/blindfold/listenKey";
import { parseTimeControl, type TimeControl } from "@/features/game/clock";
import { type BasicsProgress, NO_PROGRESS, parseProgress } from "@/features/learn/basics/progress";
import {
  NO_TACTICS_PROGRESS,
  parseTacticsProgress,
  type TacticsProgress,
} from "@/features/learn/tactics/progress";
import { DEFAULT_MAIA_RATING, isMaiaRating } from "@/features/play/maia";
import { type PuzzleChoice, parsePuzzleChoice } from "@/features/puzzles/levels";
import { cleanName } from "@/features/settings/playerName";
import { commands, type SettingEntry } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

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
  /** Who plays against you: Stockfish at a level, or Maia at a rating. */
  newGameOpponent: "stockfish" | "maia";
  newGameMaiaRating: number;
  /** The last choices in the "Play a friend here" dialog: the time control (null: no clock)… */
  friendTimeControl: TimeControl | null;
  /** …and whether the board turns for each player. */
  friendTurnBoard: boolean;
  /** The last choices for a game made in "Play a friend online": the time control (always one)… */
  onlineTimeControl: TimeControl;
  /** …and the colour asked for. */
  onlineColor: "white" | "black" | "random";
  /** Display only: shown or hidden at any time, never part of a game. */
  showEvalBar: boolean;
  showEngineLines: boolean;
  /** How many engine lines to show (1–3). */
  engineLineCount: number;
  /** How deep the analysis searches (5–28 plies, at most 15 on Android). */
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
  /** Announce Blindfold moves with the phone’s offline voice. */
  computerVoice: boolean;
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
  /** Puzzles: the level, phase and theme chosen last. */
  puzzleChoice: PuzzleChoice;
  /** Open the review (turning points, puzzles from your mistakes) by itself when a game against the computer ends. */
  reviewOfferAfterGame: boolean;
  /**
   * Voice calls: the microphone and speaker to use, by the id the app lists
   * them by (`call_devices`); null: the system's default. Read by Rust when a
   * call starts (src-tauri/src/commands.rs, CALL_MICROPHONE_SETTING).
   */
  callMicrophone: string | null;
  callSpeaker: string | null;
  /** Online with several games: the main board with the others small, or every game side by side. */
  onlineView: OnlineView;
  /**
   * What friends see when you play online ("": no name, they see "Friend"),
   * cleaned as Rust shows it (playerName.ts). Read by Rust too
   * (src-tauri/src/commands.rs, PLAYER_NAME_SETTING).
   */
  playerName: string;
  /** The name was asked for once (at first start, or the first start after updating): never again. */
  playerNameAsked: boolean;
}

/** How the online games are shown: one main board, or all of them side by side (Parallel view). */
export type OnlineView = "main" | "parallel";

/** Used for any setting that was never stored (or is unreadable). */
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  colorScheme: "auto",
  boardCoordinates: true,
  soundEnabled: true,
  soundVolume: 70,
  gamesKeepYears: 0,
  newGameColor: "white",
  newGameLevel: 3,
  newGameOpponent: "stockfish",
  newGameMaiaRating: DEFAULT_MAIA_RATING,
  friendTimeControl: Object.freeze({ minutes: 10, increment: 0 }),
  friendTurnBoard: false,
  onlineTimeControl: Object.freeze({ minutes: 10, increment: 0 }),
  onlineColor: "random",
  showEvalBar: true,
  showEngineLines: false,
  engineLineCount: 3,
  analysisDepth: 15,
  analysisEngineId: null,
  showMoveFeedback: true,
  showSafetyView: false,
  listenKey: DEFAULT_LISTEN_KEY,
  voiceReady: false,
  computerVoice: false,
  voiceOffered: false,
  updatesCheckOnStart: true,
  updatesLaterVersion: null,
  errorReportsAutoSend: false,
  basicsProgress: NO_PROGRESS,
  tacticsProgress: NO_TACTICS_PROGRESS,
  drawsProgress: NO_PROGRESS,
  puzzleChoice: Object.freeze({ level: "easy", phase: null, theme: null }),
  // On: the review is how mistakes become practice, and a learner who never
  // finds the button gets nothing from it. One click closes it, and it can be
  // switched off right there.
  reviewOfferAfterGame: true,
  callMicrophone: null,
  callSpeaker: null,
  onlineView: "main",
  playerName: "",
  playerNameAsked: false,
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
  newGameOpponent: {
    key: "play.opponent",
    parse: (v) => (v === "stockfish" || v === "maia" ? v : undefined),
  },
  newGameMaiaRating: {
    key: "play.maiaRating",
    parse: (v) => (isMaiaRating(v) ? v : undefined),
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
  // Retired keys must never be reused (an old stored value would be misread):
  // "play.online.savedGame" (0.7.0: an online game's Games row; 0.8.0 finds it by
  // the game's online game id).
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
    // Older builds allowed four and five lines.
    parse: (v) =>
      typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5 ? Math.min(v, 3) : undefined,
  },
  analysisDepth: {
    key: "analysis.depth",
    // Older builds allowed up to 40.
    parse: (v) =>
      typeof v === "number" && Number.isInteger(v) && v >= 5 && v <= 40
        ? Math.min(v, MAX_ANALYSIS_DEPTH)
        : undefined,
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
  computerVoice: { key: "blindfold.computerVoice", parse: (v) => (typeof v === "boolean" ? v : undefined) },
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
  puzzleChoice: {
    key: "puzzles.choice",
    parse: parsePuzzleChoice,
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
  onlineView: {
    key: "online.view",
    parse: (v) => (v === "main" || v === "parallel" ? v : undefined),
  },
  playerName: {
    key: "player.name",
    parse: (v) => (typeof v === "string" ? (cleanName(v) ?? "") : undefined),
  },
  playerNameAsked: {
    key: "player.nameAsked",
    parse: (v) => (typeof v === "boolean" ? v : undefined),
  },
};

/** A device id as `call_devices` gives them (or null: the default). */
function parseDeviceId(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" && v !== "" && v.length <= 512 ? v : undefined;
}

/**
 * Builds settings from stored entries. Unknown keys are ignored (they may come
 * from a newer app version) and unreadable values fall back to the default,
 * so a bad value can never stop the app from starting.
 */
export function settingsFromEntries(entries: SettingEntry[], platform?: "android"): Settings {
  const stored = new Map(entries.map((e) => [e.key, e.valueJson]));
  const result: Settings = { ...DEFAULT_SETTINGS };
  if (platform === "android") {
    result.analysisDepth = ANDROID_DEPTH.initial;
    result.engineLineCount = 2;
  }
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
    else Object.assign(result, { [name]: value });
  }
  if (platform === "android") {
    result.analysisDepth = Math.min(result.analysisDepth, ANDROID_DEPTH.max);
  }
  return result;
}

/** The deepest analysis setting on a computer (the owner's decision, 2026-12-22). */
export const MAX_ANALYSIS_DEPTH = 28;
export const ANDROID_DEPTH = { initial: 9, max: 15 } as const;

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  /** The last save that failed, for the UI to show. */
  saveError: string | null;
  load(platform?: "android"): Promise<void>;
  update<K extends keyof Settings>(name: K, value: Settings[K]): Promise<boolean>;
}

/** Each setting with saves on their way: the last of them, and the value the database holds. */
const saves = new Map<keyof Settings, { last?: Promise<boolean>; stored: unknown }>();
/** Why a setting could not be saved, by setting: the last of these is shown until the next change. */
const errors = new Map<keyof Settings, string>();
onTestReset(() => {
  saves.clear();
  errors.clear();
});

export const useSettingsStore = create<SettingsStore>()((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  loaded: false,
  saveError: null,

  async load(platform) {
    const entries = await commands.settingsGetAll();
    set({ settings: settingsFromEntries(entries, platform), loaded: true });
  },

  async update(name, value) {
    const { settings } = get();
    const own = saves.get(name) ?? { stored: settings[name] };
    saves.set(name, own);
    errors.clear();
    set({ settings: { ...settings, [name]: value }, saveError: null });
    const failed = (error?: string) => {
      errors.delete(name);
      if (error !== undefined) errors.set(name, error);
      set({ saveError: [...errors.values()].at(-1) ?? null });
    };
    // The changes of one setting are saved one after the other: the database keeps the last.
    const save = async (before = own.last) => {
      if (before) await before;
      try {
        await commands.settingsSet(SETTING_DEFINITIONS[name].key, JSON.stringify(value));
        own.stored = value;
        return true;
      } catch (err) {
        failed(typeof err === "object" && err && "message" in err ? String(err.message) : String(err));
        return false;
      }
    };
    const last = save();
    own.last = last;
    const saved = await last;
    if (own.last === last) {
      saves.delete(name);
      // Its newest change is not saved: back to what the database holds, for this setting only.
      if (!saved) set((s) => ({ settings: { ...s.settings, [name]: own.stored } }));
      // It is saved: that an older one was not does not matter any more.
      else failed();
    }
    return saved;
  },
}));
