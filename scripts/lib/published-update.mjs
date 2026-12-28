/**
 * The check that installed copies of 8th Rank can update from a PUBLISHED
 * release: latest.json fetched from the address they use (the endpoint in
 * tauri.conf.json), read the way tauri-plugin-updater 2.14 reads it, and every
 * update file it names downloaded and checked against the app's public key and
 * the release's version (the app has `requireSignedVersion` on).
 *
 * While a release is a draft its download addresses do not work, so the
 * release workflow can only check the files it built; this runs once the
 * release is published (.github/workflows/published-update-check.yml). Only
 * Node's own modules: the job needs no install.
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CRITICAL_HEADING,
  changelogSection,
  isCritical,
  isRequired,
  missingPlatforms,
  parsePublicKey,
  platformsFor,
  RELEASE_PLATFORMS,
  REQUIRED_HEADING,
  verifyUpdate,
} from "./updater-manifest.mjs";

/** A version as semver.org defines it (its suggested regular expression): no leading "v". */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** An RFC 3339 date and time, the only form the app reads in `pub_date`. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

/** Standard, padded base64: what the app's decoder accepts for a signature (no line breaks). */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const HEADERS = { "User-Agent": "eighth-rank-published-update-check" };

/**
 * The folder a release's files are served from, for an endpoint on GitHub's
 * "latest release" address: `<repo>/releases/latest/download/latest.json`
 * gives `<repo>/releases/download/v<version>/`.
 */
export function releaseDownloadBase(endpoint, version) {
  const match = /^(https?:\/\/[^?#]+)\/releases\/latest\/download\/latest\.json$/.exec(endpoint);
  if (!match) {
    throw new Error(`${endpoint} is not a latest-release address (…/releases/latest/download/latest.json)`);
  }
  return `${match[1]}/releases/download/v${version}/`;
}

/**
 * latest.json's text as the app reads it (strict UTF-8 and JSON, a byte-order
 * mark is an error), with every field the app parses checked: a bad one makes
 * the whole file unreadable to it, for every platform.
 */
export function readManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch (err) {
    throw new Error(`latest.json is not valid JSON (${err.message}): installed copies cannot read it`);
  }
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("latest.json is not a JSON object: installed copies cannot read it");
  }
  if (typeof manifest.version !== "string" || !SEMVER.test(manifest.version)) {
    throw new Error(`latest.json's version ${JSON.stringify(manifest.version)} is not like 1.2.3 (no "v")`);
  }
  if (manifest.notes != null && typeof manifest.notes !== "string") {
    throw new Error("latest.json's notes are not text: installed copies cannot read it");
  }
  // Read by 0.5.0 and later (older copies ignore it): anything but true or false counts as false.
  if (manifest.critical != null && typeof manifest.critical !== "boolean") {
    throw new Error(
      `latest.json's critical ${JSON.stringify(manifest.critical)} is not true or false: installed copies read it as not critical`,
    );
  }
  // Read by 0.7.0 and later (older copies ignore it): only true blocks, after the download is verified.
  if (manifest.required != null && typeof manifest.required !== "boolean") {
    throw new Error(
      `latest.json's required ${JSON.stringify(manifest.required)} is not true or false: installed copies read it as not required`,
    );
  }
  if (
    manifest.pub_date != null &&
    (typeof manifest.pub_date !== "string" ||
      !RFC3339.test(manifest.pub_date) ||
      Number.isNaN(Date.parse(manifest.pub_date)))
  ) {
    throw new Error(
      `latest.json's pub_date ${JSON.stringify(manifest.pub_date)} is not an RFC 3339 date: installed copies cannot read it`,
    );
  }
  const { platforms } = manifest;
  if (platforms === null || typeof platforms !== "object" || Array.isArray(platforms)) {
    throw new Error("latest.json has no platforms: installed copies find no update file");
  }
  for (const [platform, entry] of Object.entries(platforms)) {
    if (typeof entry?.url !== "string" || !URL.canParse(entry.url)) {
      throw new Error(`latest.json's ${platform} has no valid url: installed copies cannot read the file`);
    }
    if (typeof entry.signature !== "string" || entry.signature === "" || !BASE64.test(entry.signature)) {
      throw new Error(
        `latest.json's ${platform} has no signature in plain base64: the app refuses the update`,
      );
    }
  }
  return manifest;
}

const seconds = (ms) => `${Math.round(ms / 1000)} s`;

/**
 * latest.json from `endpoint`, following redirects like the app. Right after
 * publishing, GitHub can answer 404 (or a server error), or still serve the
 * previous release's file, for a little while: those are asked again, waiting
 * longer each time, until `retryFor` ms have passed. Anything else fails at once.
 */
