/**
 * "Report an issue" and "Request a feature" at the relay (docs/error-reports.md,
 * "Report an issue" and "Request a feature"): each test sends to a new relay
 * with its own fake KV, rate limiter, clock and GitHub (test/fakes.ts).
 */

import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import {
  exampleFeatureRequest,
  exampleUserReport,
  IP,
  post,
  REPO,
  SALT,
  SETTINGS,
  setUp,
} from "../test/fakes";
import { linksNothing, shownText } from "../test/plainText";
import { USER_REPORTS_PER_DAY, USER_REPORTS_PER_SENDER } from "./index";
import { MAX_DESCRIPTION, MAX_TITLE } from "./userReport";

const ISSUES = `/repos/${REPO}/issues`;
const TOKENS = `/app/installations/${SETTINGS.installationId}/access_tokens`;
const ZWJ = "\u200D";
const DAY = "2026-12-11"; // the fake clock's day (UTC)
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const senderKey = (ip: string, day = DAY) =>
  `user-sender:${day}:${sha256(`${SALT}\n${day}\n${ip}`).slice(0, 32)}`;
const issueUrl = (n: number) => `https://github.com/${REPO}/issues/${n}`;

type Loose = { [key: string]: unknown; app: Record<string, unknown> };
function userReport(change: (r: Loose) => void = () => undefined): Loose {
  const r: Loose = exampleUserReport();
  change(r);
  return r;
}
const send = (body: unknown, headers: Record<string, string> = {}) => post(body, headers, "/issue");

/** The person's part of an issue body: everything before the relay's own line. */
const written = (body: string) => body.slice(0, body.indexOf("\n\n---\n"));

