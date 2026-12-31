/**
 * The relay against docs/error-reports.md: each test sends reports to a new
 * relay with its own fake KV, rate limiter, clock and GitHub (test/fakes.ts).
 */

import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { type Call, exampleReport, IP, post, REPO, SALT, SETTINGS, setUp } from "../test/fakes";
import { DAILY_NEW_ISSUES } from "./index";
import { MAX_COUNT_ROWS } from "./issue";

const ISSUES = `/repos/${REPO}/issues`;
const TOKENS = `/app/installations/${SETTINGS.installationId}/access_tokens`;
const ZWJ = "\u200D";
const issueUrl = (n: number) => `https://github.com/${REPO}/issues/${n}`;

/** The example report, changed. */
type Loose = { [key: string]: unknown; app: Record<string, unknown>; error: Record<string, unknown> };
function report(change: (r: Loose) => void): Loose {
  const r: Loose = exampleReport();
  change(r);
  return r;
}

/** The fenced code blocks of `markdown`, found as CommonMark 0.31 (4.5) finds them. */
function codeBlocks(markdown: string) {
  const lines = markdown.split("\n");
  const blocks: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = /^ {0,3}(`{3,})[^`]*$/.exec(lines[i] ?? "")?.[1];
    if (!fence) continue;
    const closes = new RegExp(`^ {0,3}\`{${fence.length},} *$`);
    let end = i + 1;
    while (end < lines.length && !closes.test(lines[end] ?? "")) end++;
    blocks.push({ start: i, end, text: lines.slice(i + 1, end).join("\n") });
    i = end;
  }
  const outside = lines.filter((_, n) => !blocks.some((b) => n >= b.start && n <= b.end)).join("\n");
  return { blocks, outside };
}

