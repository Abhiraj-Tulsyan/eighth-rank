import { describe, expect, it } from "vitest";
import { SETTINGS_TABS, tabFromHash } from "./SettingsPage";

describe("settings tabs", () => {
  it("each tab has its own address; older addresses and unknown ones still land well", () => {
    for (const tab of SETTINGS_TABS) expect(tabFromHash(tab)).toBe(tab);
    expect(tabFromHash("")).toBe("general");
    expect(tabFromHash("blindfold")).toBe("voice"); // older links (and a game's "Set up voice")
    expect(tabFromHash("nonsense")).toBe("general");
    expect(SETTINGS_TABS).toEqual(["general", "voice", "accounts", "updates", "error-reports", "about"]);
  });
});
