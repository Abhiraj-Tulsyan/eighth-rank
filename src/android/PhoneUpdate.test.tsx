import type { Channel } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { useGameStore } from "@/features/game/gameStore";
import { startAutosave, useAutosaveStore } from "@/features/games/savedGames";
import { nativeOnline, type OnlineBackend, setOnlineBackend } from "@/features/online/backend";
import { useCallStore } from "@/features/online/callStore";
import { OnlineDialog } from "@/features/online/OnlineDialog";
import { useOnlineSaves } from "@/features/online/onlineService";
import { useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { UNSAVED } from "@/features/updates/unsaved";
import { setLinkOpener } from "@/lib/links";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { renderWithMantine } from "@/test/render";
import { PhoneUpdate, UPDATE_BLOCKED, updatePhone } from "./PhoneUpdate";

type Install = { percent: (n: number) => void; fail: (code: string) => void; done: () => void };

/**
 * Android and Rust: a newer version is there, and each install waits for the test. `stopped`: the
 * installs that Cancel named (Android stops those and no other, begun or not).
 */
function android(others: Record<string, () => unknown> = {}) {
  const calls: string[] = [];
  const installs: Install[] = [];
  const ids: number[] = [];
  const cancelled: number[] = [];
  const stopped = () => ids.flatMap((id, n) => (cancelled.includes(id) ? [n] : []));
  mockIPC((command, args) => {
    if (command === "android_update_cancel") {
      cancelled.push((args as { id: number }).id);
      return void calls.push("cancel");
    }
    if (command === "android_update_ask") return void calls.push("ask");
    if (command !== "android_update") return others[command]?.();
    const { install, id, onProgress } = args as {
      install: boolean;
      id: number;
      onProgress: Channel<number>;
    };
    calls.push(install ? "install" : "check");
    if (install) ids.push(id);
    if (!install) return others.check?.() ?? "available";
    return new Promise((resolve, reject) => {
      installs.push({
        percent: (n) => onProgress.onmessage(n),
        fail: reject,
        done: () => resolve("available"),
      });
    });
  });
  return { calls, installs, ids, stopped };
}
const update = () => screen.findByRole("dialog", { name: "Update 8th Rank" });
/** The dialog fades in. */
const sees = (text: string | RegExp) => waitFor(() => expect(screen.getByText(text)).toBeVisible());
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("updating the GitHub copy", () => {
  it("shows the download, then that Android installs it and closes the app", async () => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => void updatePhone());
    const dialog = await update();
    await sees("Looking for the newest version…");
    await waitFor(() => expect(installs).toHaveLength(1));
    expect(calls).toEqual(["check", "install"]);
    act(() => installs[0]?.percent(42));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Downloading, 42%. It is about 200 MB, so Wi-Fi is best. Keep 8th Rank open.",
    );
    expect(within(dialog).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    act(() => installs[0]?.percent(100));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Android is installing it, and may ask you first. 8th Rank closes when it is done: open it again.",
    );
    // Too late to cancel: Android has the file.
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    // Android does not ask each time. When it does, its question can be shown again.
    expect(within(dialog).queryByRole("button", { name: "Show Android's question" })).toBeNull();
    act(() => installs[0]?.percent(101));
    fireEvent.click(within(dialog).getByRole("button", { name: "Show Android's question" }));
    expect(calls).toEqual(["check", "install", "ask"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await closed();
    expect(calls).toEqual(["check", "install", "ask"]);
  });

  it("has a number that no update of an earlier window had (Rust keeps the cancelled ones)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 5_000 });
    const { ids, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(ids).toEqual([5_000]));
    // Nor one of this window, also with the clock set back.
    act(() => installs[0]?.fail("failed"));
    await sees("Android did not install the update.");
    vi.setSystemTime(4_000);
    act(() => void updatePhone());
    await waitFor(() => expect(ids).toEqual([5_000, 5_001]));
  });

  it("Android's refusal stays, also when it comes before the end of the download is told", async () => {
    const { installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(99));
    act(() => installs[0]?.fail("failed"));
    await sees("Android did not install the update.");
    act(() => installs[0]?.percent(100));
    expect(screen.getByRole("alert")).toHaveTextContent("Android did not install the update.");
    expect(screen.queryByText(/^Android is installing it/)).toBeNull();
  });

  it("Cancel stops the download, and what still comes of it shows nothing", async () => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(7));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await closed();
    expect(calls).toEqual(["check", "install", "cancel"]);
    // A second update is running when the first one's last messages arrive.
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(2));
    const asked = calls.length;
    act(() => installs[1]?.percent(3));
    act(() => installs[0]?.percent(9));
    await act(async () => installs[0]?.fail("cancelled"));
    await sees(/^Downloading, 3%/);
    expect(calls).toHaveLength(asked);
  });

  it("Cancel while it still looks for the version: nothing is downloaded, now or a moment later", async () => {
    let answer = (_: string) => {};
    const checked = new Promise<string>((resolve) => {
      answer = resolve;
    });
    const { calls, installs, stopped } = android({ check: () => checked });
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await closed();
    await act(async () => answer("available"));
    expect(calls).toEqual(["check", "cancel"]);
    // Pressed just after the download was asked for: Android knows which one when it comes to it.
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    act(() => installs[0]?.percent(0));
    expect(calls).toEqual(["check", "cancel", "check", "install", "cancel"]);
    expect(stopped()).toEqual([0]);
    await closed();
  });

  it("Cancel stops the update it was pressed on, whatever another one does since", async () => {
    let check = async () => "available";
    const { installs, stopped } = android({ check: () => check() });
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await closed();
    expect(stopped()).toEqual([0]);
    // The next one fails before it asks for a download…
    check = () => Promise.reject("offline");
    act(() => void updatePhone());
    await sees("offline");
    expect(stopped()).toEqual([0]);
    // …and one that downloads is not stopped by what still comes of the first.
    check = async () => "available";
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(installs).toHaveLength(2));
    act(() => installs[0]?.percent(0));
    act(() => installs[1]?.percent(4));
    await sees(/^Downloading, 4%/);
    expect(stopped()).toEqual([0]);
  });

  it("a call that comes just before the download begins stops it", async () => {
    const { installs, stopped } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => useClassroom.setState({ phase: "live" }));
    await sees(UPDATE_BLOCKED);
    expect(stopped()).toEqual([0]);
    act(() => installs[0]?.percent(0));
    await sees(UPDATE_BLOCKED);
  });

  it("a friend who joins a waiting code during the download keeps the game: the update stops", async () => {
    const { calls, installs } = android();
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    renderWithMantine(<PhoneUpdate />);
    const online = useOnlineStore.getState();
    await act(() => online.createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" }));
    await waitFor(() => expect(useOnlineStore.getState().create.step).toBe("waiting"));
    act(() => online.keepWaiting());
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(30));
    await sees(/^Downloading, 30%/);
    await act(async () => hooks.friendJoins());
    await sees(UPDATE_BLOCKED); // At once: a slow download may say nothing for a while.
    act(() => installs[0]?.percent(31));
    await act(async () => installs[0]?.fail("cancelled"));
    await sees(UPDATE_BLOCKED);
    expect(calls).toEqual(["check", "install", "cancel"]);
  });

  it.each([
    ["network", "The download stopped. Check your connection."],
    ["space", "There is not enough free space on this phone for the update."],
    ["blocked", "This phone's protection or settings stopped the update."],
    ["failed", "Android did not install the update."],
  ])("%s: says why, and Try again starts over", async (code, reason) => {
    const { installs } = android();
    const open = vi.fn(async () => {});
    setLinkOpener(open);
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    await act(async () => installs[0]?.fail(code));
    await sees(reason);
    fireEvent.click(screen.getByText("Download it from GitHub instead"));
    expect(open).toHaveBeenCalledWith("https://github.com/Abhiraj-Tulsyan/eighth-rank/releases");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(installs).toHaveLength(2));
    expect(screen.queryByText(reason)).toBeNull();
  });

  it("before Android's part has begun it may be a Google Play copy: no link to GitHub's APK", async () => {
    // Android would refuse that APK over it: Google Play signs with another key.
    const reason = "Could not check the latest 8th Rank release. Check your connection and try again.";
    mockIPC((command) => (command === "android_update" ? Promise.reject(reason) : undefined));
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await sees(reason);
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(screen.queryByText("Download it from GitHub instead")).toBeNull();
  });

  it.each(["cancelled", "done"])(
    "Android's question answered No, or Google Play opened: %s closes it",
    async (end) => {
      const { installs } = android();
      renderWithMantine(<PhoneUpdate />);
      act(() => void updatePhone());
      await update();
      await waitFor(() => expect(installs).toHaveLength(1));
      await act(async () => (end === "done" ? installs[0]?.done() : installs[0]?.fail(end)));
      await closed();
    },
  );

  const inTheWay: [string, () => void][] = [
    ["a session", () => useClassroom.setState({ phase: "live" })],
    [
      "a game with a clock running",
      () => {
        const game = useGameStore.getState();
        game.startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
        game.tryMove("e2", "e4");
      },
    ],
    ["the Online window", () => useOnlineStore.setState({ dialogOpen: true })],
    [
      "a call",
      () => useCallStore.setState({ calls: { g: { view: { phase: "inCall", paused: false } } as never } }),
    ],
    [
      "a call with my voice off",
      () => useCallStore.setState({ calls: { g: { view: { phase: "inCall", paused: true } } as never } }),
    ],
    [
      "a call that rings",
      () => useCallStore.setState({ calls: { g: { view: { phase: "ringing", paused: false } } as never } }),
    ],
  ];
  it.each(inTheWay)("%s that begins during the download stops it", async (_, begin) => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(99));
    act(begin);
    await sees(UPDATE_BLOCKED);
    expect(calls).toEqual(["check", "install", "cancel"]);
  });

  it.each(inTheWay)("never interrupts %s: it says what to finish first", async (_, begin) => {
    const { calls } = android();
    begin();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await sees(UPDATE_BLOCKED);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await closed();
  });
});

