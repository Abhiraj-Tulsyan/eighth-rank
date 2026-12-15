// The words online play uses (docs/online-play.md §10, §11; online-bindings.md's OnlineEnd).
import { describe, expect, it } from "vitest";
import type { OnlineEnd } from "./backend";
import {
  callNotice,
  canTryAgain,
  chatNotice,
  codeHint,
  codeLife,
  connectionLine,
  endMessage,
  formatAway,
  gateMessage,
  SLOW_MS,
  sendingLine,
  timeUntil,
} from "./messages";

const MIN = 60_000;

describe("times in words", () => {
  it("says how long until the day's games open again, rounded up to the minute", () => {
    expect(timeUntil(0 + (3 * 60 + 12) * MIN, 0)).toBe("in 3 h 12 min");
    expect(timeUntil((3 * 60 + 11) * MIN + 1, 0)).toBe("in 3 h 12 min");
    expect(timeUntil(2 * 60 * MIN, 0)).toBe("in 2 h");
    expect(timeUntil(12 * MIN, 0)).toBe("in 12 min");
    expect(timeUntil(1, 0)).toBe("in 1 min");
    expect(timeUntil(0, 0)).toBe("in less than a minute");
    expect(timeUntil(0, 5_000)).toBe("in less than a minute");
  });

  it("shows how long the friend has been away as a clock does", () => {
    expect(formatAway(0)).toBe("0:00");
    expect(formatAway(23_999)).toBe("0:23");
    expect(formatAway(83_000)).toBe("1:23");
    expect(formatAway(3_723_000)).toBe("1:02:03");
    expect(formatAway(-5)).toBe("0:00");
  });

  it("says how long a code still works, in started minutes", () => {
    expect(codeLife(30 * MIN, 0)).toBe("30 min");
    expect(codeLife(30 * MIN, 1_000)).toBe("30 min");
    expect(codeLife(30 * MIN, 61_000)).toBe("29 min");
    expect(codeLife(60_000, 0)).toBe("1 min");
    expect(codeLife(59_999, 0)).toBe("less than a minute");
    expect(codeLife(0, 10)).toBe("less than a minute");
  });
});

describe("the connection line", () => {
  it("shows the latency when connected, a neutral warning above 0.8 s", () => {
    expect(SLOW_MS).toBe(800);
    expect(connectionLine("connected", 120, null)).toEqual({ text: "Connected · 120 ms", tone: "ok" });
    expect(connectionLine("connected", 120.4, null)).toEqual({ text: "Connected · 120 ms", tone: "ok" });
    expect(connectionLine("connected", 800, null)).toEqual({ text: "Connected · 800 ms", tone: "ok" });
    expect(connectionLine("connected", 950, null)).toEqual({
      text: "Slow connection · 950 ms",
      tone: "slow",
    });
    expect(connectionLine("connected", null, null)).toEqual({ text: "Connected", tone: "ok" });
  });

  it("says when the friend's connection seems lost: nothing from them for 45 s while the relay says here", () => {
    expect(connectionLine("connected", 120, null, 45_000)).toEqual({
      text: "Your friend's connection seems lost (0:45) — waiting for them to come back",
      tone: "away",
    });
    // Away (the relay says so) comes first; reconnecting before both.
    expect(connectionLine("connected", 120, 5_000, 45_000).text).toBe("Your friend is away (0:05)");
    expect(connectionLine("reconnecting", 120, null, 45_000).text).toBe("Reconnecting…");
  });

  it("says reconnecting, or how long the friend has been away", () => {
    expect(connectionLine("reconnecting", 120, 5_000)).toEqual({ text: "Reconnecting…", tone: "waiting" });
    expect(connectionLine("connecting", null, null)).toEqual({ text: "Reconnecting…", tone: "waiting" });
    expect(connectionLine("connected", 120, 23_000)).toEqual({
      text: "Your friend is away (0:23)",
      tone: "away",
    });
  });
});

