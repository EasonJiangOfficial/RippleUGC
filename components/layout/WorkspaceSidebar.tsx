"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Shared sidebar for the ORG-STAFF workspaces (/editor + /va).
 *
 * It reuses the SAME visual language as the creator {@link Sidebar} — Ripple
 * logo header, nav items whose active state is the V2.1 selection mark (the
 * `--sel` tint plus a 2px Klein inset edge, animated between items by
 * framer-motion's shared layout), and the bottom profile menu (theme toggle +
 * sign out) — so editors/VAs get the app shell chrome instead of a bare top
 * bar. It is a deliberately SEPARATE component from the creator Sidebar
 * because:
 *
 *   - MONEY-SAFETY: editors/VAs must NEVER see earnings/pay. The creator
 *     Sidebar fetches /api/user/plan, renders Finances, upgrade CTAs and plan
 *     countdowns; NONE of that may leak here. This component fetches nothing
 *     money-related and takes a fixed, caller-provided nav — every href is
 *     vetted by the /editor + /va layouts (no Finances, no Payments, no
 *     connected-account handles).
 *   - The nav is role-scoped and passed in as `navItems`, with a `roleLabel`
 *     tag acting as the role indicator beside the logo.
 *
 * Auth/role is enforced server-side (middleware.ts + requireEditor/requireVa);
 * this only draws chrome.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { cn } from "@/lib/utils";
import { avatarInitials } from "@/components/ui/Avatar";
import { RippleWordmark } from "./AppShellFrame";
import {
  ChevronUp,
  Clapperboard,

  LogOut,
  Moon,
  Settings as SettingsIcon,
  PanelLeft,
  PanelLeftClose,
  Sun,
  type LucideIcon,
} from "lucide-react";
import {
  CREATOR_WORKSPACE_HOME,
  sessionCanSwitchToCreator,
  sessionIsBrandTeamMember,
  sessionIsCommunityTeamMember,
  sessionIsOrgManagerOrOwner,
} from "@/lib/team/workspace";
import { toggleCreatorAccount } from "@/lib/creator/toggle-account";
import { useToast } from "@/lib/toast-context";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useTheme } from "@/lib/theme-context";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import {
  WorkspaceAssigneeNav,
  type WorkspaceAssigneeNavConfig,
} from "@/components/workspace/WorkspaceAssigneeNav";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";

export type { WorkspaceAssigneeNavConfig };

/**
 * Where the assignee list renders relative to `navItems`. "top" (the
 * pre-existing, still-default position — VA) puts it above the page links;
 * "bottom" (editor) puts it after them, since a reference list should not
 * push primary navigation down/off-screen. This is the ONE ordering
 * authority — a caller sets the prop, nobody reorders via CSS.
 */
export type WorkspaceAssigneeNavPosition = "top" | "bottom";

export interface WorkspaceNavItem {
  name: string;
  href: string;
  icon: LucideIcon;
}

interface WorkspaceSidebarContentProps {
  /** Role indicator shown as a tag beside the logo (e.g. "Editor", "VA"). */
  roleLabel: string;
  /** Landing route the logo links to (e.g. "/editor", "/va"). */
  homeHref: string;
  /** Role-scoped nav — MUST be money-free (no earnings/pay/handles/publish). */
  navItems: readonly WorkspaceNavItem[];
  /** Optional nested assignee list (students / creators). */
  assigneeNav?: WorkspaceAssigneeNavConfig;
  assigneeNavPosition?: "top" | "bottom";
  /**
   * Optional Settings route for this workspace. Rendered as the FIRST entry of
   * the account menu below, NOT as a nav row (owner, 2026-08-27: *"editor
   * settings shoudl be in the [account] popup"*). Absent ⇒ the menu is exactly
   * what it was: theme toggle + sign out.
   */
  settingsHref?: string;
  /**
   * A control rendered in the sidebar footer, directly ABOVE the account menu
   * and OUTSIDE the scrolling nav, so it is on screen from the first paint
   * without a scroll and without opening a menu.
   *
   * The editor passes its language selector here (owner: *"Make sure there's a
   * language selector in the nav bar"*). Somebody who cannot read English
   * cannot navigate an English nav to reach a Settings page, so the one
   * control that fixes that has to be in the nav itself. Every other caller
   * (VA) omits it and renders byte-identical to before.
   */
  navExtra?: ReactNode;
  onNavigate?: () => void;
  /** Toggles the desktop icon-rail collapse (desktop shell only). */
  onToggleCollapse?: () => void;
  /** When true the sidebar renders as a slim icon rail with shadcn Tooltip
   *  labels. Nav hrefs/order/behavior unchanged. Defaults false (byte-identical
   *  to the pre-flag expanded sidebar). */
  collapsed?: boolean;
}

