/**
 * The release's update manifest and signature check (scripts/lib/updater-manifest.mjs).
 * The fixture signature was made by `tauri signer sign --app-version 0.3.1`
 * (Tauri CLI 2.13) with a throwaway key made for this test, so the check is
 * tested against what the real signer writes.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildManifest,
  changelogSection,
  missingPlatforms,
  parsePublicKey,
  platformsFor,
  RELEASE_PLATFORMS,
  verifyUpdate,
} from "./updater-manifest.mjs";

const CLI_PUBKEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDhDREU2NEZCREQyRTI5QjgKUldTNEtTN2QrMlRlakwrWE9jUnlhMERibE9QRE1FYXcxenpkcHY4cFdmcjR6RHJpM3RObEFwa2gK";
const CLI_SIGNATURE =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTNEtTN2QrMlRlaks1dmVFNnhUVUtxVDdkQkxzT3hqK1dGdGFna05mZzBlcnpPTXgyelhjemJaMllSTGdMT1VFRTR2WnJlQVQwS3VqQlR4QjRKNGxmN3V6Skw1Z1ZNSUF3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2OTUwMDcxCWZpbGU6aGVsbG8udHh0CXZlcnNpb246MC4zLjEKUXFzSWhWUEhDc0xUN1Q5OWZ6UWpzZkRwTVRyR2o4cmVVTlkrZjBkVUR4akFxb0JneEdkU0p0bWdJVVd1YllxMjhDWmFJQXg1L0dtVnpwbEhpWTB5RFE9PQo=";
const SIGNED = Buffer.from("hello\n");

/** A minisign key pair made here, signing like `tauri signer sign` (or the old unhashed way). */
function testKey(keyNum = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  const pubkey = Buffer.from(
    `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), keyNum, raw]).toString("base64")}\n`,
  ).toString("base64");
  const signFile = (bytes: Buffer, comment: string, algorithm: "ED" | "Ed" = "ED") => {
    const message = algorithm === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
    const signature = sign(null, message, privateKey);
    const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
    const box = `untrusted comment: signature\n${Buffer.concat([Buffer.from(algorithm), keyNum, signature]).toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`;
    return Buffer.from(box).toString("base64");
  };
  return { pubkey, signFile };
}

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
