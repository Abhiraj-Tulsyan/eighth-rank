/**
 * The IPC mocks of tests that start the whole app (`renderApp`): the
 * commands the app sends by itself at start are answered as a fresh real app
 * answers them, so they never show up as "No mock handler registered" in the
 * test output. A test's own handlers come on top and win.
 */
import { type MockCommandHandlers, type MockCommandsHandle, mockCommands } from "@/lib/bindings";

/** What a fresh real app answers at start (an empty data folder, the newest version). */
export function freshAppStart(handlers: Partial<MockCommandHandlers> = {}): Partial<MockCommandHandlers> {
  return {
    // The computer the engines are sized by: 16 threads and 16 GB (it reports
    // 15.5 GiB), so the analysis gets 8 threads and 512 MB.
    systemResources: () => ({ platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 }),
    // No online game to return to.
    onlineGames: () => [],
    // No error report waiting to be sent.
    errorReportsPending: () => [],
    // The start-up update check: this is the newest version (the one the app says it is).
    updateCheck: async () => ({
      kind: "upToDate",
      current: (await handlers.appInfo?.())?.version ?? "0.1.0",
    }),
  };
}

/**
 * The first-start name question (settings/NameAsk.tsx) was answered already,
 * as in an app that has been opened before: a test's settings have it unless
 * they say `player.nameAsked` themselves (the tests of the question do).
 */
const NAME_ASKED = { key: "player.nameAsked", valueJson: "true" };

/** `mockCommands` with the start-up commands answered (`freshAppStart`) under the test's own handlers. */
export function mockAppCommands(handlers: Partial<MockCommandHandlers> = {}): MockCommandsHandle {
  const settings = handlers.settingsGetAll;
  const withNameAsked: Partial<MockCommandHandlers> = settings
    ? {
        settingsGetAll: async () => {
          const all = await settings();
          return all.some((e) => e.key === NAME_ASKED.key) ? all : [...all, NAME_ASKED];
        },
      }
    : {};
  return mockCommands({ ...freshAppStart(handlers), ...handlers, ...withNameAsked });
}
