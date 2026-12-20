/**
 * wrangler.toml as the owner decided it (design §5, §14; decisions 4 and 5):
 * the custom domain only, no logs, the numbers of the budget, no secret in the
 * file, SQLite-backed objects, and the per-address limits (multi-game design
 * §7: /resume apart, 120 a minute; /create and /join 30; joins to a class
 * already found apart, 60: protocol §5.5).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as relay from "../src/index";
import { wranglerSettings } from "./wrangler";

const { toml, vars, rateLimit, resumeLimit, sessionLimit, rateLimits } = wranglerSettings();
const errorRelay = readFileSync(join(process.cwd(), "workers", "error-reports", "wrangler.toml"), "utf8");
/** The settings, without comments. */
const settings = toml.replace(/#.*$/gm, "");

describe("wrangler.toml", () => {
  test("only relay.8thrank.app: workers.dev and preview URLs are off, the domain is a Custom Domain", () => {
    expect(settings).toMatch(/^workers_dev = false$/m);
    expect(settings).toMatch(/^preview_urls = false$/m);
    expect(settings).toMatch(/^routes = \[\{ pattern = "relay\.8thrank\.app", custom_domain = true \}\]$/m);
  });

  test("no logs: observability is off", () => {
    expect(settings).toMatch(/\[observability\]\s*\nenabled = false/);
  });

  test("the budget's numbers (Workers Paid): 100,000 requests a day, 15 per game, 20 messages per request; no cap on games", () => {
    expect(vars).toEqual({
      DAILY_REQUEST_ALLOWANCE: "100000",
      GAME_REQUEST_ESTIMATE: "15",
      MESSAGES_PER_REQUEST: "20",
    });
  });

  test("the secrets are named in a comment, never set in the file", () => {
    for (const secret of ["RELAY_SECRET", "RELAY_SECRET_OLD", "RATE_SALT", "STATS_TOKEN"]) {
      expect(toml).toContain(secret);
      expect(settings).not.toMatch(new RegExp(`\\b${secret}\\b`));
    }
  });

  // A `[vars]` entry named like a secret would replace the secret at the next deploy (and delete it).
  test("the voice settings are secrets: named in a comment, none of them a variable", () => {
    for (const secret of [
      "REALTIME_APP_ID",
      "REALTIME_APP_SECRET",
      "VOICE_MONTHLY_LIMIT_GB",
      "VOICE_MAX_CALL_MINUTES",
      "VOICE_ESTIMATE_KBITS",
      "VOICE_PERIOD_START_DAY",
      "CF_ACCOUNT_ID",
      "CF_ANALYTICS_TOKEN",
    ]) {
      expect(toml).toContain(secret);
      expect(settings).not.toMatch(new RegExp(`\\b${secret}\\b`));
      expect(Object.keys(vars)).not.toContain(secret);
    }
    expect(settings).not.toMatch(/REALTIME_API_BASE/);
    expect(settings).not.toMatch(/CF_GRAPHQL_URL/);
  });

  test("two SQLite-backed Durable Object classes, bound as ROOM and BUDGET, and exported by the Worker", () => {
    expect(settings).toMatch(/name = "ROOM"\s*\nclass_name = "Room"/);
    expect(settings).toMatch(/name = "BUDGET"\s*\nclass_name = "Budget"/);
    expect(settings).toMatch(/new_sqlite_classes = \["Room", "Budget"\]/);
    expect(settings).not.toMatch(/new_classes/); // key-value objects: not on the free plan
    expect(typeof relay.Room).toBe("function");
    expect(typeof relay.Budget).toBe("function");
    expect(settings).toMatch(/^main = "src\/index\.ts"$/m);
  });

  test("30 new connections a minute per address, in a rate-limit namespace of its own", () => {
    expect(rateLimit.limit).toBe(30);
    expect(rateLimit.period).toBe(60);
    const errorNamespace = /namespace_id = "(\d+)"/.exec(errorRelay)?.[1];
    expect(rateLimit.namespace).toMatch(/^\d+$/);
    expect(rateLimit.namespace).not.toBe(errorNamespace);
  });

  test("/resume: 120 new connections a minute per address, in a namespace of its own (counted apart)", () => {
    expect(resumeLimit.limit).toBe(120);
    expect(resumeLimit.period).toBe(60);
    // Bindings that share a namespace_id share their counters (Cloudflare's docs): each has its own.
    const errorNamespace = /namespace_id = "(\d+)"/.exec(errorRelay)?.[1];
    expect(resumeLimit.namespace).toMatch(/^\d+$/);
    expect(new Set([resumeLimit.namespace, rateLimit.namespace, errorNamespace]).size).toBe(3);
  });

  test("joins to a class already found: 60 a minute per address and class, in a namespace of its own", () => {
    // A class of 25's room takes 2 × 25 + 10 join attempts a minute (src/classroom.ts): one address can use them all.
    expect(sessionLimit.limit).toBe(60);
    expect(sessionLimit.period).toBe(60);
    const errorNamespace = /namespace_id = "(\d+)"/.exec(errorRelay)?.[1];
    expect(sessionLimit.namespace).toMatch(/^\d+$/);
    const namespaces = [rateLimit.namespace, resumeLimit.namespace, sessionLimit.namespace, errorNamespace];
    expect(new Set(namespaces).size).toBe(4);
    // The three bindings, and nothing else.
    expect(Object.keys(rateLimits).sort()).toEqual(["RATE_LIMITER", "RESUME_LIMITER", "SESSION_LIMITER"]);
  });

  // A room busy past the deferred update's 5 minutes is the only one a deploy disconnects (README, "Deploys").
  test("deploys keep Durable Objects' default deferred code update (no immediate strategy, no shorter delay)", () => {
    expect(toml).not.toMatch(/code_update|immediate|max_delay/i);
  });

  test("no account id in the file (wrangler takes it from CLOUDFLARE_ACCOUNT_ID)", () => {
    expect(settings).not.toMatch(/account_id/);
  });
});

test("the README deploys with the same pinned wrangler as the error relay, and Miniflare matches it", () => {
  const readme = readFileSync(join(process.cwd(), "workers", "online-relay", "README.md"), "utf8");
  const errorReadme = readFileSync(join(process.cwd(), "workers", "error-reports", "README.md"), "utf8");
  const pinned = /npx wrangler@(\d+\.\d+\.\d+)/.exec(errorReadme)?.[1];
  expect(pinned).toBeTruthy();
  const versions = new Set([...readme.matchAll(/npx wrangler@([\d.]+)/g)].map((m) => m[1]));
  expect([...versions]).toEqual([pinned]);
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
  // The Miniflare that wrangler 4.172.1 itself depends on: the tests run the runtime it deploys with.
  expect(pkg.devDependencies.miniflare).toBe("5.20261207.1");
  expect(readme).toContain("5.20261207.1");
});
