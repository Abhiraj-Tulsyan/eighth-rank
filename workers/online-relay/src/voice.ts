/**
 * Voice calls (docs/online-relay-protocol.md, "Voice"; the plan:
 * docs/voice-channel-plan.md): the settings, the numbers of the monthly
 * voice budget, and the small checks the Room and the Budget share. Pure: no I/O.
 *
 * Every setting is a Worker secret, set on Cloudflare and never in
 * wrangler.toml's `[vars]` (a variable of the same name would replace the
 * secret). Read on every request, so a `wrangler secret put` takes effect at
 * once. Parsing is strict: a required setting missing, or any setting present
 * but not exactly valid, turns voice off. Never unlimited.
 */

import type { Env } from "./env";
import { MINUTE } from "./protocol";

/** Cloudflare Realtime's API (https://developers.cloudflare.com/realtime/sfu/api/). */
export const REALTIME_API = "https://rtc.live.cloudflare.com/v1";

/** A call as the relay knows it: base64url of the first 16 bytes of a SHA-256 the apps make (22 characters). */
export const CALL_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** A lease of the monthly budget: a call reserves this much listening time ahead… */
export const LEASE_MS = 10 * MINUTE;
/** …and the room renews it when less than this is left (at a message from either seat). */
export const RENEW_BEFORE_MS = 5 * MINUTE;
/** When the budget cannot be reached for a renewal, the room tries again after this. */
export const RENEW_RETRY_MS = 30_000;
/**
 * Cloudflare's published free allowance per month (GB, shared by the SFU and
 * TURN). Not our setting: VOICE_MONTHLY_LIMIT_GB, set on Cloudflare as a Worker
 * secret, may not be above it (a larger value is taken for a typo: voice off).
 */
export const FREE_ALLOWANCE_GB = 1000;

/** A 1-to-1 call: two listeners (each hears the other). */
export const LISTENERS = 2;

export const DEFAULT_MAX_CALL_MINUTES = 120;
export const DEFAULT_ESTIMATE_KBITS = 80;
export const DEFAULT_PERIOD_START_DAY = 1;

/** Where the Realtime SFU is and how to sign in (the secret never appears in any message or error). */
export interface Realtime {
  base: string;
  appId: string;
  secret: string;
}

export interface VoiceSettings {
  realtime: Realtime;
  /** VOICE_MONTHLY_LIMIT_GB in bytes (GB = 10⁹, the smaller unit: the safe side). */
  limitBytes: number;
  maxCallMs: number;
  /** Estimated egress per listener, bytes a second (VOICE_ESTIMATE_KBITS × 1000 / 8). */
  rate: number;
  /** The day of the month a voice period starts (1: the calendar month). */
  startDay: number;
}

const ID = /^[A-Za-z0-9_-]{8,256}$/;
const LIMIT = /^\d{1,4}(\.\d{1,3})?$/;
const WHOLE = /^\d{1,3}$/;
const BASE =
  /^(https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)(\/[A-Za-z0-9._~/-]*)?$/;

/** An optional whole number in a range: its default when missing, null when present but not valid. */
function whole(value: string | undefined, min: number, max: number, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (!WHOLE.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/** The voice settings, or null when voice is off (a required one missing, or any one not valid). */
export function readVoiceSettings(env: Env): VoiceSettings | null {
  const appId = env.REALTIME_APP_ID;
  const secret = env.REALTIME_APP_SECRET;
  const limit = env.VOICE_MONTHLY_LIMIT_GB;
  if (!appId || !secret || limit === undefined) return null;
  if (!ID.test(appId) || !ID.test(secret) || !LIMIT.test(limit)) return null;
  const gb = Number(limit);
  if (!(gb > 0 && gb <= FREE_ALLOWANCE_GB)) return null;
  const maxMinutes = whole(env.VOICE_MAX_CALL_MINUTES, 5, 240, DEFAULT_MAX_CALL_MINUTES);
  const kbits = whole(env.VOICE_ESTIMATE_KBITS, 48, 200, DEFAULT_ESTIMATE_KBITS);
  const startDay = whole(env.VOICE_PERIOD_START_DAY, 1, 28, DEFAULT_PERIOD_START_DAY);
  const base = env.REALTIME_API_BASE ?? REALTIME_API;
  if (maxMinutes === null || kbits === null || startDay === null) return null;
  if (!BASE.test(base) || base.endsWith("/")) return null;
  return {
    realtime: { base, appId, secret },
    limitBytes: Math.round(gb * 1e9),
    maxCallMs: maxMinutes * MINUTE,
    rate: (kbits * 1000) / 8,
    startDay,
  };
}

/** The bytes one lease reserves: its time, for both listeners, at the estimated rate. */
export const leaseBytes = (rate: number) => Math.round((LEASE_MS / 1000) * LISTENERS * rate);

/** The bytes a call used: its time (ms), for both listeners. */
export const usedBytes = (ms: number, rate: number) =>
  Math.round((Math.max(0, ms) / 1000) * LISTENERS * rate);

/**
 * The voice period `now` belongs to, as "YYYY-MM": the calendar month in UTC,
 * or, with a later start day, the month whose start day was the last one reached.
 */
export function periodOf(now: number, startDay: number): string {
  const d = new Date(now);
  let year = d.getUTCFullYear();
  let month = d.getUTCMonth();
  if (d.getUTCDate() < startDay) {
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  }
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

/** The first `a=mid:` of an offer's audio section (the track to publish), or null. */
export function audioMid(sdp: string): string | null {
  let audio = false;
  for (const line of sdp.split(/\r?\n/)) {
    if (line.startsWith("m=")) audio = line.startsWith("m=audio ");
    else if (audio && line.startsWith("a=mid:")) {
      const mid = line.slice("a=mid:".length).trim();
      return /^[A-Za-z0-9_-]{1,32}$/.test(mid) ? mid : null;
    }
  }
  return null;
}

/** An SDP an app sent: text that starts as every SDP does. */
export function sdpOf(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("v=0") ? value : null;
}

/** The track name of a seat: the creator publishes `s0`, the joiner `s1`. */
export const trackOf = (seat: 0 | 1) => `s${seat}`;
