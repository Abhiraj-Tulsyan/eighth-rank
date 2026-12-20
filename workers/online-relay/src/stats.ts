/**
 * The relay's health numbers (docs/online-relay-stats.md): daily totals, and
 * nothing else. Every counter has a fixed name from this list; the Budget object
 * stores only these names with whole numbers, plus games per country code, in
 * the day's row, so nothing about a player, a room or a game can be kept.
 *
 * Counting costs no extra requests: rooms keep their counts in the sockets'
 * attachments and send them with the reports they already make; the Worker
 * keeps its own (refusals it makes itself) in memory and hands them to the next
 * room it forwards a connection to.
 */

/** Counts the Worker or a room hands on with a connection (internal: the Worker sets it, never the app). */
export const CARRY_HEADER = "x-relay-carry";
/** The connection's country, from Cloudflare's `request.cf.country` (set by the Worker). */
export const COUNTRY_HEADER = "x-relay-country";

export const STAT_KEYS = [
  // Codes and joins.
  "codes.created",
  "codes.expired",
  "codes.cancelled",
  "codes.burned",
  "codes.usedUp",
  "joins.accepted",
  "joins.succeeded",
  "joins.notFound",
  "joins.thirdSeat",
  "joins.overLimit",
  // Games (a room's game; rematches are counted on their own).
  "games.started",
  "games.ended.left",
  "games.ended.expired",
  "games.ended.error",
  "games.suspended",
  "games.rematches",
  "games.minutes.under5",
  "games.minutes.5to15",
  "games.minutes.15to30",
  "games.minutes.30to60",
  "games.minutes.60plus",
  "games.reconnects.0",
  "games.reconnects.1to2",
  "games.reconnects.3to5",
  "games.reconnects.6plus",
  "rooms.peak",
  // Connection health.
  "resumes.ok",
  "resumes.expired",
  "resumes.invalid",
  "resumes.inUse",
  "resumes.notYet",
  "resumes.replaced",
  "closes.1000",
  "closes.1001",
  "closes.1005",
  "closes.1006",
  "closes.other",
  "closes.4001",
  "closes.4400",
  "closes.4401",
  "closes.4402",
  "closes.4403",
  "closes.4404",
  "closes.4408",
  "closes.4409",
  "closes.4410",
  "closes.4423",
  "closes.4424",
  "closes.4426",
  "closes.4429",
  // Of those, by the endpoint whose per-address limit refused it (resume has a limit of its own).
  "closes.4429.create",
  "closes.4429.join",
  "closes.4429.resume",
  "closes.4429.other",
  "closes.4500",
  "closes.4503",
  // Frames.
  "frames.handshake",
  "frames.late",
  "frames.forwarded",
  "frames.peerAway",
  "frames.resent",
  "frames.restamped",
  "frames.syncs",
  "frames.rateDropped",
  "frames.tooFast",
  "frames.rejected.size",
  "frames.rejected.version",
  "frames.rejected.kind",
  "frames.rejected.sender",
  "frames.rejected.json",
  "frames.rejected.notAllowed",
  "frames.rejected.first",
  // Versions: connections refused for a protocol version other than 2 (4426), and of those
  // the ones of protocol 1 (how many 0.6.0 apps still try to play online).
  "versions.refused",
  "versions.old",
  // Budget: new games refused because the day was full (`budget.refusedCap`: for the day's number of
  // games, until 2026-12-15; kept so older days still read).
  "budget.refusedCap",
  "budget.refusedRequests",
  // Cloudflare's measure of the day's requests (src/usage.ts): answers read, and checks it decided
  // (it was above the relay's own count).
  "budget.usage.measured",
  "budget.usage.higher",
  // Voice calls (docs/online-relay-protocol.md, "Voice"): checks, calls, refusals by reason, ends by why,
  // and listener-minutes (each minute of a call counts once per listener: twice for a 1-to-1 call).
  "voice.checks",
  "voice.calls",
  "voice.refused.month",
  "voice.refused.off",
  "voice.refused.service",
  "voice.ended.hangup",
  "voice.ended.left",
  "voice.ended.maxLength",
  "voice.ended.expired",
  "voice.ended.error",
  "voice.ended.replaced",
  "voice.replaced",
  "voice.rebuilt",
  "voice.listenerMinutes",
  // Cloudflare's measure of the voice egress (src/usage.ts): answers read, and checks it decided
  // (it was above the meter).
  "voice.usage.measured",
  "voice.usage.higher",
  // Internal errors (4500), by kind only.
  // An unexpected error, by where it happened: the Worker, a room's new connection, message or
  // close, or its side lane (a voice request, a report or renewal). `errors.exception` is the
  // single counter used before 2026-12-13 (kept so older days still read).
  "errors.exception",
  "errors.exception.worker",
  "errors.exception.connect",
  "errors.exception.message",
  "errors.exception.close",
  "errors.exception.voice",
  "errors.exception.budget",
  "errors.budget",
  "errors.notConfigured",
  // Calls that gave up after 3 s (the Budget object, Cloudflare's Realtime API), and the API's other failures.
  "errors.budgetTimeout",
  "errors.realtime",
  "errors.realtimeTimeout",
  // Cloudflare's GraphQL Analytics API: an answer refused or not understood, or none in 10 s.
  "errors.analytics",
  "errors.analyticsTimeout",
  // A voice setting the relay cannot use: only one of CF_ACCOUNT_ID, CF_ANALYTICS_TOKEN, or one not valid.
  "errors.badSetting",
  // The RESUME_LIMITER binding is missing: a resume was checked against RATE_LIMITER instead.
  "errors.noResumeLimiter",
  // The SESSION_LIMITER binding is missing: a join to a class was checked against RATE_LIMITER instead.
  "errors.noSessionLimiter",
] as const;

