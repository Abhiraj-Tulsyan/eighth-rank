import { webcrypto } from "node:crypto";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useGameStore } from "@/features/game/gameStore";
import { nativeOnline } from "@/features/online/backend";
import { useCallStore } from "@/features/online/callStore";
import { OnlineDialog } from "@/features/online/OnlineDialog";
import { useOnlineStore } from "@/features/online/onlineStore";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { mockCommands } from "@/lib/bindings";
import {
  allowed,
  answerAge,
  canCommunicate,
  changePermission,
  readFamily,
  unanswered,
  useFamily,
} from "@/lib/family";
import { renderWithMantine } from "@/test/render";
import { AgeQuestion, useOnlineEntry } from "./FamilyControls";
import { PhoneSettings } from "./PhoneSettings";
import { phoneOnline } from "./phoneServices";

afterEach(() => vi.unstubAllGlobals());
function fixture() {
  vi.stubGlobal("crypto", webcrypto);
  useFamily.setState(unanswered, true);
  let data = "";
  mockCommands({
    settingsSet: ({ valueJson }) => {
      data = valueJson;
      return null;
    },
  });
  return () => data;
}
function Entry({ go }: { go: () => void }) {
  const { enter, prompt } = useOnlineEntry();
  return (
    <>
      {prompt}
      <button type="button" onClick={() => enter(go)}>
        Online
      </button>
      <button type="button" onClick={() => enter(go)}>
        Sessions
      </button>
    </>
  );
}
const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("offers only two neutral answers and saves the first one", async () => {
  const stored = fixture();
  renderWithMantine(<AgeQuestion />);
  expect(screen.queryByLabelText(/birth/i)).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(2);
  expect(canCommunicate()).toBe(false);
  tap("No");
  expect(screen.getByRole("button", { name: "Yes" })).toBeDisabled();
  await waitFor(() => expect(readFamily(stored()).age).toBe("child"));
  await answerAge(true);
  expect(canCommunicate()).toBe(false);
});
it("13 or older skips family controls, Play safely and the restricted warning on both entry points", async () => {
  const stored = fixture();
  await answerAge(true);
  useFamily.setState(readFamily(stored()), true);
  const go = vi.fn();
  renderWithMantine(
    <>
      <PhoneSettings showChesscomGames={() => undefined} />
      <Entry go={go} />
    </>,
  );
  expect(screen.queryByText("Parent controls")).toBeNull();
  tap("Online");
  tap("Sessions");
  expect(go).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Play safely|Chat and Talk are off/)).toBeNull();
  expect(canCommunicate()).toBe(true);
});
it.each([false, true])(
  "under 13, one reminder shared between Online and Sessions with permission %s",
  async (enabled) => {
    const stored = fixture();
    await answerAge(false);
    if (enabled) expect(await changePermission("546328", "546328")).toBeNull();
    const go = vi.fn();
    renderWithMantine(
      <>
        <PhoneSettings showChesscomGames={() => undefined} />
        <Entry go={go} />
      </>,
    );
    expect(screen.getByText("Parent controls")).toBeVisible();
    // Settings is a menu: its parts open one at a time.
    tap("General");
    expect(screen.getByLabelText("Your name")).toBeVisible();
    tap("Back to Settings");
    tap("Help and about");
    expect(screen.getByText("Report an issue")).toBeVisible();
    tap("Back to Settings");
    tap("Sessions");
    expect(screen.getByText("Play safely")).toBeVisible();
    expect(!!screen.queryByText(/Chat and Talk are off/)).toBe(!enabled);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("I understand"));
    tap("Continue");
    await waitFor(() => expect(go).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(readFamily(stored()).safety).toBe(true);
    tap("Online");
    expect(go).toHaveBeenCalledTimes(2);
    expect(canCommunicate()).toBe(enabled);
  },
);
it("neither a corrupt record nor a wrong PIN unlocks communication, including after restart", async () => {
  const stored = fixture();
  for (const raw of ["bad", '{"age":"child","enabled":true}', '{"age":"child","enabled":true,"pin":{}}'])
    expect(allowed(readFamily(raw))).toBe(false);
  await answerAge(false);
  expect(await changePermission("abc", "abc")).toContain("six-digit");
  expect(await changePermission("246810", "111111")).toContain("match");
  expect(await changePermission("246810", "246810")).toBeNull();
  expect(stored()).not.toContain("246810");
  expect(await changePermission("246810", "")).toBeNull();
  expect(canCommunicate()).toBe(false);
  for (let i = 0; i < 5; i++) await changePermission("222222", "");
  useFamily.setState(readFamily(stored()), true);
  expect(await changePermission("246810", "")).toContain("Wait");
  expect(canCommunicate()).toBe(false);
});
it.each(["older", "child"] as const)("permits accepting and sending when allowed (%s)", async (age) => {
  fixture();
  await answerAge(age === "older");
  if (age === "child") await changePermission("135790", "135790");
  const call = vi.fn(),
    chat = vi.fn(),
    send = vi.fn(),
    mic = vi.fn();
  const api = phoneOnline({ ...nativeOnline, call, chat, send }, mic);
  for (const action of ["accept", "talk", "voiceOn"] as const) await api.call("g", action);
  for (const action of ["invite", "accept"] as const) await api.chat("g", action);
  await api.send("g", { type: "chat", text: "Hello" });
  expect(mic).toHaveBeenCalledTimes(3);
  expect(call).toHaveBeenCalledTimes(3);
  expect(chat).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledOnce();
});

