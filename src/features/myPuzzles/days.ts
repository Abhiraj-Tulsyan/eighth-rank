/**
 * Calendar days for the puzzle schedule. A day is 'YYYY-MM-DD' on the
 * learner's own clock: "due today" changes at their midnight, wherever they
 * are. The schedule itself is decided in Rust (src-tauri/src/db/my_puzzles.rs);
 * this only says which day it is and how far away a day is, in words.
 */

/** The learner's calendar day of `now` ('YYYY-MM-DD', local time). */
export function localDay(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, "0");
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Days from 1970-01-01 to a 'YYYY-MM-DD' day (no time zone involved). */
function dayNumber(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mon 14 Dec" (the same in every locale: the app is in English). */
export function shortDay(day: string): string {
  const date = new Date(dayNumber(day) * 86_400_000);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** "11 Dec 2026", from a timestamp, on the learner's clock. */
export function longDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** When a puzzle comes back, in words: "today", "tomorrow", "in 3 days (Mon 14 Dec)". */
export function dueText(dueOn: string | null | undefined, today: string): string {
  if (!dueOn) return "learned";
  const days = daysBetween(today, dueOn);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days (${shortDay(dueOn)})`;
}
