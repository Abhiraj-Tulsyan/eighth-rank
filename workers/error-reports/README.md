# Error-report relay

A Cloudflare Worker that turns 8th Rank's error reports into GitHub issues
(the contract: [docs/error-reports.md](../../docs/error-reports.md)). It takes
`POST /report`, checks the report field by field, removes personal details a
second time (home paths, e-mail addresses, tokens), limits reports per sender
and new issues per day, and opens an issue labelled `error report`, or counts a
repeat in the issue the error already has (an edit, so nobody is notified).

It also takes `POST /issue`, what a person wrote in the app's **Report an
issue** or **Request a feature** (docs/error-reports.md, "Report an issue"
and "Request a feature"): it checks it, removes the same personal details,
makes the words plain text (no pictures, links, mentions, references or HTML:
`src/plain.ts`), allows 3 a day per sender and 50 a day in all (both kinds
together), and opens an issue labelled `user report` (a feature request also
`enhancement`).

It holds the only secret, the key of the GitHub App "8th Rank error reports",
which may only read and write this repository's issues. It keeps, in Workers
KV, which issue each fingerprint has, how many issues were opened each day
and how many user reports came each day, in all and per sender (for two
days). The sender's address is only used in memory, salted and hashed, as the
rate limit's key; it is never stored, logged or forwarded. The per-sender
daily count is kept under a salted hash of the address and the day
(`user-sender:<day>:<hash>`), which cannot be turned back into the address
and differs every day.

## Test

```sh
npx vitest run workers/error-reports   # also part of pnpm test
pnpm check:relay                       # types: the Worker (Web APIs only) and its tests
npx biome check workers
```

The tests use fakes for KV, the rate limiter and GitHub (`test/fakes.ts`), and a
throwaway RSA key made in the test, so they never reach Cloudflare or GitHub.

## Deploy

Needs: the GitHub App installed on the repository with _Issues: read and write_,
its private key (the `.pem` GitHub gives; keep it outside the repository), and
a Cloudflare account. Create the labels `error report`, `user report`,
`enhancement` and `test` in the repository once (GitHub's documentation does not say whether an
issue created with a label that does not exist gets it, so the relay never
relies on that). Wrangler is run through `npx` at a fixed version (it is not a
dependency of the project):

```sh
cd workers/error-reports
export CLOUDFLARE_ACCOUNT_ID=<the account id>
npx wrangler@4.172.1 login
npx wrangler@4.172.1 kv namespace create REPORTS
#   → put the printed id in wrangler.toml (REPLACE-AT-DEPLOY); it is not a secret
npx wrangler@4.172.1 secret put GITHUB_APP_KEY < <path to the App's .pem>
openssl rand -hex 32 | npx wrangler@4.172.1 secret put RATE_SALT
npx wrangler@4.172.1 deploy --dry-run   # bundles only, to check
npx wrangler@4.172.1 deploy
```

Then set `RELAY_URL` in `src-tauri/src/error_reports.rs` to the Worker's
address plus `/report`.

- A new App key: make it in the App's settings, `secret put GITHUB_APP_KEY`
  again, then delete the old key on GitHub.
- A new `RATE_SALT` only restarts the per-sender counts.
- Limits are approximate: Cloudflare counts per location, and KV may lag
  by up to a minute, so a burst can pass the day's cap by a few issues.
