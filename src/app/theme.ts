import { Badge, createTheme, type MantineColorSchemeManager, type TransitionOverride } from "@mantine/core";

/**
 * The browser test build (Playwright, `--mode e2e`) opens and closes Mantine's
 * dialogs, drawers, menus, tooltips and fold-outs without their motion, so a
 * test that clicks the moment one appears never lands mid-slide (docs/testing.md,
 * "Animations in the browser tests"). `VITE_E2E` is a build-time constant: in
 * every other build this is false and the app keeps its motion.
 */
export const noMotion = import.meta.env.VITE_E2E === "1";
const instant = { defaultProps: { transitionProps: { duration: 0 } } };

/** The waiting codes' list pops from the top right (its own transition, so the theme cannot reach it). */
export const waitingListTransition: TransitionOverride = {
  transition: "pop-top-right",
  ...(noMotion ? { duration: 0 } : {}),
};

export const theme = createTheme({
  primaryColor: "teal",
  defaultRadius: "md",
  fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, Ubuntu, sans-serif",
  fontFamilyMonospace: "'JetBrains Mono', 'Cascadia Code', Menlo, Consolas, monospace",
  headings: { fontWeight: "650" },
  components: {
    // Rectangles with small corners, like the tabs and segmented controls (Mantine's badges are pills).
    Badge: Badge.extend({ defaultProps: { radius: "sm" } }),
    ...(noMotion
      ? {
          // Modal passes its own default down to ModalRoot, which Modal.Root reads: both.
          Modal: instant,
          ModalRoot: instant,
          Drawer: instant,
          // Every Menu is a Popover.
          Popover: instant,
          Tooltip: instant,
          // A fold that animates waits for transitionend, which the test stylesheet's 0 s never fires.
          Collapse: { defaultProps: { transitionDuration: 0 } },
          Accordion: { defaultProps: { transitionDuration: 0 } },
          SegmentedControl: { defaultProps: { transitionDuration: 0 } },
          // 1 ms, as Mantine itself uses for reduced motion.
          Notifications: { defaultProps: { transitionDuration: 1 } },
        }
      : {}),
  },
});

/**
 * The colour scheme lives in our database (settings), not in localStorage,
 * so Mantine gets an in-memory manager and `ColorSchemeSync` applies the
 * stored setting.
 */
export function memoryColorSchemeManager(): MantineColorSchemeManager {
  let value: "light" | "dark" | "auto" = "auto";
  return {
    get: (defaultValue) => value ?? defaultValue,
    set: (next) => {
      value = next;
    },
    subscribe: () => undefined,
    unsubscribe: () => undefined,
    clear: () => {
      value = "auto";
    },
  };
}
