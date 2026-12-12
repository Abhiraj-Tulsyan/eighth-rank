/**
 * The release's update manifest and signature check (scripts/lib/updater-manifest.mjs).
 * The fixture signature was made by `tauri signer sign --app-version 0.3.1`
 * (Tauri CLI 2.13) with a throwaway key made for this test, so the check is
 * tested against what the real signer writes.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { testKey } from "./minisign-test-key";
import {
  buildManifest,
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

const CLI_PUBKEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDhDREU2NEZCREQyRTI5QjgKUldTNEtTN2QrMlRlakwrWE9jUnlhMERibE9QRE1FYXcxenpkcHY4cFdmcjR6RHJpM3RObEFwa2gK";
const CLI_SIGNATURE =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTNEtTN2QrMlRlaks1dmVFNnhUVUtxVDdkQkxzT3hqK1dGdGFna05mZzBlcnpPTXgyelhjemJaMllSTGdMT1VFRTR2WnJlQVQwS3VqQlR4QjRKNGxmN3V6Skw1Z1ZNSUF3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2OTUwMDcxCWZpbGU6aGVsbG8udHh0CXZlcnNpb246MC4zLjEKUXFzSWhWUEhDc0xUN1Q5OWZ6UWpzZkRwTVRyR2o4cmVVTlkrZjBkVUR4akFxb0JneEdkU0p0bWdJVVd1YllxMjhDWmFJQXg1L0dtVnpwbEhpWTB5RFE9PQo=";
const SIGNED = Buffer.from("hello\n");

describe("update signatures", () => {
  it("accept what the Tauri signer wrote, for the version it was signed for", () => {
    expect(parsePublicKey(CLI_PUBKEY).keyId).toBe("8CDE64FBDD2E29B8");
    const sig = verifyUpdate(SIGNED, CLI_SIGNATURE, CLI_PUBKEY, "0.3.1");
    expect(sig.version).toBe("0.3.1");
    expect(sig.trustedComment).toContain("file:hello.txt");
  });

  it("refuse a changed file, another version, and another key", () => {
    expect(() => verifyUpdate(Buffer.from("hello!\n"), CLI_SIGNATURE, CLI_PUBKEY)).toThrow(
      "the signature does not match the file",
    );
    expect(() => verifyUpdate(SIGNED, CLI_SIGNATURE, CLI_PUBKEY, "0.3.2")).toThrow(
      "signed for version 0.3.1, expected 0.3.2",
    );
    const other = testKey();
    expect(() => verifyUpdate(SIGNED, CLI_SIGNATURE, other.pubkey)).toThrow("signed by another key");
  });

  it("refuse a signature whose trusted comment was edited", () => {
    const key = testKey();
    const good = key.signFile(SIGNED, "timestamp:1\tfile:x\tversion:0.3.0");
    expect(verifyUpdate(SIGNED, good, key.pubkey, "0.3.0").version).toBe("0.3.0");
    const edited = Buffer.from(
      Buffer.from(good, "base64").toString().replace("version:0.3.0", "version:9.9.9"),
    ).toString("base64");
    expect(() => verifyUpdate(SIGNED, edited, key.pubkey)).toThrow("the signature's comment was changed");
  });

  it("accept the older unhashed form too, and refuse a signature without a version when one is required", () => {
    const key = testKey();
    const legacy = key.signFile(SIGNED, "timestamp:1", "Ed");
    expect(verifyUpdate(SIGNED, legacy, key.pubkey).version).toBeNull();
    expect(() => verifyUpdate(SIGNED, legacy, key.pubkey, "0.3.0")).toThrow("signed for version (none)");
  });

  it("refuse things that are not keys or signatures", () => {
    expect(() => parsePublicKey(Buffer.from("hello").toString("base64"))).toThrow(
      "not a minisign public key",
    );
    expect(() => verifyUpdate(SIGNED, Buffer.from("nope").toString("base64"), CLI_PUBKEY)).toThrow(
      "not a minisign signature",
    );
  });

  it("the key the app trusts is the release key", async () => {
    const { readFileSync } = await import("node:fs");
    const conf = JSON.parse(readFileSync(`${process.cwd()}/src-tauri/tauri.conf.json`, "utf8"));
    expect(parsePublicKey(conf.plugins.updater.pubkey).keyId).toBe("09E7079A1A4ADDA3");
  });
});

describe("latest.json", () => {
  // The files of the v0.1.0 release, as GitHub lists them.
  const RELEASE_FILES = [
    "8th.Rank-0.1.0-1.x86_64.rpm",
    "8th.Rank_0.1.0_aarch64.app.tar.gz",
    "8th.Rank_0.1.0_aarch64.dmg",
    "8th.Rank_0.1.0_amd64.AppImage",
    "8th.Rank_0.1.0_amd64.deb",
    "8th.Rank_0.1.0_x64-setup.exe",
    "8th.Rank_0.1.0_x64.app.tar.gz",
    "8th.Rank_0.1.0_x64.dmg",
    "8th.Rank_0.1.0_x64_en-US.msi",
    "SHA256SUMS.txt",
  ];

  it("maps each release file to the entries Tauri's updater looks up", () => {
    expect(Object.fromEntries(RELEASE_FILES.map((name) => [name, platformsFor(name)]))).toEqual({
      "8th.Rank-0.1.0-1.x86_64.rpm": ["linux-x86_64-rpm"],
      "8th.Rank_0.1.0_aarch64.app.tar.gz": ["darwin-aarch64", "darwin-aarch64-app"],
      "8th.Rank_0.1.0_aarch64.dmg": [],
      "8th.Rank_0.1.0_amd64.AppImage": ["linux-x86_64", "linux-x86_64-appimage"],
      "8th.Rank_0.1.0_amd64.deb": ["linux-x86_64-deb"],
      "8th.Rank_0.1.0_x64-setup.exe": ["windows-x86_64", "windows-x86_64-nsis"],
      "8th.Rank_0.1.0_x64.app.tar.gz": ["darwin-x86_64", "darwin-x86_64-app"],
      "8th.Rank_0.1.0_x64.dmg": [],
      "8th.Rank_0.1.0_x64_en-US.msi": ["windows-x86_64-msi"],
      "SHA256SUMS.txt": [],
    });
  });

  it("a release's files fill every entry; one missing build is reported", () => {
    const files = RELEASE_FILES.filter((n) => platformsFor(n).length > 0).map((name) => ({
      name,
      url: `https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v0.1.0/${name}`,
      signature: `sig of ${name}\n`,
    }));
    const manifest = buildManifest({
      version: "0.1.0",
      notes: "Notes.",
      pubDate: "2026-12-10T00:00:00Z",
      files,
    });
    expect(missingPlatforms(manifest, RELEASE_PLATFORMS)).toEqual([]);
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.notes).toBe("Notes.");
    expect(manifest.pub_date).toBe("2026-12-10T00:00:00Z");
    // Not critical unless said: the field is written either way.
    expect(manifest.critical).toBe(false);
    expect(manifest.platforms["windows-x86_64"]).toEqual({
      url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v0.1.0/8th.Rank_0.1.0_x64-setup.exe",
      signature: "sig of 8th.Rank_0.1.0_x64-setup.exe",
    });

    const withoutMac = buildManifest({
      version: "0.1.0",
      notes: null,
      pubDate: "x",
      files: files.filter((f) => !f.name.includes("aarch64")),
    });
    expect(missingPlatforms(withoutMac, RELEASE_PLATFORMS)).toEqual(["darwin-aarch64", "darwin-aarch64-app"]);
  });

  it("two files for one entry is an error", () => {
    const file = (name: string) => ({ name, url: name, signature: "s" });
    expect(() =>
      buildManifest({
        version: "1.0.0",
        notes: null,
        pubDate: "x",
        files: [file("a_amd64.AppImage"), file("b_amd64.AppImage")],
      }),
    ).toThrow("two update files for linux-x86_64");
  });

  it("the notes are the version's CHANGELOG section, with wrapped lines joined", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "## [0.3.0] — 2026-12-20",
      "",
      "### Added",
      "",
      "- **Updates** from inside the app: check,",
      "  download and install.",
      "  - Nested item,",
      "    wrapped.",
      "- Links.",
      "",
      "A paragraph",
      "on two lines.",
      "",
      "## [0.2.0] — 2026-12-11",
      "",
      "- Old.",
      "",
    ].join("\n");
    expect(changelogSection(changelog, "0.3.0")).toBe(
      [
        "### Added",
        "",
        "- **Updates** from inside the app: check, download and install.",
        "  - Nested item, wrapped.",
        "- Links.",
        "",
        "A paragraph on two lines.",
      ].join("\n"),
    );
    expect(changelogSection(changelog, "0.2.0")).toBe("- Old.");
    expect(changelogSection(changelog, "9.9.9")).toBeNull();
    expect(changelogSection("## [1.0.0]\n\n## [0.9.0]\n- x", "1.0.0")).toBeNull();
  });

  it("the real CHANGELOG gives notes for a released version", async () => {
    const { readFileSync } = await import("node:fs");
    const notes = changelogSection(readFileSync(`${process.cwd()}/CHANGELOG.md`, "utf8"), "0.3.0");
    expect(notes).toMatch(/^0\.2\.0 was not published on its own/);
    expect(notes).toContain("### Added (updates)\n\n- **Updates from inside the app**");
    expect(notes).toContain("### Added (Learn)\n\n- **Board vision**");
    expect(notes).not.toContain("## [0.1.0]");
  });
});

describe("critical updates", () => {
  const CHANGELOG = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "### Critical",
    "",
    "- Not released yet: does not count for any version.",
    "",
    "## [0.5.1] — 2026-12-20",
    "",
    "### Critical",
    "",
    "- Fixes a problem that could lose the games of the last day.",
    "",
    "### Fixed",
    "",
    "- Something small.",
    "",
    "## [0.5.0] — 2026-12-12",
    "",
    "### Added",
    "",
    "- Critical thinking drills.",
    "- ### Critical (quoted in an item, not a heading of its own)",
    "",
    "#### Critical",
    "",
    "### Critical fixes",
    "",
    "## [0.4.1] — 2026-12-11",
    "",
    "### Fixed",
    "",
    "- Old.",
    "",
  ].join("\n");

  it("a version is critical when its own CHANGELOG section has a ### Critical heading", () => {
    expect(CRITICAL_HEADING).toBe("### Critical");
    const critical = (version: string) => isCritical(changelogSection(CHANGELOG, version));
    expect(critical("0.5.1")).toBe(true);
    // Another version's heading, the word in an item, another level or other words: not critical.
    expect(critical("0.5.0")).toBe(false);
    expect(critical("0.4.1")).toBe(false);
    // No section (no notes): not critical.
    expect(critical("9.9.9")).toBe(false);
    expect(isCritical(null)).toBe(false);
    expect(isCritical("### Critical\r\n\r\n- Windows line ends.")).toBe(true);
    expect(isCritical("  ### Critical  ")).toBe(true);
  });

  it("latest.json says critical: true only when asked to", () => {
    const files = [{ name: "8th.Rank_0.5.1_amd64.AppImage", url: "https://x/a", signature: "s" }];
    const base = { version: "0.5.1", notes: null, pubDate: "2026-12-20T10:00:00Z", files };
    expect(buildManifest({ ...base, critical: true }).critical).toBe(true);
    expect(buildManifest({ ...base, critical: false }).critical).toBe(false);
    expect(buildManifest(base).critical).toBe(false);
    // Anything but true is not critical.
    expect(buildManifest({ ...base, critical: "yes" as unknown as boolean }).critical).toBe(false);
    // The fields sit with the version's other facts, before the platforms.
    expect(Object.keys(buildManifest(base))).toEqual([
      "version",
      "notes",
      "pub_date",
      "critical",
      "required",
      "platforms",
    ]);
  });

  describe("the release workflow's command", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    /** A folder with one signed update file and a CHANGELOG, as the release job has them. */
    function release(version: string, changelog: string) {
      const dir = mkdtempSync(join(tmpdir(), "updater-manifest-"));
      dirs.push(dir);
      const key = testKey();
      const name = `8th.Rank_${version}_amd64.AppImage`;
      const bytes = Buffer.from("the update\n");
      writeFileSync(join(dir, name), bytes);
      writeFileSync(
        join(dir, `${name}.sig`),
        key.signFile(bytes, `timestamp:1765372500\tfile:${name}\tversion:${version}`),
      );
      writeFileSync(join(dir, "CHANGELOG.md"), changelog);
      const out = join(dir, "latest.json");
      const run = () =>
        promisify(execFile)(process.execPath, [
          join(process.cwd(), "scripts", "updater-manifest.mjs"),
          "--dir",
          dir,
          "--version",
          version,
          "--base-url",
          `https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v${version}`,
          "--pubkey",
          key.pubkey,
          "--changelog",
          join(dir, "CHANGELOG.md"),
          "--out",
          out,
        ]);
      return { run, manifest: () => JSON.parse(readFileSync(out, "utf8")) };
    }

    it("marks a release critical from its CHANGELOG section, and says so", async () => {
      const critical = release("0.5.1", CHANGELOG);
      const { stdout } = await critical.run();
      expect(stdout).toContain('critical: yes (the CHANGELOG section has "### Critical")');
      expect(critical.manifest()).toMatchObject({
        version: "0.5.1",
        critical: true,
        platforms: { "linux-x86_64": { url: expect.stringContaining("8th.Rank_0.5.1_amd64.AppImage") } },
      });
      expect(critical.manifest().notes).toMatch(/^### Critical\n\n- Fixes a problem/);

      const ordinary = release("0.5.0", CHANGELOG);
      expect((await ordinary.run()).stdout).toContain("critical: no");
      expect(ordinary.manifest().critical).toBe(false);
    });
  });
});

