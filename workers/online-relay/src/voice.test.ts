/**
 * Voice settings and numbers (src/voice.ts; docs/online-relay-protocol.md §11):
 * strict parsing where anything missing or not exactly valid turns voice off,
 * the lease's bytes from the estimate, the period, and the offer's mid.
 */

import { describe, expect, test } from "vitest";
import { APP_ID, APP_SECRET, VOICE_ENV } from "../test/fake-realtime";
import type { Env } from "./env";
import {
  audioMid,
  FREE_ALLOWANCE_GB,
  LEASE_MS,
  leaseBytes,
  periodOf,
  REALTIME_API,
  readVoiceSettings,
  sdpOf,
  trackOf,
  usedBytes,
} from "./voice";

const env = (change: Partial<Env> = {}) => ({ ...VOICE_ENV, ...change }) as Env;

describe("the settings", () => {
  test("valid: the limit in bytes (GB = 10⁹), the defaults for what is optional", () => {
    expect(readVoiceSettings(env())).toEqual({
      realtime: { base: "https://realtime.test/v1", appId: APP_ID, secret: APP_SECRET },
      limitBytes: 2e9,
      maxCallMs: 120 * 60_000,
      rate: 10_000,
      startDay: 1,
    });
  });

  test("without REALTIME_API_BASE, Cloudflare's own address", () => {
    expect(readVoiceSettings(env({ REALTIME_API_BASE: undefined }))?.realtime.base).toBe(REALTIME_API);
    expect(REALTIME_API).toBe("https://rtc.live.cloudflare.com/v1");
  });

  test("the optional ones at their edges", () => {
    const s = readVoiceSettings(
      env({
        VOICE_MAX_CALL_MINUTES: "5",
        VOICE_ESTIMATE_KBITS: "200",
        VOICE_PERIOD_START_DAY: "28",
        VOICE_MONTHLY_LIMIT_GB: "0.001",
      }),
    );
    expect(s).toMatchObject({ maxCallMs: 5 * 60_000, rate: 25_000, startDay: 28, limitBytes: 1e6 });
    expect(
      readVoiceSettings(
        env({
          VOICE_MAX_CALL_MINUTES: "240",
          VOICE_ESTIMATE_KBITS: "48",
          VOICE_PERIOD_START_DAY: "1",
          VOICE_MONTHLY_LIMIT_GB: "1000",
        }),
      ),
    ).toMatchObject({ maxCallMs: 240 * 60_000, rate: 6_000, startDay: 1, limitBytes: 1e12 });
    expect(readVoiceSettings(env({ VOICE_MONTHLY_LIMIT_GB: "12.5" }))?.limitBytes).toBe(12.5e9);
    // The highest limit is Cloudflare's published free allowance (1,000 GB a month), not a setting of ours.
    expect(FREE_ALLOWANCE_GB).toBe(1000);
    expect(readVoiceSettings(env({ VOICE_MONTHLY_LIMIT_GB: String(FREE_ALLOWANCE_GB) }))?.limitBytes).toBe(
      1e12,
    );
  });

  // The plan's list (§5.5), and more: never unlimited, never a guess.
  test.each([
    "",
    "abc",
    "-1",
    "0",
    "1e3",
    "1001",
    " 5",
    "5GB",
    "5 ",
    "0.0",
    "1000.001",
    "5000",
    "1.2345",
    "5.1234",
    "5,5",
    "+5",
    "0x3ca",
  ])("VOICE_MONTHLY_LIMIT_GB %j: voice off", (value) => {
    expect(readVoiceSettings(env({ VOICE_MONTHLY_LIMIT_GB: value }))).toBeNull();
  });

  test.each([
    ["REALTIME_APP_ID", undefined],
    ["REALTIME_APP_ID", ""],
    ["REALTIME_APP_ID", "short"],
    ["REALTIME_APP_ID", "has space 0123456789"],
    ["REALTIME_APP_SECRET", undefined],
    ["REALTIME_APP_SECRET", "x".repeat(257)],
    ["REALTIME_APP_SECRET", "secret/with/slashes"],
    ["VOICE_MONTHLY_LIMIT_GB", undefined],
    ["VOICE_MAX_CALL_MINUTES", "4"],
    ["VOICE_MAX_CALL_MINUTES", "241"],
    ["VOICE_MAX_CALL_MINUTES", "60.5"],
    ["VOICE_MAX_CALL_MINUTES", ""],
    ["VOICE_ESTIMATE_KBITS", "47"],
    ["VOICE_ESTIMATE_KBITS", "201"],
    ["VOICE_ESTIMATE_KBITS", "eighty"],
    ["VOICE_PERIOD_START_DAY", "0"],
    ["VOICE_PERIOD_START_DAY", "29"],
    ["VOICE_PERIOD_START_DAY", "-1"],
    ["REALTIME_API_BASE", ""],
    ["REALTIME_API_BASE", "http://rtc.live.cloudflare.com/v1"],
    ["REALTIME_API_BASE", "https://rtc.live.cloudflare.com/v1/"],
    ["REALTIME_API_BASE", "ftp://example.com"],
    ["REALTIME_API_BASE", "https://example.com/v1?x=1"],
  ] as const)("%s %j: voice off", (name, value) => {
    expect(readVoiceSettings(env({ [name]: value }))).toBeNull();
  });

  test("a local fake may be plain http on this computer only", () => {
    expect(readVoiceSettings(env({ REALTIME_API_BASE: "http://127.0.0.1:8790/v1" }))).not.toBeNull();
    expect(readVoiceSettings(env({ REALTIME_API_BASE: "http://localhost:8790" }))).not.toBeNull();
    expect(readVoiceSettings(env({ REALTIME_API_BASE: "http://10.0.0.1:8790/v1" }))).toBeNull();
  });
});

