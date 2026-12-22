// The phone app with the Rust backend mocked, as src/main.tsx starts the desktop app in the
// browser test build (e2e/android/vite.config.ts). The mocks go in before the app starts.
import { installE2eMocks } from "@/test/e2e/installMocks";
import "@/test/e2e/noMotion.css";

installE2eMocks();
await import("@/android/main");
