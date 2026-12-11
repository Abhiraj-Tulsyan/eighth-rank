# Signing and checking releases

How 8th Rank's downloads are protected today, and what real code signing would take.
Checked in December 2026; sources are linked.

## In place now (free)

- **Checksums.** The release workflow writes `SHA256SUMS.txt` with every file's SHA-256, and
  GitHub shows each asset's digest on the release page
  ([GitHub changelog](https://github.blog/changelog/2025-06-03-releases-now-expose-digests-for-release-assets/)).
- **Build attestations.** Every release file gets a GitHub artifact attestation (Sigstore,
  [`actions/attest`](https://github.com/actions/attest)). Anyone can confirm which repository,
  workflow and commit built a file:
  `gh attestation verify <file> --repo Abhiraj-Tulsyan/eighth-rank`. This proves where a file came
  from, not that it is bug-free ([GitHub docs](https://docs.github.com/en/actions/concepts/security/artifact-attestations)).
- **macOS ad-hoc signature.** The app is ad-hoc signed (`bundle.macOS.signingIdentity: "-"`), which
  Apple Silicon needs for apps from the internet ([Tauri](https://v2.tauri.app/distribute/sign/macos/)).
  Users still approve it once under Privacy & Security; the release workflow checks the signature
  with `codesign --verify --deep --strict`.

## What users see without real signing

- **Windows:** SmartScreen says "Windows protected your PC" → More info → Run anyway. Even signed
  files warn until they build reputation; Smart App Control (Windows 11) blocks unsigned files
  ([Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)).
- **macOS 15 and later:** the app is blocked once, then System Settings → Privacy & Security →
  Open Anyway ([Apple](https://support.apple.com/en-us/102445)). Control-click → Open no longer
  works from macOS 15 ([Apple developer news](https://developer.apple.com/news/?id=saqachfa)).

## Owner's steps (accounts and money)

### 1. Now, free

1. In the repository: **Settings → General → Releases → Enable release immutability.** Published
   releases can then never be changed, and GitHub adds a release attestation
   ([docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)).
   Users can check with `gh release verify v0.1.0`.
2. Keep two-factor authentication on for the GitHub account.

### 2. Windows: SignPath Foundation (free for open source)

The certificate is issued to SignPath Foundation, which then shows as the publisher.
Requirements ([terms](https://signpath.org/terms)):

- an OSI licence and no proprietary parts;
- the project is already released;
- MFA everywhere;
- every signed file is built by CI;
- each release is approved by hand in SignPath;
- a code-signing policy page.

They also look for some public presence (posts, forum threads).

1. After a few public mentions of 8th Rank, apply at <https://signpath.org/apply>.
2. Once accepted: turn on MFA in SignPath. Add the repository secrets `SIGNPATH_API_TOKEN` and
   the organization id.
3. Tell Claude. The release workflow then sends the installers to SignPath
   ([GitHub action](https://docs.signpath.io/trusted-build-systems/github)) and you approve each
   release.

If SignPath declines, the cheapest certificate in your own name is Certum's "Open Source Code
Signing" in the cloud, about €49, with ID and a utility bill
([Certum](https://shop.certum.eu/open-source-code-signing-on-simplysign.html)). Azure Artifact
Signing is open only to individuals in the US and Canada. EV certificates no longer skip
SmartScreen.

### 3. macOS: Apple Developer ID (US$99 a year)

A free Apple account cannot notarize, and Apple waives the fee only for nonprofits, schools and
government bodies
([Apple](https://developer.apple.com/support/membership-fee-waiver/)).

1. Enrol in the [Apple Developer Program](https://developer.apple.com/help/account/membership/program-enrollment/)
   as an individual. From India this is done in the Apple Developer app on an iPhone or iPad,
   with your legal name and your own card.
2. Create a **Developer ID Application** certificate (Keychain Access on a Mac makes the
   request). Export it as a `.p12` and base64-encode it.
3. Create an app-specific password for your Apple ID, or an App Store Connect API key.
4. Add the repository secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`,
   `APPLE_PASSWORD` and `APPLE_TEAM_ID`
   ([Tauri](https://v2.tauri.app/distribute/sign/macos/)). Tell Claude, and notarization goes
   into the release workflow.

### 4. Updates from inside the app (in place since 0.3.0)

Tauri's updater signs update files with its own key pair
([Tauri](https://v2.tauri.app/plugin/updater/)). Done:

- The update-signing key pair exists. Its public half is in `src-tauri/tauri.conf.json`
  (`plugins.updater.pubkey`, key id `09E7079A1A4ADDA3`), so every installed copy trusts only
  files signed with it. The private key and its password are the repository secrets
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- **Keep an offline backup of the private key and its password.** If they are lost, installed
  copies can never update themselves again (people would have to download a new version by
  hand once, from a build with a new key).
- The release workflow signs the update files (`.AppImage`, `.app.tar.gz`, `-setup.exe`,
  `.msi`, and `.deb`/`.rpm` too) and writes `latest.json` after checking every signature
  against the public key; checksums and attestations cover these files as well.
- **Before the first release with updates**, check that the private key is the one the app
  trusts (a mismatch would make every update be refused). On a computer that has the key, in an
  empty folder with any file named `x_amd64.AppImage`:

  ```bash
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD='<password>' pnpm tauri signer sign -f '<private key file>' --app-version 0.0.0 x_amd64.AppImage
  node <repository>/scripts/updater-manifest.mjs --config <repository>/src-tauri/tauri.conf.json --dir . --version 0.0.0 --base-url https://example.invalid
  ```

  It prints `signature ok` for the right key and `signed by another key` otherwise.

## Publishing a release

1. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [x.y.z] — <date>` (the in-app update
   shows this section as "What is new"), and set the same version in `package.json`,
   `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Only if the release fixes a serious
   problem, mark it critical with a `### Critical` heading in that section (see
   [Critical updates](#critical-updates)).
2. Push the tag `vx.y.z`. The release workflow builds every installer and update file into a
   **draft** release, then writes `latest.json`, `SHA256SUMS.txt` and the attestations. If a
   signature does not match the key in the app, or an update file is missing, that job fails
   and the draft must not be published (re-run it after fixing the cause).
3. Check the draft: it has `latest.json`, a `.sig` next to each update file, and
   `SHA256SUMS.txt`. Optionally run **Actions → Update test → Run workflow** on the tag's commit
   first.
4. **Publish** it with **Set as the latest release** ticked and **Set as a pre-release**
   unticked (the workflow creates it as a full release). Installed copies of 0.3.0 and later
   then offer it at their next start: the app checks
   `https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest/download/latest.json`, and
   GitHub's `/releases/latest` only ever points at the newest published full release (never a
   draft or a pre-release).
5. Publishing starts **Published update check** (`.github/workflows/published-update-check.yml`;
   by hand: Actions → Run workflow with the tag, or `pnpm check:published --tag vx.y.z`). It
   fetches `latest.json` from that address the way the app does, asking again for up to two
   minutes while GitHub starts serving it, checks it is for x.y.z with an update file of this
   release for every platform and that its `critical` flag matches the version's CHANGELOG
   section, then downloads every file and checks its signature against the app's public key and
   version. **If it fails, installed copies cannot update to this release**:
   without `latest.json` they say nothing (it looks like being offline), and with a wrong one they
   are not offered x.y.z or refuse to install it. The message names the first problem. Fix it at
   once (a missing `latest.json`: re-run the release workflow's last job, which uploads it,
   unless the release is immutable; otherwise a new patch release), then run the check again.
6. To let a few people try a version before everyone is offered it, publish it as a
   **pre-release**: installed copies are not offered it until it is marked as the latest
   release. The published update check skips it, and runs when it becomes a full release.

Copies of 0.1.0 cannot update themselves (they have no updater): people download
0.3.0 once by hand.

## Critical updates

From 0.5.0, installed copies show a dialog at start when a newer version is published ("Update
now" or "Later"); after "Later" that version is offered only by the small notice in the status
bar. A release that fixes a serious problem (lost games, a broken database, a security hole) can
be marked **critical**: its dialog then says "Important update: it fixes a serious problem.
Please update." and comes at every start until the update is installed. "Later" still closes it,
and the app keeps working, offline too.

**How to mark a release critical:** in its CHANGELOG section, a heading of its own, exactly
`### Critical`, with what it fixes under it. It is reviewed in git like the rest of the notes,
and people see it in the notes too:

```markdown
## [0.5.1] — 2026-12-20

### Critical

- Fixes a problem that could lose the games of the last day.

### Fixed

- …
```

Only that exact line counts (not `#### Critical`, `### Critical fixes`, or the word in a list
item), and only in the released version's own section. The release workflow's manifest job
(`scripts/updater-manifest.mjs`) writes `"critical": true` into `latest.json` when it finds it
(`false` otherwise) and says which in its log; the Published update check
(`pnpm check:published --tag vx.y.z --changelog CHANGELOG.md`) fails if `latest.json` and the
CHANGELOG disagree, or if `critical` is not `true` or `false`. Copies older than 0.5.0 ignore the
field.

`latest.json` itself is not signed (only the files it names are), so the flag is never trusted
for anything that matters: it changes only the dialog's wording and how often it comes, never what
is installed or how the download is checked. A forged `"critical": true` could at most show the
dialog at every start; it cannot get an unsigned or older file installed.
