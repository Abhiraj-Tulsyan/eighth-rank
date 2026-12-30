import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import "@lichess-org/chessground/assets/chessground.base.css";
import "@lichess-org/chessground/assets/chessground.brown.css";
import "@lichess-org/chessground/assets/chessground.cburnett.css";
import "@/app/global.css";
import { createRoot } from "react-dom/client";
import { AppProviders } from "@/app/AppProviders";
import { installErrorCapture } from "@/features/errors/capture";
import { ErrorReportDialog } from "@/features/errors/ErrorReportDialog";
import { setOnlineBackend } from "@/features/online/backend";
import { UserReportDialog } from "@/features/report/UserReportDialog";
import { AndroidApp } from "./AndroidApp";
import { listenForBack } from "./back";
import { directReports, phoneOnline } from "./phoneServices";
import { installPromiseWithResolvers } from "./promiseWithResolvers";

installPromiseWithResolvers(Promise);
setOnlineBackend(phoneOnline());
installErrorCapture();
listenForBack();
const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");
createRoot(root).render(
  <AppProviders forceLight={import.meta.env.VITE_ANDROID_LIGHT !== "false"}>
    <AndroidApp />
    <ErrorReportDialog githubOnly={!directReports} />
    <UserReportDialog kind="issue" githubOnly={!directReports} />
    <UserReportDialog kind="feature" githubOnly={!directReports} />
  </AppProviders>,
);