describe("a report from Report an issue", () => {
  test("becomes a new issue: 201, the title, the label `user report`, the words and what the app added", async () => {
    const { send: relay, github, kv } = setUp();
    const answer = await relay(send(exampleUserReport()));

    expect(answer).toMatchObject({ status: 201, body: { issue: 1, url: issueUrl(1) } });
    expect(answer.body).toEqual({ issue: 1, url: issueUrl(1) });
    const issue = github.issues.get(1);
    expect(issue?.title).toBe("The clock does not stop after checkmate");
    expect(issue?.labels).toEqual(["user report"]);
    const body = issue?.body ?? "";
    expect(shownText(written(body))).toBe(
      "I played a friend here. After the mate the clock kept running.\nIt stopped when I left.",
    );
    expect(body).toContain(
      "| Version | System | Processor |\n|---|---|---|\n| `0.6.0` | `windows` | `x86_64` |",
    );
    expect(body).toContain("Sent from 8th Rank's **Report an issue** button");
    expect(body).toContain(`https://github.com/${REPO}/blob/main/docs/error-reports.md#report-an-issue`);
    expect(body).not.toContain(IP);

    // Only issue rights, only this repository; then the issue. Nothing else asked of GitHub.
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${TOKENS}`, `POST ${ISSUES}`]);
    expect(github.calls[0]?.body).toEqual({
      repositories: [SETTINGS.name],
      permissions: { issues: "write" },
    });

    // Counted for the day: this sender (a salted hash of the address and the day) and everyone.
    expect(kv.entries.get(senderKey(IP))).toMatchObject({ value: "1", ttl: 2 * 24 * 60 * 60 });
    expect(kv.entries.get(`user-day:${DAY}`)).toMatchObject({ value: "1", ttl: 2 * 24 * 60 * 60 });
    expect([...kv.entries.keys()].join()).not.toContain("203.0.113");
  });

  test('a 0.6.0 app\'s report (no kind) and one marked `kind: "issue"` become the same issue', async () => {
    const { send: relay, github } = setUp();
    const old = exampleUserReport();
    expect(old).not.toHaveProperty("kind"); // as Report an issue in 0.6.0 sends it
    expect(await relay(send(old))).toMatchObject({ status: 201, body: { issue: 1 } });
    expect(await relay(send({ ...old, kind: "issue" }))).toMatchObject({ status: 201, body: { issue: 2 } });
    const [first, second] = [github.issues.get(1), github.issues.get(2)];
    expect(first?.labels).toEqual(["user report"]);
    expect(second?.labels).toEqual(first?.labels);
    expect(second?.title).toBe(first?.title);
    expect(second?.body).toBe(first?.body);
    expect(first?.body).not.toContain("What would it help you do?");
  });

  test("a test report gets the `test` label too; `test` may be left out", async () => {
    const { send: relay, github } = setUp();
    await relay(send(userReport((r) => Object.assign(r, { test: true }))));
    await relay(send(userReport((r) => delete r.test)));
    expect(github.issues.get(1)?.labels).toEqual(["user report", "test"]);
    expect(github.issues.get(2)?.labels).toEqual(["user report"]);
  });

  test("at every limit it is accepted: 100 and 2,000 characters (code points, not UTF-16 units)", async () => {
    const { send: relay, github } = setUp();
    const atLimits = userReport((r) => {
      Object.assign(r.app, { version: "1.0.0-rc.1", os: "linux", arch: "aarch64" });
      r.title = "🙂".repeat(MAX_TITLE);
      r.description = `${"♞".repeat(MAX_DESCRIPTION - 6)}\ta\r\nb\n`;
    });
    expect(await relay(send(atLimits))).toMatchObject({ status: 201 });
    expect(github.issues.get(1)?.title).toBe("🙂".repeat(MAX_TITLE));
  });
});

describe("a feature request from Request a feature", () => {
  test("becomes a new issue: the idea as its title, labels `user report` and `enhancement`, the words under their question", async () => {
    const { send: relay, github, kv } = setUp();
    const answer = await relay(send(exampleFeatureRequest()));

    expect(answer).toMatchObject({ status: 201, body: { issue: 1, url: issueUrl(1) } });
    expect(answer.body).toEqual({ issue: 1, url: issueUrl(1) });
    const issue = github.issues.get(1);
    expect(issue?.title).toBe("Practise endgames against the clock");
    expect(issue?.labels).toEqual(["user report", "enhancement"]);
    const body = issue?.body ?? "";
    // The question is the relay's own heading (as GitHub's feature form shows it); the answer is plain text.
    expect(body.startsWith("### What would it help you do?\n\n")).toBe(true);
    expect(shownText(written(body).slice("### What would it help you do?\n\n".length))).toBe(
      "I lose won endgames when my time runs low.\nI want to practise them with a clock.",
    );
    expect(body).toContain(
      "| Version | System | Processor |\n|---|---|---|\n| `0.7.0` | `linux` | `x86_64` |",
    );
    expect(body).toContain("Sent from 8th Rank's **Request a feature** button");
    expect(body).not.toContain("Report an issue");
    expect(body).toContain(`https://github.com/${REPO}/blob/main/docs/error-reports.md#request-a-feature`);
    expect(body).not.toContain(IP);
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${TOKENS}`, `POST ${ISSUES}`]);
    // Counted with Report an issue's reports.
    expect(kv.entries.get(senderKey(IP))?.value).toBe("1");
    expect(kv.entries.get(`user-day:${DAY}`)?.value).toBe("1");
  });

  test("a test feature request gets the `test` label too", async () => {
    const { send: relay, github } = setUp();
    await relay(send({ ...exampleFeatureRequest(), test: true }));
    expect(github.issues.get(1)?.labels).toEqual(["user report", "enhancement", "test"]);
  });

  test("its words are plain text and scrubbed, as in Report an issue", async () => {
    const { send: relay, github } = setUp();
    const description =
      "@octocat #12 ![x](https://example.com/x.png) <b>bold</b> dave@example.com /home/alice/x";
    await relay(send({ ...exampleFeatureRequest(), title: "@octocat #12 www.x.example", description }));
    const issue = github.issues.get(1);
    expect(issue?.title).toBe(`@${ZWJ}octocat #${ZWJ}12 www${ZWJ}.x.example`);
    const shown = shownText(written(issue?.body ?? "").slice("### What would it help you do?\n\n".length));
    linksNothing(shown);
    expect(shown).not.toMatch(/alice|dave/);
  });
});

