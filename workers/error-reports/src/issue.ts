/**
 * The issue a report becomes (docs/error-reports.md, "The issue").
 *
 * Report text can never ping anyone, link an issue or change the page: the
 * message and the stack are shown in fenced code blocks whose fence is longer
 * than any run of backticks inside (CommonMark 0.31, 4.5: a closing fence is
 * at least as long as the opening one), where GitHub makes no mentions or
 * links; the other values are short checked words, shown as code; the title,
 * where code does not help, gets a zero-width joiner after `@`, `#` and `GH-`.
 */

import type { Report } from "./report";

export const LABEL = "error report";
export const TEST_LABEL = "test";

const COUNTS_START = "<!-- counts:start -->";
const COUNTS_END = "<!-- counts:end -->";
/** Rows of the counts table; later versions and systems are counted in one last "other" row. */
export const MAX_COUNT_ROWS = 50;

const ZWJ = "‍";

/** `@name`, `#123` and `GH-123` with a zero-width joiner inside: no mention, no link. */
export function neutralise(text: string): string {
  return text.replace(/@(?=[a-z0-9])|#(?=\d)|\bgh-(?=\d)/gi, (m) => m + ZWJ);
}

/** `text` in a fenced code block it cannot leave. */
export function codeBlock(text: string): string {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text.replace(/\r\n?/g, "\n")}\n${fence}`;
}

const code = (value: string) => `\`${value}\``;

export function issueTitle(report: Report): string {
  const message = [...report.error.message].slice(0, 80).join("");
  return neutralise(`${report.error.kind} in ${report.error.module}: ${message}`);
}

export function issueLabels(report: Report): string[] {
  return report.test ? [LABEL, TEST_LABEL] : [LABEL];
}

interface Row {
  version: string;
  os: string;
  count: number;
}

function countsSection(rows: Row[]): string {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return [
    COUNTS_START,
    "| Version | System | Reports |",
    "|---|---|---|",
    ...rows.map((row) => `| ${code(row.version)} | ${code(row.os)} | ${row.count} |`),
    "",
    `Reported ${total} ${total === 1 ? "time" : "times"} in all.`,
    COUNTS_END,
  ].join("\n");
}

function parseRows(section: string): Row[] {
  const rows: Row[] = [];
  for (const line of section.split(/\r?\n/)) {
    const cells = /^\|\s*`([^`|]+)`\s*\|\s*`([^`|]+)`\s*\|\s*(\d+)\s*\|$/.exec(line.trim());
    if (cells?.[1] && cells[2] && cells[3])
      rows.push({ version: cells[1], os: cells[2], count: Number(cells[3]) });
  }
  return rows;
}

function addTo(rows: Row[], version: string, os: string): Row[] {
  const find = (v: string, o: string) => rows.find((row) => row.version === v && row.os === o);
  const key =
    find(version, os) || rows.length < MAX_COUNT_ROWS ? { version, os } : { version: "other", os: "other" };
  let row = find(key.version, key.os);
  if (!row) {
    row = { ...key, count: 0 };
    rows.push(row);
  }
  row.count += 1;
  return rows;
}

/** The issue's body with one more report of `version` on `os` in its counts table. */
export function countRepeat(body: string, version: string, os: string): string {
  const start = body.indexOf(COUNTS_START);
  const end = start < 0 ? -1 : body.indexOf(COUNTS_END, start);
  if (start < 0 || end < 0) {
    // Someone removed the table: start a new one at the end.
    return `${body}\n\n${countsSection(addTo([], version, os))}\n`;
  }
  const rows = addTo(parseRows(body.slice(start, end)), version, os);
  return body.slice(0, start) + countsSection(rows) + body.slice(end + COUNTS_END.length);
}

/**
 * The body of a new issue. The counts table comes before any report text, so
 * the first counts marker in the body is always the relay's own.
 */
export function issueBody(report: Report, repo: string, previousIssue?: number): string {
  const { app, error } = report;
  return [
    `<!-- fingerprint: ${error.fingerprint} -->`,
    `An error report sent by 8th Rank (what a report holds: [docs/error-reports.md](https://github.com/${repo}/blob/main/docs/error-reports.md)).`,
    ...(previousIssue === undefined
      ? []
      : [
          "",
          `This error was reported before in #${previousIssue}, which was closed; it has happened again.`,
        ]),
    "",
    "| | |",
    "|---|---|",
    `| Error | ${code(error.kind)} in ${code(error.module)} |`,
    `| Version | ${code(app.version)} |`,
    `| System | ${code(app.os)} ${code(app.osVersion)}, ${code(app.arch)} |`,
    `| Installed as | ${code(app.installKind)} |`,
    "",
    "### How often",
    "",
    countsSection(addTo([], app.version, app.os)),
    "",
    "### Message",
    "",
    codeBlock(error.message),
    "",
    "### Stack",
    "",
    error.stack.trim() === "" ? "No stack trace." : codeBlock(error.stack),
    "",
  ].join("\n");
}
