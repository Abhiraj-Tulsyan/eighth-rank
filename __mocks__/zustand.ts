/**
 * Unit tests only (vitest loads this in place of zustand: src/test/setup.ts).
 * Every store the app creates is remembered with its starting state, so the
 * global hooks in src/test/setup.ts can put every store back before and after
 * each test. A store added later is covered without anyone remembering to.
 * This is zustand's documented way to reset stores between tests.
 */
import { vi } from "vitest";
import type * as Zustand from "zustand";

export * from "zustand";

const actual = await vi.importActual<typeof Zustand>("zustand");

/** Every store created so far, with the state it started with. */
export const storeRegistry = new Map<Zustand.StoreApi<unknown>, unknown>();

function remember<S>(store: Zustand.StoreApi<S>): void {
  storeRegistry.set(store as Zustand.StoreApi<unknown>, store.getInitialState());
}

/** Puts every store back to the state it started with. */
export function resetAllStores(): void {
  for (const [store, initial] of storeRegistry) store.setState(initial, true);
}

export const create = (<T>(stateCreator?: Zustand.StateCreator<T, [], []>) => {
  const make = (creator: Zustand.StateCreator<T, [], []>) => {
    const store = actual.create(creator);
    remember(store);
    return store;
  };
  return stateCreator ? make(stateCreator) : make;
}) as typeof Zustand.create;

export const createStore = (<T>(stateCreator?: Zustand.StateCreator<T, [], []>) => {
  const make = (creator: Zustand.StateCreator<T, [], []>) => {
    const store = actual.createStore(creator);
    remember(store);
    return store;
  };
  return stateCreator ? make(stateCreator) : make;
}) as typeof Zustand.createStore;