export async function fetchManifest(
  endpoint,
  version,
  { retryFor = 120_000, firstDelay = 2_000, maxDelay = 30_000, log = () => {} } = {},
) {
  const started = Date.now();
  let delay = firstDelay;
  for (;;) {
    let response;
    try {
      response = await fetch(endpoint, { redirect: "follow", headers: HEADERS });
    } catch (err) {
      throw new Error(
        `latest.json at ${endpoint}: ${err.message}${err.cause ? ` (${err.cause.message})` : ""}`,
      );
    }
    const bytes = await response.arrayBuffer();
    let notYet;
    if (response.status === 404 || response.status >= 500) {
      notYet = `HTTP ${response.status}`;
    } else if (response.status !== 200) {
      throw new Error(
        `latest.json at ${endpoint}: HTTP ${response.status}: installed copies find no update there`,
      );
    } else {
      const manifest = readManifest(bytes);
      if (manifest.version === version) return manifest;
      notYet = `version ${manifest.version}`;
    }

    const waited = Date.now() - started;
    if (waited + delay > retryFor) {
      if (notYet.startsWith("HTTP")) {
        throw new Error(
          `latest.json is not at ${endpoint} (${notYet}, still after ${seconds(waited)}): installed copies find no update and say nothing about it. Does v${version} have latest.json, and is it the latest release?`,
        );
      }
      throw new Error(
        `${endpoint} offers ${notYet}, not ${version} (still after ${seconds(waited)}): installed copies are not offered ${version}. Is v${version} published as the latest release, with its own latest.json?`,
      );
    }
    log(`  latest.json: ${notYet} for now, asking again in ${seconds(delay)}`);
    await sleep(delay);
    delay = Math.min(delay * 2, maxDelay);
  }
}

/**
 * Every required entry is there, and every entry's url is this release's own
 * file for that platform (`base`, from `releaseDownloadBase`).
 */
export function checkEntries(manifest, { version, base, required = RELEASE_PLATFORMS }) {
  const missing = missingPlatforms(manifest, required);
  if (missing.length > 0) {
    throw new Error(
      `latest.json has no entry for ${missing.join(", ")}: installed copies there are not offered ${version}`,
    );
  }
  for (const [platform, { url }] of Object.entries(manifest.platforms)) {
    const href = new URL(url).href;
    const name = href.startsWith(base) ? decodeURIComponent(href.slice(base.length)) : "";
    if (name === "" || name.includes("/")) {
      throw new Error(`latest.json's ${platform} points at ${url}, not at a file of v${version} (${base})`);
    }
    if (!platformsFor(name).includes(platform)) {
      throw new Error(
        `latest.json's ${platform} points at ${name}, which is not an update file for ${platform}`,
      );
    }
  }
}

/**
 * Downloads every distinct file latest.json names (once, however many entries
 * share it) and checks each entry's signature of it, as the app does before
 * installing. Returns one line per file: `{ name, url, size, platforms }`.
 */
