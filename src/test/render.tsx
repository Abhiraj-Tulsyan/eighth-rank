import { MantineProvider } from "@mantine/core";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { AppProviders } from "@/app/AppProviders";
import { createAppRouter } from "@/app/router";
import { theme } from "@/app/theme";

/** Renders a component inside Mantine (for component tests). */
export function renderWithMantine(ui: ReactElement) {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MantineProvider theme={theme}>{children}</MantineProvider>
    ),
  });
}

/** Renders the whole app at `path`, exactly as main.tsx does (but with in-memory routing). */
export function renderApp(path = "/") {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  const utils = render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { ...utils, router };
}