describe("a game that is not saved", () => {
  it("whose time ran out while the phone slept is saved as lost before the update", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { calls } = android();
    onTestFinished(
      startAutosave({
        save: async ({ result }) => {
          calls.push(`saved ${result}`);
          return "id";
        },
        engineName: () => "",
      }),
    );
    const game = useGameStore.getState();
    game.startFriendGame({ timeControl: { minutes: 5, increment: 0 }, turnBoard: false });
    game.tryMove("e2", "e4");
    await waitFor(() => expect(useAutosaveStore.getState().saving).toBe(false));
    vi.setSystemTime(Date.now() + 301_000);
    void updatePhone();
    await waitFor(() => expect(calls).toEqual(["saved *", "saved 1-0", "check", "install"]));
  });

  const notSaved: [string, () => void, () => void][] = [
    [
      "the game on the board",
      () => useAutosaveStore.setState({ error: "The game could not be saved: disk full" }),
      () => useAutosaveStore.setState({ error: null }),
    ],
    [
      "an earlier game",
      () => useAutosaveStore.setState({ unsavedPrevious: 1 }),
      () => useAutosaveStore.setState({ unsavedPrevious: 0 }),
    ],
    [
      "an online game",
      () => useOnlineSaves.setState({ unsaved: 1 }),
      () => useOnlineSaves.setState({ unsaved: 0 }),
    ],
  ];
  it.each(notSaved)("%s: nothing is downloaded before it is saved", async (_, fails, works) => {
    const { calls, installs } = android();
    const retry = vi.fn(works);
    useAutosaveStore.setState({ retryPrevious: retry });
    fails();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    const dialog = await update();
    await sees(UNSAVED);
    expect(calls).toEqual([]);
    expect(within(dialog).queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry save" }));
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.click(await within(dialog).findByRole("button", { name: "Update" }));
    await waitFor(() => expect(installs).toHaveLength(1));
  });

  const running: [string, (saving: boolean) => void][] = [
    ["on the board", (saving) => useAutosaveStore.setState({ saving })],
    ["online", (saving) => useOnlineSaves.setState({ saving })],
  ];
  it.each(running)("a save %s that is running ends before anything is downloaded", async (_, set) => {
    const { calls, installs } = android();
    set(true);
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await sees("Looking for the newest version…");
    await act(async () => {});
    expect(calls).toEqual([]);
    act(() => set(false));
    await waitFor(() => expect(installs).toHaveLength(1));
  });

  it.each(running)(
    "a save %s that still runs once the failed one is saved: not saved yet",
    async (_, set) => {
      android();
      useOnlineSaves.setState({ unsaved: 1 });
      renderWithMantine(<PhoneUpdate />);
      act(() => void updatePhone());
      await sees(UNSAVED);
      act(() => {
        set(true);
        useOnlineSaves.setState({ unsaved: 0 });
      });
      expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
      expect(screen.getByRole("button", { name: "Retry save" })).toBeDisabled();
      act(() => set(false));
      await sees("Your game is saved.");
    },
  );

  it("a running save that fails stops the update before it begins, and Cancel while it runs too", async () => {
    const { calls } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => useAutosaveStore.setState({ saving: true }));
    act(() => void updatePhone());
    await sees("Looking for the newest version…");
    // As startAutosave tells it: the error, then the end of the save.
    act(() => useAutosaveStore.setState({ error: "The game could not be saved: disk full" }));
    await sees(UNSAVED);
    act(() => useAutosaveStore.setState({ saving: false }));
    await act(async () => {});
    expect(calls).not.toContain("check");
    act(() => useAutosaveStore.setState({ error: null, saving: true }));
    expect(screen.queryByText("Your game is saved.")).toBeNull(); // Not before the save has ended.
    act(() => useAutosaveStore.setState({ saving: false }));
    await sees("Your game is saved.");
    act(() => useAutosaveStore.setState({ saving: true }));
    act(() => void updatePhone());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    act(() => useAutosaveStore.setState({ saving: false }));
    await act(async () => {});
    expect(calls).not.toContain("check");
  });

  it.each(notSaved)("%s: a save that fails during the download stops it", async (_, fails) => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(60));
    act(fails);
    await sees(UNSAVED);
    expect(calls).toEqual(["check", "install", "cancel"]);
  });

  it.each([
    ["a save that fails", () => useOnlineSaves.setState({ unsaved: 1 }), UNSAVED],
    ["a session that begins", () => useClassroom.setState({ phase: "live" }), UPDATE_BLOCKED],
  ])("%s while Android installs without a question takes the update back", async (_, happens, why) => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(100));
    await sees(/^Android is installing it/);
    act(happens);
    await sees(why);
    expect(calls).toEqual(["check", "install", "cancel"]);
    await act(async () => installs[0]?.fail("cancelled"));
    await sees(why);
  });

  it("once Android asks, the answer to its question decides", async () => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(101));
    await sees("Show Android's question");
    act(() => useOnlineSaves.setState({ unsaved: 1 }));
    await sees("Show Android's question");
    expect(calls).toEqual(["check", "install"]);
  });
});

