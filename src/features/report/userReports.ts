/**
 * "Report an issue", the window's side (docs/error-reports.md, "Report an
 * issue"). Rust says what it adds to the person's words (`user_report_about`:
 * the version, system and processor type) and sends the report to the relay
 * (`user_report_send`); the window never goes online itself.
 */
import { commands, type ReportLimit, type UserReportApp, type UserReportOutcome } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type { ReportLimit, UserReportApp, UserReportOutcome };

export interface UserReportBackend {
  /** What is sent with the person's words. */
  about(): Promise<UserReportApp>;
  /** Sends the title and description; how it went. Throws when a text is empty or too long. */
  send(title: string, description: string): Promise<UserReportOutcome>;
}

export const nativeUserReports: UserReportBackend = {
  about: () => commands.userReportAbout(),
  send: (title, description) => commands.userReportSend(title, description),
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