describe("a new error", () => {
  test("becomes an issue: 201, the title, label and body of the contract, and its fingerprint is kept", async () => {
    const { send, github, kv } = setUp();
    const answer = await send(post(exampleReport()));

    expect(answer.status).toBe(201);
    expect(answer.body).toEqual({ issue: 1, url: issueUrl(1), repeat: false });
    expect(answer.headers.get("Content-Type")).toBe("application/json");
    expect(answer.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const issue = github.issues.get(1);
    expect(issue?.title).toBe(
      "js in analysis: TypeError: Cannot read properties of undefined (reading 'score')",
    );
    expect(issue?.labels).toEqual(["error report"]);
    const body = issue?.body ?? "";
    expect(body).toContain("<!-- fingerprint: 3f9a1c0b7d2e4a68 -->");
    for (const value of [
      "`js` in `analysis`",
      "`0.3.1`",
      "`windows` `10.0.22631`, `x86_64`",
      "`windowsSetup`",
    ]) {
      expect(body).toContain(value);
    }
    expect(body).toContain("| `0.3.1` | `windows` | 1 |");
    expect(codeBlocks(body).blocks.map((b) => b.text)).toEqual([
      "TypeError: Cannot read properties of undefined (reading 'score')",
      "at EvalBar (src/features/analysis/EvalBar.tsx:42:13)\nat …",
    ]);

    // Token exchange (only issue rights, only this repository), then the issue; GitHub's REST headers on both.
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${TOKENS}`, `POST ${ISSUES}`]);
    expect(github.calls[0]?.body).toEqual({
      repositories: [SETTINGS.name],
      permissions: { issues: "write" },
    });
    for (const call of github.calls) {
      expect(call.headers.get("Accept")).toBe("application/vnd.github+json");
      expect(call.headers.get("X-GitHub-Api-Version")).toBe("2022-11-28");
      expect(call.headers.get("User-Agent")).toBeTruthy();
    }
    expect(github.calls[1]?.headers.get("Authorization")).toBe("Bearer ghs_fake1");
    expect(await kv.get("fp:3f9a1c0b7d2e4a68")).toBe(JSON.stringify({ issue: 1, state: "open" }));
  });

  test("a Linux Snap report identifies the installation in the issue", async () => {
    const { send, github } = setUp();
    const snap = report((r) =>
      Object.assign(r.app, { os: "linux", osVersion: "6.8.0", installKind: "snap" }),
    );

    expect(await send(post(snap))).toMatchObject({ status: 201, body: { issue: 1 } });
    expect(github.issues.get(1)?.body).toContain("| Installed as | `snap` |");
  });

  test("the title is '<kind> in <module>: ' and the message's first 80 characters (not UTF-16 units)", async () => {
    const { send, github } = setUp();
    const message = `${"x".repeat(79)}🙂 and the rest`;
    await send(post(report((r) => Object.assign(r.error, { kind: "panic", module: "updates", message }))));
    expect(github.issues.get(1)?.title).toBe(`panic in updates: ${"x".repeat(79)}🙂`);
  });

  test("a test report gets the `test` label as well; `test` may be left out", async () => {
    const { send, github } = setUp();
    await send(post(report((r) => Object.assign(r, { test: true }))));
    const leftOut = report((r) => {
      r.error.fingerprint = "0000000000000001";
      delete r.test;
    });
    await send(post(leftOut));
    expect(github.issues.get(1)?.labels).toEqual(["error report", "test"]);
    expect(github.issues.get(2)?.labels).toEqual(["error report"]);
  });
});

describe("a known error", () => {
  test("while its issue is open: 200, the counts table is edited, no new issue and no comment", async () => {
    const { send, github } = setUp();
    await send(post(exampleReport()));
    const first = github.issues.get(1)?.body ?? "";

    const again = await send(post(exampleReport()));
    const other = await send(post(report((r) => Object.assign(r.app, { version: "0.3.2", os: "linux" }))));

    expect(again).toMatchObject({ status: 200, body: { issue: 1, url: issueUrl(1), repeat: true } });
    expect(other).toMatchObject({ status: 200, body: { issue: 1, url: issueUrl(1), repeat: true } });
    const body = github.issues.get(1)?.body ?? "";
    expect(body).toContain("| `0.3.1` | `windows` | 2 |");
    expect(body).toContain("| `0.3.2` | `linux` | 1 |");
    expect(body).toContain("Reported 3 times in all.");
    // Only the counts changed.
    const around = (text: string) => text.replace(/<!-- counts:start -->[\s\S]*<!-- counts:end -->/, "");
    expect(around(body)).toBe(around(first));

    expect(github.issues.size).toBe(1);
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST ${TOKENS}`,
      `POST ${ISSUES}`,
      `GET ${ISSUES}/1`,
      `PATCH ${ISSUES}/1`,
      `GET ${ISSUES}/1`,
      `PATCH ${ISSUES}/1`,
    ]);
  });

  test(`counts at most ${MAX_COUNT_ROWS} versions and systems, then the rest in one "other" row`, async () => {
    const { send, github } = setUp({ perSender: 1000 });
    for (let minor = 0; minor < MAX_COUNT_ROWS + 2; minor++) {
      await send(post(report((r) => Object.assign(r.app, { version: `1.${minor}.0` }))));
    }
    const body = github.issues.get(1)?.body ?? "";
    expect(body.match(/^\| `[^`]+` \| `[^`]+` \| \d+ \|$/gm)).toHaveLength(MAX_COUNT_ROWS + 1);
    expect(body).toContain(`| \`1.${MAX_COUNT_ROWS - 1}.0\` | \`windows\` | 1 |`);
    expect(body).toContain("| `other` | `other` | 2 |");
    expect(body).toContain(`Reported ${MAX_COUNT_ROWS + 2} times in all.`);
  });

  test("whose issue was closed (fixed): a new issue that links the old one, and remembered", async () => {
    const { send, github, kv } = setUp();
    github.addIssue({ number: 7, body: "the old report", state: "closed" });
    await kv.put("fp:3f9a1c0b7d2e4a68", JSON.stringify({ issue: 7, state: "open" }));

    const answer = await send(post(exampleReport()));

    expect(answer).toMatchObject({ status: 201, body: { issue: 8, url: issueUrl(8), repeat: false } });
    expect(github.issues.get(8)?.body).toContain(
      "This error was reported before in #7, which was closed; it has happened again.",
    );
    expect(github.issues.get(7)).toMatchObject({ body: "the old report", state: "closed" });
    expect(await kv.get("fp:3f9a1c0b7d2e4a68")).toBe(JSON.stringify({ issue: 8, state: "open" }));
  });

  test("whose issue is gone (deleted): a new issue, linking nothing", async () => {
    const { send, github, kv } = setUp();
    await kv.put("fp:3f9a1c0b7d2e4a68", JSON.stringify({ issue: 7, state: "open" }));

    expect(await send(post(exampleReport()))).toMatchObject({
      status: 201,
      body: { issue: 1, repeat: false },
    });
    expect(github.issues.get(1)?.body).not.toContain("reported before");
    expect(await kv.get("fp:3f9a1c0b7d2e4a68")).toBe(JSON.stringify({ issue: 1, state: "open" }));
  });
});

