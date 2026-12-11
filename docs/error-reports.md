# Error reports

When something goes wrong, 8th Rank offers to send an error report. A report
becomes an issue in this repository, labelled `error report`, so the people
who work on 8th Rank can find and fix the problem. Nothing is sent unless the
person agrees (each time, or once with "Send error reports automatically").

## What a report holds, and what it never holds

A report holds only:

- the app's version, the operating system and its version, the processor type
  and how 8th Rank was installed (`windowsSetup`, `macApp`, `appImage`, …);
- the part of the app (`analysis`, `play`, `updates`, …);
- the error: its kind, its message and the stack trace, with every file path
  cut down to the app's own files (`src/features/analysis/EvalBar.tsx:42`);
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
| `app.os` | `windows`, `macos` or `linux` |
| `app.osVersion` | 1 to 40 characters: digits, letters, `.`, `-`, `_`, space |
| `app.arch` | `x86_64` or `aarch64` |
| `app.installKind` | `windowsSetup`, `windowsMsi`, `macApp`, `appImage`, `deb`, `rpm` or `other` |
| `error.kind` | `js` (a script error), `render` (a screen that could not be drawn), `panic` (a Rust panic) or `crash` (the app closed unexpectedly last time) |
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
