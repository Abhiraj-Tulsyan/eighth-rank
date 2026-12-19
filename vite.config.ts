/// <reference types="vitest/config" />
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { noTestOnlyCode } from "./scripts/no-test-only-code";

const host = process.env.TAURI_DEV_HOST;
const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

/**
 * `virtual:local-sounds`: while developing (`pnpm dev`, `pnpm tauri dev`), the
 * sounds in the git-ignored sounds-local/ folder, named move / capture /
 * castle / check / checkmate / wrong_move_puzzle / game_over. Builds and tests always get
 * none, so a local sound can never end up in a published app.
 */
function localSounds(): Plugin {
  const id = "virtual:local-sounds";
  let developing = false;
  return {
    name: "eighth-rank-local-sounds",
    configResolved(config) {
      developing = config.command === "serve" && !process.env.VITEST;
    },
    resolveId(source) {
      return source === id ? `\0${id}` : undefined;
    },
    load(resolved) {
      if (resolved !== `\0${id}`) return undefined;
      const dir = fileURLToPath(new URL("./sounds-local", import.meta.url));
      const found: Record<string, string> = {};
      if (developing && existsSync(dir)) {
        for (const file of readdirSync(dir)) {
          const m = /^(move|capture|castle|check|checkmate|wrong_move_puzzle|game_over)\.(wav|mp3|ogg)$/.exec(
            file,
          );
          // File names as the owner gave them; the kinds as the app calls them (sounds.ts).
          const kind: Record<string, string> = { wrong_move_puzzle: "wrongMove", game_over: "gameOver" };
          if (m?.[1]) found[kind[m[1]] ?? m[1]] = `/sounds-local/${file}`;
        }
      }
      return `export default ${JSON.stringify(found)};`;
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  define: {
    "import.meta.env.VITE_ANDROID": JSON.stringify(process.env.TAURI_ENV_PLATFORM === "android" ? "1" : "0"),
    "import.meta.env.VITE_ANDROID_RELEASE": JSON.stringify(
      process.env.TAURI_ENV_PLATFORM === "android" && !process.env.TAURI_ENV_DEBUG ? "1" : "0",
    ),
  },
  plugins: [
    // File-based routes in src/routes -> src/routeTree.gen.ts (generated, do not edit).
    tanstackRouter({ target: "react", autoCodeSplitting: false }),
    react(),
    // Select the phone shell at build time. Desktop routes and startup
    // services must never be mounted (or started) by the Android WebView.
    ...(process.env.TAURI_ENV_PLATFORM === "android"
      ? [
          {
            name: "eighth-rank-android",
            transformIndexHtml: {
              order: "pre" as const,
              handler: (html: string) => html.replace("/src/main.tsx", "/src/android/main.tsx"),
            },
          },
        ]
      : []),
    localSounds(),
    // Only the browser test build may carry the test-only stylesheet (src/test/e2e/noMotion.css).
    ...(mode === "e2e" ? [] : [noTestOnlyCode()]),
  ],
  resolve: {
    alias: {
      "@": src(""),
      // @echecs/uci imports node:child_process at the top of its entry file even
      // though we inject our own process. The app window has no Node.js, so the
      // app build gets a stub. Tests run in Node and keep the real module (the
      // real-Stockfish test uses it).
      ...(process.env.VITEST ? {} : { "node:child_process": src("engine/stubs/node-child-process.ts") }),
    },
  },

  // Tauri: keep Rust errors visible and use a fixed port.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    outDir: process.env.TAURI_ENV_PLATFORM === "android" ? "dist-android" : "dist",
    target: "es2022",
    sourcemap: true,
  },

  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts", "workers/**/*.test.ts"],
    // The online relay in workerd runs in `pnpm relay:test` (its own config); its Node tests run here too.
    // The online-play integration tests start a relay each (`pnpm online:integration`).
    exclude: ["**/node_modules/**", "workers/online-relay/test/workerd/**", "**/*.integration.test.ts"],
    restoreMocks: true,
    // GitHub's runners, with coverage, run a test several times slower than a developer's computer:
    // there "for a rook and a queen" took 5.26 s (Windows) and "ten boards: Add board is greyed
    // out" 5.05 s (macOS), past Vitest's default 5 s. A test stuck for good still fails, at 20 s.
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/lib/bindings.ts",
        "src/routeTree.gen.ts",
        "src/**/*.test.{ts,tsx}",
        "src/test/**",
        "src/main.tsx",
      ],
      thresholds: {
        // docs/testing.md: the engine layer stays fully covered.
        "src/engine/**": { lines: 100, functions: 100, statements: 100, branches: 95 },
        // Analysis, hints and move feedback: logic people rely on to learn.
        "src/features/analysis/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // Learn → Basics: the rules of chess as taught; a wrong lesson teaches a wrong rule.
        "src/features/learn/basics/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // Learn → Tactics and mates: the examples and the rule that says a step is done.
        "src/features/learn/tactics/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // Learn → Theoretical draws: every verdict and every sentence must be true.
        "src/features/learn/draws/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // The coach and the safety view: every sentence must be true.
        "src/features/coach/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // Online play: the game from its log, the clocks, the codes, the store and the screens (design §15).
        "src/features/online/**": { lines: 95, functions: 95, statements: 95, branches: 90 },
        // Puzzles you make: the editor's rules, the solution, the stored and portable format (for future use in Sessions).
        "src/features/customPuzzles/*.ts": { lines: 95, functions: 95, statements: 95, branches: 90 },
      },
    },
  },
}));
