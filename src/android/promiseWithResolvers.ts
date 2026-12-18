// Emittery uses this when waiting for Stockfish's UCI handshake. Some Android
// WebViews predate the method even on phones running Android 14.
function withResolvers<T>(this: PromiseConstructor) {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new this<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function installPromiseWithResolvers(
  ctor: PromiseConstructor,
): asserts ctor is PromiseConstructor & { withResolvers: typeof withResolvers } {
  if ("withResolvers" in ctor && typeof ctor.withResolvers === "function") return;
  Object.defineProperty(ctor, "withResolvers", { value: withResolvers, configurable: true, writable: true });
}
