import { AppShell, Badge, Group, Image, NavLink, Stack, Text } from "@mantine/core";
import {
  IconChartLine,
  IconChess,
  IconCpu,
  IconHistory,
  IconPuzzle,
  IconSchool,
  IconSettings,
} from "@tabler/icons-react";
import { Link, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import logoUrl from "@/assets/logo.svg";
import { VoiceOffer } from "@/features/blindfold/VoiceOffer";
import { ErrorBoundary } from "@/features/errors/ErrorBoundary";
import { ErrorReportDialog } from "@/features/errors/ErrorReportDialog";
import { PageBreaker, pageErrorCaught, TestErrorHooks } from "@/features/errors/TestErrors";
import { useMyPuzzlesStore } from "@/features/myPuzzles/myPuzzlesStore";
import classes from "./AppLayout.module.css";
import { StatusBar } from "./StatusBar";

type Destination = "/" | "/games" | "/analysis" | "/puzzles" | "/learn" | "/engines" | "/settings";

const NAV: { to: Destination; label: string; icon: ReactNode }[] = [
  { to: "/", label: "Play", icon: <IconChess size={18} /> },
  { to: "/games", label: "Games", icon: <IconHistory size={18} /> },
  { to: "/analysis", label: "Analysis", icon: <IconChartLine size={18} /> },
  { to: "/puzzles", label: "Puzzles", icon: <IconPuzzle size={18} /> },
  { to: "/learn", label: "Learn", icon: <IconSchool size={18} /> },
];

/** Sections still to come, shown greyed out with "Soon" (none at the moment). */
const SOON: { label: string; icon: ReactNode }[] = [];

const BOTTOM: { to: Destination; label: string; icon: ReactNode }[] = [
  { to: "/engines", label: "Engines", icon: <IconCpu size={18} /> },
  { to: "/settings", label: "Settings", icon: <IconSettings size={18} /> },
];

function NavItem({
  to,
  label,
  icon,
  active,
  badge,
}: {
  to: Destination;
  label: string;
  icon: ReactNode;
  active: boolean;
  badge?: ReactNode;
}) {
  return (
    <NavLink
      label={label}
      leftSection={icon}
      rightSection={badge}
      active={active}
      renderRoot={(props) => <Link to={to} {...props} />}
    />
  );
}

/** How many of your puzzles are due today, next to Puzzles (none when nothing is due). */
function DueBadge() {
  const due = useMyPuzzlesStore((s) => s.dueCount);
  if (!due) return null;
  return (
    <Badge size="sm" circle data-testid="nav-puzzles-due" aria-label={`${due} of your puzzles due today`}>
      {due}
    </Badge>
  );
}

export function AppLayout({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Asked again on every page change: a new day may have brought puzzles back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when the page changes
  useEffect(() => {
    void useMyPuzzlesStore.getState().refresh();
  }, [pathname]);

  return (
    <AppShell navbar={{ width: 196, breakpoint: 0 }} footer={{ height: 30 }} padding={0}>
      <AppShell.Navbar p="xs">
        <Stack justify="space-between" h="100%">
          <div>
            <Group gap="xs" px="xs" py="sm">
              <Image src={logoUrl} alt="" w={34} h={34} />
              <Text fw={700} size="lg">
                8th Rank
              </Text>
            </Group>
            <nav aria-label="Main">
              {NAV.map((item) => (
                <NavItem
                  key={item.to}
                  {...item}
                  active={pathname === item.to}
                  badge={item.to === "/puzzles" ? <DueBadge /> : undefined}
                />
              ))}
              {SOON.map((item) => (
                <NavLink
                  key={item.label}
                  label={item.label}
                  leftSection={item.icon}
                  disabled
                  rightSection={
                    <Badge size="xs" variant="light" color="gray">
                      Soon
                    </Badge>
                  }
                />
              ))}
            </nav>
          </div>
          <nav aria-label="App">
            {BOTTOM.map((item) => (
              <NavItem key={item.to} {...item} active={pathname === item.to} />
            ))}
          </nav>
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main className={classes.main}>
        {/* A page that fails while drawing shows a message; the menu stays usable. */}
        <ErrorBoundary resetKey={pathname} onCaught={pageErrorCaught}>
          <PageBreaker />
          {children}
        </ErrorBoundary>
      </AppShell.Main>
      <VoiceOffer />
      <ErrorReportDialog />
      <TestErrorHooks />

      <AppShell.Footer>
        <StatusBar />
      </AppShell.Footer>
    </AppShell>
  );
}