describe("the numbers", () => {
  test("a lease: 10 minutes for 2 listeners; at 80 kbit/s that is 12 MB", () => {
    expect(LEASE_MS).toBe(600_000);
    expect(leaseBytes(10_000)).toBe(12_000_000);
    expect(usedBytes(60_000, 10_000)).toBe(1_200_000);
    expect(usedBytes(-5, 10_000)).toBe(0);
  });

  test("the period: the calendar month in UTC; with a start day, the month whose start day passed", () => {
    expect(periodOf(Date.UTC(2026, 11, 31, 23, 59, 59, 999), 1)).toBe("2026-12");
    expect(periodOf(Date.UTC(2027, 0, 1), 1)).toBe("2027-01");
    expect(periodOf(Date.UTC(2026, 11, 14, 23, 59), 15)).toBe("2026-11");
    expect(periodOf(Date.UTC(2026, 11, 15), 15)).toBe("2026-12");
    expect(periodOf(Date.UTC(2027, 0, 10), 15)).toBe("2026-12");
  });
});

describe("what an app sends", () => {
  test("the offer's mid is the first a=mid of its audio section", () => {
    const sdp =
      "v=0\r\na=group:BUNDLE v a\r\nm=video 9 X 96\r\na=mid:v\r\nm=audio 9 X 111\r\na=sendonly\r\na=mid:iYu\r\n";
    expect(audioMid(sdp)).toBe("iYu");
    expect(audioMid("v=0\nm=audio 9 X 111\na=mid:0\n")).toBe("0");
    expect(audioMid("v=0\r\nm=video 9 X 96\r\na=mid:0\r\n")).toBeNull();
    expect(audioMid("v=0\r\nm=audio 9 X 111\r\na=mid:bad mid\r\n")).toBeNull();
    expect(audioMid("v=0\r\na=mid:0\r\n")).toBeNull();
  });

  test("an SDP starts with v=0", () => {
    expect(sdpOf("v=0\r\n")).toBe("v=0\r\n");
    expect(sdpOf("x=0")).toBeNull();
    expect(sdpOf(42)).toBeNull();
    expect(sdpOf(undefined)).toBeNull();
  });

  test("the creator publishes s0, the joiner s1", () => {
    expect([trackOf(0), trackOf(1)]).toEqual(["s0", "s1"]);
  });
});
