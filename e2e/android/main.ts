// The phone app with the Rust backend mocked, as src/main.tsx starts the desktop app in the
// browser test build (e2e/android/vite.config.ts). The mocks go in before the app starts.
import { phoneOnline } from "@/android/phoneServices";
import { online, setOnlineBackend } from "@/features/online/backend";
import { installE2eMocks } from "@/test/e2e/installMocks";
import "@/test/e2e/noMotion.css";

installE2eMocks();
const mock = online();
await import("@/android/main");
// With `?online=…` the test plays the friend and the network (onlineMock.ts).
if (new URLSearchParams(location.search).has("online")) setOnlineBackend(phoneOnline(mock, async () => {}));
