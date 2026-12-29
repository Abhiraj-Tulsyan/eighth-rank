import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { renderWithMantine } from "@/test/render";
import { EngineSettingsFields, MoveFeedbackSwitch } from "./EngineSettings";

const update = vi.fn();
beforeEach(() => {
  update.mockReset().mockImplementation(async (name: string, value: unknown) => {
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, [name]: value } }));
    return true;
  });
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

  it("goes from depth 5 to 28 on a computer", async () => {
    renderWithMantine(<EngineSettingsFields />);
    screen.getByRole("slider").focus();
    await userEvent.keyboard("{End}");
    expect(update).toHaveBeenLastCalledWith("analysisDepth", 28);
    await userEvent.keyboard("{Home}");
    expect(update).toHaveBeenLastCalledWith("analysisDepth", 5);
  });

  it("only offers one to three lines on Android", async () => {
    renderWithMantine(<EngineSettingsFields phone />);
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByLabelText("3")).toBeChecked();
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuemax", "15");
    await userEvent.click(screen.getByLabelText("2"));
    expect(update).toHaveBeenCalledWith("engineLineCount", 2);
  });

  it("keeps the preference while feedback is unavailable below depth seven", () => {
    renderWithMantine(<MoveFeedbackSwitch />);
    const feedback = screen.getByLabelText("Move feedback");
    for (const depth of [6, 5, 7]) {
      act(() => useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, analysisDepth: depth } }));
      if (depth < 7) {
        expect(feedback).toBeDisabled();
        expect(feedback).not.toBeChecked();
        expect(screen.getByText(/Requires depth 7/)).toBeVisible();
      } else {
        expect(feedback).toBeEnabled();
        expect(feedback).toBeChecked();
        expect(screen.queryByText(/Requires depth 7/)).toBeNull();
      }
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("sets the number of lines, unless the lines are switched off", async () => {
    const { rerender } = renderWithMantine(<EngineSettingsFields />);
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    await userEvent.click(screen.getByLabelText("1"));
    expect(update).toHaveBeenCalledWith("engineLineCount", 1);
    update.mockReset();
    rerender(<EngineSettingsFields linesDisabled />);
    expect(screen.getByLabelText("1")).toBeDisabled();
  });
});
