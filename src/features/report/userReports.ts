/**
 * "Report an issue" and "Request a feature", the window's side
 * (docs/error-reports.md, "Report an issue" and "Request a feature"). Rust
 * says what it adds to the person's words (`user_report_about`: the version,
 * system and processor type) and sends the report to the relay
 * (`user_report_send`); the window never goes online itself.
 */
import {
  commands,
  type ReportLimit,
  type UserReportApp,
  type UserReportKind,
  type UserReportOutcome,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type { ReportLimit, UserReportApp, UserReportKind, UserReportOutcome };

export interface UserReportBackend {
  /** What is sent with the person's words. */
  about(): Promise<UserReportApp>;
  /**
   * Sends the title and description, as a report of an issue or a feature
   * request; how it went. Throws when a text is empty or too long.
   */
  send(title: string, description: string, kind: UserReportKind): Promise<UserReportOutcome>;
}

export const nativeUserReports: UserReportBackend = {
  about: () => commands.userReportAbout(),
  send: (title, description, kind) => commands.userReportSend(title, description, kind),
};

let backend: UserReportBackend = nativeUserReports;

onTestReset(() => setUserReportBackend(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the real one. */
export function setUserReportBackend(next: UserReportBackend | undefined): void {
  backend = next ?? nativeUserReports;
}

export function userReports(): UserReportBackend {
  return backend;
}
