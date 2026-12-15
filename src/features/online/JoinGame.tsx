import { Alert, Button, Group, Loader, Stack, Text, TextInput } from "@mantine/core";
import { useState } from "react";
import { timeControlKind, timeControlName } from "@/features/game/clock";
import type { Color } from "@/features/game/game";
import { BoardName } from "./CreateGame";
import { formatCode, normalizeCode, readCode } from "./code";
import type { GameSetup } from "./log";
import { canTryAgain, codeHint, endMessage } from "./messages";
import classes from "./Online.module.css";
import { codeGroup, useOnlineStore } from "./onlineStore";
import { SupportButton } from "./SupportButton";

/** "5+3, you play Black"; "Asha's game: 5+3, you play Black" once the friend's app sent a name. */
export function invitationText(setup: GameSetup, you: Color, friendName: string | null = null): string {
  const game = `${timeControlName(setup.timeControl)}, you play ${you === "white" ? "White" : "Black"}`;
  return friendName ? `${friendName}'s game: ${game}` : game;
}

/** The code as typed, grouped by four as it is shown on the friend's screen. */
function shownAsTyped(input: string): string {
  const symbols = normalizeCode(input);
  return symbols.length <= 12 ? formatCode(symbols) : input.toUpperCase();
}

function CodeForm() {
  const join = useOnlineStore((s) => s.join);
  const joinGame = useOnlineStore((s) => s.joinGame);
  const close = useOnlineStore((s) => s.closeDialog);
  const [input, setInput] = useState("");
  // The name typed (null: none yet, so the box shows the code's first group, the name by default).
  const [name, setName] = useState<string | null>(null);
  const reading = readCode(input);
  const shownName = name ?? (reading.kind === "ok" ? codeGroup(reading.code) : "");
  // A typing mistake is caught here, before anything is sent (the check symbol).
  const hint = codeHint(reading) ?? (join.step === "form" ? join.error : null);
  const submit = () => {
    if (reading.kind === "ok") void joinGame(reading.code, name ?? "");
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Stack gap="md">
        <TextInput
          label="Game code"
          description="The 12 characters your friend sent you."
          placeholder="XXXX-XXXX-XXXX"
          value={shownAsTyped(input)}
          onChange={(e) => setInput(e.currentTarget.value)}
          error={hint}
          className={classes.codeInput}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          data-autofocus
          data-testid="online-code-input"
        />
        <BoardName value={shownName} onChange={setName} always />
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={reading.kind !== "ok"} data-testid="online-find">
            Find the game
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** Join a game: the code, then "5+3, you play Black" and Join. */
export function JoinGame() {
  const join = useOnlineStore((s) => s.join);
  // The creator's name, once their app sent it (it can come just after the invitation).
  const friendName = useOnlineStore((s) =>
    s.dialogGame ? (s.boards[s.dialogGame]?.friendName ?? null) : null,
  );
  const accept = useOnlineStore((s) => s.acceptJoin);
  const again = useOnlineStore((s) => s.joinAgain);
  const retry = useOnlineStore((s) => s.retryJoin);

  switch (join.step) {
    case "form":
      return <CodeForm />;
    case "connecting":
      return (
        <Stack gap="sm">
          <Group gap="xs">
            <Loader size="xs" />
            <Text size="sm">Finding your friend's game ({join.code})…</Text>
          </Group>
          <Group justify="flex-end">
            <Button variant="default" onClick={again}>
              Cancel
            </Button>
          </Group>
        </Stack>
      );
    case "invitation":
    case "starting":
      return (
        <Stack gap="md">
          <div className={classes.invitation} data-testid="online-invitation">
            <Text fw={700} size="lg">
              {invitationText(join.setup, join.you, friendName)}
            </Text>
            <Text size="xs" c="dimmed">
              {timeControlKind(join.setup.timeControl)}. The clocks start after White's first move.
            </Text>
          </div>
          <Group justify="flex-end">
            <Button variant="default" onClick={again} disabled={join.step === "starting"}>
              Cancel
            </Button>
            <Button
              onClick={() => void accept()}
              loading={join.step === "starting"}
              data-testid="online-join"
            >
              Join
            </Button>
          </Group>
        </Stack>
      );
    case "ended":
    case "failed":
      return (
        <Stack gap="sm">
          <Alert
            color={join.step === "failed" ? "red" : "yellow"}
            variant="light"
            data-testid="online-join-ended"
          >
            {join.step === "ended" ? endMessage(join.end, false) : `Joining did not work: ${join.message}`}
          </Alert>
          {join.step === "ended" && join.end.kind === "full" && (
            <SupportButton testId="online-full-support" />
          )}
          <Group justify="flex-end">
            {join.step === "ended" && join.end.kind === "unreachable" ? (
              <>
                <Button variant="default" onClick={again}>
                  Enter another code
                </Button>
                <Button onClick={() => void retry()} data-testid="online-retry">
                  Retry
                </Button>
              </>
            ) : (
              <Button onClick={again}>
                {join.step === "ended" && canTryAgain(join.end) ? "Try again" : "Enter another code"}
              </Button>
            )}
          </Group>
        </Stack>
      );
  }
}
