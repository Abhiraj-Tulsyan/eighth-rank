/**
 * "Open it on GitHub instead": GitHub's own form filled in with what the
 * person wrote, for people with a GitHub account who want to add screenshots:
 * the bug-report form (.github/ISSUE_TEMPLATE/bug_report.yml) for "Report an
 * issue", the feature-request form (feature_request.yml) for "Request a
 * feature". Opened through src/lib/links.ts, which (with
 * src-tauri/src/links.rs) allows exactly these forms with exactly these fields.
 */
import { FEATURE_REQUEST_FORM, MAX_NEW_ISSUE_URL, NEW_ISSUE_FORM } from "@/lib/links";
import type { UserReportApp, UserReportKind } from "./userReports";

export { FEATURE_REQUEST_FORM, MAX_NEW_ISSUE_URL, NEW_ISSUE_FORM };
/** The limits of a report, in characters (Unicode code points), as Rust and the relay count them. */
export const MAX_TITLE = 100;
export const MAX_DESCRIPTION = 2000;

const SYSTEMS: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
};

/** Characters as the limits count them: code points, so 🙂 is one (not two UTF-16 units). */
export function characters(text: string): number {
  return [...text].length;
}

/** `text` with each half of a broken surrogate pair replaced by U+FFFD (they cannot be sent). */
export function wellFormed(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const next = text.charCodeAt(i + 1);
    if (c >= 0xd800 && c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      out += text.slice(i, i + 2);
      i++;
    } else if (c >= 0xd800 && c <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[i];
    }
  }
  return out;
}

/** A query value: only letters, digits and `-._~` stay; everything else is `%XX` (UTF-8). */
export function encodeValue(text: string): string {
  return encodeURIComponent(wellFormed(text)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** "8th Rank 0.6.0 · Windows · x86_64": what is sent with the person's words. */
export function aboutLine(about: UserReportApp): string {
  return `8th Rank ${about.version} · ${SYSTEMS[about.os] ?? about.os} · ${about.arch}`;
}

/**
 * The form filled in with the title, the description and what the app knows.
 * The bug-report form: the title, what happened (with the line of what the
 * app adds), the version and the system. The feature-request form, which has
 * no version or system: the idea as the title and as "Your idea", and what it
 * would help to do (with that line) as "What would it help you do?".
 * When it would be longer than MAX_NEW_ISSUE_URL, the description is cut (at
 * a whole character) and ends with "…"; `shortened` says so.
 */
export function newIssueUrl(
  title: string,
  description: string,
  about: UserReportApp | null,
  kind: UserReportKind = "issue",
): { url: string; shortened: boolean } {
  const head = [...wellFormed(title.trim())].slice(0, MAX_TITLE).join("");
  const words = [...wellFormed(description.trim())];
  const version = about?.version ?? "";
  const os = about?.os === "android" ? "Other" : ((about && SYSTEMS[about.os]) ?? "Other");
  const url = (text: string) => {
    const what = [text, about ? aboutLine(about) : ""].filter(Boolean).join("\n\n");
    if (kind === "feature") {
      return (
        `${FEATURE_REQUEST_FORM}&title=${encodeValue(head)}&problem=${encodeValue(what)}` +
        `&idea=${encodeValue(head)}`
      );
    }
    return (
      `${NEW_ISSUE_FORM}&title=${encodeValue(head)}&what=${encodeValue(what)}` +
      `&version=${encodeValue(version)}&os=${encodeValue(os)}`
    );
  };
  const whole = url(words.join(""));
  if (whole.length <= MAX_NEW_ISSUE_URL) return { url: whole, shortened: false };
  // The most characters that fit, with "…" after them.
  let fit = 0;
  let over = words.length;
  while (over - fit > 1) {
    const mid = Math.floor((fit + over) / 2);
    if (url(`${words.slice(0, mid).join("")}…`).length <= MAX_NEW_ISSUE_URL) fit = mid;
    else over = mid;
  }
  return { url: url(`${words.slice(0, fit).join("")}…`), shortened: true };
}