describe("how far your move got", () => {
  it("says nothing for a moment, then sending, then slow, until the relay's receipt", () => {
    const move = { state: "sending" as const, since: 1_000 };
    expect(sendingLine(move, true, true, 1_000)).toBeNull();
    expect(sendingLine(move, true, true, 1_299)).toBeNull();
    expect(sendingLine(move, true, true, 1_300)).toBe("Sending your move…");
    expect(sendingLine(move, true, true, 5_999)).toBe("Sending your move…");
    expect(sendingLine(move, true, true, 6_000)).toBe("Sending your move… (slow connection)");
    expect(sendingLine(move, false, true, 1_000)).toBe("Reconnecting… Your move will be sent.");
  });

  it("says sent, and when the friend's app has it", () => {
    expect(sendingLine({ state: "sent", since: 0 }, true, true, 9)).toBe("Sent");
    expect(sendingLine({ state: "sent", since: 0 }, true, false, 9)).toBe(
      "Sent. Your friend is away; their app will get it when they are back.",
    );
    expect(sendingLine({ state: "delivered", since: 0 }, true, true, 9)).toBe(
      "Your friend's app has your move",
    );
  });
});

describe("the version gate (§11)", () => {
  const update = {
    currentVersion: "0.5.2",
    version: "0.6.0",
    notes: null,
    date: null,
    critical: false,
    required: false,
    releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.6.0",
    install: { kind: "appImage" as const, canInstall: true, reason: null },
  };

  it("says what the design says", () => {
    expect(gateMessage({ kind: "ok", version: "0.6.0" })).toBeNull();
    expect(gateMessage({ kind: "updateNeeded", update })).toBe(
      "Online play needs the newest 8th Rank (0.6.0). You have 0.5.2.",
    );
    expect(gateMessage({ kind: "unreachable", reason: "dns" })).toBe(
      "Online play needs to check for the newest version first. Check your connection and try again.",
    );
    expect(gateMessage({ kind: "checkFailed", reason: "no build for this computer" })).toBe(
      "Online play needs to check for the newest version first, and the check failed: no build for this computer",
    );
  });
});

