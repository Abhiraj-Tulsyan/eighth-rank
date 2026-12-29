/**
 * The check run after a release is published (scripts/lib/published-update.mjs
 * and scripts/check-published-update.mjs), against a local server laid out like
 * GitHub's release downloads: `/releases/latest/download/latest.json` redirects
 * to the latest release's folder, and a release file redirects to where its
 * bytes are stored. Files are signed with a throwaway key made in each test.
 * What passes and fails is what tauri-plugin-updater 2.14 accepts: the fields
 * it reads from latest.json, the `{os}-{arch}[-{installer}]` entries, and a
 * file signed by the app's key for the announced version (`requireSignedVersion`).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { testKey } from "./minisign-test-key";
import { checkPublishedUpdate, releaseDownloadBase } from "./published-update.mjs";
import { buildManifest } from "./updater-manifest.mjs";

const REPO = "/Abhiraj-Tulsyan/eighth-rank";
const VERSION = "0.3.1";
const FOLDER = `${REPO}/releases/download/v${VERSION}`;
const LATEST = `${REPO}/releases/latest/download/latest.json`;
// A release's update files, named as tauri-action names them (the v0.1.0 release's names).
const APPIMAGE = `8th.Rank_${VERSION}_amd64.AppImage`;
const SETUP = `8th.Rank_${VERSION}_x64-setup.exe`;
const MSI = `8th.Rank_${VERSION}_x64_en-US.msi`;
const APK = `8th.Rank_${VERSION}_android.apk`;
const APK_SUMS = "Android-SHA256SUMS.txt";
const NAMES = [
  `8th.Rank_${VERSION}_aarch64.app.tar.gz`,
  `8th.Rank_${VERSION}_x64.app.tar.gz`,
  APPIMAGE,
  `8th.Rank_${VERSION}_amd64.deb`,
  `8th.Rank-${VERSION}-1.x86_64.rpm`,
  SETUP,
  MSI,
];

type Reply = { status: number; body?: string | Buffer };
interface Manifest {
  version: string;
  notes: string | null;
  pub_date: string;
  critical?: unknown;
  required?: unknown;
  platforms: Record<string, { url: string; signature: string }>;
}

/** An entry of the test's own manifest (every test release has them all). */
function entryOf(manifest: Manifest, platform: string) {
  const entry = manifest.platforms[platform];
  if (!entry) throw new Error(`the test release has no ${platform}`);
  return entry;
}
interface Site {
  origin: string;
  /** latest.json's answer to its n-th request (from 1). */
  latest: (n: number) => Reply;
  /** The bytes of each release file, by its path under the origin. */
  files: Map<string, Buffer>;
  /** Requests, by path. */
  hits: Map<string, number>;
}

let server: Server | null = null;
afterEach(async () => {
  const running = server;
  server = null;
  if (!running) return;
  running.closeAllConnections();
  await new Promise((resolve) => running.close(resolve));
});

async function serve(): Promise<Site> {
  const site: Site = { origin: "", latest: () => ({ status: 404 }), files: new Map(), hits: new Map() };
  const latestFile = `${FOLDER}/latest.json`;
  const running = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const hit = (site.hits.get(path) ?? 0) + 1;
    site.hits.set(path, hit);
    const send = ({ status, body }: Reply) => res.writeHead(status).end(body);
    if (path === LATEST) {
      res.writeHead(302, { Location: latestFile }).end();
    } else if (path === latestFile) {
      send(site.latest(hit));
    } else if (path.startsWith("/release-assets/")) {
      const bytes = site.files.get(path.slice("/release-assets".length));
      send(bytes ? { status: 200, body: bytes } : { status: 404 });
    } else if (path.includes("/releases/download/")) {
      res.writeHead(302, { Location: `/release-assets${path}` }).end();
    } else {
      send({ status: 404 });
    }
  });
  server = running;
  await new Promise<void>((resolve) => running.listen(0, "127.0.0.1", resolve));
  const address = running.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  site.origin = `http://127.0.0.1:${address.port}`;
  return site;
}

/** The trusted comment `tauri build` signs with each file. */
const signedFor = (name: string, version: string) => `timestamp:1765372500\tfile:${name}\tversion:${version}`;

