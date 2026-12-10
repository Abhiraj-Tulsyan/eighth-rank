/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in the browser-only e2e test build (see .env.e2e). */
  readonly VITE_E2E?: string;
}

/** Development-only sound files from sounds-local/ (see vite.config.ts); empty in builds and tests. */
declare module "virtual:local-sounds" {
  const sounds: Partial<Record<"move" | "capture" | "castle" | "check" | "checkmate", string>>;
  export default sounds;
}
