# Error reports

When something goes wrong, 8th Rank offers to send an error report. A report
becomes an issue in this repository, labelled `error report`, so the people
who work on 8th Rank can find and fix the problem. Nothing is sent unless the
person agrees (each time, or once with "Send error reports automatically").
People can also write about a problem themselves with **Report an issue**
(below): it becomes an issue labelled `user report`. **Request a feature**
works the same way for ideas: it becomes an issue labelled `user report` and
`enhancement`.

On Android, **What goes to GitHub** shows the report before you decide.
**Send report** sends it without requiring a GitHub account. A confirmation
includes the issue number. **Don't send** dismisses it. Android debug builds
open a GitHub draft for manual review instead.

## What a report holds, and what it never holds

A report holds only:

- the app's version, the operating system and its version, the processor type
  and how 8th Rank was installed (`windowsSetup`, `macApp`, `appImage`, …);
- the part of the app (`analysis`, `play`, `updates`, …);
- the error: its kind, its message and the stack trace, with every file path
  cut down to the app's own files (`src/features/analysis/EvalBar.tsx:42`);
  a panic in online play also carries the connection diary's newest lines
  after its frames (labels and numbers only);
- a fingerprint of the error (the same error on any computer has the same
  fingerprint), so repeats are counted in one issue.

It never holds names, games, PGN, settings, file paths outside the app, device
names, the IP address or any identifier of the computer or the person. The app
removes these before showing the report, and shows exactly what will be sent;
the relay checks again before filing it.

## How it travels

```
8th Rank ── POST https://<relay>/report (JSON below) ──► relay (Cloudflare Worker)
                                                          │ validates, scrubs again,
                                                          │ rate-limits, finds a
                                                          │ known fingerprint
                                                          ▼
                                       GitHub issue (new, or the known one's count + 1)
```

The relay's address is public and built into the app; it is not a secret.
The relay holds the only secret: the key of the GitHub App "8th Rank error
reports", which may only read and write issues in this repository. The key
lives in the Worker's secrets on Cloudflare: never in this repository, never
in the app. The relay's own code is in `workers/error-reports/`.

The relay never stores or forwards the sender's IP address. It uses it only
in memory to limit how many reports one sender can make per minute.

## The report (version 1)

`POST /report`, `Content-Type: application/json`, at most 16 KB (16,384 bytes):

```json
{
  "schema": 1,
  "app": {
    "version": "0.3.1",
    "os": "windows",
    "osVersion": "10.0.22631",
    "arch": "x86_64",
    "installKind": "windowsSetup"
  },
  "error": {
    "kind": "js",
    "module": "analysis",
    "message": "TypeError: Cannot read properties of undefined (reading 'score')",
    "stack": "at EvalBar (src/features/analysis/EvalBar.tsx:42:13)\nat …",
    "fingerprint": "3f9a1c0b7d2e4a68"
  },
  "test": false
}
```

| Field | Rule |
|---|---|
| `schema` | `1` |
| `app.version` | semver without a leading `v` (`0.3.1`, `1.0.0-rc.1`), at most 64 characters |
| `app.os` | `windows`, `macos`, `linux` or `android` |
| `app.osVersion` | 1 to 40 characters: digits, letters, `.`, `-`, `_`, space |
| `app.arch` | `x86_64` or `aarch64` |
| `app.installKind` | `windowsSetup`, `windowsMsi`, `macApp`, `appImage`, `deb`, `rpm` or `other` |
| `error.kind` | `js` (a script error), `render` (a screen that could not be drawn), `panic` (a Rust panic), `crash` (the app closed unexpectedly last time) or `online` (online play failed in a way that is not normal network trouble: a frame that cannot be opened, a protocol error, logs that still disagree after a sync, an unexpected close, a damaged session file; the stack then holds fixed lines for the failure and the last connection events, never moves, codes, keys or addresses) |
| `error.module` | 1 to 40 characters: lowercase letters, digits and `-` |
| `error.message` | at most 500 characters, one line (may be empty) |
| `error.stack` | at most 8,000 characters; at most 40 lines (may be empty) |
| `error.fingerprint` | 16 lowercase hex characters |
| `test` | optional, `true` only for the live end-to-end test: the issue gets the `test` label and is closed by the test |

Answers:

