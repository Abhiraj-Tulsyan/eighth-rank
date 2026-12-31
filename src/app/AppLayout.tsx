import { AppShell, Badge, Group, Image, NavLink, ScrollArea, Text } from "@mantine/core";
import { useWindowEvent } from "@mantine/hooks";
import {
  IconBulb,
  IconChalkboard,
  IconChartLine,
  IconChess,
  IconChevronDown,
  IconCpu,
  IconHistory,
  IconMessageReport,
  IconPuzzle,
  IconSchool,
  IconSettings,
  IconWorld,
} from "@tabler/icons-react";
import { Link, useLinkProps, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef } from "react";
import logoUrl from "@/assets/logo.svg";
import { ReplaceAnalysisQuestion } from "@/features/analysis/Question";
import { VoiceOffer } from "@/features/blindfold/VoiceOffer";
import { ErrorBoundary } from "@/features/errors/ErrorBoundary";
import { ErrorReportDialog } from "@/features/errors/ErrorReportDialog";
import { PageBreaker, pageErrorCaught, TestErrorHooks } from "@/features/errors/TestErrors";
import { LEARN_SECTIONS } from "@/features/learn/LearnPage";
import { useLearnStore } from "@/features/learn/learnStore";
import { useMyPuzzlesStore } from "@/features/myPuzzles/myPuzzlesStore";
import { OnlineNews } from "@/features/online/OnlineNews";
import { OnlineCloseConfirm } from "@/features/online/OnlineStart";
import { useOnlineStore, yourMoveCount } from "@/features/online/onlineStore";
import { UserReportDialog } from "@/features/report/UserReportDialog";
import { useReportIssueStore, useRequestFeatureStore } from "@/features/report/userReportStore";
import { NameAsk } from "@/features/settings/NameAsk";
import { ClosingForUpdate, RequiredUpdate, useRequiredBlock } from "@/features/updates/RequiredUpdate";
import { UpdateDialog } from "@/features/updates/UpdateDialog";
import { closing, useUpdateStore } from "@/features/updates/updateStore";
import classes from "./AppLayout.module.css";
import { StatusBar } from "./StatusBar";

type Destination =
  | "/"
  | "/online"
  | "/sessions"
  | "/games"
  | "/analysis"
  | "/puzzles"
  | "/learn"
  | "/engines"
  | "/settings"
  | (typeof LEARN_SECTIONS)[number]["to"];

const NAV: { to: Destination; label: string; icon: ReactNode }[] = [
  { to: "/", label: "Play", icon: <IconChess size={18} /> },
  { to: "/online", label: "Online", icon: <IconWorld size={18} /> },
  { to: "/sessions", label: "Sessions", icon: <IconChalkboard size={18} /> },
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
  sub = false,
}: {
  to: Destination;
  label: string;
  icon?: ReactNode;
  active: boolean;
  badge?: ReactNode;
  /** A section under another item (Learn's): smaller, under the item's label. */
  sub?: boolean;
}) {
  return (
    <NavLink
      label={label}
      leftSection={icon}
      rightSection={badge}
      active={active}
      className={sub ? classes.subItem : undefined}
      renderRoot={(props) => <Link to={to} {...props} />}
    />
  );
}

/**
 * Learn, and its sections under it while a Learn section is open (nothing is
 * in the page while they are folded away). Learn itself goes back to the
 * section opened last (Basics at first). Only the section shown is the
 * current page (aria-current); Learn says whether its sections are shown
 * (aria-expanded) and where they are (aria-controls). They appear at once,
 * without an unfolding animation, so nothing moves under the pointer.
 */
