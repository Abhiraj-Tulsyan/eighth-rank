import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { type ReactNode, useState } from "react";
import { ColorSchemeSync } from "./ColorSchemeSync";
import { memoryColorSchemeManager, theme } from "./theme";

export function AppProviders({ children }: { children: ReactNode }) {
  const [manager] = useState(memoryColorSchemeManager);
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto" colorSchemeManager={manager}>
      <Notifications position="bottom-right" />
      <ColorSchemeSync />
      {children}
    </MantineProvider>
  );
}
