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

### 4. Later: automatic updates

Tauri's updater signs updates with its own key pair
([Tauri](https://v2.tauri.app/plugin/updater/)).

1. Make the key pair once with `pnpm tauri signer generate -w ~/.tauri/eighth-rank.key`.
2. Back up the key and its password offline. If it is lost, installed copies can never update
   again.
3. Add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as secrets.