export async function verifyFiles(manifest, { version, pubkey, log = () => {} }) {
  const byUrl = new Map();
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const entries = byUrl.get(entry.url) ?? [];
    entries.push({ platform, signature: entry.signature });
    byUrl.set(entry.url, entries);
  }
  const files = [];
  for (const [url, entries] of byUrl) {
    const name = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
    const platforms = entries.map((e) => e.platform);
    let response;
    try {
      response = await fetch(url, {
        redirect: "follow",
        headers: { ...HEADERS, Accept: "application/octet-stream" },
      });
    } catch (err) {
      throw new Error(`${name}: ${err.message}${err.cause ? ` (${err.cause.message})` : ""}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      throw new Error(`${name} (${platforms.join(", ")}): download failed with HTTP ${response.status}`);
    }
    for (const { platform, signature } of entries) {
      try {
        verifyUpdate(bytes, signature, pubkey, version);
      } catch (err) {
        throw new Error(`${name} (${platform}): ${err.message}: installed copies refuse this update`);
      }
    }
    log(`  ${name}: ${bytes.length} bytes, signature ok (version ${version}) -> ${platforms.join(", ")}`);
    files.push({ name, url, size: bytes.length, platforms });
  }
  return files;
}

/**
 * The phones' update: from 0.9.9 the APK updates itself from this release's own
 * APK, whose address the app works out (src-tauri/src/online/android_release.rs).
 * It is attached by hand, so it can be missing, half there or another file than
 * the one that was checked. Android checks its signature when it installs it.
 */
export async function checkAndroid({ version, base, log = () => {} }) {
  const get = async (name) => {
    const response = await fetch(`${base}${name}`, { redirect: "follow", headers: HEADERS });
    if (!response.ok) {
      throw new Error(`${name}: HTTP ${response.status}: phones cannot update. Attach it to the release`);
    }
    return Buffer.from(await response.arrayBuffer());
  };
  const name = `8th.Rank_${version}_android.apk`;
  const sums = (await get("Android-SHA256SUMS.txt")).toString();
  const sum = sums.split(/\r?\n/).find((line) => line.slice(64) === `  ${name}`);
  if (!sum) throw new Error(`Android-SHA256SUMS.txt has no line for ${name}`);
  const bytes = await get(name);
  if (createHash("sha256").update(bytes).digest("hex") !== sum.slice(0, 64)) {
    throw new Error(`${name} is not the file in Android-SHA256SUMS.txt`);
  }
  log(
    `  ${name}: ${bytes.length} bytes, as in Android-SHA256SUMS.txt (Android checks who signed it) -> phones`,
  );
}

/**
 * Whether latest.json marks the release critical as its CHANGELOG section
 * says (a `### Critical` heading). `changelog`: CHANGELOG.md's text, or null
 * to skip the comparison. A version without a section is not compared (its
 * notes are empty; the release workflow warned about it).
 */
export function checkCritical(manifest, { version, changelog = null, log = () => {} }) {
  const critical = manifest.critical === true;
  log(
    critical
      ? "  critical: yes (installed copies show this update at every start until it is installed)"
      : "  critical: no",
  );
  if (changelog === null) return critical;
  const section = changelogSection(changelog, version);
  if (section === null) {
    log(`  the CHANGELOG has no "## [${version}]" section: the critical flag is not compared`);
    return critical;
  }
  const marked = isCritical(section);
  if (marked !== critical) {
    // A required release is critical too: say which heading made it so.
    const heading = isRequired(section) ? REQUIRED_HEADING : CRITICAL_HEADING;
    throw new Error(
      marked
        ? `the CHANGELOG section of ${version} has "${heading}", but latest.json does not mark it critical: installed copies show it as an ordinary update`
        : `latest.json marks ${version} critical, but its CHANGELOG section has no "${CRITICAL_HEADING}" (nor "${REQUIRED_HEADING}"): installed copies would ask at every start`,
    );
  }
  log(`  the critical flag matches the CHANGELOG section of ${version}`);
  return critical;
}

/**
 * Whether latest.json marks the release required as its CHANGELOG section
 * says (a `### Required` heading). Unlike `critical`, the field must be there
 * as true or false: the release workflow has written it since 0.7.0, so a
 * file without it was not made by that workflow. `changelog`: CHANGELOG.md's
 * text, or null to skip the comparison. A version without a section is not
 * compared (its notes are empty; the release workflow warned about it).
 */
export function checkRequired(manifest, { version, changelog = null, log = () => {} }) {
  if (typeof manifest.required !== "boolean") {
    throw new Error(
      `latest.json has no required field (true or false): it was not written by the release workflow's manifest job (scripts/updater-manifest.mjs)`,
    );
  }
  const required = manifest.required;
  log(
    required
      ? "  required: yes (copies from 0.7.0 cannot be used until it is installed, once they have checked it is genuine)"
      : "  required: no",
  );
  if (required && manifest.critical !== true) {
    throw new Error(
      `latest.json marks ${version} required but not critical: copies before 0.7.0 would show it as an ordinary update`,
    );
  }
  if (changelog === null) return required;
  const section = changelogSection(changelog, version);
  if (section === null) {
    log(`  the CHANGELOG has no "## [${version}]" section: the required flag is not compared`);
    return required;
  }
  const marked = isRequired(section);
  if (marked !== required) {
    throw new Error(
      marked
        ? `the CHANGELOG section of ${version} has "${REQUIRED_HEADING}", but latest.json does not mark it required: copies from 0.7.0 can go on without it`
        : `latest.json marks ${version} required, but its CHANGELOG section has no "${REQUIRED_HEADING}": copies from 0.7.0 would be stopped until they update`,
    );
  }
  log(`  the required flag matches the CHANGELOG section of ${version}`);
  return required;
}

/**
 * The whole check, in the order the app meets each part: latest.json
 * (waiting for it right after publishing), its critical and required flags
 * (against the CHANGELOG, when given), its entries, then every file and
 * signature, and the phones' APK. Throws with the first problem found.
 */
export async function checkPublishedUpdate({
  endpoint,
  version,
  pubkey,
  changelog = null,
  required = RELEASE_PLATFORMS,
  retryFor,
  firstDelay,
  log = () => {},
}) {
  if (!SEMVER.test(version)) throw new Error(`${JSON.stringify(version)} is not a version like 1.2.3`);
  parsePublicKey(pubkey);
  const base = releaseDownloadBase(endpoint, version);

  log(`latest.json from ${endpoint}`);
  const manifest = await fetchManifest(endpoint, version, { retryFor, firstDelay, log });
  log(`  version ${manifest.version}, ${Object.keys(manifest.platforms).length} entries`);
  const critical = checkCritical(manifest, { version, changelog, log });
  const requiredRelease = checkRequired(manifest, { version, changelog, log });
  checkEntries(manifest, { version, base, required });
  log(`  every entry is a file of v${version} (${base})`);
  const files = await verifyFiles(manifest, { version, pubkey, log });
  await checkAndroid({ version, base, log });
  return {
    version: manifest.version,
    base,
    critical,
    required: requiredRelease,
    platforms: Object.keys(manifest.platforms),
    files,
  };
}
