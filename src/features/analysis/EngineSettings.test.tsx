import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { renderWithMantine } from "@/test/render";
import { EngineSettingsFields } from "./EngineSettings";

const update = vi.fn();
beforeEach(() => {
  update.mockReset();
  useSettingsStore.setState({
    settings: { ...DEFAULT_SETTINGS, analysisDepth: 22, engineLineCount: 3 },
    update,
  });
});

describe("engine settings", () => {
  it("shows the depth and saves it when the slider is let go", async () => {
    renderWithMantine(<EngineSettingsFields />);
    expect(screen.getByTestId("depth-value")).toHaveTextContent("22");
    screen.getByRole("slider").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("depth-value")).toHaveTextContent("23");
    expect(update).toHaveBeenCalledWith("analysisDepth", 23);
  });

  it("sets the number of lines, unless the lines are switched off", async () => {
    const { rerender } = renderWithMantine(<EngineSettingsFields />);
    await userEvent.click(screen.getByLabelText("5"));
    expect(update).toHaveBeenCalledWith("engineLineCount", 5);
    update.mockReset();
    rerender(<EngineSettingsFields linesDisabled />);
    expect(screen.getByLabelText("1")).toBeDisabled();
  });
});
