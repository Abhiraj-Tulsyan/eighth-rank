import { ExternalLink } from "@/app/ExternalLink";
import type { AvailableUpdate } from "./updater";

/** A Snap refresh comes from the Store. Downloading the original DEB installs a second copy. */
export function ManualUpdateLink({ update }: { update: AvailableUpdate }) {
  if (update.install.kind === "snap") return null;
  return (
    <div>
      <ExternalLink url={update.releaseUrl}>Open the page of version {update.version}</ExternalLink>
    </div>
  );
}
