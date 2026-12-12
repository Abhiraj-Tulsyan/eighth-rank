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
    // No online game to return to.
    onlineSaved: () => null,
    // No error report waiting to be sent.
    errorReportsPending: () => [],
    // The start-up update check: this is the newest version (the one the app says it is).
    updateCheck: async () => ({
      kind: "upToDate",
      current: (await handlers.appInfo?.())?.version ?? "0.1.0",
    }),
  };
}

/** `mockCommands` with the start-up commands answered (`freshAppStart`) under the test's own handlers. */
export function mockAppCommands(handlers: Partial<MockCommandHandlers> = {}): MockCommandsHandle {
  return mockCommands({ ...freshAppStart(handlers), ...handlers });
}