| Status | Body | Meaning |
|---|---|---|
| `201` | `{ "issue": 123, "url": "https://github.com/…/issues/123", "repeat": false }` | a new issue was opened |
| `200` | `{ "issue": 123, "url": "…", "repeat": true }` | a known error: its count went up |
| `400` | `{ "error": "<why>" }` | not a valid report (nothing filed) |
| `413` | `{ "error": "too large" }` | over 16 KB |
| `429` | `{ "error": "too many reports" }` | too many from this sender, or the day's cap on new issues |
| `503` | `{ "error": "<why>" }` | GitHub could not be reached; the app keeps the report and tries later |

## The issue

Title: `<kind> in <module>: <message, first 80 characters>`. Labels:
`error report` (and `test` for the live test). The body shows the
environment, the stack, and a table of how often it was seen per version and
system, which the relay updates on every repeat (an edit, not a comment, so
nobody is notified for repeats; at most 50 rows, then one "other" row). The fingerprint is in a hidden marker
(`<!-- fingerprint: 3f9a1c0b7d2e4a68 -->`). If the issue was closed (fixed)
and the error comes again, the relay opens a new issue that links the old one.

## Report an issue

"Report an issue", at the bottom of the menu (under Settings), lets anyone
tell the people who work on 8th Rank about a problem, without a GitHub
account. The person writes a **title** (1 to 100 characters) and a
**description** (1 to 2,000 characters; characters are Unicode code points,
so 🙂 is one) and presses Send. The dialog shows what else is sent ("Also
sent: 8th Rank 0.6.0 · Windows · x86_64") and says: "This becomes a public
issue on GitHub. Please don't write personal details." Nothing is sent until
Send is pressed; what was written stays in the dialog (in memory only) until
it is sent.

What is sent: the title, the description, the app's version, the system
(`windows`, `macos`, `linux` or `android`) and the processor type. Nothing else: no name,
e-mail address, games, settings, files, paths or device names. There are no
screenshots: to add pictures, **Open it on GitHub instead** opens GitHub's
bug-report form in the browser, filled in with the same words (this needs a
GitHub account; the address is at most 6,000 characters, so a long
description is cut with "…" and the dialog says so).

The relay never stores or forwards the sender's IP address. It uses it in
memory for the per-minute limit, as for error reports; for the daily limit
it keeps, for two days, a salted hash of the address and the day (a one-way
code that cannot be turned back into the address, and is different every
day), then Cloudflare deletes it.

### The report (`POST /issue`)

`Content-Type: application/json`, at most 16 KB:

```json
{
  "schema": 1,
  "app": { "version": "0.6.0", "os": "windows", "arch": "x86_64" },
  "title": "The clock keeps running after checkmate",
  "description": "I played a friend here. After the mate the clock kept running.",
  "test": false
}
```

| Field | Rule |
|---|---|
| `schema` | `1` |
| `kind` | optional: `"issue"` (Report an issue) or `"feature"` ([Request a feature](#request-a-feature)); left out, it is `"issue"`. The app leaves it out for Report an issue, as 0.6.0 did, and sends `"feature"` for Request a feature; any other value is refused |
| `app.version`, `app.os`, `app.arch` | as in an error report |
| `title` | 1 to 100 characters, not only spaces, one line; no control characters and no direction overrides or isolates (U+202A–U+202E, U+2066–U+2069) |
| `description` | 1 to 2,000 characters, not only spaces; tabs and line breaks allowed, other control characters, direction overrides and isolates not |
| `test` | optional, `true` only for the live test (label `test`) |

Any other field, at any level, is refused. The app removes hidden characters
and outer spaces before sending.

| Status | Body | Meaning |
|---|---|---|
| `201` | `{ "issue": 123, "url": "https://github.com/…/issues/123" }` | the issue was opened |
| `400` | `{ "error": "<why>" }` | not a valid report (nothing filed) |
| `413` | `{ "error": "too large" }` | over 16 KB |
| `429` | `{ "error": "too many reports", "limit": "minute" }` | more than 5 reports (of either kind) a minute from this sender |
| `429` | `{ "error": "too many reports from you today", "limit": "sender" }` | 3 reports a day (UTC) from this sender (issues and feature requests together) |
| `429` | `{ "error": "too many reports today", "limit": "day" }` | 50 reports a day (UTC) from everyone (issues and feature requests together) |
| `503` | `{ "error": "<why>" }` | GitHub could not be reached, or the relay is not set up |

The app puts each answer in plain words, keeps what was written, and offers
**Try again** and **Open on GitHub**.

### The issue

Title: the person's title. Labels: `user report` (and `test` for the live
test). Body: the description, then a table with the version, system and
processor type and the line "Sent from 8th Rank's **Report an issue** button".
The words are the person's, in a public issue posted by the relay's bot, so
they are shown as plain text only:

- e-mail addresses, home-folder paths and key-like codes are replaced, as in
  error reports (`<e-mail>`, `<path>`, `<token>`);
- `@name`, `#123` and `GH-123` get a zero-width joiner, so nobody is pinged and
  no issue is linked (also in the title);
- `://` and `www.` get one too: no address becomes a link, and no bare
  `user-attachments` address becomes a picture or video;
- every ASCII punctuation character is escaped with a backslash (CommonMark:
  an escaped punctuation character is an ordinary character), so no picture
  (`![…](…)`, `<img>`, reference-style), link, raw HTML, entity, table, list,
  task list, heading, quote, code, maths or emphasis comes through;
- indentation becomes no-break spaces, so no line turns into a code block.

## Request a feature

"Request a feature", at the bottom of the menu (under Report an issue), is
the same dialog for ideas, in the words of the repository's feature-request
form (`.github/ISSUE_TEMPLATE/feature_request.yml`): **Your idea** (one line,
1 to 100 characters) and **What would it help you do?** (1 to 2,000
characters). Everything else is as in Report an issue: no GitHub account
needed, the line "Also sent: 8th Rank 0.7.0 · Linux · x86_64", the warning
that it becomes a public issue, nothing sent until Send is pressed, the
words kept (in memory only) until sent, and each failure put in plain words
with **Try again** and **Open on GitHub**. The two dialogs keep their own
words.

What is sent is the same report, at the same `POST /issue`, with
`"kind": "feature"`: the idea as `title`, what it would help to do as
`description`, and the app's version, system and processor type. Nothing
else. The limits are shared with Report an issue: 3 a day from one sender
and 50 a day from everyone count both kinds together, so the dialog says
"reports and ideas" when one is met.

The issue: the idea as its title; labels `user report` and `enhancement`
(and `test` for the live test); the body starts with the heading "What would
it help you do?" (the relay's own, as GitHub's feature form shows its
answers), then the person's words as plain text, scrubbed as above, then the
table of version, system and processor type and the line "Sent from 8th
Rank's **Request a feature** button".

**Open it on GitHub instead** opens GitHub's feature-request form
(`issues/new?template=feature_request.yml`) with the idea as the title and as
"Your idea", and what it would help to do, followed by the line of what the
app adds, as "What would it help you do?" (the form has no version or system
fields). The app opens exactly this form with exactly these fields
(`src/lib/links.ts`, `src-tauri/src/links.rs`); a long text is cut with "…"
to fit 6,000 characters.

## Where it runs, and how it is tested

The relay is a Cloudflare Worker named `error-reports`, at
`https://error-reports.eighth-rank-1.workers.dev/report`. It keeps no request
logs. Its secrets are the GitHub App's key and a random salt for the
per-sender limit; both were put in with `wrangler secret put` and exist only
on Cloudflare. How to deploy it: `workers/error-reports/README.md`.

- The app's part: Rust tests (`src-tauri/src/error_reports/tests.rs`: nothing
  personal, the limits, fingerprints, sending to a local server), unit tests
  (`src/features/errors/`), browser tests (`e2e/errorReports.spec.ts`, with the
  relay faked) and a real-app test (the built app sending to a local relay).