describe("what is refused (400, nothing filed or counted)", () => {
  const long = (n: number, c = "a") => c.repeat(n);
  test.each<[string, unknown, string]>([
    ["text that is not JSON", "{", "not JSON"],
    ["a list", [], "the report must be an object"],
    ["an error report", { schema: 1, app: {}, error: {} }, "unknown field error"],
    ["another schema", userReport((r) => Object.assign(r, { schema: 2 })), "schema is not valid"],
    ["a missing title", userReport((r) => delete r.title), "missing field title"],
    ["a missing description", userReport((r) => delete r.description), "missing field description"],
    ["an unknown field", userReport((r) => Object.assign(r, { email: "a@b.org" })), "unknown field email"],
    [
      "an unknown field in app",
      userReport((r) => Object.assign(r.app, { osVersion: "10" })),
      "unknown field app.osVersion",
    ],
    [
      "a version with a v",
      userReport((r) => Object.assign(r.app, { version: "v0.6.0" })),
      "app.version is not valid",
    ],
    ["another system", userReport((r) => Object.assign(r.app, { os: "unknown" })), "app.os is not valid"],
    [
      "another processor",
      userReport((r) => Object.assign(r.app, { arch: "riscv64" })),
      "app.arch is not valid",
    ],
    ["a title that is not text", userReport((r) => Object.assign(r, { title: 5 })), "title is not valid"],
    ["an empty title", userReport((r) => Object.assign(r, { title: "" })), "title is not valid"],
    ["a blank title", userReport((r) => Object.assign(r, { title: " \u3000 " })), "title is not valid"],
    [
      "a title too long",
      userReport((r) => Object.assign(r, { title: long(MAX_TITLE + 1, "🙂") })),
      "title is not valid",
    ],
    ["a title of two lines", userReport((r) => Object.assign(r, { title: "a\nb" })), "title is not valid"],
    ["a tab in the title", userReport((r) => Object.assign(r, { title: "a\tb" })), "title is not valid"],
    [
      "an empty description",
      userReport((r) => Object.assign(r, { description: "" })),
      "description is not valid",
    ],
    [
      "a blank description",
      userReport((r) => Object.assign(r, { description: "\n \t\r\n" })),
      "description is not valid",
    ],
    [
      "a description too long",
      userReport((r) => Object.assign(r, { description: long(MAX_DESCRIPTION + 1) })),
      "description is not valid",
    ],
    [
      "a control character",
      userReport((r) => Object.assign(r, { description: `a${String.fromCharCode(0)}b` })),
      "description is not valid",
    ],
    [
      "an escape sequence",
      userReport((r) => Object.assign(r, { description: `a${String.fromCharCode(0x1b)}[31mb` })),
      "description is not valid",
    ],
    [
      "a C1 control (next line)",
      userReport((r) => Object.assign(r, { description: `a${String.fromCharCode(0x85)}b` })),
      "description is not valid",
    ],
    [
      "text turned right to left",
      userReport((r) => Object.assign(r, { title: `fdp.${String.fromCharCode(0x202e)}exe` })),
      "title is not valid",
    ],
    [
      "a direction isolate",
      userReport((r) => Object.assign(r, { description: `a${String.fromCharCode(0x2066)}b` })),
      "description is not valid",
    ],
    ["test not true or false", userReport((r) => Object.assign(r, { test: "yes" })), "test is not valid"],
    ["another kind", userReport((r) => Object.assign(r, { kind: "bug" })), "kind is not valid"],
    ["a kind in capitals", userReport((r) => Object.assign(r, { kind: "Feature" })), "kind is not valid"],
    ["an empty kind", userReport((r) => Object.assign(r, { kind: "" })), "kind is not valid"],
    ["a kind that is null", userReport((r) => Object.assign(r, { kind: null })), "kind is not valid"],
    [
      "a kind that is a list",
      userReport((r) => Object.assign(r, { kind: ["feature"] })),
      "kind is not valid",
    ],
    [
      "a feature request with an unknown field",
      { ...exampleFeatureRequest(), alternatives: "x" },
      "unknown field alternatives",
    ],
    [
      "a feature request without its words",
      { ...exampleFeatureRequest(), description: " " },
      "description is not valid",
    ],
  ])("%s", async (_, body, why) => {
    const { send: relay, github, kv } = setUp();
    expect(await relay(send(body))).toMatchObject({ status: 400, body: { error: why } });
    expect(github.calls).toEqual([]);
    expect(kv.entries.size).toBe(0);
  });

  test("half of a surrogate pair (only JSON can carry one)", async () => {
    const { send: relay, github } = setUp();
    const json = JSON.stringify(exampleUserReport()).replace("checkmate", "check\\ud83dmate");
    expect(await relay(send(json))).toMatchObject({ status: 400, body: { error: "title is not valid" } });
    expect(github.calls).toEqual([]);
  });

  test("over 16 KB: 413, by the bytes received or by Content-Length", async () => {
    const { send: relay } = setUp();
    const json = JSON.stringify(exampleUserReport());
    const padded = (bytes: number) => json + " ".repeat(bytes - new TextEncoder().encode(json).length);
    expect(await relay(send(padded(16 * 1024)))).toMatchObject({ status: 201 });
    expect(await relay(send(padded(16 * 1024 + 1)))).toMatchObject({
      status: 413,
      body: { error: "too large" },
    });
    expect(await relay(send(json, { "Content-Length": String(16 * 1024 + 1) }))).toMatchObject({
      status: 413,
    });
  });

  test.each([
    ["GET", "/issue", 405],
    ["PUT", "/issue", 405],
    ["POST", "/issue/1", 404],
    ["POST", "/issues", 404],
  ])("%s %s: %i", async (method, path, status) => {
    const { relay, env } = setUp();
    const response = await relay.fetch(new Request(`https://relay.example${path}`, { method }), env);
    expect(response.status).toBe(status);
    if (status === 405) expect(response.headers.get("Allow")).toBe("POST");
  });
});

