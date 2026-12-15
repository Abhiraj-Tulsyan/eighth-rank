/**
 * What online play says, in plain words (docs/online-play.md §10, §11;
 * docs/online-bindings.md). Pure functions: the time is passed in.
 */
import type { CallNotice, ChatNotice, OnlineEnd, OnlineGate } from "./backend";
import type { CodeReading } from "./code";
import { friendIn, friendsOf } from "./friendName";

/** "in 3 h 12 min", "in 12 min", "in less than a minute": until `at`, rounded up to the minute. */
/** The time of day `at`, as this computer shows times ("5:30 AM", "05:30"). */
export function localTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Why online play is full for today, when it opens again, and how a donation helps (owner). */
export function fullMessage(opensAt: number, now: number): string {
  return `Online play is full for today. It opens again at ${localTime(opensAt)} (${timeUntil(opensAt, now)}). 8th Rank is free and open source, and online games have network costs. Your donation helps us raise the limit for everyone.`;
}

export function timeUntil(at: number, now: number): string {
  const minutes = Math.ceil(Math.max(0, at - now) / 60_000);
  if (minutes < 1) return "in less than a minute";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `in ${m} min`;
  return m === 0 ? `in ${h} h` : `in ${h} h ${m} min`;
}

/** How long the friend has been away: "0:23", "1:23", "1:02:03". */
export function formatAway(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const ss = String(seconds % 60).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}:${ss}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${ss}`;
}

/** How long a waiting code still works, in started minutes: "30 min" (29:59 left), "1 min", "less than a minute". */
export function codeLife(expiresAt: number, now: number): string {
  const left = Math.max(0, expiresAt - now);
  return left < 60_000 ? "less than a minute" : `${Math.ceil(left / 60_000)} min`;
}

/** Above this round trip the connection line warns: "Slow connection · 950 ms". */
export const SLOW_MS = 800;

/**
 * The connection line under the board (§10): reconnecting, the friend away
 * (the relay says so), the friend's connection seeming lost (nothing from
 * them for 45 s though the relay says they are here; online-testing.md item
 * 10), or connected and how fast. The friend by name when their app sent one.
 */
export function connectionLine(
  state: "connecting" | "connected" | "reconnecting",
  latencyMs: number | null,
  friendAwayMs: number | null,
  friendLostMs: number | null = null,
  friendName: string | null = null,
): { text: string; tone: "ok" | "slow" | "waiting" | "away" } {
  if (state !== "connected") return { text: "Reconnecting…", tone: "waiting" };
  if (friendAwayMs !== null)
    return { text: `${friendIn(friendName, true)} is away (${formatAway(friendAwayMs)})`, tone: "away" };
  if (friendLostMs !== null) {
    return {
      text: `${friendsOf(friendName, true)} connection seems lost (${formatAway(friendLostMs)}) — waiting for them to come back`,
      tone: "away",
    };
  }
  if (latencyMs === null) return { text: "Connected", tone: "ok" };
  const ms = Math.round(latencyMs);
  return ms > SLOW_MS
    ? { text: `Slow connection · ${ms} ms`, tone: "slow" }
    : { text: `Connected · ${ms} ms`, tone: "ok" };
}

/** "Sending your move…" waits this long first, so a quick receipt shows nothing. */
export const SENDING_AFTER_MS = 300;
/** Without a receipt this long, the line says the connection is slow. */
export const SLOW_SEND_MS = 5_000;

/**
 * How far your latest move got (online-testing.md §4.7), under the board while
 * it is the last move: sending, sent, or with your friend's app.
 */
export function sendingLine(
  move: { state: "sending" | "sent" | "delivered"; since: number },
  connected: boolean,
  friendHere: boolean,
  now: number,
  friendName: string | null = null,
): string | null {
  switch (move.state) {
    case "sending":
      if (!connected) return "Reconnecting… Your move will be sent.";
      if (now - move.since < SENDING_AFTER_MS) return null;
      return now - move.since >= SLOW_SEND_MS ? "Sending your move… (slow connection)" : "Sending your move…";
    case "sent":
      return friendHere
        ? "Sent"
        : `Sent. ${friendIn(friendName, true)} is away; their app will get it when they are back.`;
    case "delivered":
      return `${friendsOf(friendName, true)} app has your move`;
  }
}

/** Why the gate refuses (§11), or null when online play is open. */
export function gateMessage(gate: OnlineGate): string | null {
  switch (gate.kind) {
    case "ok":
      return null;
    case "updateNeeded":
      return `Online play needs the newest 8th Rank (${gate.update.version}). You have ${gate.update.currentVersion}.`;
    case "unreachable":
      return "Online play needs to check for the newest version first. Check your connection and try again.";
    case "checkFailed":
      return `Online play needs to check for the newest version first, and the check failed: ${gate.reason}`;
  }
}

/** When Create or Join could not reach the relay (three tries). */
export const UNREACHABLE =
  "Cannot reach the online play server. Check your connection. On a network that allows only a web proxy, online play cannot work yet.";

/** Why online play in the room ended (§10), for the screen it ended on; the friend by name if known. */
export function endMessage(end: OnlineEnd, inGame: boolean, friendName: string | null = null): string {
  switch (end.kind) {
    case "left":
      return "You left the game.";
    case "friendLeft":
      return inGame
        ? `${friendIn(friendName, true)} left the game. It is saved in Games, unfinished.`
        : `${friendIn(friendName, true)} left.`;
    case "codeExpired":
      return "This code is no longer in use: its 30 minutes are over, or it was tried too often.";
    case "wrongCode":
      return "That code did not work. Your friend's app now shows a new code: ask for it.";
    case "notFound":
      return "This code is not in use. Ask your friend for a new one.";
    case "busy":
      return "Someone is joining this game right now.";
    case "alreadyStarted":
      return "This game has already started. If it is your game, open it with Return to your online game.";
    case "creatorAway":
      return "Your friend's connection dropped. Try again.";
    case "connectionLost":
      return "The connection was lost before the game started. Try again.";
    case "unreachable":
      return UNREACHABLE;
    case "full":
      return fullMessage(end.opensAt, end.now);
    case "updateNeeded":
      return "Update to play online: both of you need the newest version of 8th Rank.";
    case "rateLimited":
      return "Too many attempts from your network. Try again in a minute.";
    case "relayError":
      return inGame
        ? "The online play server had a problem. You can return to this game later."
        : "The online play server had a problem. Try again later.";
    case "replaced":
      return "This game was opened in another copy of 8th Rank, so it stopped here.";
    case "cannotResume":
      return "This game can no longer be returned to. It is saved in Games, unfinished.";
    case "roomExpired":
      return "This game's 12 hours are over. It is saved in Games, unfinished.";
    case "protocolError":
      return `Online play stopped: your friend's app or the server sent something it should not have (${end.detail}).`;
    case "stopped":
      return inGame
        ? "This game stopped because of a problem in 8th Rank. It is saved: you can return to it later."
        : "This game stopped because of a problem in 8th Rank. Try again.";
  }
}

