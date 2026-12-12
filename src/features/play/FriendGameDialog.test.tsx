// The "Play a friend here" dialog: it starts from the remembered choices when it opens, and what
// the player then chooses stands, even if the saved settings arrive (or change) while it is open.
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { renderWithMantine } from "@/test/render";
import { FriendGameDialog } from "./FriendGameDialog";

const turnSwitch = () => screen.getByRole("switch", { name: /^Turn the board for each player/ });

describe("the Play a friend here dialog", () => {
  it("opens with the remembered choices", () => {
    useSettingsStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        friendTurnBoard: true,
        friendTimeControl: { minutes: 5, increment: 3 },
      },
    });
    renderWithMantine(<FriendGameDialog opened onClose={() => undefined} onStart={() => undefined} />);
    expect(turnSwitch()).toBeChecked();
    expect(screen.getByRole("radio", { name: /^5\+3/ })).toBeChecked();
  });

  it("keeps what the player chose when the saved settings arrive while it is open", () => {
    // Settings still loading: the defaults (board does not turn, 10+0).
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false });
    const onStart = vi.fn();
    renderWithMantine(<FriendGameDialog opened onClose={() => undefined} onStart={onStart} />);
    fireEvent.click(screen.getByRole("radio", { name: /^No clock/ }));
    fireEvent.click(turnSwitch());
    expect(turnSwitch()).toBeChecked();

    // The saved settings finish loading now, with other values: the player's choices stand.
    act(() => {
      useSettingsStore.setState({
        settings: { ...DEFAULT_SETTINGS, friendTimeControl: { minutes: 3, increment: 2 } },
        loaded: true,
      });
    });
    expect(turnSwitch()).toBeChecked();
    expect(screen.getByRole("radio", { name: /^No clock/ })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Start game" }));
    expect(onStart).toHaveBeenCalledWith({ timeControl: null, turnBoard: true });
  });

  it("starts again from the remembered choices when it is opened again", () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, friendTurnBoard: false } });
    const { rerender } = renderWithMantine(
      <FriendGameDialog opened onClose={() => undefined} onStart={() => undefined} />,
    );
    fireEvent.click(turnSwitch());
    expect(turnSwitch()).toBeChecked();
    // Closed without starting, then opened again: back to what is remembered (not turned).
    rerender(<FriendGameDialog opened={false} onClose={() => undefined} onStart={() => undefined} />);
    rerender(<FriendGameDialog opened onClose={() => undefined} onStart={() => undefined} />);
    expect(turnSwitch()).not.toBeChecked();
  });
});