/** A good release on `site`: each file signed by `key` for VERSION, and latest.json as the release workflow writes it. */
function release(site: Site, key = testKey(), critical = false, required = false) {
  const files = NAMES.map((name) => {
    const bytes = Buffer.from(`${name}: the update\n`);
    site.files.set(`${FOLDER}/${name}`, bytes);
    return {
      name,
      url: `${site.origin}${FOLDER}/${encodeURIComponent(name)}`,
      signature: key.signFile(bytes, signedFor(name, VERSION)),
    };
  });
  const manifest: Manifest = buildManifest({
    version: VERSION,
    notes: "New things.",
    pubDate: "2026-12-20T10:00:00Z",
    files,
    critical,
    required,
  });
  site.latest = () => ({ status: 200, body: JSON.stringify(manifest) });
  // Attached by hand, with sha256sum's own list of the two Android files.
  const apk = Buffer.from("the phones' update\n");
  const sum = createHash("sha256").update(apk).digest("hex");
  site.files.set(`${FOLDER}/${APK}`, apk);
  site.files.set(
    `${FOLDER}/${APK_SUMS}`,
    Buffer.from(`${sum}  ${APK}\n${"0".repeat(64)}  8th.Rank_${VERSION}_Stockfish-19-source.tar.gz\n`),
  );
  return { key, manifest };
}

const check = (site: Site, pubkey: string, retryFor = 0, changelog: string | null = null) =>
  checkPublishedUpdate({
    endpoint: `${site.origin}${LATEST}`,
    version: VERSION,
    pubkey,
    changelog,
    retryFor,
    firstDelay: 50,
  });

/**
 * A CHANGELOG with VERSION's section, marked critical, required (`### Required`
 * alone: required is critical too) or neither, and older critical and required ones.
 */
const changelogWith = (critical: boolean, required = false) =>
  [
    "# Changelog",
    "",
    `## [${VERSION}] — 2026-12-20`,
    "",
    ...(required ? ["### Required", "", "- Fixes a way to cheat in online games.", ""] : []),
    ...(critical && !required ? ["### Critical", "", "- Fixes a problem that could lose games.", ""] : []),
    "### Fixed",
    "",
    "- Something small.",
    "",
    "## [0.3.0] — 2026-12-11",
    "",
    "### Critical",
    "",
    "- An older one.",
    "",
    "## [0.2.9] — 2026-12-10",
    "",
    "### Required",
    "",
    "- An older required one.",
    "",
  ].join("\n");

const downloads = (site: Site) =>
  [...site.hits].filter(([path]) => path.startsWith("/release-assets/")).reduce((n, [, hits]) => n + hits, 0);

