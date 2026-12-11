import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { renderWithMantine } from "@/test/render";
import { SafetySwitch } from "./SafetySwitch";

const setOn = (on: boolean) =>
  act(() => useSettingsStore.setState((s) => ({ settings: { ...s.settings, showSafetyView: on } })));

describe("the safety view switch", () => {
  it("off: says what the view does; on: says that a click turns it off (never reads as the state)", async () => {
    setOn(false);
    renderWithMantine(<SafetySwitch />);
    const button = screen.getByRole("button", { name: "Safety view" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    await userEvent.hover(button);
    expect(
      await screen.findByText(
        "Safety view: mark your pieces that can be taken for free, and show the opponent's threats",
      ),
    ).toBeInTheDocument();
    await userEvent.unhover(button);

    setOn(true);
    expect(button).toHaveAttribute("aria-pressed", "true");
    await userEvent.hover(button);
    expect(await screen.findByText("Turn the safety view off")).toBeInTheDocument();
    expect(screen.queryByText("Safety view off")).toBeNull();
  });
});
