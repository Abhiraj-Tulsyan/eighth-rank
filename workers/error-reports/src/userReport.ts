/**
 * A report a person writes in the app ("Report an issue", docs/error-reports.md),
 * its checks, and the public issue it becomes.
 */

import { TEST_LABEL } from "./issue";
import { plainMarkdown, plainTitle } from "./plain";
import { ARCH, check, type Fields, isString, isVersion, length, OS, oneOf, type Rule } from "./report";
import { scrub } from "./scrub";

/** The label of every issue a person sends from the app. */
export const USER_LABEL = "user report";
/** Characters (Unicode code points, as the app counts them). */
export const MAX_TITLE = 100;
export const MAX_DESCRIPTION = 2000;

export interface UserReport {
  schema: 1;
  app: {
    version: string;
    os: (typeof OS)[number];
    arch: (typeof ARCH)[number];
  };
  title: string;
  description: string;
  test: boolean;
}

/**
 * A character that hides or changes how text around it looks: control
 * characters (but tab and line breaks where `lines` allows them), the
 * direction overrides and isolates (U+202A–U+202E, U+2066–U+2069), and half
 * of a broken surrogate pair. The app removes these before sending.
 */
function hasHidden(text: string, lines: boolean): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (lines && (ch === "\t" || ch === "\n" || ch === "\r")) continue;
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069) ||
      (c >= 0xd800 && c <= 0xdfff)
    )
      return true;
  }
  return false;
}

/** Text the person wrote: not blank, at most `max` characters, nothing hidden. */
const written =
  (max: number, lines: boolean): Rule =>
  (v) =>
    isString(v) && v.trim() !== "" && length(v) <= max && !hasHidden(v, lines);

const USER_REPORT: Fields = {
  schema: (v) => v === 1,
  app: {
    version: isVersion,
    os: oneOf(OS),
    arch: oneOf(ARCH),
  },
  title: written(MAX_TITLE, false),
  description: written(MAX_DESCRIPTION, true),
  test: (v) => typeof v === "boolean",
};

/** A valid user report, or why it is not one. */
export function validateUserReport(data: unknown): { report: UserReport } | { error: string } {
  const problem = check(data, USER_REPORT, "");
  if (problem !== null) return { error: problem };
  const report = data as Omit<UserReport, "test"> & { test?: boolean };
  return { report: { ...report, test: report.test === true } };
}

export function userIssueTitle(report: UserReport): string {
  return plainTitle(scrub(report.title));
}

export function userIssueLabels(report: UserReport): string[] {
  return report.test ? [USER_LABEL, TEST_LABEL] : [USER_LABEL];
}

const code = (value: string) => `\`${value}\``;

/**
 * The issue's body: the person's words as plain text (with e-mail addresses,
 * home-folder paths and key-like codes removed, as in error reports), then
 * what the app added.
 */
export function userIssueBody(report: UserReport, repo: string): string {
  const { app } = report;
  return [
    plainMarkdown(scrub(report.description)),
    "",
    "---",
    "",
    "| Version | System | Processor |",
    "|---|---|---|",
    `| ${code(app.version)} | ${code(app.os)} | ${code(app.arch)} |`,
    "",
    `Sent from 8th Rank's **Report an issue** button ([what it sends](https://github.com/${repo}/blob/main/docs/error-reports.md#report-an-issue)).`,
    "",
  ].join("\n");
}