describe("why online play ended (§10)", () => {
  it("has a sentence for every reason, in the game and before it", () => {
    const all: OnlineEnd[] = [
      { kind: "left" },
      { kind: "friendLeft" },
      { kind: "codeExpired" },
      { kind: "wrongCode" },
      { kind: "notFound" },
      { kind: "busy" },
      { kind: "alreadyStarted" },
      { kind: "creatorAway" },
      { kind: "connectionLost" },
      { kind: "unreachable" },
      { kind: "full", opensAt: (3 * 60 + 12) * MIN, now: 0 },
      { kind: "updateNeeded" },
      { kind: "rateLimited" },
      { kind: "relayError" },
      { kind: "replaced" },
      { kind: "cannotResume" },
      { kind: "roomExpired" },
      { kind: "protocolError", detail: "a frame of the wrong size" },
    ];
    for (const end of all) {
      for (const inGame of [true, false])
        expect(endMessage(end, inGame).length, end.kind).toBeGreaterThan(10);
    }
    expect(endMessage({ kind: "notFound" }, false)).toBe(
      "This code is not in use. Ask your friend for a new one.",
    );
    expect(endMessage({ kind: "busy" }, false)).toBe("Someone is joining this game right now.");
    expect(endMessage({ kind: "unreachable" }, false)).toBe(
      "Cannot reach the online play server. Check your connection. On a network that allows only a web proxy, online play cannot work yet.",
    );
    expect(endMessage({ kind: "wrongCode" }, false)).toMatch(/^That code did not work\./);
    expect(endMessage({ kind: "alreadyStarted" }, false)).toMatch(/^This game has already started\./);
    // Full: when it opens again, in this computer's time, and how a donation helps (owner).
    const opensAt = (3 * 60 + 12) * MIN;
    const at = new Date(opensAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    expect(endMessage({ kind: "full", opensAt, now: 0 }, false)).toBe(
      `Online play is full for today. It opens again at ${at} (in 3 h 12 min). 8th Rank is free and open source, and online games have network costs. Your donation helps us raise the limit for everyone.`,
    );
    expect(endMessage({ kind: "friendLeft" }, true)).toBe(
      "Your friend left the game. It is saved in Games, unfinished.",
    );
    expect(endMessage({ kind: "friendLeft" }, false)).toBe("Your friend left.");
    expect(endMessage({ kind: "relayError" }, true)).toBe(
      "The online play server had a problem. You can return to this game later.",
    );
    expect(endMessage({ kind: "relayError" }, false)).toBe(
      "The online play server had a problem. Try again later.",
    );
  });

  it("offers Try again only where it can help", () => {
    expect(canTryAgain({ kind: "creatorAway" })).toBe(true);
    expect(canTryAgain({ kind: "busy" })).toBe(true);
    expect(canTryAgain({ kind: "unreachable" })).toBe(true);
    expect(canTryAgain({ kind: "notFound" })).toBe(false);
    expect(canTryAgain({ kind: "full", opensAt: 1, now: 0 })).toBe(false);
  });
});

describe("the Join box's hints", () => {
  it("names a wrong character, a code too long, a typing mistake, and nothing else", () => {
    expect(codeHint({ kind: "badCharacter", character: "U" })).toBe(
      '"U" is not in game codes. Codes use the digits and the letters A–Z without I, L, O and U.',
    );
    expect(codeHint({ kind: "tooLong" })).toBe("That is too long: a code has 12 characters.");
    expect(codeHint({ kind: "typo" })).toBe(
      "There is a typing mistake in this code. Check it with your friend.",
    );
    expect(codeHint({ kind: "empty" })).toBeNull();
    expect(codeHint({ kind: "incomplete", symbols: 4 })).toBeNull();
    expect(codeHint({ kind: "ok", code: "0000-0000-0000", room: "00000" })).toBeNull();
  });
});

describe("the friend's name (0.8.4; owner, 2026-12-15)", () => {
  it("names the friend in every line about them", () => {
    expect(connectionLine("connected", 120, 12_000, null, "Asha").text).toBe("Asha is away (0:12)");
    expect(connectionLine("connected", 120, null, 50_000, "Asha").text).toBe(
      "Asha's connection seems lost (0:50) — waiting for them to come back",
    );
    expect(sendingLine({ state: "sent", since: 0 }, true, false, 0, "Asha")).toBe(
      "Sent. Asha is away; their app will get it when they are back.",
    );
    expect(sendingLine({ state: "delivered", since: 0 }, true, true, 0, "Asha")).toBe(
      "Asha's app has your move",
    );
    expect(endMessage({ kind: "friendLeft" }, true, "Asha")).toBe(
      "Asha left the game. It is saved in Games, unfinished.",
    );
    expect(endMessage({ kind: "friendLeft" }, false, "Asha")).toBe("Asha left.");
    expect(callNotice("declined", "Asha")).toBe("Asha declined.");
    expect(callNotice("missed", "Asha")).toBe("You missed a call from Asha.");
    expect(callNotice("friendFailed", "Asha")).toBe("Asha's network blocked the call. The game goes on.");
    expect(chatNotice("declined", "Asha")).toBe("Asha declined.");
  });

  it("without a name, or in a line not about the friend, the words are as before", () => {
    expect(connectionLine("connected", 120, 12_000).text).toBe("Your friend is away (0:12)");
    expect(sendingLine({ state: "delivered", since: 0 }, true, true, 0)).toBe(
      "Your friend's app has your move",
    );
    expect(endMessage({ kind: "friendLeft" }, false)).toBe("Your friend left.");
    expect(callNotice("declined", null)).toBe("Your friend declined.");
    expect(callNotice("missed", null)).toBe("You missed a call from your friend.");
    expect(callNotice("noAnswer", "Asha")).toBe("No answer.");
    expect(chatNotice("declined", null)).toBe("Your friend declined.");
    expect(chatNotice("ended", "Asha")).toBe("Chat ended.");
    // Lines about the code, before anyone joined: never a name.
    expect(endMessage({ kind: "notFound" }, false, "Asha")).toBe(
      "This code is not in use. Ask your friend for a new one.",
    );
  });
});
