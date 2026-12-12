/**
 * The Credits page's facts. Each licence named is checked against what the
 * piece itself states where the repository has it (a package's licence field,
 * the engines lock file, the voice setup), and every link on the page is one
 * the app may open (src/lib/links.ts and src-tauri/src/links.rs alike).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACK_PARTS } from "@/features/blindfold/VoiceSetup";
import { CREDIT_PAGES, isAllowedLink } from "@/lib/links";
import { CREDIT_GROUPS, type Credit, creditLinks, LICENCES } from "./credits";
import libraries from "./libraries.json";

const root = join(__dirname, "..", "..", "..");
const read = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const packageLicence = (name: string) =>
  (JSON.parse(read("node_modules", ...name.split("/"), "package.json")) as { license: string }).license;

const all: Credit[] = CREDIT_GROUPS.flatMap((g) => g.credits);
const credit = (name: string) => {
  const found = all.find((c) => c.name === name);
  if (!found) throw new Error(`no credit for ${name}`);
  return found;
};

describe("the credits", () => {
  it("each say what the piece is used for, where it comes from and its licence", () => {
    expect(all.length).toBeGreaterThan(15);
    for (const c of all) {
      expect(c.usedFor, c.name).not.toBe("");
      expect(c.source.url, c.name).toMatch(/^https:\/\//);
      expect(c.licence.name, c.name).not.toBe("");
    }
    expect(new Set(all.map((c) => c.name)).size).toBe(all.length);
  });

  it("name the licences the pieces themselves state", () => {
    expect(credit("chessground").licence).toBe(LICENCES.gpl3Later);
    expect(packageLicence("@lichess-org/chessground")).toBe("GPL-3.0-or-later");
    expect(credit("chessops").licence).toBe(LICENCES.gpl3Later);
    expect(packageLicence("chessops")).toBe("GPL-3.0-or-later");
    for (const [name, pkg] of [
      ["React", "react"],
      ["Mantine", "@mantine/core"],
      ["Tabler Icons", "@tabler/icons-react"],
    ] as const) {
      expect(credit(name).licence, name).toBe(LICENCES.mit);
      expect(packageLicence(pkg), pkg).toBe("MIT");
    }
    expect(packageLicence("@tauri-apps/api")).toBe("Apache-2.0 OR MIT");
    expect(credit("Tauri").licence).toBe(LICENCES.mitOrApache2);

    const engines = JSON.parse(read("scripts", "engines.lock.json")) as {
      stockfish: { version: string; licence: string };
    };
    expect(credit(`Stockfish ${engines.stockfish.version}`).licence.name).toBe(engines.stockfish.licence);

    // The voice setup names the models and their licence when it offers the download.
    expect(PACK_PARTS.speaking).toContain("Kokoro 82M");
    expect(PACK_PARTS.speaking).toContain("Apache-2.0");
    expect(credit("Kokoro 82M, the “Heart” voice").licence).toBe(LICENCES.apache2);
    expect(PACK_PARTS.listening).toContain("Cohere Transcribe 2.0 Nano, Apache-2.0");
    expect(credit("Cohere Transcribe 2.0 Nano").licence).toBe(LICENCES.apache2);
    const espeak = libraries.rust.find(([name]) => name === "espeak-ng");
    expect(espeak?.[2]).toBe("GPL-3.0-or-later");
    expect(credit("eSpeak NG (espeak-ng-rs)").licence).toBe(LICENCES.gpl3Later);

    // Voice calls: each crate's own licence field (libraries.json, from Cargo.lock), and the
    // Opus library itself, built from the source opusic-sys bundles (its COPYING: BSD-3-Clause).
    const crateLicence = (name: string) => libraries.rust.find(([n]) => n === name)?.[2];
    expect(crateLicence("opusic-sys")).toBe("BSD-3-Clause");
    expect(credit("Opus (libopus 1.6.1)").licence).toBe(LICENCES.bsd3);
    expect(crateLicence("str0m")).toBe("MIT OR Apache-2.0");
    expect(credit("str0m").licence).toBe(LICENCES.mitOrApache2);
    expect(crateLicence("sframe")).toBe("MIT/Apache-2.0");
    expect(credit("sframe").licence).toBe(LICENCES.mitOrApache2);
    expect(crateLicence("cpal")).toBe("Apache-2.0");
    expect(credit("cpal").licence).toBe(LICENCES.apache2);
    expect(crateLicence("sonora")).toBe("BSD-3-Clause");
    expect(credit("sonora").licence).toBe(LICENCES.bsd3);
    expect(crateLicence("pulseaudio")).toBe("MIT");
    expect(credit("pulseaudio (pulseaudio-rs)").licence).toBe(LICENCES.mit);
    // A service the calls pass through: nothing of it is shipped, so no licence text to link.
    expect(credit("Cloudflare Realtime").licence.url).toBeUndefined();

    // The data files (src/features/learn/data/README.md).
    const data = read("src", "features", "learn", "data", "README.md");
    expect(data).toContain("Licence: **CC0 1.0**");
    expect(credit("Lichess puzzle database").licence).toBe(LICENCES.cc0);
    expect(credit("Lichess chess-openings").licence).toBe(LICENCES.cc0);
    expect(data).toContain("Creative Commons Attribution-ShareAlike 4.0");
  });

  it("credit the lichess broadcasts as CC BY-SA 4.0 asks: source, licence link, what was changed, the same licence", () => {
    const broadcasts = credit("lichess.org broadcasts");
    expect(broadcasts.source.url).toBe("https://lichess.org/broadcast");
    expect(broadcasts.licence).toEqual({
      name: "CC BY-SA 4.0",
      url: "https://creativecommons.org/licenses/by-sa/4.0/",
    });
    expect(broadcasts.usedFor).toMatch(
      /2026 World Championship match.*World Rapid and World Blitz 2024 and 2025/,
    );
    expect(broadcasts.note).toMatch(/^Changed: only the moves and basic headers are kept/);
    expect(broadcasts.note).toContain(
      "moves recorded after a dead position (where the Laws end the game) are cut",
    );
    expect(broadcasts.note).toContain("Otherwise the moves and results are not changed.");
    expect(broadcasts.note).toContain("8th Rank's copy of these games is also under CC BY-SA 4.0.");
  });

  it("link only to pages the app opens: exactly the list in links.ts and in links.rs", () => {
    expect(creditLinks()).toEqual([...CREDIT_PAGES]);
    for (const url of creditLinks()) expect(isAllowedLink(url), url).toBe(true);
    const rust = read("src-tauri", "src", "links.rs");
    const list = /pub const CREDIT_PAGES: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
    const urls = [...(list?.[2] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(urls).toEqual([...CREDIT_PAGES]);
    expect(Number(list?.[1])).toBe(CREDIT_PAGES.length);
  });
});

describe("the list of all libraries (scripts/credits-libraries.mjs)", () => {
  it("has every Rust crate and JavaScript package with its version and licence", () => {
    expect(libraries.rust.length).toBeGreaterThan(300);
    expect(libraries.javascript.length).toBeGreaterThan(20);
    for (const row of [...libraries.rust, ...libraries.javascript]) {
      expect(row).toHaveLength(3);
      for (const field of row) expect(field).not.toBe("");
    }
    const js = new Map(libraries.javascript.map(([name, version, licence]) => [name, { version, licence }]));
    const top = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    // Every package the window depends on is listed, at the version installed.
    for (const [name, version] of Object.entries(top.dependencies))
      expect(js.get(name)?.version, name).toBe(version);
    expect(js.get("chessops")?.licence).toBe("GPL-3.0-or-later");
    const rust = new Set(libraries.rust.map(([name]) => name));
    for (const name of [
      "tauri",
      "rusqlite",
      "ort",
      "espeak-ng",
      "str0m",
      "sframe",
      "opus",
      "cpal",
      "sonora",
      "pulseaudio",
    ])
      expect(rust.has(name), name).toBe(true);
  });
});
