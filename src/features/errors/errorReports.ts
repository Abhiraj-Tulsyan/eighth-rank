/**
 * Error reports, the window's side (docs/error-reports.md). Rust builds every
 * report (`error_report_prepare`: scrubbed, cut to the format's limits,
 * fingerprinted) and sends it (`error_report_send`); the window shows the
 * person exactly that report first. Panics are kept by Rust until the person
 * decides (`error_reports_pending`, and the "error-report-pending" event).
 */
import { listen } from "@tauri-apps/api/event";
import { commands, type Report_Serialize, type ReportKind, type ReportSent } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type ErrorReport = Report_Serialize;
export type ErrorReportKind = ReportKind;
export type ErrorReportSent = ReportSent;

/** Sent by Rust when a panic's report is waiting (src-tauri/src/error_reports.rs). */
export const PENDING_EVENT = "error-report-pending";

export interface ErrorReportBackend {
  /** The report of an error, or null when it was already sent from this version. */
  prepare(kind: ErrorReportKind, module: string, message: string, stack: string): Promise<ErrorReport | null>;
  /** Sends the report exactly as given. */
  send(report: ErrorReport): Promise<ErrorReportSent>;
  /** Reports of panics waiting for the person's choice. */
  pending(): Promise<ErrorReport[]>;
  /** The person chose not to send a waiting report. */
  forget(fingerprint: string): Promise<void>;
  /** Calls `onReport` whenever a panic's report starts waiting; returns a stop function. */
  onPending(onReport: () => void): Promise<() => void>;
  /** Whether the tests may cause errors on purpose (EIGHTH_RANK_TEST_ERRORS). */
  testMode(): Promise<boolean>;
  /** Tests only: a Rust panic. */
  testPanic(): Promise<void>;
}

export const nativeErrorReports: ErrorReportBackend = {
  prepare: (kind, module, message, stack) => commands.errorReportPrepare(kind, module, message, stack),
  send: (report) => commands.errorReportSend(report),
  pending: () => commands.errorReportsPending(),
  forget: async (fingerprint) => {
    await commands.errorReportForget(fingerprint);
  },
  async onPending(onReport) {
    const unlisten = await listen(PENDING_EVENT, () => onReport());
    // Stopping listening can only fail when the app is going away anyway.
    return () => {
      void Promise.resolve()
        .then(unlisten)
        .catch(() => undefined);
    };
  },
  testMode: () => commands.errorReportsTestMode(),
  testPanic: async () => {
    await commands.errorReportTestPanic();
  },
};

let backend: ErrorReportBackend = nativeErrorReports;

onTestReset(() => setErrorReportBackend(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the real one. */
export function setErrorReportBackend(next: ErrorReportBackend | undefined): void {
  backend = next ?? nativeErrorReports;
}

export function errorReports(): ErrorReportBackend {
  return backend;
}
