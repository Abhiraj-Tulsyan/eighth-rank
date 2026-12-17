import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it } from "vitest";
import {
  ERROR_REPORTS_DOC_URL,
  FEATURE_REQUEST_FORM,
  isAllowedLink,
  NEW_ISSUE_FORM,
  openLink,
  RELEASES_URL,
  releasePage,
  SUPPORT_URL,
  setLinkOpener,
} from "./links";

describe("links that open in the browser", () => {
  it("are the Releases page, a version's page, the Support page, error-report pages, the filled-in new-issue form and the credit pages, nothing else", () => {
    expect(isAllowedLink("https://8thrank.app/privacy/untrusted")).toBe(false);
    for (const allowed of [
      RELEASES_URL,
      `${RELEASES_URL}/latest`,
      releasePage("0.3.0"),
      releasePage("0.10.12"),
      releasePage("1.0.0-beta.2"),
      SUPPORT_URL,
      "https://8thrank.app/privacy/",
      ERROR_REPORTS_DOC_URL,
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123",
      // Report an issue and Request a feature → "Open it on GitHub instead"
      // (src/features/report/newIssueUrl.test.ts has the rest).
      `${NEW_ISSUE_FORM}&title=Clock&what=Runs%20on&version=0.6.0&os=Linux`,
      `${FEATURE_REQUEST_FORM}&title=Clock&problem=Practise&idea=Clock`,
      // The Credits page's sources and licences (src/features/credits/credits.test.ts checks them all).
      "https://creativecommons.org/licenses/by-sa/4.0/",
      "https://lichess.org/broadcast",
    ]) {
      expect(isAllowedLink(allowed), allowed).toBe(true);
    }
    for (const refused of [
      "https://github.com/Abhiraj-Tulsyan/eighth-rank",
      `${RELEASES_URL}/`,
      `${RELEASES_URL}?q=1`,
      `${RELEASES_URL}/download/v0.3.0/setup.exe`,
      `${releasePage("0.3.0")}/x`,
      `${releasePage("0.3.0")}#notes`,
      `${RELEASES_URL}/tag/vx`,
      `${RELEASES_URL}/tag/v1.0.0-a..b`,
      "http://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
      `${SUPPORT_URL}/extra`,
      "https://buymeacoffee.com/someone_else",
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues",
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new",
      FEATURE_REQUEST_FORM,
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12x",
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/12/edit",
      "https://github.com/Abhiraj-Tulsyan/other/issues/12",
      "https://evil.example/",
      // Only the exact credit pages, no other page of their sites.
      "https://creativecommons.org/licenses/by-sa/4.0/legalcode",
      "https://lichess.org/broadcast/x",
      "https://lichess.org/",
      "https://stockfishchess.org/../x",
      "javascript:alert(1)",
      "file:///etc/passwd",
    ]) {
      expect(isAllowedLink(refused), refused).toBe(false);
    }
  });

  it("go to the browser through the app's open_link command, with the address only", async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      return null;
    });
    await openLink(SUPPORT_URL);
    expect(calls).toEqual([{ cmd: "open_link", args: { url: SUPPORT_URL } }]);
  });

  it("a browser that could not be opened is an error, not a silent success", async () => {
    mockIPC(() => {
      throw new Error("the browser could not be opened (xdg-open ended with exit status: 4)");
    });
    await expect(openLink(SUPPORT_URL)).rejects.toThrow("the browser could not be opened");
  });

  it("anything else is refused before the browser is asked", async () => {
    const opened: string[] = [];
    setLinkOpener(async (url) => void opened.push(url));
    await expect(openLink("https://evil.example/")).rejects.toThrow(
      "8th Rank does not open https://evil.example/",
    );
    expect(opened).toEqual([]);
    await openLink(RELEASES_URL);
    expect(opened).toEqual([RELEASES_URL]);
  });
});
