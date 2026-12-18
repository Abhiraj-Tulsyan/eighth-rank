import { expect, it } from "vitest";
import { installPromiseWithResolvers } from "./promiseWithResolvers";

function legacyWebView() {
  const WebViewPromise = class<T> extends Promise<T> {};
  // Shadow Node's native implementation without changing the test runner's Promise.
  Object.defineProperty(WebViewPromise, "withResolvers", { value: undefined, configurable: true });
  installPromiseWithResolvers(WebViewPromise);
  return WebViewPromise;
}

it("resolves an engine event on an older WebView", async () => {
  const WebViewPromise = legacyWebView();
  const { promise, resolve } = WebViewPromise.withResolvers<string>();
  expect(promise).toBeInstanceOf(WebViewPromise);
  resolve("readyok");
  await expect(promise).resolves.toBe("readyok");
});

it("rejects a pending event when startup fails", async () => {
  const WebViewPromise = legacyWebView();
  const { promise, reject } = WebViewPromise.withResolvers();
  const error = new Error("Stockfish stopped");
  reject(error);
  await expect(promise).rejects.toBe(error);
});

it("preserves an existing native implementation", () => {
  const WebViewPromise = class<T> extends Promise<T> {};
  const native = () => undefined;
  Object.defineProperty(WebViewPromise, "withResolvers", { value: native });
  installPromiseWithResolvers(WebViewPromise);
  expect(WebViewPromise.withResolvers).toBe(native);
});
