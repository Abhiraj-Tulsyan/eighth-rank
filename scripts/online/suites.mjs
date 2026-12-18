// Keep local and CI coverage in one list. Unknown CI labels must fail closed.
const suites = new Map([
  ["games", ["e2e-app/online.test.ts", "e2e-app/onlineVersions.test.ts"]],
  ["sessions", ["e2e-app/onlineSessions.test.ts", "e2e-app/onlineVoice.test.ts"]],
  ["boards", ["e2e-app/onlineBoards.test.ts"]],
]);

export function onlineTestFiles(suite) {
  if (suite === undefined) return [...suites.values()].flat();
  const files = suites.get(suite);
  if (!files) throw new Error(`Unknown E2E_ONLINE_SUITE: ${suite}`);
  return [...files];
}