describe("what is refused", () => {
  const long = (n: number) => "a".repeat(n);
  test.each<[string, unknown, string]>([
    ["text that is not JSON", "{", "not JSON"],
    ["bytes that are not UTF-8", new Uint8Array([0x7b, 0xff, 0x7d]), "not JSON"],
    ["a list", [], "the report must be an object"],
    ["another schema", report((r) => Object.assign(r, { schema: 2 })), "schema is not valid"],
    ["a missing field", report((r) => delete r.app.os), "missing field app.os"],
    ["an unknown field", report((r) => Object.assign(r, { user: "x" })), "unknown field user"],
    // A user report's optional `kind` is not an error report's.
    ["a user report's kind", report((r) => Object.assign(r, { kind: "issue" })), "unknown field kind"],
    [
      "an unknown field in app",
      report((r) => Object.assign(r.app, { device: "x" })),
      "unknown field app.device",
    ],
    [
      "an unknown field in error",
      report((r) => Object.assign(r.error, { pgn: "x" })),
      "unknown field error.pgn",
    ],
    ["app not an object", report((r) => Object.assign(r, { app: null })), "app must be an object"],
    [
      "a version with a v",
      report((r) => Object.assign(r.app, { version: "v0.3.1" })),
      "app.version is not valid",
    ],
    [
      "a version that is not semver",
      report((r) => Object.assign(r.app, { version: "0.3" })),
      "app.version is not valid",
    ],
    ["another system", report((r) => Object.assign(r.app, { os: "freebsd" })), "app.os is not valid"],
    [
      "a long osVersion",
      report((r) => Object.assign(r.app, { osVersion: long(41) })),
      "app.osVersion is not valid",
    ],
    [
      "osVersion markup",
      report((r) => Object.assign(r.app, { osVersion: "10<b>" })),
      "app.osVersion is not valid",
    ],
    ["another processor", report((r) => Object.assign(r.app, { arch: "i686" })), "app.arch is not valid"],
    [
      "an unknown install kind",
      report((r) => Object.assign(r.app, { installKind: "snap-store" })),
      "app.installKind is not valid",
    ],
    ["another kind", report((r) => Object.assign(r.error, { kind: "oops" })), "error.kind is not valid"],
    [
      "a module in capitals",
      report((r) => Object.assign(r.error, { module: "Analysis" })),
      "error.module is not valid",
    ],
    [
      "a long module",
      report((r) => Object.assign(r.error, { module: long(41) })),
      "error.module is not valid",
    ],
    [
      "a long message",
      report((r) => Object.assign(r.error, { message: long(501) })),
      "error.message is not valid",
    ],
    [
      "a message of two lines",
      report((r) => Object.assign(r.error, { message: "a\nb" })),
      "error.message is not valid",
    ],
    [
      "a long stack",
      report((r) => Object.assign(r.error, { stack: long(8001) })),
      "error.stack is not valid",
    ],
    [
      "a stack of 41 lines",
      report((r) => Object.assign(r.error, { stack: Array(41).fill("at x").join("\n") })),
      "error.stack is not valid",
    ],
    [
      "a fingerprint in capitals",
      report((r) => Object.assign(r.error, { fingerprint: "3F9A1C0B7D2E4A68" })),
      "error.fingerprint is not valid",
    ],
    [
      "a short fingerprint",
      report((r) => Object.assign(r.error, { fingerprint: "3f9a1c0b7d2e4a6" })),
      "error.fingerprint is not valid",
    ],
    ["test not true or false", report((r) => Object.assign(r, { test: "yes" })), "test is not valid"],
  ])("%s: 400, nothing filed", async (_, body, why) => {
    const { send, github, kv } = setUp();
    expect(await send(post(body))).toMatchObject({ status: 400, body: { error: why } });
    expect(github.calls).toEqual([]);
    expect(kv.entries.size).toBe(0);
  });

  test("an online report (kind online, the connection diary in the stack) is accepted and titled", async () => {
    const { send, github } = setUp();
    const diary = [
      "online decrypt-failed",
      ...Array.from({ length: 35 }, (_, i) => `${i * 1000} ms receipt seq ${i} peer here`),
    ].join("\n");
    const online = report((r) =>
      Object.assign(r.error, {
        kind: "online",
        module: "online",
        message: "online decrypt-failed: frame 12",
        stack: diary,
      }),
    );
    expect(await send(post(online))).toMatchObject({ status: 201 });
    expect(JSON.stringify(github.calls)).toContain("online in online: online decrypt-failed: frame 12");
  });

  test("a report at every limit is accepted", async () => {
    const { send } = setUp();
    const stack = [...Array(39).fill("y".repeat(199)), "y".repeat(200)].join("\n"); // 40 lines, 8,000 characters
    const atLimits = report((r) => {
      Object.assign(r.app, { version: "1.0.0-rc.1", osVersion: long(40), installKind: "other" });
      Object.assign(r.error, { kind: "crash", module: long(40), message: "🙂".repeat(500), stack });
      delete r.test;
    });
    expect(await send(post(atLimits))).toMatchObject({ status: 201 });
  });

  test("over 16 KB: 413, by the bytes received or by Content-Length", async () => {
    const { send } = setUp();
    const json = JSON.stringify(exampleReport());
    const padded = (bytes: number) => json + " ".repeat(bytes - new TextEncoder().encode(json).length);

    expect(await send(post(padded(16 * 1024)))).toMatchObject({ status: 201 });
    expect(await send(post(padded(16 * 1024 + 1)))).toMatchObject({
      status: 413,
      body: { error: "too large" },
    });
    expect(await send(post(json, { "Content-Length": String(16 * 1024 + 1) }))).toMatchObject({
      status: 413,
    });
  });

  test.each([
    ["GET", "/report", 405],
    ["OPTIONS", "/report", 405],
    ["POST", "/", 404],
    ["POST", "/report/1", 404],
  ])("%s %s: %i", async (method, path, status) => {
    const { relay, env } = setUp();
    const response = await relay.fetch(new Request(`https://relay.example${path}`, { method }), env);
    expect(response.status).toBe(status);
    if (status === 405) expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("limits", () => {
  test("too many from one sender: 429; the key is a salted hash of the address, never the address", async () => {
    const { send, limiter, github } = setUp({ perSender: 1 });
    expect(await send(post(exampleReport()))).toMatchObject({ status: 201 });
    expect(await send(post(exampleReport()))).toMatchObject({
      status: 429,
      body: { error: "too many reports" },
    });
    expect(await send(post(exampleReport(), { "CF-Connecting-IP": "198.51.100.23" }))).toMatchObject({
      status: 200,
    });

    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(limiter.keys).toEqual([
      sha256(`${SALT}\n${IP}`),
      sha256(`${SALT}\n${IP}`),
      sha256(`${SALT}\n198.51.100.23`),
    ]);
    expect(limiter.keys.join()).not.toContain("203.0.113");
    expect(github.issues.size).toBe(1);
  });

  test(`at most ${DAILY_NEW_ISSUES} new issues a day (UTC): then 429, while repeats are still counted`, async () => {
    const { send, github, kv, clock } = setUp();
    const other = (fingerprint: string) => report((r) => Object.assign(r.error, { fingerprint }));
    await kv.put("day:2026-12-11", String(DAILY_NEW_ISSUES - 1), { expirationTtl: 172800 });

    expect(await send(post(exampleReport()))).toMatchObject({ status: 201 });
    expect(kv.entries.get("day:2026-12-11")).toMatchObject({
      value: String(DAILY_NEW_ISSUES),
      ttl: 2 * 24 * 60 * 60,
    });
    expect(await send(post(other("0000000000000001")))).toMatchObject({
      status: 429,
      body: { error: "too many reports" },
    });
    expect(await send(post(exampleReport()))).toMatchObject({ status: 200, body: { repeat: true } });
    expect(github.issues.size).toBe(1);

    clock.advance(12 * 60 * 60 * 1000); // 2026-12-12, 00:00 UTC
    expect(await send(post(other("0000000000000001")))).toMatchObject({ status: 201 });
    expect(await kv.get("day:2026-12-12")).toBe("1");
  });
});

describe("GitHub", () => {
  test("the installation token is reused until 5 minutes before it expires", async () => {
    const { send, github, clock } = setUp();
    await send(post(exampleReport())); // token 1, valid for an hour
    clock.advance(54 * 60 * 1000);
    await send(post(exampleReport()));
    clock.advance(2 * 60 * 1000);
    await send(post(exampleReport()));

    expect(github.calls.filter((c) => c.path === TOKENS)).toHaveLength(2);
    expect(github.calls.at(-1)?.headers.get("Authorization")).toBe("Bearer ghs_fake2");
  });

  type Setup = ReturnType<typeof setUp>;
  const known = report((r) => Object.assign(r.error, { fingerprint: "0000000000000001" }));
  const gitHubFails = (fail: (c: Call) => number | "unreachable" | null) => (s: Setup) => {
    s.github.fail = fail;
  };
  test.each<[string, Parameters<typeof setUp>[0], (s: Setup) => void, unknown, string]>([
    [
      "GitHub cannot be reached",
      {},
      gitHubFails(() => "unreachable"),
      exampleReport(),
      `GitHub could not be reached (POST ${TOKENS})`,
    ],
    [
      "the token exchange fails",
      {},
      gitHubFails((c) => (c.path === TOKENS ? 500 : null)),
      exampleReport(),
      "installation token: GitHub answered 500",
    ],
    [
      "the new issue fails",
      {},
      gitHubFails((c) => (c.path === ISSUES ? 502 : null)),
      exampleReport(),
      "new issue: GitHub answered 502",
    ],
    [
      "the known issue cannot be read",
      {},
      gitHubFails((c) => (c.method === "GET" ? 503 : null)),
      known,
      "issue: GitHub answered 503",
    ],
    [
      "the known issue cannot be edited",
      {},
      gitHubFails((c) => (c.method === "PATCH" ? 500 : null)),
      known,
      "issue edit: GitHub answered 500",
    ],
    [
      "the App key cannot be read",
      { env: { GITHUB_APP_KEY: "not a key" } },
      () => undefined,
      exampleReport(),
      "the GitHub App key is not a PEM private key",
    ],
    [
      "a secret is missing",
      { env: { RATE_SALT: undefined } },
      () => undefined,
      exampleReport(),
      "the relay is not set up",
    ],
    [
      "KV cannot be read",
      {},
      (s) => {
        s.kv.fail = (operation) => operation === "get";
      },
      exampleReport(),
      "the relay failed",
    ],
  ])(
    "%s: 503, nothing stored, logged without the sender's address",
    async (_, options, breakIt, body, why) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const setup = setUp(options);
      const { send, github, kv } = setup;
      github.addIssue({ number: 1, body: "known", state: "open" });
      await kv.put("fp:0000000000000001", JSON.stringify({ issue: 1, state: "open" }));
      breakIt(setup);

      expect(await send(post(body))).toMatchObject({ status: 503, body: { error: why } });
      expect([...kv.entries.keys()]).toEqual(["fp:0000000000000001"]);
      expect([...github.issues.values()]).toEqual([expect.objectContaining({ number: 1, body: "known" })]);
      expect(logged).toHaveBeenCalled();
      expect(JSON.stringify(logged.mock.calls)).not.toContain(IP);
    },
  );

  test("an issue that was opened is answered 201 even if the day's count cannot be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { send, kv } = setUp();
    kv.fail = (operation, key) => operation === "put" && key.startsWith("day:");

    expect(await send(post(exampleReport()))).toMatchObject({ status: 201, body: { issue: 1 } });
    expect(await kv.get("fp:3f9a1c0b7d2e4a68")).toBe(JSON.stringify({ issue: 1, state: "open" }));
  });
});

describe("what the issue shows", () => {
  test("no home paths, e-mail addresses or tokens; no mentions or links; report text stays in its code block", async () => {
    const { send, github } = setUp();
    const stack = [
      "at save (/home/alice/dev/eighth-rank/src/features/games/save.ts:10:5)",
      "at open (C:\\Users\\Carol Smith\\AppData\\Local\\8th Rank\\games.db)",
      "at read (/Users/bob/Library/club.pgn)",
      "at load (/root/.config/x.json)",
      "key ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 for erin@example.org",
      "````",
      "```text",
      "@octocat #12 https://github.com/example-owner/example-repo/issues/12",
      "```",
      "````",
    ].join("\n");
    const message = "ping @octocat about #12 and GH-34 from dave@example.com";
    await send(post(report((r) => Object.assign(r.error, { message, stack }))));

    const { title, body } = github.issues.get(1) ?? { title: "", body: "" };
    expect(title).toBe(`js in analysis: ping @${ZWJ}octocat about #${ZWJ}12 and GH-${ZWJ}34 from <e-mail>`);
    for (const secret of ["alice", "Carol", "Smith", "bob", "example.com", "example.org", "ghp_"]) {
      expect(`${title}\n${body}`).not.toContain(secret);
    }
    const { blocks, outside } = codeBlocks(body);
    expect(blocks.map((b) => b.text)).toEqual([
      "ping @octocat about #12 and GH-34 from <e-mail>",
      [
        "at save (src/features/games/save.ts:10:5)",
        "at open (<path>)",
        "at read (<path>)",
        "at load (<path>)",
        "key <token> for <e-mail>",
        "````",
        "```text",
        "@octocat #12 https://github.com/example-owner/example-repo/issues/12",
        "```",
        "````",
      ].join("\n"),
    ]);
    expect(outside).not.toMatch(/@[a-z0-9]|#\d|\bGH-\d|\/issues\/12/i);
  });
});

test.each(["aarch64", "x86_64"])("accepts an Android %s error with the real system label", async (arch) => {
  const { send, github } = setUp();
  const answer = await send(
    post(report((r) => Object.assign(r.app, { os: "android", osVersion: "16", arch, installKind: "other" }))),
  );
  expect(answer.status).toBe(201);
  expect(github.issues.get(1)?.body).toContain(`\`android\` \`16\`, \`${arch}\``);
});
