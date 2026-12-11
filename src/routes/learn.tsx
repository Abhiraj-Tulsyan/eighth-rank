import { createFileRoute, Outlet } from "@tanstack/react-router";

/** Learn: one page per section (/learn/basics, /learn/vision …), listed under Learn in the menu. */
export const Route = createFileRoute("/learn")({ component: Outlet });
