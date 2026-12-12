/**
 * The update manifest (`latest.json`) that installed copies of 8th Rank read,
 * and the check of every update file's signature against the app's public key.
 *
 * Used by the release workflow (after every build, so one job writes the file)
 * and by the end-to-end update test, so the test serves exactly what a release
 * publishes. Only Node's own modules: the release job needs no install.
 *
 * Signatures are minisign signatures as `tauri build` writes them (`.sig`
 * files: base64 of the minisign text). Tauri's updater (tauri-plugin-updater
 * 2.14) looks up `{os}-{arch}-{installer}` first, then `{os}-{arch}`.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

/**
 * The manifest entries an update file serves, by its name (as tauri-action
 * names release files, or as the update test names them). Unknown files: none.
 */
export function platformsFor(fileName) {
  const rules = [
    [/_aarch64\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-aarch64-app"]],
    [/_(x64|x86_64)\.app\.tar\.gz$/, ["darwin-x86_64", "darwin-x86_64-app"]],
    [/_amd64\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
    [/_amd64\.deb$/, ["linux-x86_64-deb"]],
    [/\.x86_64\.rpm$/, ["linux-x86_64-rpm"]],
    [/_x64-setup\.exe$/, ["windows-x86_64", "windows-x86_64-nsis"]],
    [/_x64_[A-Za-z-]+\.msi$/, ["windows-x86_64-msi"]],
  ];
  for (const [pattern, platforms] of rules) if (pattern.test(fileName)) return platforms;
  return [];
}

/** The release builds' update files, by manifest entry: a release must have all of them. */
export const RELEASE_PLATFORMS = [
  "darwin-aarch64",
  "darwin-aarch64-app",
  "darwin-x86_64",
  "darwin-x86_64-app",
  "linux-x86_64",
  "linux-x86_64-appimage",
  "windows-x86_64",
  "windows-x86_64-nsis",
  "windows-x86_64-msi",
];

const decode = (base64) => Buffer.from(base64.trim(), "base64").toString("utf8");

/** The public key from tauri.conf.json's `plugins.updater.pubkey`: its id and Ed25519 key. */
export function parsePublicKey(pubkeyBase64) {
  const lines = decode(pubkeyBase64).split("\n").filter(Boolean);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  if (raw.length !== 42 || raw.subarray(0, 2).toString("latin1") !== "Ed") {
    throw new Error("not a minisign public key");
  }
  return {
    keyId: Buffer.from(raw.subarray(2, 10)).reverse().toString("hex").toUpperCase(),
    keyNum: raw.subarray(2, 10),
    key: createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: raw.subarray(10).toString("base64url") },
      format: "jwk",
    }),
  };
}

/** A `.sig` file's parts. */
export function parseSignature(signatureBase64) {
  const lines = decode(signatureBase64).split("\n");
  const raw = Buffer.from(lines[1] ?? "", "base64");
  const trusted = lines[2] ?? "";
  if (raw.length !== 74 || !trusted.startsWith("trusted comment: "))
    throw new Error("not a minisign signature");
  const comment = trusted.slice("trusted comment: ".length);
  return {
    algorithm: raw.subarray(0, 2).toString("latin1"),
    keyNum: raw.subarray(2, 10),
    signature: raw.subarray(10),
    trustedComment: comment,
    globalSignature: Buffer.from(lines[3] ?? "", "base64"),
    // `tauri build` binds the signature to the app's version ("version:0.3.0").
    version:
      comment
        .split("\t")
        .find((f) => f.startsWith("version:"))
        ?.slice("version:".length) ?? null,
  };
}

/**
 * Checks that `signatureBase64` is a signature of `bytes` by `pubkeyBase64`,
 * made for `version` when one is given. Throws with the reason otherwise.
 * The same checks as the app's updater (minisign, then the signed version).
 */
