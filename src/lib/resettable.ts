/**
 * Module-level state (a swappable backend, a cache) registers how to put
 * itself back to its starting value. The unit tests call `resetModuleState`
 * before and after every test (src/test/setup.ts), so no test sees what
 * another left behind. In the app nothing calls it: it only keeps a list.
 */
const resets = new Set<() => void>();

export function onTestReset(reset: () => void): void {
  resets.add(reset);
}

export function resetModuleState(): void {
  for (const reset of resets) reset();
}
