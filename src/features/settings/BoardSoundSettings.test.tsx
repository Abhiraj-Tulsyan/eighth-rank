import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { mockCommands } from "@/lib/bindings";
import { renderWithMantine } from "@/test/render";
import { BoardSoundSettings } from "./BoardSoundSettings";
import { useSettingsStore } from "./settingsStore";

describe("the volume slider", () => {
  let saved: string[];
  let full: boolean;
  beforeEach(async () => {
    saved = [];
    full = false;
    mockCommands({
      settingsGetAll: () => [{ key: "sound.volume", valueJson: "35" }],
      settingsSet: async ({ valueJson }) => {
        if (full) throw { kind: "database", message: "disk full" };
        saved.push(valueJson);
        return null;
      },
    });
    await useSettingsStore.getState().load();
    renderWithMantine(<BoardSoundSettings compact />);
  });
  const shows = (volume: number) => {
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", String(volume));
    expect(screen.getByText(`${volume}%`, { selector: "strong" })).toBeInTheDocument();
  };

  it("saves a new volume and shows it", async () => {
    shows(35);
    screen.getByRole("slider").focus();
    await userEvent.keyboard("{ArrowRight}");
    shows(36);
    expect(saved).toEqual(["36"]);
  });

  it("goes back to the stored volume when the new one could not be saved, and saves the next", async () => {
    full = true;
    screen.getByRole("slider").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(useSettingsStore.getState().saveError).toBe("disk full");
    shows(35);
    full = false;
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    shows(37);
    expect(saved).toEqual(["36", "37"]);
  });

  it("while it is dragged, shows its place and saves nothing until it is let go", async () => {
    const track = document.querySelector(".mantine-Slider-trackContainer") as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 10 }) as DOMRect;
    const frame = () => act(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
    fireEvent.mouseDown(track, { clientX: 50, clientY: 5 });
    await frame();
    shows(50);
    fireEvent.mouseMove(document, { clientX: 80, clientY: 5 });
    await frame();
    shows(80);
    expect(useSettingsStore.getState().settings.soundVolume).toBe(35);
    expect(saved).toEqual([]);
    full = true;
    fireEvent.mouseUp(document);
    await frame();
    shows(35);
  });
});