export type StatKey = (typeof STAT_KEYS)[number];
export type Stats = Partial<Record<StatKey, number>>;

const KNOWN = new Set<string>(STAT_KEYS);
/** Kept as the day's highest value, not added up. */
const HIGHEST = new Set<string>(["rooms.peak"]);
/** A count is a whole number in this range; anything else is dropped. */
const MAX_COUNT = 1_000_000_000;

export function add(stats: Stats, key: StatKey, n = 1): void {
  stats[key] = (stats[key] ?? 0) + n;
}

/** Adds `from` into `into` (the highest value for peaks). */
export function merge(into: Stats, from: Stats): Stats {
  for (const [key, value] of Object.entries(from) as [StatKey, number][]) {
    into[key] = HIGHEST.has(key) ? Math.max(into[key] ?? 0, value) : (into[key] ?? 0) + value;
  }
  return into;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;

/** Only known names with whole numbers: anything else that arrives is dropped. */
export function readStats(value: unknown): Stats {
  const stats: Stats = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return stats;
  for (const [key, count] of Object.entries(value)) {
    if (KNOWN.has(key) && isCount(count) && count > 0) stats[key as StatKey] = count;
  }
  return stats;
}

// ---------------------------------------------------------------- countries

/** Cloudflare's country of a connection: 2 letters (or T1 for Tor); "XX" when unknown. */
export function countryOf(value: unknown): string {
  return typeof value === "string" && /^[A-Z][A-Z0-9]$/.test(value) ? value : "XX";
}

export type Countries = Record<string, number>;

/** Only country codes with whole numbers. */
export function readCountries(value: unknown): Countries {
  const countries: Countries = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return countries;
  for (const [code, count] of Object.entries(value)) {
    if (countryOf(code) === code && isCount(count) && count > 0) countries[code] = count;
  }
  return countries;
}

export function mergeCountries(into: Countries, from: Countries): Countries {
  for (const [code, count] of Object.entries(from)) into[code] = (into[code] ?? 0) + count;
  return into;
}

// ---------------------------------------------------------------- the names of some counters

const CLOSE_KEYS = new Set<string>(STAT_KEYS.filter((k) => /^closes\.[^.]+$/.test(k)));

/** The counter of a close code (closes.other for codes not in the list). */
export function closeKey(code: number): StatKey {
  const key = `closes.${code}`;
  return CLOSE_KEYS.has(key) ? (key as StatKey) : "closes.other";
}

/** How long a game lasted, from its start to its end. */
export function durationKey(ms: number): StatKey {
  const minutes = ms / 60_000;
  if (minutes < 5) return "games.minutes.under5";
  if (minutes < 15) return "games.minutes.5to15";
  if (minutes < 30) return "games.minutes.15to30";
  if (minutes < 60) return "games.minutes.30to60";
  return "games.minutes.60plus";
}

/** How many times a game's players came back after losing the connection. */
export function reconnectKey(resumes: number): StatKey {
  if (resumes === 0) return "games.reconnects.0";
  if (resumes <= 2) return "games.reconnects.1to2";
  if (resumes <= 5) return "games.reconnects.3to5";
  return "games.reconnects.6plus";
}
