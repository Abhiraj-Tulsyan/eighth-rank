import { createTheme, type MantineColorSchemeManager } from "@mantine/core";

export const theme = createTheme({
  primaryColor: "teal",
  defaultRadius: "md",
  fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, Ubuntu, sans-serif",
  fontFamilyMonospace: "'JetBrains Mono', 'Cascadia Code', Menlo, Consolas, monospace",
  headings: { fontWeight: "650" },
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
