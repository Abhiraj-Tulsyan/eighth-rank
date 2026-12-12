import { Alert, Anchor, Button, Group, Modal, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck, IconWorld } from "@tabler/icons-react";
import { useState } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { openLink } from "@/lib/links";
import { aboutLine, characters, MAX_DESCRIPTION, MAX_TITLE, newIssueUrl } from "./newIssueUrl";
import { type NotSent, reportProblems, useReportIssueStore } from "./reportIssueStore";

/** Why it was not sent, in plain words. */
export function notSentMessage(why: NotSent): string {
  switch (why.kind) {
    case "offline":
      return "8th Rank could not reach the report service. Check your internet connection and try again.";
    case "tooMany":
      if (why.limit === "you")
        return "You have already sent the most reports allowed in one day. Please try again tomorrow, or open it on GitHub.";
      if (why.limit === "today")
        return "Many reports were sent today, more than can be taken in one day. Please try again tomorrow, or open it on GitHub.";
      return "You sent several reports just now. Please wait a minute and try again.";
    case "refused":
      return `The report service did not accept it (${why.reason}). Please open it on GitHub instead.`;
    case "unavailable":
      return "The report service is not working just now. Please try again later, or open it on GitHub.";
    case "error":
      return `It could not be sent (${why.message}).`;
  }
}

/** "95 / 100", shown once a text is near its limit; red past it. */
function Counter({ count, max, testId }: { count: number; max: number; testId: string }) {
  if (count < max * 0.8) return null;
  return (
    <Text size="xs" c={count > max ? "red" : "dimmed"} ta="right" data-testid={testId} aria-live="polite">
      {count.toLocaleString("en")} / {max.toLocaleString("en")}
    </Text>
  );
}

/**
 * "Report an issue" (docs/error-reports.md): a title and what happened,
 * sent with only the version, system and processor type, as a public issue
 * on GitHub. Or, for screenshots, GitHub's own form filled in with the same
 * words. Opened from the menu; mounted once, in the app's layout.
 */
export function ReportIssueDialog() {
  const { opened, title, description, about, status, tried } = useReportIssueStore();
  const { close, setTitle, setDescription, send } = useReportIssueStore.getState();
  const [linkError, setLinkError] = useState<string | null>(null);

  if (!opened) return null;
  const busy = status.kind === "sending";
  const problems = reportProblems(title, description, tried);
  const github = newIssueUrl(title, description, about);

  const openGitHub = () => {
    setLinkError(null);
    openLink(github.url).catch((err: unknown) => {
      const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
      setLinkError(`The browser could not be opened (${message}).`);
    });
  };

  return (
    <Modal
      opened
      onClose={close}
      closeOnClickOutside={false}
      withCloseButton={!busy}
      closeOnEscape={!busy}
      size="lg"
      title={
        <Group gap="xs" wrap="nowrap">
          {status.kind === "sent" && (
            <IconCircleCheck size={20} color="var(--mantine-color-teal-6)" aria-hidden />
          )}
          <Text fw={600}>{status.kind === "sent" ? "Sent, thank you" : "Report an issue"}</Text>
        </Group>
      }
      data-testid="report-issue-dialog"
    >
      {status.kind === "sent" ? (
        <Stack gap="sm" data-testid="report-issue-sent">
          <Text size="sm">
            Your report is now issue #{status.issue} on GitHub. The people who work on 8th Rank will read it.
          </Text>
          <Group justify="space-between">
            <ExternalLink url={status.url} testId="report-issue-link">
              Follow it on GitHub
            </ExternalLink>
            <Button onClick={close}>Close</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Text size="sm">
            Something not working, or not clear? Tell the people who make 8th Rank. No account needed.
          </Text>
          <div>
            <TextInput
              label="Title"
              withAsterisk
              placeholder="For example: The clock keeps running after checkmate"
              value={title}
              disabled={busy}
              error={problems.title}
              onChange={(e) => setTitle(e.currentTarget.value)}
              data-autofocus
              data-testid="report-issue-title"
            />
            <Counter count={characters(title)} max={MAX_TITLE} testId="report-issue-title-count" />
          </div>
          <div>
            <Textarea
              label="Description"
              withAsterisk
              placeholder="What did you do, what did you expect, and what happened instead?"
              autosize
              minRows={5}
              maxRows={10}
              value={description}
              disabled={busy}
              error={problems.description}
              onChange={(e) => setDescription(e.currentTarget.value)}
              data-testid="report-issue-description"
            />
            <Counter
              count={characters(description)}
              max={MAX_DESCRIPTION}
              testId="report-issue-description-count"
            />
          </div>
          {about && (
            <Text size="sm" c="dimmed" data-testid="report-issue-about">
              Also sent: {aboutLine(about)}
            </Text>
          )}
          <Group gap={6} wrap="nowrap" align="flex-start">
            <IconWorld size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden />
            <Text size="sm" data-testid="report-issue-public">
              This becomes a public issue on GitHub. Please don't write personal details.
            </Text>
          </Group>
          <Text size="sm" data-testid="report-issue-github">
            Want to add screenshots?{" "}
            <Anchor component="button" type="button" size="sm" onClick={openGitHub} disabled={busy}>
              Open it on GitHub instead
            </Anchor>{" "}
            (needs a GitHub account).
            {github.shortened && " Your text is long: GitHub gets only its start, so paste the rest there."}
          </Text>
          {linkError && (
            <Text size="xs" c="dimmed" role="status">
              {linkError}
            </Text>
          )}
          {status.kind === "failed" && (
            <Alert
              color="yellow"
              icon={<IconAlertTriangle size={16} />}
              title="Not sent"
              data-testid="report-issue-failed"
            >
              <Text size="sm">{notSentMessage(status.why)} What you wrote is still here.</Text>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" disabled={busy} onClick={close}>
              Cancel
            </Button>
            {status.kind === "failed" && (
              <Button variant="light" onClick={openGitHub}>
                Open on GitHub
              </Button>
            )}
            <Button loading={busy} onClick={() => void send()}>
              {status.kind === "failed" ? "Try again" : "Send"}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