it("ignores rapid conflicting age choices during a slow settings write", async () => {
  fixture();
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  const set = vi.fn(async () => {
    await wait;
    return null;
  });
  mockCommands({ settingsSet: set });
  renderWithMantine(<AgeQuestion />);
  tap("No");
  tap("Yes");
  release();
  await waitFor(() => expect(useFamily.getState().age).toBe("child"));
  expect(set).toHaveBeenCalledOnce();
});

it("keeps a paused call reachable after play ends until the call is closed", async () => {
  fixture();
  await answerAge(false);
  await changePermission("135790", "135790");
  useCallStore.getState().take("old", {
    available: "yes",
    phase: "inCall",
    paused: true,
    friendPaused: false,
    hearing: false,
    notArriving: false,
    notice: null,
  });
  renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
  tap("Manage");
  await waitFor(() => expect(screen.getByText(/Finish your online game/)).toBeVisible());
  expect(screen.queryByLabelText("Parent PIN")).toBeNull();
  act(() => useCallStore.getState().forget("old"));
  expect(await screen.findByLabelText("Parent PIN")).toBeVisible();
});

it.each(["older", "restricted", "permitted"])(
  "shows the warning on both actual join forms only when restricted (%s)",
  async (player) => {
    fixture();
    await answerAge(player === "older");
    if (player === "permitted") await changePermission("135790", "135790");
    useOnlineStore.setState({ dialogOpen: true, gate: { kind: "open" }, tab: "join" });
    renderWithMantine(
      <>
        <OnlineDialog phone />
        <SessionsPage studentOnly />
      </>,
    );
    expect(screen.getByTestId("online-code-input")).toBeVisible();
    expect(screen.getByTestId("session-code-input")).toBeVisible();
    expect(screen.queryAllByText(/Chat and Talk are off/)).toHaveLength(player === "restricted" ? 2 : 0);
  },
);
it("a parent can turn communication off while the clock of a game on this phone runs", async () => {
  fixture();
  useFamily.setState({ age: "child", safety: true, enabled: true });
  useGameStore.getState().startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
  useGameStore.getState().tryMove("e2", "e4");
  renderWithMantine(<PhoneSettings showChesscomGames={() => undefined} />);
  tap("Manage");
  await screen.findByRole("dialog", { name: "Parent controls" });
  expect(screen.getByRole("button", { name: "Turn off communication" })).toBeInTheDocument();
});