describe("the published update check", () => {
  it("passes a good release, once GitHub serves its latest.json", async () => {
    const site = await serve();
    const { key } = release(site);
    const good = site.latest;
    site.latest = (n) => (n === 1 ? { status: 404 } : good(n)); // just published: not served yet

    const result = await check(site, key.pubkey, 10_000);

    expect(result.version).toBe(VERSION);
    expect(result.critical).toBe(false);
    expect(result.required).toBe(false);
    expect(result.base).toBe(`${site.origin}${FOLDER}/`);
    expect([...result.platforms].sort()).toEqual([
      "darwin-aarch64",
      "darwin-aarch64-app",
      "darwin-x86_64",
      "darwin-x86_64-app",
      "linux-x86_64",
      "linux-x86_64-appimage",
      "linux-x86_64-deb",
      "linux-x86_64-rpm",
      "windows-x86_64",
      "windows-x86_64-msi",
      "windows-x86_64-nsis",
    ]);
    expect(result.files.map((f) => f.name).sort()).toEqual([...NAMES].sort());
    expect(site.hits.get(LATEST)).toBe(2);
    // Every file downloaded once, also those two entries share.
    for (const name of [...NAMES, APK]) expect(site.hits.get(`/release-assets${FOLDER}/${name}`)).toBe(1);
  });

  it("fails when latest.json is still missing after the wait", async () => {
    const site = await serve();
    const { key } = release(site);
    site.latest = () => ({ status: 404 });

    await expect(check(site, key.pubkey, 1_000)).rejects.toThrow(
      /^latest\.json is not at .* \(HTTP 404, still after \d+ s\): installed copies find no update/,
    );
    expect(site.hits.get(LATEST)).toBeGreaterThan(1);
    expect(downloads(site)).toBe(0);
  });

  it("fails when latest.json offers another version (the previous release is still the latest)", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    site.latest = () => ({ status: 200, body: JSON.stringify({ ...manifest, version: "0.3.0" }) });

    await expect(check(site, key.pubkey, 1_000)).rejects.toThrow(
      /offers version 0\.3\.0, not 0\.3\.1 \(still after \d+ s\): installed copies are not offered 0\.3\.1/,
    );
    expect(site.hits.get(LATEST)).toBeGreaterThan(1);
  });

  it("fails on a latest.json the app cannot read", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    const entry = entryOf(manifest, "linux-x86_64-deb");
    const cases: [string, RegExp][] = [
      ["<!DOCTYPE html><title>Not JSON</title>", /latest\.json is not valid JSON/],
      [JSON.stringify({ ...manifest, version: `v${VERSION}` }), /version "v0\.3\.1" is not like 1\.2\.3/],
      [
        JSON.stringify({ ...manifest, pub_date: "20 December 2026" }),
        /pub_date "20 December 2026" is not an RFC 3339 date/,
      ],
      [
        JSON.stringify({
          ...manifest,
          platforms: { ...manifest.platforms, "linux-x86_64-deb": { signature: entry.signature } },
        }),
        /linux-x86_64-deb has no valid url/,
      ],
      [
        // A .sig file's text copied without trimming its line break.
        JSON.stringify({
          ...manifest,
          platforms: {
            ...manifest.platforms,
            "linux-x86_64-deb": { ...entry, signature: `${entry.signature}\n` },
          },
        }),
        /linux-x86_64-deb has no signature in plain base64/,
      ],
      [
        JSON.stringify({ ...manifest, critical: "yes" }),
        /latest\.json's critical "yes" is not true or false: installed copies read it as not critical/,
      ],
      [
        JSON.stringify({ ...manifest, required: "true" }),
        /latest\.json's required "true" is not true or false: installed copies read it as not required/,
      ],
      [JSON.stringify({ ...manifest, required: 1 }), /latest\.json's required 1 is not true or false/],
    ];
    for (const [body, error] of cases) {
      site.latest = () => ({ status: 200, body });
      await expect(check(site, key.pubkey)).rejects.toThrow(error);
    }
    expect(downloads(site)).toBe(0);
  });

  it("fails when a platform has no entry", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    delete manifest.platforms["windows-x86_64-msi"];

    await expect(check(site, key.pubkey)).rejects.toThrow(
      "latest.json has no entry for windows-x86_64-msi: installed copies there are not offered 0.3.1",
    );
  });

  it("fails when an entry points at another version's, another repository's or another platform's file", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    const good = entryOf(manifest, "windows-x86_64").url;
    const cases: [string, RegExp][] = [
      [
        `${site.origin}${REPO}/releases/download/v0.3.0/8th.Rank_0.3.0_x64-setup.exe`,
        /windows-x86_64 points at .*\/v0\.3\.0\/8th\.Rank_0\.3\.0_x64-setup\.exe, not at a file of v0\.3\.1/,
      ],
      [
        `${site.origin}/someone-else/eighth-rank/releases/download/v${VERSION}/${SETUP}`,
        /windows-x86_64 points at .*\/someone-else\/.*, not at a file of v0\.3\.1/,
      ],
      [
        `${site.origin}${FOLDER}/${APPIMAGE}`,
        /windows-x86_64 points at 8th\.Rank_0\.3\.1_amd64\.AppImage, which is not an update file for windows-x86_64/,
      ],
    ];
    for (const [url, error] of cases) {
      entryOf(manifest, "windows-x86_64").url = url;
      await expect(check(site, key.pubkey)).rejects.toThrow(error);
    }
    entryOf(manifest, "windows-x86_64").url = good;
    expect(downloads(site)).toBe(0);
  });

  it("fails when a file's bytes are not the ones that were signed", async () => {
    const site = await serve();
    const { key } = release(site);
    site.files.set(`${FOLDER}/${APPIMAGE}`, Buffer.from("changed after signing\n"));

    await expect(check(site, key.pubkey)).rejects.toThrow(
      /^8th\.Rank_0\.3\.1_amd64\.AppImage \(linux-x86_64\): the signature does not match the file: installed copies refuse this update$/,
    );
  });

  it("fails when phones cannot update: no APK, no list of sums, or another APK than the listed one", async () => {
    const cases: [string, Buffer | null, string][] = [
      [APK, null, `${APK}: HTTP 404: phones cannot update`],
      [APK, Buffer.from("the phones' upd"), `${APK} is not the file in ${APK_SUMS}`],
      [APK_SUMS, null, `${APK_SUMS}: HTTP 404`],
      [APK_SUMS, Buffer.from(`${"0".repeat(64)}  ${APK}\n`), `${APK} is not the file in ${APK_SUMS}`],
      [APK_SUMS, Buffer.from(`${"0".repeat(64)}  my-${APK}\n`), `${APK_SUMS} has no line for ${APK}`],
    ];
    const site = await serve();
    const { key } = release(site);
    const good = new Map(site.files);
    await expect(check(site, key.pubkey)).resolves.toMatchObject({ version: VERSION });
    for (const [name, bytes, problem] of cases) {
      site.files = new Map(good);
      if (bytes) site.files.set(`${FOLDER}/${name}`, bytes);
      else site.files.delete(`${FOLDER}/${name}`);
      await expect(check(site, key.pubkey)).rejects.toThrow(problem);
    }
  });

  it("fails when a file was signed by another key than the app's", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    // minisign shows a key id as its key number's bytes in reverse: the app's key here
    // (key number 1, 2, …, 8) is 0807060504030201.
    const other = testKey(Buffer.from([8, 7, 6, 5, 4, 3, 2, 1]));
    const bytes = site.files.get(`${FOLDER}/${MSI}`) ?? Buffer.alloc(0);
    entryOf(manifest, "windows-x86_64-msi").signature = other.signFile(bytes, signedFor(MSI, VERSION));

    await expect(check(site, key.pubkey)).rejects.toThrow(
      /^8th\.Rank_0\.3\.1_x64_en-US\.msi \(windows-x86_64-msi\): signed by another key \(0102030405060708, the app trusts 0807060504030201\)/,
    );
  });

  it("fails when a file was signed for another version (an older release passed off as this one)", async () => {
    const site = await serve();
    const { key, manifest } = release(site);
    const old = Buffer.from("8th.Rank_0.3.0_x64-setup.exe: the old update\n");
    site.files.set(`${FOLDER}/${SETUP}`, old);
    const signature = key.signFile(old, signedFor("8th.Rank_0.3.0_x64-setup.exe", "0.3.0"));
    entryOf(manifest, "windows-x86_64").signature = signature;
    entryOf(manifest, "windows-x86_64-nsis").signature = signature;

    await expect(check(site, key.pubkey)).rejects.toThrow(
      /^8th\.Rank_0\.3\.1_x64-setup\.exe \(windows-x86_64\): signed for version 0\.3\.0, expected 0\.3\.1/,
    );
  });

  it("a critical release passes when its CHANGELOG section says so, and older copies' fields stay readable", async () => {
    const site = await serve();
    const { key, manifest } = release(site, testKey(), true);
    expect(manifest.critical).toBe(true);
    const lines: string[] = [];
    const result = await checkPublishedUpdate({
      endpoint: `${site.origin}${LATEST}`,
      version: VERSION,
      pubkey: key.pubkey,
      changelog: changelogWith(true),
      retryFor: 0,
      log: (line: string) => lines.push(line),
    });
    expect(result.critical).toBe(true);
    expect(lines).toContain(
      "  critical: yes (installed copies show this update at every start until it is installed)",
    );
    expect(lines).toContain(`  the critical flag matches the CHANGELOG section of ${VERSION}`);
    // Every file is still checked as for any release: the flag changes nothing that is installed.
    expect(result.files).toHaveLength(NAMES.length);
  });

  it("fails when latest.json's critical flag does not match the version's CHANGELOG section", async () => {
    const site = await serve();
    const marked = release(site, testKey(), true);
    await expect(check(site, marked.key.pubkey, 0, changelogWith(false))).rejects.toThrow(
      `latest.json marks ${VERSION} critical, but its CHANGELOG section has no "### Critical" (nor "### Required"): installed copies would ask at every start`,
    );
    const ordinary = release(site, testKey(), false);
    await expect(check(site, ordinary.key.pubkey, 0, changelogWith(true))).rejects.toThrow(
      `the CHANGELOG section of ${VERSION} has "### Critical", but latest.json does not mark it critical: installed copies show it as an ordinary update`,
    );
    // Without the field (as before 0.5.0) it counts as not critical.
    delete ordinary.manifest.critical;
    expect((await check(site, ordinary.key.pubkey, 0, changelogWith(false))).critical).toBe(false);
    // Nothing was downloaded for the two that failed.
    expect(downloads(site)).toBe(NAMES.length + 2); // and the APK with its sums
    // A CHANGELOG without this version's section: not compared.
    expect((await check(site, ordinary.key.pubkey, 0, "# Changelog\n")).critical).toBe(false);
  });

  it("a required release passes when its CHANGELOG section says so, and is critical too", async () => {
    const site = await serve();
    const { key, manifest } = release(site, testKey(), true, true);
    expect(manifest.required).toBe(true);
    expect(manifest.critical).toBe(true);
    const lines: string[] = [];
    const result = await checkPublishedUpdate({
      endpoint: `${site.origin}${LATEST}`,
      version: VERSION,
      pubkey: key.pubkey,
      changelog: changelogWith(true, true),
      retryFor: 0,
      log: (line: string) => lines.push(line),
    });
    expect(result.required).toBe(true);
    expect(result.critical).toBe(true);
    expect(lines).toContain(
      "  required: yes (copies from 0.7.0 cannot be used until it is installed, once they have checked it is genuine)",
    );
    expect(lines).toContain(`  the critical flag matches the CHANGELOG section of ${VERSION}`);
    expect(lines).toContain(`  the required flag matches the CHANGELOG section of ${VERSION}`);
    // Every file is still checked as for any release.
    expect(result.files).toHaveLength(NAMES.length);
  });

  it("fails when latest.json's required flag does not match the CHANGELOG, is missing, or comes without critical", async () => {
    const site = await serve();
    const marked = release(site, testKey(), true, true);
    // Critical in the CHANGELOG, but not required: the required flag is wrong.
    await expect(check(site, marked.key.pubkey, 0, changelogWith(true))).rejects.toThrow(
      `latest.json marks ${VERSION} required, but its CHANGELOG section has no "### Required": copies from 0.7.0 would be stopped until they update`,
    );
    // Not marked at all: the critical flag is wrong first.
    await expect(check(site, marked.key.pubkey, 0, changelogWith(false))).rejects.toThrow(
      `latest.json marks ${VERSION} critical, but its CHANGELOG section has no "### Critical" (nor "### Required")`,
    );
    // Required but not critical: copies before 0.7.0 would not ask at every start.
    marked.manifest.critical = false;
    await expect(check(site, marked.key.pubkey, 0, null)).rejects.toThrow(
      `latest.json marks ${VERSION} required but not critical: copies before 0.7.0 would show it as an ordinary update`,
    );

    const critical = release(site, testKey(), true, false);
    await expect(check(site, critical.key.pubkey, 0, changelogWith(true, true))).rejects.toThrow(
      `the CHANGELOG section of ${VERSION} has "### Required", but latest.json does not mark it required: copies from 0.7.0 can go on without it`,
    );
    const ordinary = release(site, testKey(), false, false);
    await expect(check(site, ordinary.key.pubkey, 0, changelogWith(true, true))).rejects.toThrow(
      `the CHANGELOG section of ${VERSION} has "### Required", but latest.json does not mark it critical: installed copies show it as an ordinary update`,
    );
    // Since 0.7.0 the release workflow always writes the field.
    delete ordinary.manifest.required;
    await expect(check(site, ordinary.key.pubkey, 0, changelogWith(false))).rejects.toThrow(
      "latest.json has no required field (true or false): it was not written by the release workflow's manifest job",
    );
    // Nothing was downloaded for any of them.
    expect(downloads(site)).toBe(0);
    // A CHANGELOG without this version's section: not compared.
    ordinary.manifest.required = false;
    expect((await check(site, ordinary.key.pubkey, 0, "# Changelog\n")).required).toBe(false);
  });

  it("checks the app's own endpoint: GitHub's latest release, whose files are in the tag's folder", () => {
    const conf = JSON.parse(readFileSync(`${process.cwd()}/src-tauri/tauri.conf.json`, "utf8"));
    expect(releaseDownloadBase(conf.plugins.updater.endpoints[0], "0.3.0")).toBe(
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v0.3.0/",
    );
    expect(() => releaseDownloadBase("https://example.com/updates/latest.json", "0.3.0")).toThrow(
      "is not a latest-release address",
    );
  });

  it("the command prints a summary and exits 0, or names the problem and exits 1", async () => {
    const site = await serve();
    const { key } = release(site);
    const run = () =>
      promisify(execFile)(process.execPath, [
        `${process.cwd()}/scripts/check-published-update.mjs`,
        "--tag",
        `v${VERSION}`,
        "--endpoint",
        `${site.origin}${LATEST}`,
        "--pubkey",
        key.pubkey,
        "--retry-for",
        "0",
      ]);

    const { stdout } = await run();
    expect(stdout).toContain(`${APPIMAGE}: `);
    expect(stdout).toContain("signature ok (version 0.3.1) -> linux-x86_64, linux-x86_64-appimage");
    expect(stdout.trimEnd().split("\n").at(-1)).toBe(
      "ok: installed copies can update to 0.3.1 (11 entries, 7 files)",
    );

    site.latest = () => ({ status: 404 });
    await expect(run()).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringMatching(/^check-published-update: latest\.json is not at .*HTTP 404/),
    });
  });

  it("the command compares the critical flag with the CHANGELOG it is given", async () => {
    const site = await serve();
    const { key } = release(site, testKey(), true);
    const dir = mkdtempSync(join(tmpdir(), "published-update-"));
    try {
      const run = (critical: boolean, required = false) => {
        const changelog = join(dir, `CHANGELOG-${critical}-${required}.md`);
        writeFileSync(changelog, changelogWith(critical, required));
        return promisify(execFile)(process.execPath, [
          `${process.cwd()}/scripts/check-published-update.mjs`,
          "--tag",
          `v${VERSION}`,
          "--endpoint",
          `${site.origin}${LATEST}`,
          "--pubkey",
          key.pubkey,
          "--changelog",
          changelog,
          "--retry-for",
          "0",
        ]);
      };
      const { stdout } = await run(true);
      expect(stdout).toContain("critical: yes");
      expect(stdout.trimEnd().split("\n").at(-1)).toBe(
        "ok: installed copies can update to 0.3.1 (11 entries, 7 files), marked critical",
      );
      await expect(run(false)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining("latest.json marks 0.3.1 critical, but its CHANGELOG section has no"),
      });
      await expect(run(true, true)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('has "### Required", but latest.json does not mark it required'),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the command says when a release is required", async () => {
    const site = await serve();
    const { key } = release(site, testKey(), true, true);
    const dir = mkdtempSync(join(tmpdir(), "published-update-"));
    try {
      const changelog = join(dir, "CHANGELOG.md");
      writeFileSync(changelog, changelogWith(true, true));
      const { stdout } = await promisify(execFile)(process.execPath, [
        `${process.cwd()}/scripts/check-published-update.mjs`,
        "--tag",
        `v${VERSION}`,
        "--endpoint",
        `${site.origin}${LATEST}`,
        "--pubkey",
        key.pubkey,
        "--changelog",
        changelog,
        "--retry-for",
        "0",
      ]);
      expect(stdout).toContain("required: yes");
      expect(stdout.trimEnd().split("\n").at(-1)).toBe(
        "ok: installed copies can update to 0.3.1 (11 entries, 7 files), marked required (and critical)",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
