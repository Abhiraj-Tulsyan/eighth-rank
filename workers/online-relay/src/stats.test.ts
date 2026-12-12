/**
 * The health numbers' names and rules (src/stats.ts, docs/online-relay-stats.md):
 * only listed names with whole numbers, countries as 2-character codes.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CLOSE_CODES } from "./protocol";
import {
  add,
  closeKey,
  countryOf,
  durationKey,
  merge,
  mergeCountries,
  readCountries,
  readStats,
  reconnectKey,
  STAT_KEYS,
  type Stats,
} from "./stats";

test("the names are unique, and each close code the relay sends has its own counter", () => {
  expect(new Set(STAT_KEYS).size).toBe(STAT_KEYS.length);
  for (const code of new Set(Object.values(CLOSE_CODES))) expect(STAT_KEYS).toContain(`closes.${code}`);
  for (const code of [1000, 1001, 1005, 1006]) expect(STAT_KEYS).toContain(`closes.${code}`);
});

test("every name is listed in the stats doc", () => {
  const doc = readFileSync(join(process.cwd(), "docs", "online-relay-stats.md"), "utf8");
  expect(STAT_KEYS.filter((key) => !doc.includes(`\`${key}\``))).toEqual([]);
});

describe("adding up", () => {
  test("counts add; the peak keeps the highest", () => {
    const stats: Stats = {};
    add(stats, "codes.created");
    add(stats, "codes.created", 2);
    merge(stats, { "codes.created": 4, "rooms.peak": 7 });
    merge(stats, { "rooms.peak": 3 });
    expect(stats).toEqual({ "codes.created": 7, "rooms.peak": 7 });
  });

  test("countries add up", () => {
    expect(mergeCountries({ IN: 1 }, { IN: 2, FR: 1 })).toEqual({ IN: 3, FR: 1 });
  });
});

describe("only known names with whole numbers are read (nothing else can be stored)", () => {
  test("stats", () => {
    expect(
      readStats({
        "codes.created": 3,
        "games.started": 0,
        "codes.expired": -1,
        "codes.cancelled": 1.5,
        "codes.burned": "2",
        "joins.accepted": 2e9,
        room: 1,
        ip: "203.0.113.7",
        "frames.forwarded": 10,
      }),
    ).toEqual({ "codes.created": 3, "frames.forwarded": 10 });
    for (const junk of [null, 5, "x", [1, 2], undefined]) expect(readStats(junk)).toEqual({});
  });

  test("countries", () => {
    expect(
      readCountries({
        IN: 2,
        FR: 1,
        XX: 3,
        T1: 1,
        in: 1,
        IND: 1,
        "7KQ2M": 1,
        "203.0.113.7": 1,
        DE: -1,
        US: 0.5,
      }),
    ).toEqual({ IN: 2, FR: 1, XX: 3, T1: 1 });
    expect(readCountries([1])).toEqual({});
  });

  test.each([
    ["IN", "IN"],
    ["T1", "T1"],
    ["XX", "XX"],
    ["in", "XX"],
    ["IND", "XX"],
    ["", "XX"],
    [null, "XX"],
    [undefined, "XX"],
    [7, "XX"],
  ])("Cloudflare's country %j is counted as %j", (value, code) => {
    expect(countryOf(value)).toBe(code);
  });
});

describe("the names of some counters", () => {
  test.each([
    [1000, "closes.1000"],
    [1001, "closes.1001"],
    [1006, "closes.1006"],
    [4410, "closes.4410"],
    [4001, "closes.4001"],
    [3000, "closes.other"],
    [4999, "closes.other"],
    [1011, "closes.other"],
  ])("close %d → %s", (code, key) => {
    expect(closeKey(code)).toBe(key);
  });

  const MIN = 60_000;
  test.each([
    [0, "games.minutes.under5"],
    [5 * MIN - 1, "games.minutes.under5"],
    [5 * MIN, "games.minutes.5to15"],
    [15 * MIN - 1, "games.minutes.5to15"],
    [15 * MIN, "games.minutes.15to30"],
    [30 * MIN, "games.minutes.30to60"],
    [60 * MIN - 1, "games.minutes.30to60"],
    [60 * MIN, "games.minutes.60plus"],
    [12 * 60 * MIN, "games.minutes.60plus"],
  ])("a game of %d ms → %s", (ms, key) => {
    expect(durationKey(ms)).toBe(key);
  });

  test.each([
    [0, "games.reconnects.0"],
    [1, "games.reconnects.1to2"],
    [2, "games.reconnects.1to2"],
    [3, "games.reconnects.3to5"],
    [5, "games.reconnects.3to5"],
    [6, "games.reconnects.6plus"],
    [40, "games.reconnects.6plus"],
  ])("%d resumes → %s", (n, key) => {
    expect(reconnectKey(n)).toBe(key);
  });
});
