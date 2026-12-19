/**
 * The connected Chess.com account, shared by Settings (connect, disconnect)
 * and Games (Sync). Nothing is asked of Chess.com unless the person looks an
 * account up, connects it or presses Sync.
 */
import { notifications } from "@mantine/notifications";
import { create } from "zustand";
import {
  type ChesscomLookup_Serialize as ChesscomLookup,
  commands,
  type GameAccount_Serialize as GameAccount,
  type ImportedGame_Deserialize as ImportedGame,
  type Marker,
} from "@/lib/bindings";
import { convertGames } from "./chesscomGames";
import { loadOpeningNamer, type OpeningNamer } from "./openingNames";

export const CHESSCOM = "chesscom";

/** The most games one save hands Rust (it takes up to 5,000). */
export const SAVE_CHUNK = 1000;

export interface SyncResult {
  added: number;
  /** Games already in 8th Rank (a sync that overlaps the last one). */
  already: number;
  /** Games 8th Rank cannot keep: variants such as Chess960, or moves it cannot read. */
  skipped: number;
  /** The account's new name, when it was renamed on Chess.com. */
  renamedTo: string | null;
  /**
   * When the newest game kept is older than a sync reaches (two months): the games played between
   * `from` (when it ended) and `to` (the reach) were not brought in.
   */
  gap?: { from: number; to: number } | null;
}

/** Which month a sync is reading, and how many it reads. */
export interface SyncProgress {
  year: number;
  month: number;
  /** From 1. */
  index: number;
  count: number;
}

/** What connecting did: as a sync, and whether it was the account connected already (looked up again by a new name). */
export interface ConnectResult extends SyncResult {
  sameAccount: boolean;
}

/** How the last sync ended, in words: what it did, or why it stopped. */
export type LastSync = { message: string } | { error: string };

interface ChesscomState {
  account: GameAccount | null;
  /** Whether the account has been read from the database yet. */
  loaded: boolean;
  syncing: boolean;
  /**
   * Kept here, not in the screen: a sync goes on when Games is left or its tab changed, and the
   * screen shown when it ends still says how it ended and reads the list again.
   */
  lastSync: LastSync | null;
  /** How many syncs have ended (the Chess.com list is read again after each). */
  syncs: number;
  /** The month a running sync is reading. */
  progress: SyncProgress | null;
  dismissSync(): void;
  load(): Promise<void>;
  /**
   * Connects the account the person said is theirs, with only its latest game. The account
   * connected already, looked up again by a new name, goes on from where its sync was.
   */
  connect(found: ChesscomLookup): Promise<ConnectResult>;
  /** Brings in the games that ended after the newest one kept. */
  sync(): Promise<SyncResult>;
  /** Disconnects; with `removeGames`, the games brought in for the account go too. Returns how many went. */
  disconnect(removeGames: boolean): Promise<number>;
}

/** Names openings from the bundled list; a game simply has no opening name if it cannot be read. */
const namer = (): Promise<OpeningNamer | undefined> => loadOpeningNamer().catch(() => undefined);

/**
 * Saves the games fetched for `accountId` in pieces; each piece moves the next sync's start to its
 * newest game, the last to `marker`. Rust refuses them if another account was connected meanwhile.
 */
async function saveAll(accountId: string, games: ImportedGame[], marker: Marker | null) {
  const counts = { added: 0, already: 0 };
  for (let from = 0; from === 0 || from < games.length; from += SAVE_CHUNK) {
    const piece = games.slice(from, from + SAVE_CHUNK);
    const last = from + SAVE_CHUNK >= games.length;
    const newest = piece.at(-1);
    const upTo = last ? marker : newest ? { endTime: newest.endTime, gameId: newest.sourceId } : null;
    const saved = await commands.chesscomSave(accountId, piece, upTo);
    counts.added += saved.added;
    counts.already += saved.already;
  }
  return counts;
}

const errorText = (err: unknown) =>
  typeof err === "object" && err && "message" in err ? String(err.message) : String(err);

