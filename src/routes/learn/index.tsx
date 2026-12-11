import { createFileRoute, redirect } from "@tanstack/react-router";

/** /learn opens the first section, Basics. */
export const Route = createFileRoute("/learn/")({
  beforeLoad: () => {
    throw redirect({ to: "/learn/basics", replace: true });
  },
});
