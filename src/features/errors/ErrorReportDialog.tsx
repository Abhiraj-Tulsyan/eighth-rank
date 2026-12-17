import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Code,
  Collapse,
  Group,
  Modal,
  ScrollArea,
  Stack,
  Text,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle, IconChevronDown, IconChevronRight, IconCircleCheck } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { newIssueUrl } from "@/features/report/newIssueUrl";
import { ERROR_REPORTS_DOC_URL } from "@/lib/links";
import { useErrorReportStore } from "./errorReportStore";
import { type ErrorReport, errorReports } from "./errorReports";

const SYSTEMS: Record<string, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
};

/** "analysis" → "Analysis", "learn-vision" → "Learn vision". */
export function moduleTitle(module: string): string {
  const words = module.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One line about where it happened: "8th Rank 0.3.1 · Windows 10.0.22631 · x86_64 · Analysis". */
export function reportSummary(report: ErrorReport): string {
  const { app, error } = report;
  const system = `${SYSTEMS[app.os] ?? app.os} ${app.osVersion}`.trim();
  return `8th Rank ${app.version} · ${system} · ${app.arch} · ${moduleTitle(error.module)}`;
}

/** Exactly what is sent: the report as JSON. */
function ReportText({ report }: { report: ErrorReport }) {
  return (
    <ScrollArea.Autosize mah={220} type="auto">
      <Code
        block
        data-testid="error-report-json"
        style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
      >
        {JSON.stringify(report, null, 2)}
      </Code>
    </ScrollArea.Autosize>
  );
}

/**
 * Offers each error's report: what happened, exactly what would be sent, and
 * the choice. Mounted once, in the app's layout.
 */
export function ErrorReportDialog({ githubOnly = false }: { githubOnly?: boolean } = {}) {
  const status = useErrorReportStore((s) => s.status);
  const send = useErrorReportStore((s) => s.send);
  const dismiss = useErrorReportStore((s) => s.dismiss);
  const loadWaiting = useErrorReportStore((s) => s.loadWaiting);
  const autoSent = useErrorReportStore((s) => s.autoSent);
  const dismissAutoSent = useErrorReportStore((s) => s.dismissAutoSent);
  const [details, setDetails] = useState(false);
  const [always, setAlways] = useState(false);

  // Panics Rust kept: now, and whenever one arrives.
  useEffect(() => {
    void loadWaiting();
    let stop: (() => void) | undefined;
    let gone = false;
    void errorReports()
      .onPending(() => void loadWaiting())
      .then((s) => {
        if (gone) s();
        else stop = s;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      stop?.();
    };
  }, [loadWaiting]);

  // A report sent automatically: a short notice with the issue.
  useEffect(() => {
    if (!autoSent) return;
    notifications.show({
      id: "error-report-sent",
      title: "Error report sent",
      message: `Thank you: it became issue #${autoSent.sent.issue}.`,
      color: "teal",
      autoClose: 6000,
    });
    dismissAutoSent();
  }, [autoSent, dismissAutoSent]);

  const report = status.kind === "idle" ? null : status.report;
  // Each new report starts closed and unticked.
  const fingerprint = report?.error.fingerprint;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the report changes
  useEffect(() => {
    setDetails(false);
    setAlways(false);
  }, [fingerprint]);

  if (!report) return null;
  const busy = status.kind === "sending";
  const phone = report.app.os === "android" && !githubOnly;
  return (
    <Modal
      opened
      onClose={() => void dismiss()}
      centered={phone}
      closeOnClickOutside={false}
      withCloseButton={!busy}
      closeOnEscape={!busy}
      size="lg"
      title={
        <Group gap="xs" wrap="nowrap">
          {status.kind === "sent" ? (
            <IconCircleCheck size={20} color="var(--mantine-color-teal-6)" aria-hidden />
          ) : (
            <IconAlertTriangle size={20} color="var(--mantine-color-orange-6)" aria-hidden />
          )}
          <Text fw={600}>
            {status.kind === "sent"
              ? phone
                ? "Report sent"
                : "Thank you!"
              : `Something went wrong in ${moduleTitle(report.error.module)}`}
          </Text>
        </Group>
      }
      data-testid="error-report-dialog"
    >
      {status.kind === "sent" ? (
        <Stack gap="sm" data-testid="error-report-sent">
          <Text size="sm">
            {status.sent.repeat
              ? `This error was already reported: your report was added to issue #${status.sent.issue}.`
              : `Your report became issue #${status.sent.issue}.`}{" "}
            The people who work on 8th Rank will look at it.
          </Text>
          <Group justify="space-between">
            <ExternalLink url={status.sent.url} testId="error-report-issue">
              Follow it on GitHub
            </ExternalLink>
            <Button onClick={() => void dismiss()}>Close</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {phone ? (
            <>
              <Text size="sm">Send a report to the developers?</Text>
              <Text size="sm" c="dimmed">
                This report will help us improve 8th Rank.
              </Text>
            </>
          ) : (
            <>
              <Text size="sm">
                {report.error.kind === "panic"
                  ? "Part of 8th Rank stopped unexpectedly. Your games and settings are safe."
                  : "Your games and settings are safe."}
              </Text>
              <Text size="sm">
                {githubOnly
                  ? "Review the error details below before sharing them publicly on GitHub."
                  : "Help fix it: send this report to the people who work on 8th Rank. It becomes a public issue on GitHub, so it holds only what is shown below: the error and where it happened. No name, no games, no files, no address of your computer."}{" "}
                <span style={{ display: "inline-block" }}>
                  <ExternalLink url={ERROR_REPORTS_DOC_URL} size="sm">
                    What a report holds
                  </ExternalLink>
                </span>
              </Text>
              <Text size="sm" c="dimmed" data-testid="error-report-summary">
                {reportSummary(report)}
              </Text>
            </>
          )}
          <Anchor
            component="button"
            type="button"
            size="sm"
            onClick={() => setDetails((d) => !d)}
            aria-expanded={details}
          >
            <Group gap={4} wrap="nowrap">
              {details ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
              {phone ? "What goes to GitHub" : "What will be sent"}
            </Group>
          </Anchor>
          <Collapse expanded={details}>
            <ReportText report={report} />
          </Collapse>
          {status.kind === "failed" && (
            <Alert color="yellow" icon={<IconAlertTriangle size={16} />} data-testid="error-report-failed">
              <Text size="sm">It could not be sent just now: {status.message}</Text>
            </Alert>
          )}
          {!githubOnly && !phone && (
            <Checkbox
              label="Send error reports automatically from now on (you can change this in Settings)"
              checked={always}
              disabled={busy}
              onChange={(e) => setAlways(e.currentTarget.checked)}
            />
          )}
          <Group justify="flex-end">
            <Button variant="default" disabled={busy} onClick={() => void dismiss()}>
              Don't send
            </Button>
            {githubOnly ? (
              <ExternalLink
                url={newIssueUrl(report.error.message, JSON.stringify(report, null, 2), report.app).url}
              >
                Review on GitHub
              </ExternalLink>
            ) : (
              <Button disabled={busy} aria-busy={busy} onClick={() => void send(!phone && always)}>
                {busy ? "Sending…" : status.kind === "failed" ? "Try again" : "Send report"}
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
