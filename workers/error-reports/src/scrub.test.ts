/**
 * The relay's second scrub (docs/error-reports.md: no names, file paths outside
 * the app or identifiers), with the app's placeholders. What must stay is what
 * a developer needs: paths into the sources, names, addresses, file names.
 */

import { expect, test } from "vitest";
import { scrub } from "./scrub";

test.each([
  // Home folders: the whole path goes, unless it leads into sources.
  ["/home/alice/notes.txt", "<path>"],
  ["at f (/home/alice/dev/eighth-rank/src/features/x.ts:1:2)", "at f (src/features/x.ts:1:2)"],
  ["/Users/bob/Library/Caches/x", "<path>"],
  ["/users/bob/x", "<path>"],
  ["/media/erin/USB/8thRank.AppImage", "<path>"],
  ["/root/.config/x", "<path>"],
  ["/rootfs/x", "/rootfs/x"],
  ["C:\\Users\\Carol Smith\\Documents\\game.pgn", "<path>"],
  ["C:/Users/carol/AppData/x", "<path>"],
  ["c:\\\\users\\\\carol\\\\x", "<path>"],
  ["/mnt/c/Users/carol/x", "/mnt/c<path>"],
  ["D:\\Users\\x\\proj\\src-tauri\\src\\lib.rs:10:5", "src-tauri/src/lib.rs:10:5"],
  ["/root/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/tokio-1.40.0/src/rt.rs:5:1", "src/rt.rs:5:1"],
  // E-mail addresses; a package@version is not one.
  ["write to dave.smith+chess@mail.example.org failed", "write to <e-mail> failed"],
  ["node_modules/@tauri-apps/api@2.13.0/core.js", "node_modules/@tauri-apps/api@2.13.0/core.js"],
  // Tokens, hashes, UUIDs.
  ["token ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 refused", "token <token> refused"],
  ["sha 0123456789abcdef0123456789abcdef01234567", "sha <token>"],
  ["id 123e4567-e89b-12d3-a456-426614174000", "id <token>"],
  [
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.x",
    "Bearer eyJhbGciOiJIUzI1NiJ9.<token>.x",
  ],
  // What stays.
  [
    "at handleEngineOutputForAnalysisSessionManager (src/x.ts:1:2)",
    "at handleEngineOutputForAnalysisSessionManager (src/x.ts:1:2)",
  ],
  [
    "at f (assets/PersonalPuzzleReviewOverlay-DkF3a9xZ.js:1:2)",
    "at f (assets/PersonalPuzzleReviewOverlay-DkF3a9xZ.js:1:2)",
  ],
  [
    "https://github.com/example-owner/eighth-rank/releases/download/v0.3.1/latest.json: 404",
    "https://github.com/example-owner/eighth-rank/releases/download/v0.3.1/latest.json: 404",
  ],
  ["fingerprint 3f9a1c0b7d2e4a68", "fingerprint 3f9a1c0b7d2e4a68"],
  [
    "~/x and <path> and <e-mail> stay as the app left them",
    "~/x and <path> and <e-mail> stay as the app left them",
  ],
])("%s → %s", (text, expected) => {
  expect(scrub(text)).toBe(expected);
});