describe("closed while Android installs", () => {
  /** An update that Android has (`percent`: 100, or 101 once it asks), its window closed. */
  async function closedAt(percent: number) {
    const phone = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(phone.installs).toHaveLength(1));
    act(() => phone.installs[0]?.percent(percent));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await closed();
    return phone;
  }
  const nothing = async () => {
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
  };

  it("a friend who joins a waiting code still takes the update back, and nothing is shown", async () => {
    const { backend, hooks } = installOnlineMock(new URLSearchParams());
    setOnlineBackend(backend);
    const online = useOnlineStore.getState();
    await online.createGame({ timeControl: { minutes: 5, increment: 3 }, color: "white" });
    await waitFor(() => expect(useOnlineStore.getState().create.step).toBe("waiting"));
    online.keepWaiting();
    const { calls, installs, stopped } = await closedAt(100);
    expect(calls).toEqual(["check", "install"]);
    await act(async () => hooks.friendJoins());
    await nothing();
    await act(async () => installs[0]?.fail("cancelled"));
    await nothing();
    expect(calls).toEqual(["check", "install", "cancel"]);
    expect(stopped()).toEqual([0]);
  });

  it("a save that fails takes it back too, and Update starts a new one", async () => {
    const { calls, installs, stopped } = await closedAt(100);
    act(() => useOnlineSaves.setState({ unsaved: 1 }));
    await nothing();
    await act(async () => installs[0]?.fail("cancelled"));
    await nothing();
    expect(calls).toEqual(["check", "install", "cancel"]);
    act(() => void updatePhone());
    await sees(UNSAVED);
    act(() => useOnlineSaves.setState({ unsaved: 0 }));
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    await waitFor(() => expect(installs).toHaveLength(2));
    act(() => installs[1]?.percent(3));
    await sees(/^Downloading, 3%/);
    expect(stopped()).toEqual([0]);
  });

  it("Android's refusal is not shown any more", async () => {
    const { calls, installs } = await closedAt(100);
    await act(async () => installs[0]?.fail("failed"));
    await nothing();
    expect(calls).toEqual(["check", "install"]);
  });

  it("Update pressed again takes back the one before: nobody watches over that one any more", async () => {
    const { installs, stopped } = await closedAt(100);
    act(() => void updatePhone());
    await sees("Looking for the newest version…");
    await waitFor(() => expect(installs).toHaveLength(2));
    expect(stopped()).toEqual([0]);
  });

  it("closed at Android's question: the answer to it decides", async () => {
    const { calls, installs } = await closedAt(101);
    act(() => useOnlineSaves.setState({ unsaved: 1 }));
    await nothing();
    act(() => useOnlineSaves.setState({ unsaved: 0 }));
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(2));
    expect(calls).toEqual(["check", "install", "check", "install"]);
  });

  it("a question that comes after Close decides as well", async () => {
    const { calls, installs } = await closedAt(100);
    act(() => installs[0]?.percent(101));
    await nothing();
    act(() => useOnlineSaves.setState({ unsaved: 1 }));
    await nothing();
    expect(calls).toEqual(["check", "install"]);
  });
});

