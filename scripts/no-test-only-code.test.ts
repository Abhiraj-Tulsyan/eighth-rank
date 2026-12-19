// The build guard of vite.config.ts: no test-only code in any build but the browser test build.
import type { OutputBundle, PluginContext } from "rollup";
import { describe, expect, it } from "vitest";
import { noTestOnlyCode, TEST_ONLY_MARKER } from "./no-test-only-code";

/** Runs the plugin's check over files named with their contents. */
function check(files: Record<string, string>): void {
  const bundle = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [
      name,
      name.endsWith(".js") ? { type: "chunk", code: text } : { type: "asset", source: text },
    ]),
  ) as unknown as OutputBundle;
  const context = {
    error: (message: string) => {
      throw new Error(message);
    },
  } as unknown as PluginContext;
  const hook = noTestOnlyCode().generateBundle as (this: PluginContext, o: unknown, b: OutputBundle) => void;
  hook.call(context, {}, bundle);
}

describe("no test-only code in a build", () => {
  it("passes a build without the marker", () => {
    expect(() =>
      check({ "assets/index.js": "console.log(1)", "assets/index.css": "a{color:red}" }),
    ).not.toThrow();
  });

  it("fails a build whose stylesheet or script carries the test-only stylesheet", () => {
    expect(() => check({ "assets/index.css": `/*! ${TEST_ONLY_MARKER}: … */ *{}` })).toThrow(
      /assets\/index\.css/,
    );
    expect(() => check({ "assets/index.js": `const s = "${TEST_ONLY_MARKER}"` })).toThrow(/test-only code/);
  });

  it("skips source maps, which quote the import in main.tsx", () => {
    expect(() =>
      check({ "assets/index.js.map": `{"sourcesContent":["${TEST_ONLY_MARKER}"]}` }),
    ).not.toThrow();
  });

  it("is a build check only, kept out of the browser test build by vite.config.ts", () => {
    expect(noTestOnlyCode().apply).toBe("build");
  });
});
