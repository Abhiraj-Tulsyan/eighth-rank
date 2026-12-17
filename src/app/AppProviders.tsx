import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { type ReactNode, useState } from "react";
import { ColorSchemeSync } from "./ColorSchemeSync";
import { memoryColorSchemeManager, theme } from "./theme";

export function AppProviders({ children, forceLight }: { children: ReactNode; forceLight?: boolean }) {
  const [manager] = useState(memoryColorSchemeManager);
  return (
    <MantineProvider
      forceColorScheme={forceLight ? "light" : undefined}
      theme={theme}
      defaultColorScheme="auto"
      colorSchemeManager={manager}
    >
      <Notifications position="bottom-right" />
      <ColorSchemeSync />
      {children}
    </MantineProvider>
  );
}