describe("an old copy that wants to go online", () => {
  function openDialog(gate: () => Promise<object>, backend: OnlineBackend = nativeOnline) {
    setOnlineBackend({ ...backend, gate: gate as never });
    renderWithMantine(
      <>
        <OnlineDialog phone onUpdate={updatePhone} />
        <PhoneUpdate />
      </>,
    );
    act(() => useOnlineStore.getState().openDialog());
  }

  it("Online: Update closes the question and starts the update", async () => {
    const { calls } = android();
    openDialog(async () => ({
      kind: "updateNeeded",
      update: { version: "0.9.9", currentVersion: "0.9.8" },
    }));
    await sees("Online play needs the newest 8th Rank (0.9.9). You have 0.9.8.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await update();
    expect(useOnlineStore.getState().dialogOpen).toBe(false);
    await waitFor(() => expect(calls).toEqual(["check", "install"]));
  });

  it("Online: a check that failed has Retry, which asks again, and no Update", async () => {
    const reason = "Could not check the latest 8th Rank release. Check your connection and try again.";
    const gate = vi
      .fn<() => Promise<object>>()
      .mockResolvedValueOnce({ kind: "checkFailed", reason })
      .mockResolvedValueOnce({ kind: "ok", version: "0.9.8" });
    openDialog(gate);
    await sees(reason);
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await sees("Create a game");
    expect(gate).toHaveBeenCalledTimes(2);
  });

  it.each(["Create game", "Join game"])("Online, open since before the release: %s", async (choice) => {
    const { calls } = android();
    const { backend } = installOnlineMock(new URLSearchParams());
    let current = true;
    const refused = async () => {
      current = false;
      throw { kind: "update", message: "Going online needs the newest 8th Rank (0.9.9). You have 0.9.8." };
    };
    const update = { version: "0.9.9", currentVersion: "0.9.8" };
    openDialog(async () => (current ? { kind: "ok", version: "0.9.8" } : { kind: "updateNeeded", update }), {
      ...backend,
      create: refused,
      join: refused,
    });
    if (choice === "Join game") await act(() => useOnlineStore.getState().joinGame("7KQ2-M9XA-3FD8"));
    else fireEvent.click(await screen.findByRole("button", { name: choice }));
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    await waitFor(() => expect(calls).toEqual(["check", "install"]));
  });

  it.each([
    ["update", "Going online needs the newest 8th Rank (0.9.9). You have 0.9.8."],
    ["online", "Could not check the latest 8th Rank release. Check your connection and try again."],
  ])("Sessions: a refusal of the kind %s", async (kind, message) => {
    const { calls } = android({ classroom_open: () => Promise.reject({ kind, message }) });
    renderWithMantine(
      <>
        <SessionsPage studentOnly onUpdate={updatePhone} />
        <PhoneUpdate />
      </>,
    );
    fireEvent.change(screen.getByTestId("session-code-input"), { target: { value: "7KQ2-M9XA-3FD8" } });
    fireEvent.click(screen.getByTestId("session-join"));
    expect(await screen.findByTestId("session-error")).toHaveTextContent(message);
    if (kind !== "update") return void expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await update();
    await waitFor(() => expect(calls).toEqual(["check", "install"]));
  });
});