describe("limits", () => {
  test(`${USER_REPORTS_PER_SENDER} a day from one sender: then 429 "from you today"; others still can, and the next day again`, async () => {
    const { send: relay, github, kv, clock } = setUp({ perSender: 100 });
    for (let i = 0; i < USER_REPORTS_PER_SENDER; i++) {
      expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    }
    expect(await relay(send(exampleUserReport()))).toMatchObject({
      status: 429,
      body: { error: "too many reports from you today", limit: "sender" },
    });
    expect(github.issues.size).toBe(USER_REPORTS_PER_SENDER);
    expect(await relay(send(exampleUserReport(), { "CF-Connecting-IP": "198.51.100.23" }))).toMatchObject({
      status: 201,
    });
    expect(kv.entries.get(senderKey(IP))?.value).toBe(String(USER_REPORTS_PER_SENDER));
    expect(kv.entries.get(senderKey("198.51.100.23"))?.value).toBe("1");

    clock.advance(12 * 60 * 60 * 1000); // 2026-12-12, 00:00 UTC
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    // A new day, a new key: one day's key cannot be matched with another's.
    expect(kv.entries.get(senderKey(IP, "2026-12-12"))?.value).toBe("1");
    expect(senderKey(IP, "2026-12-12").slice(-32)).not.toBe(senderKey(IP).slice(-32));
  });

  test(`${USER_REPORTS_PER_DAY} a day from everyone: then 429 "today"`, async () => {
    const { send: relay, github, kv } = setUp();
    await kv.put(`user-day:${DAY}`, String(USER_REPORTS_PER_DAY - 1), { expirationTtl: 172800 });
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    expect(await relay(send(exampleUserReport(), { "CF-Connecting-IP": "198.51.100.23" }))).toMatchObject({
      status: 429,
      body: { error: "too many reports today", limit: "day" },
    });
    expect(github.issues.size).toBe(1);
  });

  test("the per-minute limit (shared with error reports) answers 429 'minute'; its key is a salted hash", async () => {
    const { send: relay, limiter } = setUp({ perSender: 1 });
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    expect(await relay(send(exampleUserReport()))).toMatchObject({
      status: 429,
      body: { error: "too many reports", limit: "minute" },
    });
    expect(limiter.keys).toEqual([sha256(`${SALT}\n${IP}`), sha256(`${SALT}\n${IP}`)]);
  });

  test("Report an issue and Request a feature share the limits: 3 a day from one sender, 50 from everyone", async () => {
    const { send: relay, github, kv } = setUp({ perSender: 100 });
    const feature = exampleFeatureRequest();
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    expect(await relay(send(feature))).toMatchObject({ status: 201 });
    expect(await relay(send({ ...exampleUserReport(), kind: "issue" }))).toMatchObject({ status: 201 });
    for (const next of [feature, exampleUserReport()]) {
      expect(await relay(send(next))).toMatchObject({
        status: 429,
        body: { error: "too many reports from you today", limit: "sender" },
      });
    }
    expect(github.issues.size).toBe(USER_REPORTS_PER_SENDER);
    expect(kv.entries.get(senderKey(IP))?.value).toBe(String(USER_REPORTS_PER_SENDER));

    // Everyone's day: a feature request takes the last place, then an issue is refused (and the other way).
    await kv.put(`user-day:${DAY}`, String(USER_REPORTS_PER_DAY - 1), { expirationTtl: 172800 });
    const other = { "CF-Connecting-IP": "198.51.100.23" };
    expect(await relay(send(feature, other))).toMatchObject({ status: 201 });
    expect(await relay(send(exampleUserReport(), other))).toMatchObject({
      status: 429,
      body: { error: "too many reports today", limit: "day" },
    });
    expect(await relay(send(feature, other))).toMatchObject({ status: 429, body: { limit: "day" } });
    expect(kv.entries.get(`user-day:${DAY}`)?.value).toBe(String(USER_REPORTS_PER_DAY));
  });

  test("the per-minute limit counts feature requests too", async () => {
    const { send: relay } = setUp({ perSender: 1 });
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
    expect(await relay(send(exampleFeatureRequest()))).toMatchObject({
      status: 429,
      body: { error: "too many reports", limit: "minute" },
    });
  });

  test("error reports do not use up the day's user reports", async () => {
    const { send: relay, kv } = setUp({ perSender: 100 });
    await kv.put(`day:${DAY}`, "100", { expirationTtl: 172800 }); // error reports' cap reached
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201 });
  });
});