function LearnNav({ pathname, icon }: { pathname: string; icon: ReactNode }) {
  const last = useLearnStore((s) => s.section);
  const open = pathname === "/learn" || pathname.startsWith("/learn/");
  const target = LEARN_SECTIONS.find((s) => s.id === last)?.to ?? "/learn/basics";
  // A link to the last section, without the "current page" mark the router gives the link to the page shown.
  const { "aria-current": _current, ...link } = useLinkProps({ to: target });
  const sectionsId = useId();
  const sections = useRef<HTMLDivElement>(null);
  // The section opened is in view, also when the menu is taller than the window, or becomes so.
  const show = () => {
    sections.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: again for each section opened
  useEffect(show, [pathname]);
  useWindowEvent("resize", show);
  return (
    <>
      <NavLink
        label="Learn"
        leftSection={icon}
        rightSection={
          <IconChevronDown size={16} className={classes.chevron} data-open={open || undefined} aria-hidden />
        }
        href={link.href}
        onClick={link.onClick}
        aria-expanded={open}
        aria-controls={sectionsId}
        data-testid="nav-learn"
      />
      <div ref={sections} id={sectionsId} className={classes.subItems} hidden={!open}>
        {open &&
          LEARN_SECTIONS.map((s) => (
            <NavItem key={s.to} to={s.to} label={s.label} active={pathname === s.to} sub />
          ))}
      </div>
    </>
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

/** How many online boards wait for your move, next to Online (none: no badge). */
function YourMoveBadge() {
  const count = useOnlineStore(yourMoveCount);
  if (!count) return null;
  return (
    <Badge
      size="sm"
      // Round for one digit; wider from 10 on, so "10" is never cut to "1…" (#42).
      circle={count < 10}
      color="green"
      data-testid="nav-online-your-move"
      aria-label={`${count} online ${count === 1 ? "board waits" : "boards wait"} for your move`}
    >
      {count}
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
  // A required update, confirmed genuine: only its window, nothing of the app underneath.
  const required = useRequiredBlock();
  const closes = useUpdateStore(closing);
  if (required || closes)
    return (
      <>
        {required ? <RequiredUpdate required={required} /> : <ClosingForUpdate />}
        {/* The room of a finished online game can still be open: closing the window asks. */}
        <OnlineCloseConfirm />
      </>
    );

  return (
    <AppShell navbar={{ width: 196, breakpoint: 0 }} footer={{ height: 30 }} padding={0}>
      <AppShell.Navbar p="xs">
        <AppShell.Section>
          <Group gap="xs" px="xs" py="sm">
            <Image src={logoUrl} alt="" w={34} h={34} />
            <Text fw={700} size="lg">
              8th Rank
            </Text>
          </Group>
        </AppShell.Section>
        {/* Scrolls when it does not fit (a small window, large text), its edge faded where there is more; Engines, Settings, Report an issue and Request a feature stay below. */}
        <AppShell.Section
          grow
          component={ScrollArea}
          type="auto"
          offsetScrollbars="y"
          scrollFade="y"
          scrollFadeSize={24}
          className={classes.mainNav}
        >
          <nav aria-label="Main">
            {NAV.map((item) =>
              item.to === "/learn" ? (
                <LearnNav key={item.to} pathname={pathname} icon={item.icon} />
              ) : (
                <NavItem
                  key={item.to}
                  {...item}
                  active={pathname === item.to}
                  badge={
                    item.to === "/puzzles" ? (
                      <DueBadge />
                    ) : item.to === "/online" ? (
                      <YourMoveBadge />
                    ) : undefined
                  }
                />
              ),
            )}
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
        </AppShell.Section>
        <AppShell.Section>
          <nav aria-label="App">
            {BOTTOM.map((item) => (
              <NavItem key={item.to} {...item} active={pathname === item.to} />
            ))}
            {/* Not pages: each opens a dialog over the page shown. */}
            <NavLink
              component="button"
              type="button"
              label="Report an issue"
              leftSection={<IconMessageReport size={18} />}
              aria-haspopup="dialog"
              onClick={() => useReportIssueStore.getState().open()}
              data-testid="nav-report-issue"
            />
            <NavLink
              component="button"
              type="button"
              label="Request a feature"
              leftSection={<IconBulb size={18} />}
              aria-haspopup="dialog"
              onClick={() => useRequestFeatureStore.getState().open()}
              data-testid="nav-request-feature"
            />
          </nav>
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main className={classes.main}>
        {/* A page that fails while drawing shows a message; the menu stays usable. */}
        <ErrorBoundary resetKey={pathname} onCaught={pageErrorCaught}>
          <PageBreaker />
          {children}
        </ErrorBoundary>
      </AppShell.Main>
      <NameAsk />
      <VoiceOffer />
      <ErrorReportDialog />
      <UserReportDialog kind="issue" />
      <UserReportDialog kind="feature" />
      <UpdateDialog />
      <OnlineCloseConfirm />
      <OnlineNews pathname={pathname} />
      <ReplaceAnalysisQuestion key={pathname} />
      <TestErrorHooks />

      <AppShell.Footer>
        <StatusBar />
      </AppShell.Footer>
    </AppShell>
  );
}