export const WorkspaceSidebarContent = ({
  roleLabel,
  homeHref,
  navItems,
  assigneeNav,
  assigneeNavPosition = "top",
  settingsHref,
  navExtra,
  onNavigate,
  onToggleCollapse,
  collapsed = false,
}: WorkspaceSidebarContentProps) => {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session, update } = useSession();
  const toast = useToast();
  const { theme, toggle } = useTheme();
  /**
   * ⚠️ SHARED WITH /va, WHICH MOUNTS NO `EditorLocaleProvider`. `useEditorT`
   * returns the ENGLISH translator when it finds no provider, so the VA
   * sidebar renders byte-identical English and only the editor shell, which
   * IS inside the provider, changes language.
   */
  const t = useEditorT("workspace");
  const [menuOpen, setMenuOpen] = useState(false);
  const [creatorSaving, setCreatorSaving] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const userName =
    session?.user?.name || session?.user?.email || "Staff";
  const userEmail = session?.user?.email ?? "";
  const userImage = session?.user?.image ?? null;
  // `avatarInitials` (components/ui/Avatar) is the one monogram helper — the
  // inline copies this file used to carry had the `??` bug that renders a
  // blank plate for an empty name.
  const initials = avatarInitials(session?.user?.name, userEmail);

  // Dual-account: a staffer (editor/VA) who opted INTO a creator account gets a
  // "Creator" switch to their own creator dashboard. Gated on brand access +
  // the `isCreatorEnabled` claim — a plain staffer never sees it. Routing/role
  // stays enforced server-side (middleware + the creator route guards); this is
  // only a convenience jump link.
  const workspaceUser = session?.user as
    | {
        role?: string;
        orgType?: string;
        isCreatorEnabled?: boolean;
        teamMemberships?: { orgType?: string; role?: string }[];
      }
    | undefined;
  const canSwitchToCreator = sessionCanSwitchToCreator(workspaceUser);

  // Dual-account OPT-IN (GAP A): an ORG team member (manager/editor/VA on a
  // BRAND *or* COMMUNITY staff team) with no creator account yet gets an "Enable
  // creator account" action right here — the ONLY surface editors/VAs can reach
  // (they have no settings page). Eligibility is a verifiable BrandTeamMember
  // link of EITHER org kind (round-3 dual accounts folded community in): a plain
  // standalone creator (no membership) and the org owner (role BRAND, who uses
  // the settings CreatorAccountCard) never see it. Enabling flips the flag,
  // refreshes the session, and jumps to the creator dashboard; once enabled the
  // "Creator" switch above appears and a "Disable" action takes its place here
  // (editors/VAs have nowhere else to turn it off).
  const isOrgTeamMember =
    sessionIsBrandTeamMember(workspaceUser) ||
    sessionIsCommunityTeamMember(workspaceUser);
  // Owner directive: only MANAGER/OWNER seats may create (or manage) a creator
  // account — EDITOR / HEAD_EDITOR / VA never see the affordance. The org owner
  // (role BRAND) is excluded here too (isOrgTeamMember is false for them; they
  // use the settings CreatorAccountCard), so this AND leaves exactly the
  // manager/owner STAFF seats.
  const isManagerOrOwnerSeat = sessionIsOrgManagerOrOwner(workspaceUser);
  const creatorEnabled = workspaceUser?.isCreatorEnabled === true;
  const canEnableCreator =
    isOrgTeamMember && isManagerOrOwnerSeat && !creatorEnabled;
  const canDisableCreator =
    isOrgTeamMember && isManagerOrOwnerSeat && creatorEnabled;

  const handleEnableCreator = async () => {
    if (creatorSaving) return;
    setCreatorSaving(true);
    const result = await toggleCreatorAccount(true, update);
    setCreatorSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    // A qualifying enable places the account on the PERMANENT MAX plan (owner
    // directive) — announce it so the grant isn't silent.
    const placedOnMax = result.maxGranted === true;
    if (result.sessionRefreshed) {
      toast.success(
        placedOnMax
          ? "Creator account enabled. You're on the MAX plan."
          : "Creator account enabled.",
      );
      // Only jump once the session claim reflects the flag — otherwise
      // AppLayout re-homes a coaching account without it straight back here.
      router.push(CREATOR_WORKSPACE_HOME);
    } else {
      toast.success(
        placedOnMax
          ? "Creator account enabled. You're on the MAX plan. Access may take a few minutes to activate."
          : "Creator account enabled. Access may take a few minutes to activate.",
      );
    }
  };

  const handleDisableCreator = async () => {
    if (creatorSaving) return;
    setCreatorSaving(true);
    const result = await toggleCreatorAccount(false, update);
    setCreatorSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(
      result.sessionRefreshed
        ? "Creator account disabled. Your creator data is untouched."
        : "Creator account disabled. The change may take a few minutes to apply.",
    );
  };

  // Close menu on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [menuOpen]);

  return (
    <TooltipProvider delayDuration={0}>
      <div className={cn("flex h-14 shrink-0 items-center gap-2 border-b border-themed", collapsed ? "justify-center px-2" : "px-4")}>
        {!collapsed && (
          <Link href={homeHref} className="flex items-center min-w-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-black.webp"
              alt="RippleUGC logo"
              data-logo-variant="dark"
              className="h-7 dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="RippleUGC logo"
              data-logo-variant="light"
              className="h-7 hidden dark:block"
            />
          </Link>
        )}
        {/* Role indicator — mirrors the workspace pill from the old bare header. */}
        {!collapsed && (
          <span
            data-testid="workspace-role-badge"
            className="rounded-sm border border-themed px-1.5 py-0.5 text-micro uppercase text-themed-muted"
          >
            {roleLabel}
          </span>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "hidden lg:inline-flex shrink-0 rounded-md p-1.5 text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
              !collapsed && "ml-auto",
            )}
          >
            {collapsed ? (
              <PanelLeft className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <nav
        data-tutorial="workspace-nav"
        className={cn("relative flex min-h-0 flex-1 flex-col space-y-px overflow-y-auto py-3", collapsed ? "px-2" : "px-3")}
      >
        <LayoutGroup>
          {/* Nested assignee (students/creators) list — hidden in the icon rail
              (it is a labeled expandable sub-list with no icon-only form). It is
              reachable by expanding the sidebar. */}
          {assigneeNav && !collapsed && assigneeNavPosition === "top" && (
            <WorkspaceAssigneeNav
              {...assigneeNav}
              onNavigate={onNavigate}
            />
          )}
          {navItems.map((item) => {
            // The landing route matches EXACTLY (so it does not stay active
            // on a nested route under it); every other item matches by
            // prefix, with a slash boundary so e.g. "/va/today" does not
            // match "/va/todayx".
            const isActive =
              item.href === homeHref
                ? pathname === item.href
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
            const linkEl = (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                aria-label={collapsed ? item.name : undefined}
                /* Mirrors Sidebar.tsx exactly: 13px/400, 8/12px padding, no
                   fill on the active row, 44px touch target below `lg`. */
                className={cn(
                  "group relative flex items-center rounded-md text-control transition-colors duration-state ease-state",
                  "min-h-11 lg:min-h-0",
                  collapsed
                    ? "justify-center px-2 py-2"
                    : "gap-x-2.5 px-3 py-2",
                  isActive
                    ? "text-[var(--color-primary)]"
                    : "text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed",
                )}
              >
                {/* The accent left-edge indicator is the ONE active signal —
                    same treatment as Sidebar.tsx, tinted pill dropped. */}
                {isActive && !collapsed && (
                  <motion.div
                    layoutId="workspace-active-bar"
                    className="absolute -left-3 inset-y-1.5 w-[2px] rounded-r-full bg-[var(--color-primary)]"
                    transition={{ type: "spring", stiffness: 350, damping: 30 }}
                  />
                )}
                <item.icon
                  strokeWidth={1.75}
                  className={cn(
                    "relative z-10 h-4 w-4 shrink-0 transition-colors duration-state ease-state",
                    isActive
                      ? "text-[var(--color-primary)]"
                      : "text-themed-dim group-hover:text-themed-muted",
                  )}
                  aria-hidden="true"
                />
                <span className={collapsed ? "sr-only" : "relative z-10"}>{item.name}</span>
              </Link>
            );
            return collapsed ? (
              <Tooltip key={item.href}>
                <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
                <TooltipContent side="right">{item.name}</TooltipContent>
              </Tooltip>
            ) : (
              linkEl
            );
          })}
          {assigneeNav && !collapsed && assigneeNavPosition === "bottom" && (
            <WorkspaceAssigneeNav
              {...assigneeNav}
              onNavigate={onNavigate}
            />
          )}
        </LayoutGroup>

        {!collapsed && (canEnableCreator || canSwitchToCreator || canDisableCreator) && (
          <div className="mt-2 border-t border-themed pt-2">
            {/* NOT yet a creator: the opt-in action (GAP A). */}
            {canEnableCreator && (
              <button
                type="button"
                onClick={handleEnableCreator}
                disabled={creatorSaving}
                data-testid="workspace-creator-enable"
                className="group relative flex min-h-11 w-full items-center gap-x-2.5 rounded-md px-3 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-0"
              >
                {creatorSaving ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={18} className="relative z-10 shrink-0 text-themed-dim" />
                ) : (
                  <Clapperboard
                    className="relative z-10 h-4 w-4 shrink-0 text-themed-dim transition-colors duration-state ease-state group-hover:text-themed-muted"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10 text-left">
                  Add creator account
                </span>
              </button>
            )}

            {/* Already a creator: the convenience jump to the creator dashboard. */}
            {canSwitchToCreator && (
              <Link
                href={CREATOR_WORKSPACE_HOME}
                onClick={onNavigate}
                data-testid="workspace-creator-switch"
                className="group relative flex min-h-11 items-center gap-x-2.5 rounded-md px-3 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
              >
                <Clapperboard
                  className="relative z-10 h-4 w-4 shrink-0 text-themed-dim transition-colors duration-state ease-state group-hover:text-themed-muted"
                  aria-hidden="true"
                />
                <span className="relative z-10">{t("shell.account.creator")}</span>
              </Link>
            )}

            {/* The staff-reachable disable path (editors/VAs have no settings
                page); toggles the same flag back off. */}
            {canDisableCreator && (
              <button
                type="button"
                onClick={handleDisableCreator}
                disabled={creatorSaving}
                data-testid="workspace-creator-disable"
                className="group relative flex min-h-11 w-full items-center gap-x-2.5 rounded-md px-3 py-2 text-label text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed-muted disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-0"
              >
                {creatorSaving && (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} className="relative z-10 shrink-0" />
                )}
                <span className="relative z-10 text-left">
                  {t("shell.account.disableCreator")}
                </span>
              </button>
            )}
          </div>
        )}
      </nav>

      {/* Profile menu — Settings (when the workspace HAS one), theme toggle,
          sign out. No plan / billing entries: org-staff accounts have none.

          Settings arrives as `settingsHref` rather than as a nav row, owner
          2026-08-27: *"editor settings shoudl be in the [account] popup"*. A
          workspace that passes nothing (VA) renders the menu unchanged. */}
      {navExtra ? (
        <div
          data-testid="workspace-nav-extra"
          className={cn(
            "relative z-10 shrink-0 border-t border-themed bg-[var(--surface)] py-2",
            collapsed ? "px-2" : "px-3",
          )}
        >
          {navExtra}
        </div>
      ) : null}

      <div className="relative z-10 shrink-0 border-t border-themed bg-[var(--surface)] p-3" ref={menuRef}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.2 }}
              // Opaque + load-bearing edge. --surface is the sidebar's own fill,
              // so a floating menu drawn on it would be invisible without one:
              // Day keeps the raised white, Night lifts to the ink `--elevated`
              // the spec gives popovers (chalk on it 11.62:1). Depth is the
              // border, never a blur — `shadow-xl` is off-language.
              className={cn(
                "overlay-shadow absolute bottom-full z-50 mb-2 rounded-md border border-themed bg-[var(--glass-bg)] p-1",
                collapsed ? "left-2 min-w-[190px]" : "left-3 right-3",
              )}
            >
              {settingsHref && (
                <>
                  <Link
                    href={settingsHref}
                    onClick={() => {
                      setMenuOpen(false);
                      onNavigate?.();
                    }}
                    data-testid="workspace-account-settings"
                    className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
                  >
                    <SettingsIcon className="h-4 w-4" />
                    {t("shell.account.settings")}
                  </Link>
                  <div className="my-1 border-t border-themed" />
                </>
              )}
              <button
                onClick={toggle}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4" />
                ) : (
                  <Moon className="h-4 w-4" />
                )}
                {theme === "dark"
                  ? t("shell.account.lightMode")
                  : t("shell.account.darkMode")}
              </button>
              <div className="my-1 border-t border-themed" />
              <button
                onClick={() => signOut({ callbackUrl: "/login" })}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-[var(--color-danger)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] lg:min-h-0"
              >
                <LogOut className="h-4 w-4" />
                {t("shell.account.signOut")}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {(() => {
          const profileBtn = (
            <button
              onClick={() => setMenuOpen((p) => !p)}
              aria-label={t("shell.account.menu")}
              data-testid="workspace-account-menu"
              aria-expanded={menuOpen}
              className={cn(
                "group flex w-full items-center rounded-md text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed",
                "min-h-11 lg:min-h-0",
                collapsed ? "justify-center px-2 py-2" : "gap-2.5 px-2.5 py-1.5",
              )}
            >
              {/* An expired OAuth picture URL used to paint the alt text
                  "User profile picture" across the nav row. */}
              <ImageWithFallback
                src={userImage}
                alt="User profile picture"
                className="h-6 w-6 shrink-0 overflow-hidden rounded-md border border-themed object-cover"
                fallback={
                  <div className="bg-primary-tint flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-themed text-micro text-themed">
                    {initials}
                  </div>
                }
              />
              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1 text-left leading-tight">
                    <p className="truncate text-control font-medium text-themed">{userName}</p>
                    {userEmail ? (
                      <p className="truncate text-label text-themed-dim">{userEmail}</p>
                    ) : null}
                  </div>
                  <ChevronUp
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform duration-reveal ease-state",
                      menuOpen && "rotate-180",
                    )}
                  />
                </>
              )}
            </button>
          );
          return collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>{profileBtn}</TooltipTrigger>
              <TooltipContent side="right">{userName}</TooltipContent>
            </Tooltip>
          ) : (
            profileBtn
          );
        })()}
      </div>
    </TooltipProvider>
  );
};

