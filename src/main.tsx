import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "@lichess-org/chessground/assets/chessground.base.css";
import "@lichess-org/chessground/assets/chessground.brown.css";
import "@lichess-org/chessground/assets/chessground.cburnett.css";
import "./app/global.css";

import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders } from "./app/AppProviders";
import { createAppRouter } from "./app/router";
import { installErrorCapture } from "./features/errors/capture";

// Browser-only test build (Playwright): replace the Rust backend with mocks.
// `import.meta.env.VITE_E2E` is a build-time constant, so this code and the
// mocks are removed from real builds.
if (import.meta.env.VITE_E2E === "1") {
  const { installE2eMocks } = await import("./test/e2e/installMocks");
  installE2eMocks();
  // Transitions and the animations no test checks, off (src/app/theme.ts `noMotion` does Mantine's).
  await import("./test/e2e/noMotion.css");
}

// Every error nothing else handled is offered as a report (docs/error-reports.md).
installErrorCapture();

const router = createAppRouter();
const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");

createRoot(root).render(
  <StrictMode>
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
);