export const useChesscomStore = create<ChesscomState>()((set, get) => ({
  account: null,
  loaded: false,
  syncing: false,
  lastSync: null,
  syncs: 0,
  progress: null,
  dismissSync() {
    set({ lastSync: null });
  },
  async load() {
    const account = await commands.importsAccount(CHESSCOM);
    set({ account, loaded: true });
  },
  async connect(found) {
    const before = get().account;
    const sameAccount = before?.accountId === found.player.accountId;
    // The last games of the newest month come in now (at most 30). The same account under a new
    // name brings none: its next sync goes on from where it was.
    const { games, skipped, marker } = convertGames(
      sameAccount ? [] : found.recent,
      found.player.username,
      await namer(),
    );
    const counts = await commands.chesscomConnect(
      found.player.accountId,
      found.player.username,
      games,
      marker,
    );
    await get().load();
    set({ lastSync: null });
    const renamed = sameAccount && before?.username !== found.player.username;
    return { ...counts, skipped, renamedTo: renamed ? found.player.username : null, sameAccount };
  },
  async sync() {
    const account = get().account;
    if (!account || get().syncing) return { added: 0, already: 0, skipped: 0, renamedTo: null };
    set({ syncing: true, lastSync: null, progress: null });
    try {
      // The months to read (at most the last two), oldest first; each is read and saved before
      // the next, so only one month is held, and a sync stopped part way has saved the months
      // before (the next one goes on from there).
      const plan = await commands.chesscomSyncPlan();
      const nameOpening = await namer();
      const total = { added: 0, already: 0, skipped: 0 };
      for (const [i, month] of plan.months.entries()) {
        set({ progress: { ...month, index: i + 1, count: plan.months.length } });
        const found = await commands.chesscomMonthGames(plan.accountId, plan.username, month, plan.fromTime);
        const { games, skipped, marker } = convertGames(
          found.games,
          plan.username,
          nameOpening,
          found.leftOut,
        );
        const counts = await saveAll(plan.accountId, games, marker);
        total.added += counts.added;
        total.already += counts.already;
        total.skipped += skipped;
      }
      // No month to read: the sync still happened (its time is kept).
      if (plan.months.length === 0) await saveAll(plan.accountId, [], null);
      const gap = plan.gapFrom === null ? null : { from: plan.gapFrom, to: plan.fromTime };
      const result = { ...total, renamedTo: plan.renamedTo, gap };
      set({ lastSync: { message: syncMessage(result) } });
      // Nothing new: a game just finished may not be listed by Chess.com yet (a few seconds at the
      // top right, wherever the app is).
      if (result.added === 0)
        notifications.show({
          id: "chesscom-not-yet",
          message: NOT_YET,
          autoClose: 8_000,
          position: "top-right",
          style: { width: 300, marginLeft: "auto" },
        });
      return result;
    } catch (err) {
      set({ lastSync: { error: errorText(err) } });
      throw err;
    } finally {
      // The sync time, a rename and the newest game moved even when a save failed part way.
      await get()
        .load()
        .catch(() => undefined);
      set((state) => ({ syncing: false, progress: null, syncs: state.syncs + 1 }));
    }
  },
  async disconnect(removeGames) {
    const removed = await commands.importsDisconnect(CHESSCOM, removeGames);
    set({ account: null, loaded: true, lastSync: null });
    return removed;
  },
}));

/**
 * Chess.com lists a finished game in its public data a little after it ends (8 seconds when asked
 * past its cache, 19 Dec 2026), but it says its data can take longer to refresh, so the window
 * allows a few minutes: a sync right after a game can miss it.
 */
export const LISTED_LATER = "Chess.com usually lists a game a few minutes after it ends";

/** Said when a sync finds no new game. */
export const NOT_YET =
  "Chess.com can take a couple of minutes to list a game you have just finished. If one is missing, Sync again in a moment.";

const games = (n: number) => (n === 1 ? "1 game" : `${n.toLocaleString()} games`);

/** "19 October 2026" (in the reader's own way of writing dates). */
export const longDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "long" });

/** What a sync (or connecting) did, in one or two sentences. */
export function syncMessage(r: SyncResult): string {
  const parts = [
    r.renamedTo ? `Your Chess.com account is now called ${r.renamedTo}.` : null,
    r.added > 0
      ? `${r.added === 1 ? "1 new game" : `${r.added.toLocaleString()} new games`}.`
      : "No new games.",
    r.skipped > 0
      ? `${games(r.skipped)} ${r.skipped === 1 ? "was" : "were"} left out: a chess variant such as Chess960, an aborted game, or a game 8th Rank could not read.`
      : null,
    r.gap
      ? `Your last synced game ended on ${longDay(r.gap.from)}: games you played between then and ${longDay(r.gap.to)} were not brought in, because Sync reaches back two months.`
      : null,
  ];
  return parts.filter(Boolean).join(" ");
}

/** "180+2" → "3+2", "60" → "1+0", "30" → "30s", daily "1/259200" → "3 days a move". */
export function timeControlLabel(timeControl: string): string {
  const daily = /^1\/(\d+)$/.exec(timeControl);
  if (daily) {
    const days = Math.round(Number(daily[1]) / 86_400);
    return days === 1 ? "1 day a move" : `${days} days a move`;
  }
  const live = /^(\d+)(?:\+(\d+))?$/.exec(timeControl);
  if (!live) return timeControl;
  const base = Number(live[1]);
  const start = base % 60 === 0 ? String(base / 60) : `${base}s`;
  return live[2] === undefined && base % 60 !== 0 ? start : `${start}+${live[2] ?? 0}`;
}
