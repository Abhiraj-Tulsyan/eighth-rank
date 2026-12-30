import { Alert, Button, Group, Modal, Stack, Text } from "@mantine/core";
import { IconWorld } from "@tabler/icons-react";
import { useState } from "react";
import { online } from "./backend";
import classes from "./Online.module.css";
import { OnlineDialog } from "./OnlineDialog";
import { isFinal, onlineGameInProgress, toReturnTo, useOnlineStore } from "./onlineStore";

/** Play's start: "Play a friend online" (only where this build can play online). */
export function OnlineButton() {
  const open = useOnlineStore((s) => s.openDialog);
  const busy = useOnlineStore((s) => s.order.length > 0 || s.kept.length > 0);
  if (!online().available) return null;
  return (
    <>
      <Button
        fullWidth
        variant="default"
        leftSection={<IconWorld size={18} />}
        onClick={open}
        // Return to the games going on first (more boards are made from there).
        disabled={busy}
        data-testid="online-open"
      >
        Play a friend online
      </Button>
      <OnlineDialog />
    </>
  );
}

/**
 * "Return to your online game": games going on that are not shown (left
 * mid-game), or saved on this computer (after a restart).
 */
export function ReturnToOnlineGame() {
  const count = useOnlineStore(toReturnTo);
  const found = useOnlineStore((s) => s.kept.length > 0);
  /** Not once every game is over, or with only a code that waits for a friend. */
  const going = useOnlineStore((s) => s.kept.length > 0 || onlineGameInProgress(s));
  const unread = useOnlineStore((s) =>
    s.hidden ? s.order.reduce((n, id) => n + (s.boards[id]?.session?.chat.unread ?? 0), 0) : 0,
  );
  const error = useOnlineStore((s) => s.error);
  const returnToGame = useOnlineStore((s) => s.returnToGame);
  const leaveSaved = useOnlineStore((s) => s.leaveSaved);
  const [confirm, setConfirm] = useState(false);
  const many = count > 1;
  if (count === 0 && !error) return null;
  return (
    <div className={classes.returnBanner}>
      {error && (
        <Alert color="red" variant="light" mb="xs" py="xs">
          {error}
        </Alert>
      )}
      {count > 0 && (
        <Alert color="teal" variant="light" py="xs" data-testid="online-return">
          <Stack gap={6}>
            <Text size="sm">
              {!going
                ? `Your online ${many ? "boards are" : "board is"} still open.`
                : many
                  ? `Your ${count} online games are still going, and your clocks keep running.`
                  : "Your online game is still going, and your clock keeps running."}
            </Text>
            {unread > 0 && (
              <Text size="sm" fw={600} data-testid="online-return-unread">
                {many ? "Your friends sent" : "Your friend sent"}{" "}
                {unread === 1 ? "a chat message" : `${unread} chat messages`}.
              </Text>
            )}
            <Group gap="xs">
              <Button
                size="compact-sm"
                onClick={() => void returnToGame()}
                data-testid="online-return-button"
              >
                {many ? "Return to your online games" : "Return to your online game"}
              </Button>
              {found && (
                <Button size="compact-sm" variant="default" onClick={() => setConfirm(true)}>
                  Leave it
                </Button>
              )}
            </Group>
          </Stack>
        </Alert>
      )}
      <Modal
        opened={confirm}
        onClose={() => setConfirm(false)}
        title={many ? `Leave your ${count} online games?` : "Leave your online game?"}
        centered
      >
        <Text size="sm" mb="md">
          {many
            ? "Each friend is told you left. The games stay in Games, unfinished."
            : "Your friend is told you left. The game stays in Games, unfinished."}
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setConfirm(false)}>
            Keep it
          </Button>
          <Button
            color="red"
            onClick={() => {
              setConfirm(false);
              void leaveSaved();
            }}
          >
            Leave it
          </Button>
        </Group>
      </Modal>
    </div>
  );
}

/**
 * Closing the window during an online game: Rust holds the close and asks
 * (the event `online-close-requested`). Closing keeps the game saved: the
 * friend sees you away and your clock keeps running. Mounted once, in the
 * app's layout, so it comes on any page.
 */
export function OnlineCloseConfirm() {
  const opened = useOnlineStore((s) => s.confirmClose);
  const going = useOnlineStore(onlineGameInProgress);
  const games = useOnlineStore(
    (s) => Object.values(s.boards).filter((b) => b.session && !b.session.ended && !isFinal(b.session)).length,
  );
  // A game you left, or one that has not started, is nothing to come back to (#179).
  const comeBack = useOnlineStore((s) => Object.values(s.boards).some((b) => b.session && !b.session.ended));
  const unstarted = useOnlineStore((s) => Object.values(s.boards).some((b) => !b.session && !b.waiting?.end));
  const many = going && games > 1;
  const stay = useOnlineStore((s) => s.cancelClose);
  const close = useOnlineStore((s) => s.closeWindow);
  return (
    <Modal
      opened={opened}
      onClose={stay}
      centered
      title={
        many
          ? `Leave your ${games} online games? Your clocks keep running.`
          : going
            ? "Leave the game? Your clock keeps running."
            : "Close 8th Rank?"
      }
      data-testid="online-close-confirm"
    >
      <Text size="sm" mb="md">
        {many
          ? "8th Rank closes and the games go on: your friends see you away, and your clocks run as in any game. Open 8th Rank again and choose Return to your online games."
          : going
            ? "8th Rank closes and the game goes on: your friend sees you away, and your clock runs as in any game. Open 8th Rank again and choose Return to your online game."
            : comeBack
              ? "Your friend sees you away. Open 8th Rank again to come back to this game."
              : unstarted
                ? "Your game has not started yet. If you close 8th Rank, its code stops working."
                : "8th Rank is still telling your friend that you left. If you close it now, it tells them the next time you open it."}
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={stay} data-testid="online-close-stay">
          Stay
        </Button>
        <Button color="red" onClick={() => void close()} data-testid="online-close-confirm-button">
          Close 8th Rank
        </Button>
      </Group>
    </Modal>
  );
}