- The relay: `workers/error-reports/src/*.test.ts`, with GitHub faked.
- Live, by hand: `pnpm error-report:live` sends a test report to the real
  relay, checks the issue (labels `error report` and `test`, no IP address,
  filed by the app), sends it again (its count goes up, no new issue, no
  comment) and closes it.
- Report an issue and Request a feature: Rust tests
  (`src-tauri/src/error_reports/user_reports/tests.rs`: the report's shape
  with and without `kind`, hidden characters, limits in characters, every
  answer of the relay, a relay that does not answer), unit tests
  (`src/features/report/`), browser tests (`e2e/reportIssue.spec.ts`,
  `e2e/requestFeature.spec.ts`), real-app tests (`e2e-app/reportIssue.test.ts`,
  to a local relay), the relay's tests
  (`workers/error-reports/src/userRelay.test.ts`, `plain.test.ts`: a body
  without `kind` as 0.6.0 sends it, `kind` values, labels, the footer, the
  shared limits), and live, by hand, `pnpm user-report:live` (add `--feature`
  for a feature request): a test report becomes a real issue (labels `user
  report` and `test`, and `enhancement` for a feature request), GitHub's own
  rendering of it is checked (no picture, link, mention or HTML), and the
  issue is closed. It uses one of this computer's three reports for the day.