/** Whether starting again can help (a Try again button). */
export function canTryAgain(end: OnlineEnd): boolean {
  return [
    "creatorAway",
    "connectionLost",
    "busy",
    "rateLimited",
    "relayError",
    "wrongCode",
    "codeExpired",
    "unreachable",
  ].includes(end.kind);
}

/** What the Join box says about the code typed so far (null: nothing to say). */
export function codeHint(reading: CodeReading): string | null {
  switch (reading.kind) {
    case "badCharacter":
      return `"${reading.character}" is not in game codes. Codes use the digits and the letters A–Z without I, L, O and U.`;
    case "tooLong":
      return "That is too long: a code has 12 characters.";
    case "typo":
      return "There is a typing mistake in this code. Check it with your friend.";
    default:
      return null;
  }
}

/**
 * What a call says, in plain words (docs/voice-channel-plan.md §4.5; the
 * owner's own words for the first four).
 */
export const CALL_NOTICES: Record<CallNotice, string> = {
  // The month's voice hours used up (the relay's limit): why, and how to help (owner, 2026-12-14).
  notThisMonth:
    "Voice hours are finished for this month. 8th Rank is free and open source, and calls have network costs, so we can't offer unlimited voice yet. Your donation helps us raise the limit for everyone.",
  notNow: "Voice is not available right now.",
  network:
    "Voice could not connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes on.",
  declined: "Your friend declined.",
  noAnswer: "No answer.",
  missed: "You missed a call from your friend.",
  ended: "Call ended.",
  dropped: "Call ended: your connection to the server dropped.",
  tooLong: "Call ended: it reached the longest a call can last.",
  lost: "Voice was lost. Call again?",
  friendFailed: "Your friend's network blocked the call. The game goes on.",
  noMicrophone: "No microphone found.",
  noSpeaker: "No speaker found.",
};

/** A call's notice, with the friend by name when their app sent one. */
export function callNotice(notice: CallNotice, friendName: string | null): string {
  if (friendName === null) return CALL_NOTICES[notice];
  switch (notice) {
    case "declined":
      return `${friendName} declined.`;
    case "missed":
      return `You missed a call from ${friendName}.`;
    case "friendFailed":
      return `${friendName}'s network blocked the call. The game goes on.`;
    default:
      return CALL_NOTICES[notice];
  }
}

/** Said instead of Talk when the friend's app cannot take calls. */
export const FRIEND_TOO_OLD = "Your friend's app is too old for calls.";

/** What chat's consent says, in plain words (chat asks first; owner, 2026-12-12). */
export const CHAT_NOTICES: Record<ChatNotice, string> = {
  declined: "Your friend declined.",
  noAnswer: "No answer.",
  missed: "You missed an invitation to chat.",
  ended: "Chat ended.",
};

/** Chat's notice, with the friend by name when their app sent one. */
export function chatNotice(notice: ChatNotice, friendName: string | null): string {
  return notice === "declined" && friendName !== null ? `${friendName} declined.` : CHAT_NOTICES[notice];
}

/** Said in the chat when the friend's app is older (0.6.0): it cannot be asked. */
export const FRIEND_OLD_CHAT = "Your friend's app is older, so chat is open without asking.";

/** What both apps show when the boards differ (protocol 2; `board.ts`). */
export const MISMATCH_TITLE = "Your boards don't match: the game stops.";

/** The line under it: where it was found, and by whose app. */
export function mismatchReason(end: { by: string; ply: number; on: "move" | "sync" }, role: string): string {
  const moves = `${end.ply} ${end.ply === 1 ? "move" : "moves"}`;
  const where =
    end.on === "move" ? `after ${moves}` : `when the two apps compared the whole board after ${moves}`;
  const who = end.by === role ? "This app" : "Your friend's app";
  return `${who} found a different position ${where}. The game is kept unfinished, with no winner.`;
}
