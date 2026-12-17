import { Alert, Anchor, Button, Group, Modal, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { IconAlertTriangle, IconCircleCheck, IconWorld } from "@tabler/icons-react";
import { useState } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { openLink } from "@/lib/links";
import { KINDS } from "./kinds";
import { aboutLine, characters, MAX_DESCRIPTION, MAX_TITLE, newIssueUrl } from "./newIssueUrl";
import { type NotSent, reportProblems, USER_REPORT_STORES } from "./userReportStore";
import type { UserReportKind } from "./userReports";

/** Why it was not sent, in plain words. The limits count both kinds together. */
export function notSentMessage(why: NotSent, kind: UserReportKind = "issue"): string {
  const { counted } = KINDS[kind];
  switch (why.kind) {
    case "offline":
      return "8th Rank could not reach the report service. Check your internet connection and try again.";
    case "tooMany":
      if (why.limit === "you")
        return `You have already sent the most ${counted} allowed in one day. Please try again tomorrow, or open it on GitHub.`;
      if (why.limit === "today")
        return `Many ${counted} were sent today, more than can be taken in one day. Please try again tomorrow, or open it on GitHub.`;
      return `You sent several ${counted} just now. Please wait a minute and try again.`;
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
 * "Report an issue" and "Request a feature" (docs/error-reports.md): a title
 * and what happened, or an idea and what it would help to do, sent with only
 * the version, system and processor type, as a public issue on GitHub. Or,
 * for screenshots, GitHub's own form filled in with the same words. Opened
 * from the menu; mounted once for each kind, in the app's layout.
 */
export function UserReportDialog({
  kind,
  githubOnly = false,
}: {
  kind: UserReportKind;
  githubOnly?: boolean;
}) {
  const store = USER_REPORT_STORES[kind];
  const { opened, title, description, about, status, tried } = store();
  const { close, setTitle, setDescription, send } = store.getState();
  const [linkError, setLinkError] = useState<string | null>(null);

  if (!opened) return null;
  const words = KINDS[kind];
  const id = (part: string) => `${words.testId}-${part}`;
  const busy = status.kind === "sending";
  const problems = reportProblems(title, description, tried, kind);
  const github = newIssueUrl(title, description, about, kind);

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
          <Text fw={600}>{status.kind === "sent" ? "Sent, thank you" : words.name}</Text>
        </Group>
      }
      data-testid={id("dialog")}
    >
      {status.kind === "sent" ? (
        <Stack gap="sm" data-testid={id("sent")}>
          <Text size="sm">{words.sent(status.issue)}</Text>
          <Group justify="space-between">
            <ExternalLink url={status.url} testId={id("link")}>
              Follow it on GitHub
            </ExternalLink>
            <Button onClick={close}>Close</Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          {!githubOnly && <Text size="sm">{words.intro}</Text>}
          <div>
            <TextInput
              label={words.titleLabel}
              withAsterisk
              placeholder={
                githubOnly
                  ? kind === "issue"
                    ? "Clock keeps running after mate"
                    : "Timed endgame practice"
                  : words.titlePlaceholder
              }
              value={title}
              disabled={busy}
              error={problems.title}
              onChange={(e) => setTitle(e.currentTarget.value)}
              data-autofocus
              data-testid={id("title")}
            />
            <Counter count={characters(title)} max={MAX_TITLE} testId={id("title-count")} />
          </div>
          <div>
            <Textarea
              label={words.descriptionLabel}
              withAsterisk
              placeholder={words.descriptionPlaceholder}
              autosize
              minRows={5}
              maxRows={10}
              value={description}
              disabled={busy}
              error={problems.description}
              onChange={(e) => setDescription(e.currentTarget.value)}
              data-testid={id("description")}
            />
            <Counter count={characters(description)} max={MAX_DESCRIPTION} testId={id("description-count")} />
          </div>
          {about && (
            <Text size="sm" c="dimmed" data-testid={id("about")}>
              Also sent: {aboutLine(about)}
            </Text>
          )}
          <Group gap={6} wrap="nowrap" align="flex-start">
            <IconWorld size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden />
            <Text size="sm" data-testid={id("public")}>
              This becomes a public issue on GitHub. Please don't write personal details.
            </Text>
          </Group>
          <Text size="sm" data-testid={id("github")}>
            {githubOnly ? (
              "Review and submit on GitHub using your account."
            ) : (
              <>
                {" "}
                Want to add screenshots?{" "}
                <Anchor component="button" type="button" size="sm" onClick={openGitHub} disabled={busy}>
                  Open it on GitHub instead
                </Anchor>{" "}
                (needs a GitHub account).
              </>
            )}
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
              data-testid={id("failed")}
            >
              <Text size="sm">{notSentMessage(status.why, kind)} What you wrote is still here.</Text>
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" disabled={busy} onClick={close}>
              Cancel
            </Button>
            {githubOnly ? (
              <Button onClick={openGitHub}>Open on GitHub</Button>
            ) : (
              <>
                {" "}
                {status.kind === "failed" && (
                  <Button variant="light" onClick={openGitHub}>
                    Open on GitHub
                  </Button>
                )}
                <Button loading={busy} onClick={() => void send()}>
                  {status.kind === "failed" ? "Try again" : "Send"}
                </Button>
              </>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