describe("required updates", () => {
  const CHANGELOG = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "### Required",
    "",
    "- Not released yet: does not count for any version.",
    "",
    "## [0.7.1] — 2026-12-20",
    "",
    "### Required",
    "",
    "- Fixes a way to cheat in online games.",
    "",
    "### Fixed",
    "",
    "- Something small.",
    "",
    "## [0.7.0] — 2026-12-14",
    "",
    "### Critical",
    "",
    "- Critical, but not required.",
    "",
    "### Added",
    "",
    "- Required reading.",
    "- ### Required (quoted in an item, not a heading of its own)",
    "",
    "#### Required",
    "",
    "### Required fixes",
    "",
    "## [0.6.0] — 2026-12-12",
    "",
    "### Fixed",
    "",
    "- Old.",
    "",
  ].join("\n");
  const section = (version: string) => changelogSection(CHANGELOG, version);

  it("a version is required when its own CHANGELOG section has a ### Required heading, and is critical too", () => {
    expect(REQUIRED_HEADING).toBe("### Required");
    expect(isRequired(section("0.7.1"))).toBe(true);
    expect(isCritical(section("0.7.1"))).toBe(true);
    // Critical alone, the word in an item, another level or other words: not required.
    expect(isRequired(section("0.7.0"))).toBe(false);
    expect(isCritical(section("0.7.0"))).toBe(true);
    expect(isRequired(section("0.6.0"))).toBe(false);
    expect(isCritical(section("0.6.0"))).toBe(false);
    // No section (no notes): not required.
    expect(isRequired(section("9.9.9"))).toBe(false);
    expect(isRequired(null)).toBe(false);
    expect(isRequired("### Required\r\n\r\n- Windows line ends.")).toBe(true);
    expect(isRequired("  ### Required  ")).toBe(true);
  });

  it("latest.json says required: true only when asked to, and a required release is always critical", () => {
    const files = [{ name: "8th.Rank_0.7.1_amd64.AppImage", url: "https://x/a", signature: "s" }];
    const base = { version: "0.7.1", notes: null, pubDate: "2026-12-20T10:00:00Z", files };
    expect(buildManifest(base)).toMatchObject({ critical: false, required: false });
    expect(buildManifest({ ...base, required: true })).toMatchObject({ critical: true, required: true });
    expect(buildManifest({ ...base, critical: true, required: true })).toMatchObject({
      critical: true,
      required: true,
    });
    expect(buildManifest({ ...base, critical: true })).toMatchObject({ critical: true, required: false });
    // Anything but true is not required.
    expect(buildManifest({ ...base, required: "yes" as unknown as boolean })).toMatchObject({
      critical: false,
      required: false,
    });
  });

  describe("the release workflow's command", () => {
    const dirs: string[] = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    async function manifestFor(version: string) {
      const dir = mkdtempSync(join(tmpdir(), "updater-manifest-"));
      dirs.push(dir);
      const key = testKey();
      const name = `8th.Rank_${version}_amd64.AppImage`;
      const bytes = Buffer.from("the update\n");
      writeFileSync(join(dir, name), bytes);
      writeFileSync(
        join(dir, `${name}.sig`),
        key.signFile(bytes, `timestamp:1765372500\tfile:${name}\tversion:${version}`),
      );
      writeFileSync(join(dir, "CHANGELOG.md"), CHANGELOG);
      const out = join(dir, "latest.json");
      const { stdout } = await promisify(execFile)(process.execPath, [
        join(process.cwd(), "scripts", "updater-manifest.mjs"),
        "--dir",
        dir,
        "--version",
        version,
        "--base-url",
        `https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/download/v${version}`,
        "--pubkey",
        key.pubkey,
        "--changelog",
        join(dir, "CHANGELOG.md"),
        "--out",
        out,
      ]);
      return { stdout, manifest: JSON.parse(readFileSync(out, "utf8")) };
    }

    it("marks a release required (and critical) from its CHANGELOG section, and says so", async () => {
      const required = await manifestFor("0.7.1");
      expect(required.stdout).toContain('required: yes (the CHANGELOG section has "### Required")');
      expect(required.stdout).toContain('critical: yes (the CHANGELOG section has "### Required")');
      expect(required.manifest).toMatchObject({ version: "0.7.1", critical: true, required: true });
      expect(required.manifest.notes).toMatch(/^### Required\n\n- Fixes a way to cheat/);

      const critical = await manifestFor("0.7.0");
      expect(critical.stdout).toContain("required: no");
      expect(critical.stdout).toContain('critical: yes (the CHANGELOG section has "### Critical")');
      expect(critical.manifest).toMatchObject({ critical: true, required: false });

      const ordinary = await manifestFor("0.6.0");
      expect(ordinary.stdout).toContain("required: no");
      expect(ordinary.stdout).toContain("critical: no");
      expect(ordinary.manifest).toMatchObject({ critical: false, required: false });
    });
  });
});