export function verifyUpdate(bytes, signatureBase64, pubkeyBase64, version = null) {
  const pub = parsePublicKey(pubkeyBase64);
  const sig = parseSignature(signatureBase64);
  if (!sig.keyNum.equals(pub.keyNum)) {
    throw new Error(
      `signed by another key (${Buffer.from(sig.keyNum).reverse().toString("hex").toUpperCase()}, the app trusts ${pub.keyId})`,
    );
  }
  let message;
  if (sig.algorithm === "ED") message = createHash("blake2b512").update(bytes).digest();
  else if (sig.algorithm === "Ed") message = bytes;
  else throw new Error(`unknown signature algorithm ${sig.algorithm}`);
  if (!verify(null, message, pub.key, sig.signature))
    throw new Error("the signature does not match the file");
  const signedPart = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]);
  if (!verify(null, signedPart, pub.key, sig.globalSignature))
    throw new Error("the signature's comment was changed");
  if (version !== null && sig.version !== version) {
    throw new Error(`signed for version ${sig.version ?? "(none)"}, expected ${version}`);
  }
  return sig;
}

/**
 * The release notes for `version` from CHANGELOG.md (the `## [x.y.z]` section,
 * without its heading), or null if there is none. Lines wrapped in the file
 * are joined, so the app can wrap them to its own width.
 */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## ["));
  const joined = [];
  for (const line of end < 0 ? rest : rest.slice(0, end)) {
    const text = line.trim();
    const prev = joined.at(-1);
    const startsBlock = text === "" || text.startsWith("#") || /^([-*]|\d+\.) /.test(text);
    if (!startsBlock && prev && prev.trim() !== "" && !prev.trim().startsWith("#")) {
      joined[joined.length - 1] = `${prev} ${text}`;
    } else {
      joined.push(line.trimEnd());
    }
  }
  const body = joined.join("\n").trim();
  return body || null;
}

/**
 * The line in a version's CHANGELOG section that marks the release critical:
 * a heading of its own, with what serious problem the release fixes under it.
 */
export const CRITICAL_HEADING = "### Critical";

/**
 * The line in a version's CHANGELOG section that marks the release required
 * (docs/signing.md, "Required updates"): copies from 0.7.0 cannot be used
 * until it is installed. A required release is critical too.
 */
export const REQUIRED_HEADING = "### Required";

/** Whether `section` has a line that is exactly `heading`. */
function hasHeading(section, heading) {
  if (!section) return false;
  return section.split(/\r?\n/).some((line) => line.trim() === heading);
}

/**
 * Whether a version's CHANGELOG section (from `changelogSection`) marks it
 * required: a line that is exactly `### Required`. Copies from 0.7.0 then
 * block until it is installed, but only after they have downloaded it and
 * checked its signature (or, for .deb and .rpm, checked its signed entry and
 * that the package is there).
 */
export function isRequired(section) {
  return hasHeading(section, REQUIRED_HEADING);
}

/**
 * Whether a version's CHANGELOG section (from `changelogSection`) marks it
 * critical: a line that is exactly `### Critical`, or `### Required` (a
 * required release is critical too, so copies before 0.7.0, which know only
 * critical, ask at every start). Installed copies then show the update at
 * every start until it is installed. Only the wording and how often it is
 * shown depend on it, never what is installed.
 */
export function isCritical(section) {
  return hasHeading(section, CRITICAL_HEADING) || isRequired(section);
}

/**
 * Builds latest.json from update files and their signatures.
 * `files`: `{ name, url, signature }`, one per update file. `critical` and
 * `required`: see `isCritical` and `isRequired` (each written as true or
 * false, so the file says it either way; required is always critical too).
 */
export function buildManifest({ version, notes, pubDate, files, critical = false, required = false }) {
  const platforms = {};
  for (const file of files) {
    for (const platform of platformsFor(file.name)) {
      if (platforms[platform])
        throw new Error(`two update files for ${platform}: ${platforms[platform].url} and ${file.url}`);
      platforms[platform] = { signature: file.signature.trim(), url: file.url };
    }
  }
  const isRequiredRelease = required === true;
  return {
    version,
    notes,
    pub_date: pubDate,
    critical: critical === true || isRequiredRelease,
    required: isRequiredRelease,
    platforms,
  };
}

/** The entries of `required` that `manifest` lacks. */
export function missingPlatforms(manifest, required) {
  return required.filter((p) => !manifest.platforms[p]);
}
