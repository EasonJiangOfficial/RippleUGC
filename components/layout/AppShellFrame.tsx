"use client";

/**
 * The authenticated app-shell frame (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Mobile top bar → mobile slide-out drawer → desktop sidebar column → the
 * max-width content container. That chrome was copy-pasted: `WorkspaceShell`
 * carried ~80 lines of it lifted out of `AppLayout` (redesign plan §3A #11), so
 * the two shells drifted independently and every restyle had to be applied
 * twice. This is that chrome, once.
 *
 * `WorkspaceShell` renders through it today. `AppLayout` is owned by a parallel
 * unit in this wave and is deliberately NOT migrated here — it can adopt this
 * verbatim by passing the creator `Sidebar` / `SidebarContent`, wrapping its own
 * children in `TrialGate`/`ReconcileGate`, and putting `GlobalNotificationBell`
 * + `HelpWidget` in `overlays`.
 *
 * Everything role-specific is a slot. The frame knows nothing about sessions,
 * plans, notifications or money.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetTitle } from "@/components/shadcn/sheet";

/** The Ripple wordmark, theme-swapped. Was inlined in four shells. */
export function RippleWordmark({
  href,
  className,
}: {
  href: string;
  className?: string;
}) {
  return (
    // min-w-0 + overflow-hidden so a tight header row (sidebar logo + role tag
    // + collapse toggle inside 240px) clips the wordmark rather than pushing
    // the controls out of the panel.
    <Link
      href={href}
      className={cn("flex min-w-0 items-center overflow-hidden", className)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-black.webp"
        alt="RippleUGC logo"
        data-logo-variant="dark"
        className="h-8 dark:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-white.webp"
        alt="RippleUGC logo"
        data-logo-variant="light"
        className="hidden h-8 dark:block"
      />
    </Link>
  );
}

export interface AppShellFrameProps {
  /** Landing route the mobile-bar logo links to. */
  homeHref: string;
  /** Desktop sidebar node — rendered inside the width-animating column. */
  sidebar: ReactNode;
  /** Sidebar content for the mobile drawer (usually the same nav, `onNavigate`d). */
  drawer: ReactNode;
  /** Drives the desktop column between the w-60 panel and the w-16 icon rail. */
  sidebarCollapsed: boolean;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
  /** Right-hand slot in the mobile top bar (e.g. a notification inbox). */
  topBarActions?: ReactNode;
  /**
   * Optional tag rendered beside the wordmark in the MOBILE top bar (below
   * `lg`), e.g. the org-staff workspace's role pill. Absent by default, so
   * every caller that does not pass it — every shell but one, as of the
   * editor's EDITOR pill — renders this bar byte-identically to before.
   */
  badge?: ReactNode;
  /** Fixed-position chrome that sits outside the scroll container. */
  overlays?: ReactNode;
  children: ReactNode;
}

export function AppShellFrame({
  homeHref,
  sidebar,
  drawer,
  sidebarCollapsed,
  mobileOpen,
  onMobileOpenChange,
  topBarActions,
  badge,
  overlays,
  children,
}: AppShellFrameProps) {
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      {/* Mobile top bar — visible below lg. One hairline under it: V2.1 depth
          is structural, so no panel border, no blur, no plate. */}
      <div
        data-testid="app-shell-mobile-bar"
        className="flex h-14 shrink-0 items-center gap-3 border-b border-themed bg-[var(--surface)] px-4 lg:hidden"
      >
        <button
          type="button"
          onClick={() => onMobileOpenChange(true)}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        {/* `min-w-0` so the WORDMARK is what clips first on a genuinely tight
            bar (it already carries its own `overflow-hidden`) — the badge is
            fixed-size and `shrink-0` so it is never the thing that gives. */}
        <div className="flex min-w-0 items-center gap-2">
          <RippleWordmark href={homeHref} />
          {badge}
        </div>
        {topBarActions ? (
          <div className="ml-auto shrink-0">{topBarActions}</div>
        ) : null}
      </div>

      {/* Mobile slide-out — shadcn Sheet. Same nav entries and behavior as
          desktop; the caller closes it from its own `onNavigate`. */}
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent
          side="left"
          className="flex w-60 max-w-[80vw] flex-col gap-0 border-r border-themed bg-[var(--surface)] p-0 lg:hidden"
        >
          <SheetTitle className="sr-only">Navigation menu</SheetTitle>
          {drawer}
        </SheetContent>
      </Sheet>

      <div className="flex flex-1 overflow-hidden">
        {/* Desktop sidebar — hidden below lg. Width animates between w-60
            (expanded) and the w-16 icon rail (collapsed). */}
        <div
          className={cn(
            "hidden shrink-0 transition-[width] duration-reveal ease-state lg:flex",
            sidebarCollapsed ? "w-16" : "w-60",
          )}
        >
          {sidebar}
        </div>
        <main className="relative z-10 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 lg:px-10 lg:py-8 xl:px-14 2xl:px-20 2xl:py-10">
            {children}
          </div>
        </main>
      </div>

      {overlays}
    </div>
  );
}