describe("when something fails", () => {
  test.each<[string, Parameters<typeof setUp>[0], (s: ReturnType<typeof setUp>) => void, string]>([
    [
      "GitHub cannot be reached",
      {},
      (s) => (s.github.fail = () => "unreachable"),
      `GitHub could not be reached (POST ${TOKENS})`,
    ],
    [
      "the new issue fails",
      {},
      (s) => (s.github.fail = (c) => (c.path === ISSUES ? 422 : null)),
      "new issue: GitHub answered 422",
    ],
    [
      "a secret is missing",
      { env: { GITHUB_APP_KEY: undefined } },
      () => undefined,
      "the relay is not set up",
    ],
    ["KV cannot be read", {}, (s) => (s.kv.fail = (op) => op === "get"), "the relay failed"],
  ])("%s: 503, nothing counted, logged without the sender's address", async (_, options, breakIt, why) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const setup = setUp(options);
    breakIt(setup);
    expect(await setup.send(send(exampleUserReport()))).toMatchObject({ status: 503, body: { error: why } });
    expect(setup.kv.entries.size).toBe(0);
    expect(setup.github.issues.size).toBe(0);
    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain(IP);
  });

  test("an issue that was opened is answered 201 even if the counts cannot be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { send: relay, kv } = setUp();
    kv.fail = (operation) => operation === "put";
    expect(await relay(send(exampleUserReport()))).toMatchObject({ status: 201, body: { issue: 1 } });
  });
});

describe("what the issue shows: the person's words, as text only", () => {
  test("no picture, link, HTML, mention or reference can come through, however it is written", async () => {
    const { send: relay, github } = setUp();
    const description = [
      "![cat](https://example.com/cat.png) ![ref][1] [win](https://example.com) <https://example.com>",
      "[1]: https://example.com/cat.png",
      '<img src="https://example.com/a.png"> <IMG SRC=x> <picture><source srcset=x></picture> <video src=x>',
      "&lt;img&gt; &#60;img src=x&#62; &#64;octocat &#35;12",
      "https://github.com/user-attachments/assets/2f7c6e5a-0000-4000-8000-000000000000",
      "www.example.com HTTP://EXAMPLE.COM ftp://x.example mailto:dave@example.com",
      "@octocat @github/security #12 GH-34 octo/repo#56",
      "- [ ] task",
      "| a | b |",
      "|---|---|",
      "```",
      "fenced",
      "```",
      "    indented code",
      "$x^2$ <details><summary>x</summary></details> <!-- hidden -->",
      "/home/alice/games.pgn C:\\Users\\Bob\\x.pgn dave@example.com",
    ].join("\n");
    await relay(send(userReport((r) => Object.assign(r, { description }))));

    const body = github.issues.get(1)?.body ?? "";
    const shown = shownText(written(body));
    linksNothing(shown);
    expect(shown).not.toMatch(/alice|Bob|dave/);
    expect(shown.split("\n")[0]).toBe(
      `![cat](https:${ZWJ}//example.com/cat.png) ![ref][1] [win](https:${ZWJ}//example.com) <https:${ZWJ}//example.com>`,
    );
    // A Windows home path runs to the end of the line (user names may have spaces).
    expect(shown.split("\n").at(-1)).toBe("<path> <path>");
    // The relay's own part comes after the words, unchanged.
    expect(body.slice(written(body).length)).toMatch(/^\n\n---\n\n\| Version \| System \| Processor \|/);
  });

  test("the title: no mention, reference or link, and no e-mail address", async () => {
    const { send: relay, github } = setUp();
    const title = "@octocat #12 GH-3 see https://x.example, www.x.example or me@example.org";
    await relay(send(userReport((r) => Object.assign(r, { title }))));
    expect(github.issues.get(1)?.title).toBe(
      `@${ZWJ}octocat #${ZWJ}12 GH-${ZWJ}3 see https:${ZWJ}//x.example, www${ZWJ}.x.example or <e-mail>`,
    );
  });
});

test.each(["issue", "feature"])("accepts an Android %s through the same form", async (kind) => {
  const { send: relay, github } = setUp();
  const answer = await relay(
    send(
      userReport((r) => {
        r.kind = kind;
        Object.assign(r.app, { os: "android", arch: "aarch64" });
      }),
    ),
  );
  expect(answer.status).toBe(201);
  expect(github.issues.get(1)?.body).toContain("`android` | `aarch64`");
});
