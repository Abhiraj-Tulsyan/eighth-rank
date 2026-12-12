import { Alert, Button, Group, Modal, Stack, Text } from "@mantine/core";
import { IconWorld } from "@tabler/icons-react";
import { useState } from "react";
import { online } from "./backend";
import classes from "./Online.module.css";
import { Beta, OnlineDialog } from "./OnlineDialog";
import { onlineGameInProgress, useOnlineStore } from "./onlineStore";

/** Play's start: "Play a friend online", marked Beta (only where this build can play online). */
export function OnlineButton() {
  const open = useOnlineStore((s) => s.openDialog);
  const busy = useOnlineStore((s) => s.session !== null || s.saved !== null);
  if (!online().available) return null;
  return (
    <>
      <Button
        fullWidth
        variant="default"
        leftSection={<IconWorld size={18} />}
        rightSection={<Beta />}
        onClick={open}
        // One game at a time: return to the one going on first.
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
 * "Return to your online game": a game going on that is not shown (left
 * mid-game), or one saved on this computer (after a restart).
 */
export function ReturnToOnlineGame() {
  const session = useOnlineStore((s) => s.session);
  const saved = useOnlineStore((s) => s.saved);
  const error = useOnlineStore((s) => s.error);
  const returnToGame = useOnlineStore((s) => s.returnToGame);
  const leaveSaved = useOnlineStore((s) => s.leaveSaved);
  const [confirm, setConfirm] = useState(false);
  const hidden = session?.hidden === true;
  if (!hidden && !saved && !error) return null;
  return (
    <div className={classes.returnBanner}>
      {error && (
        <Alert color="red" variant="light" mb="xs" py="xs">
          {error}
        </Alert>
      )}
      {(hidden || saved) && (
        <Alert color="teal" variant="light" py="xs" data-testid="online-return">
          <Stack gap={6}>
            <Text size="sm">Your online game is still going, and your clock keeps running.</Text>
            {hidden && session.chat.unread > 0 && (
              <Text size="sm" fw={600} data-testid="online-return-unread">
                Your friend sent{" "}
                {session.chat.unread === 1 ? "a chat message" : `${session.chat.unread} chat messages`}.
              </Text>
            )}
            <Group gap="xs">
              <Button
                size="compact-sm"
                onClick={() => void returnToGame()}
                data-testid="online-return-button"
              >
                Return to your online game
              </Button>
              {!hidden && (
                <Button size="compact-sm" variant="default" onClick={() => setConfirm(true)}>
                  Leave it
                </Button>
              )}
            </Group>
          </Stack>
        </Alert>
      )}
      <Modal opened={confirm} onClose={() => setConfirm(false)} title="Leave your online game?" centered>
        <Text size="sm" mb="md">
          Your friend is told you left. The game stays in Games, unfinished.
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
  const stay = useOnlineStore((s) => s.cancelClose);
  const close = useOnlineStore((s) => s.closeWindow);
  return (
    <Modal
      opened={opened}
      onClose={stay}
      centered
      title={going ? "Leave the game? Your clock keeps running." : "Close 8th Rank?"}
      data-testid="online-close-confirm"
    >
      <Text size="sm" mb="md">
        {going
          ? "8th Rank closes and the game goes on: your friend sees you away, and your clock runs as in any game. Open 8th Rank again and choose Return to your online game."
          : "Your friend sees you away. Open 8th Rank again to come back to this game."}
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
