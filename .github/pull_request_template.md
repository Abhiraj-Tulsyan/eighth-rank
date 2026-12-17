## What and why

<!-- What does this change, and which issue does it address? -->

## How it was tested

<!-- New or changed tests; manual checks you did. -->

## Review and verification

<!-- Review the full diff for regressions and test isolation. For failures, record the cause and rerun. List skipped checks and pending CI separately. -->

## Checklist

- [ ] Tests added or updated (a bug fix starts with a failing test)
- [ ] `pnpm check`, `pnpm test`, `pnpm test:rust` and `pnpm e2e` pass locally
- [ ] No existing migration was edited, renamed or deleted (fixes go in a new migration)
- [ ] New migration? Lock updated (`pnpm migrations:lock`), fixture added, seed data in `upgrade_tests.rs`
- [ ] No settings key was renamed
- [ ] New dependency or asset? Licence is GPL-3.0 compatible and the source is stated
- [ ] Docs updated if behaviour changed (README, docs/, CHANGELOG)
- [ ] Commits are signed off (`git commit -s`)
