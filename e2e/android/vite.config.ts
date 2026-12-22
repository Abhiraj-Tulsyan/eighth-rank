import { defineConfig, mergeConfig } from "vite";
import app from "../../vite.config.ts";

/**
 * The phone app's browser test build (the `android` Playwright project): the Android shell
 * (src/android/main.tsx) as `tauri android build` makes it, with the Rust backend mocked as in
 * the desktop test build (`--mode e2e`). Served by the same preview server, under /android/.
 */
export default defineConfig((env) =>
  mergeConfig(app(env), {
    base: "/android/",
    define: {
      "import.meta.env.VITE_ANDROID": JSON.stringify("1"),
      "import.meta.env.VITE_ANDROID_RELEASE": JSON.stringify("0"),
    },
    plugins: [
      {
        name: "eighth-rank-e2e-android",
        transformIndexHtml: {
          order: "pre" as const,
          handler: (html: string) => html.replace("/src/main.tsx", "/e2e/android/main.ts"),
        },
      },
    ],
    build: { outDir: "dist-e2e/android", emptyOutDir: true, sourcemap: false },
  }),
);
