# Pull request review

Run this review when preparing or updating a pull request. Group related edits into one review of the proposed diff.

1. Use `code-review-excellence` to review the diff against the PR base. Check behavior, regressions, test isolation, permissions, and cleanup on failure. Each test must create its own data. Steps within one scenario may share that scenario's data.
2. Use `systematic-debugging` for failures. Reproduce the problem, identify the failing boundary, test one hypothesis at a time, and rerun the original case after the fix.
3. Use `verification-before-completion` to run the relevant checks on the final revision. Record the commands, results, skips and outstanding CI jobs. Distinguish local results from GitHub results and check the commit SHA.

Keep GitHub runner and step diagnostics enabled for each PR. Capture full Rust backtraces and uncaught Node.js stacks on the first run. Keep secrets, signing material and personal data out of diagnostics.

When a named skill is unavailable, follow the corresponding steps above. Keep signing keys and live services out of emulator tests.

## Merging pull requests

For an approved merge, use a regular merge commit by default (`gh pr merge --merge`).
This preserves commit history for dependent pull requests. Use squash or rebase only
when the maintainer requests it.

## Android

Use the `eighth-rank-android` skill when available and follow [the Android guide](docs/android.md). Build the APK and AAB from one source revision. Both use the same age question, parental controls, app features and version. Keep distribution differences in packaging, signing and delivery.