interface WorkspaceSidebarProps {
  roleLabel: string;
  homeHref: string;
  navItems: readonly WorkspaceNavItem[];
  assigneeNav?: WorkspaceAssigneeNavConfig;
  assigneeNavPosition?: "top" | "bottom";
  /** See {@link WorkspaceSidebarContentProps.settingsHref}. */
  settingsHref?: string;
  /** See {@link WorkspaceSidebarContentProps.navExtra}. */
  navExtra?: ReactNode;
  onToggleCollapse?: () => void;
  collapsed?: boolean;
}

export const WorkspaceSidebar = ({
  roleLabel,
  homeHref,
  navItems,
  assigneeNav,
  assigneeNavPosition,
  settingsHref,
  navExtra,
  onToggleCollapse,
  collapsed = false,
}: WorkspaceSidebarProps) => {
  return (
    <aside
      className={cn(
        "relative z-20 flex h-full flex-col border-r border-themed bg-[var(--surface)] transition-[width] duration-reveal ease-state",
        collapsed ? "w-16" : "w-60",
      )}
    >
      <WorkspaceSidebarContent
        roleLabel={roleLabel}
        homeHref={homeHref}
        navItems={navItems}
        assigneeNav={assigneeNav}
        assigneeNavPosition={assigneeNavPosition}
        settingsHref={settingsHref}
        navExtra={navExtra}
        onToggleCollapse={onToggleCollapse}
        collapsed={collapsed}
      />
    </aside>
  );
};
