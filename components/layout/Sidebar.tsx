"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import {
  TRIAL_TOTAL_DAYS,
  trialDaysLeft,
  trialDaysSentence,
  trialProgressFraction,
} from "@/app/trial-copy";
import {
  LayoutDashboard,
  Share2,
  ListVideo,
  LogOut,
  Settings,
  CreditCard,
  LifeBuoy,
  DollarSign,
  // Zap, // (hidden: auto-warmup feature disabled in UI — Engagement nav removed)
  ChevronUp,
  Clapperboard,

  Sun,
  Moon,
  Sparkles,
  AlertCircle,
  AlertTriangle,
  Users,
  UserCog,
  Handshake,
  Trophy,
  Brain,
  GraduationCap,
  FolderOpen,
  Map,
  Globe,
  PanelLeftClose,
  PanelLeft,
  Shield,
  Gift,
  Lock,
  Video,
  // Used by the "Editing" nav entry below. Its absence made this module throw
  // `ReferenceError: Film is not defined` at IMPORT time, which takes the whole
  // app shell down, not just one nav row.
  Film,
  Scissors,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { fullLogout } from "@/lib/auth/logout";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useTheme } from "@/lib/theme-context";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import {
  hasBrandMembership,
  hasCommunityMembership,
  resolveHomeWorkspace,
} from "@/lib/team/workspace";
import { toggleCreatorAccount } from "@/lib/creator/toggle-account";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import {
  applyLiteEditingLock,
  LITE_EDITING_NAV_HREF,
} from "@/lib/editor/lite-editing-lock";
import { useToast } from "@/lib/toast-context";
import { useUnreadAlerts } from "@/components/alerts/useUnreadAlerts";
import { JoinDiscordCard } from "@/components/layout/JoinDiscordCard";
import { PlanUpgradePrompt } from "@/components/layout/PlanUpgradePrompt";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import {
  CREATOR_ROADMAP_PATH,
  creatorRoadmapHidden,
  navLockReason,
  type CreatorNavRules,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";
import { HIDEABLE_NAV_KEYS, STAFF_NAV_KEYS, sessionSeesStaffNav } from "@/lib/org/hideable-nav-items";
import { staffNavHiddenForViewer } from "@/lib/org/staff-nav-access";
import {
  staffNavHiddenForRole,
  staffRoadmapHiddenForRole,
  staffRoleFromSeat,
  viewerStaffRoleFromMemberships,
} from "@/lib/org/staff-role-visibility";
import { hasAnyAdminGrant, isFullAdminRole } from "@/lib/admin/surfaces";
import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";

/**
 * The plans that HAVE somewhere to upgrade to, and therefore get the sidebar
 * upgrade entry. Ascending order matches `PLAN_TIERS` (lib/plan-tiers.ts).
 *
 * MAX and ADMIN are absent ON PURPOSE. MAX is the top billable tier and ADMIN
 * is not a billing tier at all, so an "Upgrade" link on either is a permanent
 * dead end — worse than no link, because it advertises something that does not
 * exist. A NEW tier above MAX would have to be added here deliberately; that is
 * the intended failure mode (no link) rather than a wrong link.
 *
 * `string[]` rather than `PlanTier[]` because `PlanData.plan` is the raw
 * `/api/user/plan` payload, which is a string — including the ULTRA tombstone,
 * which correctly matches nothing here.
 */
const UPGRADEABLE_PLANS: readonly string[] = ["FREE", "LITE", "PRO"];

/**
 * The plans that HAVE a subscription to manage, and therefore get the account
 * menu's "Manage Subscription" entry rather than a sell.
 *
 * ⚠️ MAX WAS MISSING AND THAT IS THE BUG THIS CONSTANT EXISTS TO PREVENT. The
 * menu tested `userPlan === "PRO" || userPlan === "ADMIN"` inline, so a MAX
 * creator fell through the whole chain to the final else and was told
 * **"Subscribe to Pro"** — an offer to downgrade, shown to the top paying tier.
 * Owner, 2026-08-28: *"the subscribe to pro button is still showing up on my
 * max local account"*.
 *
 * It is deliberately NOT the inverse of {@link UPGRADEABLE_PLANS}: PRO appears
 * in BOTH, because a PRO creator can both manage a subscription and upgrade to
 * MAX. Two different questions, two lists, and writing either as `!other` is
 * how they drift.
 */
const SUBSCRIBED_PLANS: readonly string[] = ["PRO", "MAX", "ADMIN"];

type CreatorNavItem = {
  name: string;
  href: string;
  icon: typeof LayoutDashboard;
  proOnly?: boolean;
  locked?: boolean;
  lockReason?: string;
  /**
   * The lock is a PLAN lock, not an onboarding one - the row is greyed because
   * the creator's tier does not include the page, and buying a bigger tier is
   * what opens it.
   *
   * ⚠️ IT IS A PRESENTATION SPLIT ON TOP OF `locked`, NOT A SECOND LOCK. Both
   * kinds still set `locked` + `lockReason`, so every existing consumer of
   * those two (the greying, the neutralised href, `aria-disabled`, the
   * `sr-only` reason) is untouched. This flag only decides WHICH affordance the
   * row wears: a padlock and a toast for onboarding, a "Pro" badge, a hover /
   * focus tooltip and the upgrade prompt for a plan.
   *
   * Owner, 2026-09-04: *"pages not accessible to lite plan should still showed
   * up but greyed out in nav bar and when you click or hover it tells you to
   * upgrade"*.
   */
  planLocked?: boolean;
  /**
   * The ONBOARDING reason a plan lock overwrote on this row, without its
   * "Locked: " prefix, or undefined when the plan is the only thing in the way.
   *
   * A row can carry both locks, and the plan wins the wording (design rule).
   * That is right for the row, but it made the PROMPT sell something the
   * creator still could not open: buy Pro and Inspiration stays greyed because
   * the accounts step is unfinished. Keeping the losing reason here lets the
   * prompt say so in one extra line instead of quietly over-promising.
   */
  onboardingReason?: string;
};

/**
 * The one sentence a plan-locked row says, everywhere.
 *
 * It is the SAME sentence `LITE_EDITING_UPGRADE_TOOLTIP` (lib/editor/
 * lite-editing-lock.ts) already ships for the Editing row, restated here
 * because that constant is named for one feature and this covers every
 * plan-locked row. `components/layout/__tests__/sidebar-plan-locked-nav.test.tsx`
 * asserts the two are equal, so they cannot drift apart.
 */
const PLAN_LOCK_REASON = "Upgrade to Pro or Max";

/** The badge a plan-locked row carries. Short - the tooltip says the rest. */
const PLAN_LOCK_BADGE = "Pro";

/**
 * One line per plan-locked page, for the upgrade prompt's body. A page with no
 * line still gets the prompt, with the generic sentence - a missing entry must
 * never be a missing exit.
 */
const PLAN_LOCK_BLURBS: Readonly<Record<string, string>> = {
  "/inspiration":
    "See what is working for other creators and save it to your campaigns.",
  // Keyed off the constant, not "/editing": that href has already moved once
  // (from /auto-edit, 2026-08-27) and a stale key here would silently fall back
  // to the generic line.
  [LITE_EDITING_NAV_HREF]:
    "Send your clips to an editor and get the finished cut back.",
};

const PLAN_LOCK_BLURB_FALLBACK =
  "This page is included on the Pro and Max plans.";

/**
 * The onboarding reason a row carries RIGHT NOW, ready to be shown as a
 * sentence: "Locked: Connect your accounts to unlock" becomes "Connect your
 * accounts to unlock". Returns undefined for a row that is not onboarding
 * locked, which is the common case.
 *
 * The prefix is `navLockReason`'s (lib/creator/onboarding-roadmap-shared.ts).
 * Stripping it is cosmetic and fails SAFE: an unprefixed reason comes back
 * whole, so the worst case is one slightly clumsy line, never a missing one.
 */
function strippedNavLockReason(item: CreatorNavItem): string | undefined {
  if (!item.locked || !item.lockReason) return undefined;
  return item.lockReason.replace(/^Locked: /, "");
}

/**
 * Applies onboarding-roadmap gating to a creator nav item WITHOUT removing
 * it from the list — the owner directive is "grey it out and explain what
 * to do", never hide the destination. `steps` undefined (roadmap still
 * loading) leaves the item unlocked so the nav doesn't flash a false-locked
 * state before the first fetch resolves. `navLockReason` is the single
 * source of truth (NAV_RULES + step titles) for both the locked flag and
 * its human copy — no separate copy table lives in this component.
 */
function applyOnboardingLock(
  item: CreatorNavItem,
  steps: CreatorOnboardingStep[] | undefined,
  // The EFFECTIVE table (code rules + the admin's route gating). Undefined
  // while the roadmap loads, which falls back to the code rules — the same
  // fail-safe direction as `steps` being undefined just below.
  rules: CreatorNavRules | undefined,
): CreatorNavItem {
  if (!steps) return item;
  const reason = navLockReason(item.href, steps, rules);
  if (!reason) return item;
  return { ...item, locked: true, lockReason: reason };
}

const creatorCoreNavigation: CreatorNavItem[] = [
  // ═══ THE ONBOARDING PAGE'S PERMANENT ENTRY POINT (owner, 2026-08-26) ═══════
  // *"then move the onboarding component onto the page instead having it be
  // everywhere in auto poster page"*, then *"move onboarding to the top"*.
  //
  // ⛳ FIRST ROW, ABOVE AUTO POSTER. It sat second until 2026-08-26. A creator
  // who has not finished setup is BOUNCED here on login, and most of the rows
  // below it are padlocked until the `accounts` step is done — so the one row
  // that unlocks the others has to be the first thing read, not the second.
  //
  // ⚠️ It can never carry a padlock: `CREATOR_ROADMAP_PATH` is in
  // *"then move the onboarding component onto the page instead having it be
  // everywhere in auto poster page"*. The checklist came OFF the Auto Poster,
  // so without a row here the page it moved to would be reachable only by a
  // redirect — a creator who dismissed the bounce could not find their own
  // roadmap, and a FINISHED creator (the owner) never could.
  //
  // ⚠️ It can never carry a padlock: `CREATOR_ROADMAP_PATH` is in
  // `CREATOR_UNGATEABLE_PATHS`, so `resolveCreatorNavRules` refuses any rule
  // naming it and `applyOnboardingLock` finds none. Telling a creator to finish
  // a checklist they are not allowed to open is exactly what that list prevents.
  { name: "Onboarding", href: CREATOR_ROADMAP_PATH, icon: Map },
  // "Auto Poster" (renamed from "Auto Posting") is the creator home. It hosts
  // the Plan | Calendar | Campaigns | Accounts tabs — the old standalone
  // Campaigns nav item is gone (/campaigns redirects into the tab), and the
  // Tools item is retired (/tools redirects to the Accounts tab).
  { name: "Auto Poster", href: "/posts/create", icon: ListVideo },
  // Owner directive 2026-08-01: Inspiration moved directly under Auto Poster
  // (was third, after Analytics) — order-only swap, route/icon/proOnly gate
  // and the onboarding-lock condition below are unchanged for both items.
  { name: "Inspiration", href: "/inspiration", icon: Sparkles, proOnly: true },
  // ═══ THE "Editing" row — one surface, `/editing` ═════════════════════════
  // Owner, 2026-08-27: *"the editing page on v2 should be fully replaced by
  // the one on production"*. This row pointed at `/auto-edit`, V2's
  // auto-editing deliveries library, which never existed on main. That view is
  // deleted and `/auto-edit` now redirects here, so there is ONE editing
  // destination again: production's `EditingQueueView`.
  //
  // ⚠️ THE ARGUMENT THAT USED TO SIT HERE IS RETIRED, NOT MISLAID. It read:
  // "points at /auto-edit, THE REAL PAGE … a different surface from the
  // human-editor queue row below". Both halves are gone — there is no second
  // surface and no second row (the old `editingNavItem`, labelled "Editor
  // Queue", was removed in the same change because it pointed at this same
  // href and rendered as a duplicate).
  //
  // ⚠️ STILL DELIBERATELY NOT `proOnly`, and still in the ALWAYS-VISIBLE core
  // list. `proOnly` asks the INSPIRATION library's entitlement
  // (`inspirationAvailable`), which is not editing's, and a trial-funded
  // account is inside editing's - editing is one of the trial's promised
  // capabilities. LITE SEES the row (owner 2026-08-17: grey it, do not hide)
  // via `applyLiteEditingLock` once the plan loads. That is why this is not the
  // old server-gated row, which was hidden outright for anyone without an
  // assigned editor. (`proOnly` no longer HIDES anything either - since
  // 2026-09-04 it greys, like this row - but it is still the wrong question.)
  //
  // Authorization is never this row: app/editing/page.tsx re-decides both
  // rules server-side (`redirectIfLiteEditingLocked`, then
  // `requireEditingAccess`).
  { name: "Editing", href: "/editing", icon: Scissors },
  // Owner 2026-08-24: *"rename dashboard to analytics"*. The label read
  // "Analytics" once before and was changed to "Dashboard" because /analytics
  // 404'd; that half is now fixed too — app/analytics/page.tsx redirects here,
  // so the word and the destination finally agree. The route stays /dashboard
  // because it owns children (inbox, portfolio), the middleware auth prefix
  // and every bookmark/email link.
  { name: "Analytics", href: "/dashboard", icon: LayoutDashboard },
  { name: "Portfolio", href: "/dashboard/portfolio", icon: Globe },
  { name: "Finances", href: "/finances", icon: DollarSign },
];


/*
 * ⛳ `editingComingSoonNavItem` USED TO STAND HERE and was removed at the
 * v2/catchup <- main merge (2026-08-31). It spread `...editingNavItem`, a
 * module-level row that only `main` had — this branch keeps its single Editing
 * row in `creatorCoreNavigation` instead, so the constant was left referencing
 * a name that no longer exists.
 *
 * THE OWNER DIRECTIVE IT CARRIED IS NOT LOST — it moved, intact, into the lock
 * map in `creatorCoreItems` below: *"put editing in the navbar and grey it out
 * and when someone clicks or hovers on it, it says coming soon"*. It still
 * reuses the same `locked` / `lockReason` affordance (greyed, lock icon, native
 * title on hover, toast on click, sr-only reason, href neutralized to "#")
 * rather than inventing a second disabled style, and it is still NOT a plan
 * gate: no upgrade unlocks it, which is why the copy is a date-less
 * "Coming soon".
 */

// Referrals lives in the account dropdown (bottom of the sidebar), not the
// nav list — owner directive: "move the referrals item from the nav bar into
// this modal". Feature-flagged exactly as it was as a nav item; null when
// disabled, which is the sole gate `showReferralsInMenu` below checks.
const referralsNavItem: CreatorNavItem | null =
  process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true"
    ? { name: "Referrals", href: "/referrals", icon: Gift }
    : null;

/** Full list for impersonation (all creator destinations except Referrals,
 *  which lives in the account dropdown — see referralsNavItem above). */
const creatorNavigation: CreatorNavItem[] = creatorCoreNavigation;

// Every item carries a stable `key` (see lib/org/hideable-nav-items.ts) —
// the identity `filterOrgNavByFeatureFlags` below consults for the org's
// hiddenNavItems visibility preference. dashboard/creators/settings keys are
// intentionally absent from HIDEABLE_NAV_KEYS, so the Creators tab can never
// hide them; the Team members tab can, per staff seat, via the separate
// `staff:<role>:<key>` list (lib/org/staff-role-visibility.ts).
//
// These two arrays are EXPORTED for lib/org/__tests__/
// staff-navbar-covers-owner-nav.test.ts, which asserts that every row the
// owner sees here has a Team-members toggle behind it — a new nav row with no
// toggle is a row a leader can neither grant nor deny.
export const brandNavigation = [
  { name: "Dashboard", href: "/brand/dashboard", icon: LayoutDashboard, key: "dashboard" },
  { name: "Creators", href: "/brand/creators", icon: Users, key: "creators" },
  { name: "Course", href: "/brand/course", icon: GraduationCap, key: "course" },
  { name: "Group calls", href: "/brand/recorded-calls", icon: Video, key: "recorded-calls" },
  { name: "Resources", href: "/brand/resources", icon: FolderOpen, key: "resources" },
  { name: "Roadmap", href: "/brand/roadmap", icon: Map, key: "roadmap" },
  { name: "Alerts", href: "/brand/alerts", icon: AlertCircle, key: "alerts" },
  { name: "Creator Payments", href: "/brand/payments", icon: DollarSign, key: "payments" },
  // ONE Team row. The separate "Editors" and "VAs" rows are gone — both pages
  // folded into tabs on /brand/team, and three rows pointing at one page is
  // nonsense. The `editors` and `vas` KEYS are deliberately still live in
  // HIDEABLE_NAV_KEYS / GATEABLE_NAV_FEATURE_KEYS: they gate the org's editor
  // and VA APIs and the per-person detail routes, and OrgTeamPageView omits the
  // matching TAB when one is hidden. Deleting them would un-hide a surface a
  // leader deliberately hid.
  { name: "Team", href: "/brand/team", icon: UserCog, key: "team" },
  // Unified settings (feature #71): the ONE canonical /settings page composes the
  // brand facet group for a brand owner. The legacy /brand/settings redirects here.
  { name: "Settings", href: "/settings", icon: Settings, key: "settings" },
];

// COMMUNITY orgs are metrics-only: drops "Creator Payments" (no payouts /
// pay-cycles) and surfaces the community dashboard + leaderboard instead.
export const communityNavigation = [
  { name: "Dashboard", href: "/community/dashboard", icon: LayoutDashboard, key: "dashboard" },
  { name: "Creators", href: "/community/creators", icon: Users, key: "creators" },
  // Opportunities board (leader). Gated by the community's opportunitiesEnabled
  // master toggle via filterOrgNavByFeatureFlags below (like Roadmap/Alerts).
  // The Creators entry above is ALWAYS shown (Creator List is not flag-gated).
  { name: "Opportunities", href: "/community/opportunities", icon: Handshake, key: "opportunities" },
  { name: "Course", href: "/community/course", icon: GraduationCap, key: "course" },
  { name: "Group calls", href: "/community/recorded-calls", icon: Video, key: "recorded-calls" },
  { name: "Resources", href: "/community/resources", icon: FolderOpen, key: "resources" },
  { name: "Roadmap", href: "/community/roadmap", icon: Map, key: "roadmap" },
  { name: "Alerts", href: "/community/alerts", icon: AlertCircle, key: "alerts" },
  { name: "Leaderboard", href: "/community/leaderboard", icon: Trophy, key: "leaderboard" },
  { name: "Team", href: "/community/team", icon: UserCog, key: "team" },
  // Settings USED to be profile-menu-only here while brandNavigation carried a
  // row — so a community owner had no Settings entry in their nav at all and
  // had to know the avatar menu ("if im both sutdent and owner, I should see
  // settings for both"). The two org navs now agree, and /settings itself is
  // already faceted, so one row reaches BOTH identities' settings.
  { name: "Settings", href: "/settings", icon: Settings, key: "settings" },
];

/** The org-settings feature flags that gate nav items (see
 *  prisma/schema.prisma User.roadmapEnabled/alertsEnabled/hiddenNavItems).
 *  roadmapEnabled/alertsEnabled/opportunitiesEnabled default true and
 *  hiddenNavItems defaults to an empty array — a fetch that hasn't resolved
 *  yet, or fails, keeps every item SHOWING (never flash-hide-then-show). */
interface OrgFeatureFlags {
  roadmapEnabled: boolean;
  alertsEnabled: boolean;
  // COMMUNITY-only master toggle. Gates the /community/opportunities nav entry.
  // Brand navs have no Opportunities item, so this flag is inert there; it
  // stays true for a brand so filterOrgNavByFeatureFlags is a no-op on it.
  opportunitiesEnabled: boolean;
  // Org-configurable VISIBILITY-ONLY hide list (Settings → Sidebar Items,
  // leader-UX item 3) — stable nav-item keys, see
  // lib/org/hideable-nav-items.ts. Distinct from the three booleans above
  // (MASTER feature switches that also take the feature out of effect
  // server-side): this never gates the underlying page, only the nav entry.
  // Team members tab — hide org Roadmap for coach-only staff, never the
  // leader. Carried as `staff:<role>:roadmap` entries on this same list; the
  // legacy `showMemberDashboardRoadmap` column is NOT read here any more (it
  // is creator-facing, see staffRoadmapHiddenForRole).
  hiddenNavItems: string[];
}
const DEFAULT_ORG_FEATURE_FLAGS: OrgFeatureFlags = {
  roadmapEnabled: true,
  alertsEnabled: true,
  opportunitiesEnabled: true,
  hiddenNavItems: [],
};

/** Filters the Roadmap/Alerts/Opportunities items out of a brand/community nav
 *  array per the org's feature flags, AND drops any item the org has hidden
 *  via Settings → Sidebar Items (flags.hiddenNavItems). Every other item
 *  (incl. Creators) is unaffected — Creator List is never flag-gated.
 *
 *  The hiddenNavItems check is an ALLOWLIST keyed on HIDEABLE_NAV_KEYS, not a
 *  blocklist on dashboard/creators — so a key outside that set (a
 *  never-hideable key, OR a stale/unknown key left over from a retired item)
 *  can NEVER remove anything, regardless of what hiddenNavItems contains.
 *  This is the hard guard: dashboard/creators are structurally
 *  unhideable, not just absent from the settings UI.
 *
 *  Features masters (roadmap/alerts/opportunities) still drop the row when
 *  the feature is off. Those keys are NOT in HIDEABLE_NAV_KEYS, so a stale
 *  hiddenNavItems entry for them is a no-op — one switch per product. */
function filterOrgNavByFeatureFlags(
  items: typeof brandNavigation,
  flags: OrgFeatureFlags,
  viewer: {
    role: string;
    isCoachingAccount: boolean;
    staffSeat?: string | null;
    staffRole?: ReturnType<typeof viewerStaffRoleFromMemberships>;
  },
): typeof brandNavigation {
  const staffRole =
    viewer.staffRole ??
    viewerStaffRoleFromMemberships(viewer.role, [], "community");
  return items.filter((item) => {
    const isRoadmap =
      item.href === "/brand/roadmap" || item.href === "/community/roadmap";
    if (isRoadmap && !flags.roadmapEnabled) {
      return false;
    }
    if (isRoadmap && staffRoadmapHiddenForRole(flags.hiddenNavItems, staffRole)) {
      return false;
    }
    if (
      (item.href === "/brand/alerts" || item.href === "/community/alerts") &&
      !flags.alertsEnabled
    ) {
      return false;
    }
    if (item.href === "/community/opportunities" && !flags.opportunitiesEnabled) {
      return false;
    }
    if (staffNavHiddenForViewer(item.key, flags.hiddenNavItems, viewer)) {
      return false;
    }
    if (staffNavHiddenForRole(item.key, flags.hiddenNavItems, staffRole)) {
      return false;
    }
    if (
      HIDEABLE_NAV_KEYS.has(item.key) &&
      !STAFF_NAV_KEYS.has(item.key) &&
      flags.hiddenNavItems.includes(item.key)
    ) {
      return false;
    }
    return true;
  });
}

function stripStaffNavForCreators(
  items: typeof brandNavigation,
  seesStaff: boolean,
): typeof brandNavigation {
  if (seesStaff) return items;
  return items.filter((item) => !STAFF_NAV_KEYS.has(item.key));
}

interface PlanData {
  plan: string;
  planExpiresAt?: string | null;
  trialUser?: boolean;
  /** Every SOLD tier including LITE — see `hasSoftwareFeatureAccess` below. */
  softwareFeaturesAvailable?: boolean;
  /**
   * PRO / MAX / ADMIN / active trial — the inspiration library's own gate
   * (owner, 2026-09-03). This, not `softwareFeaturesAvailable`, is what the
   * `proOnly` LOCK reads (it was a filter until 2026-09-04); see
   * `hasInspirationAccess` below.
   */
  inspirationAvailable?: boolean;
  trial?: {
    isTrialing: boolean;
    trialExpired: boolean;
    /**
     * ⛳ `daysLeft` IS NOT HERE, AND ITS ABSENCE IS DELIBERATE (merge,
     * 2026-08-31). `main` sent a server-computed day count on this payload; a
     * number computed on the server and then cached is wrong within the hour,
     * and this rail renders on every page. The day count is derived CLIENT-side
     * from `trialEndsAt` instead, re-evaluated on a timer — see `trialDaysLeft`
     * (app/trial-copy.ts) and the `clockTick` interval below.
     */
    trialEndsAt?: string | null;
    /**
     * ⛔ `trialPostsUsed` / `postsUsed` / `postsLimit` WERE DECLARED HERE AND
     * NEVER READ (removed 2026-08-31). The rail they belonged to — "N of your 5
     * free videos left" — became the day countdown when the trial narrowed to
     * the clock. They are gone from `GET /api/user/plan` too, along with the
     * `scheduledPost.count` behind them.
     */
    /** The trial's credit balance, server-resolved. `null` off-trial. */
    creditsRemaining?: number | null;
  };
}

interface SidebarContentProps {
  onNavigate?: () => void;
  /** Toggles the desktop icon-rail collapse. Only supplied on the desktop
   *  shell; the mobile drawer omits it. */
  onToggleCollapse?: () => void;
  /** When true the desktop sidebar renders as a slim icon rail: nav items
   *  become icon-only with shadcn Tooltip labels. Nav hrefs/order/behavior are
   *  unchanged — this is a presentation flag only. Defaults false (the full
   *  expanded sidebar, byte-identical to before this flag existed). */
  collapsed?: boolean;
}

/** The Ripple wordmark, theme-swapped. Local static assets, so no fallback.
 *  Exported: AppLayout's mobile top bar renders the same pair. */
export function RippleWordmark({ className }: { readonly className?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-black.webp"
        alt="RippleUGC logo"
        data-logo-variant="dark"
        className={cn(className, "dark:hidden")}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-white.webp"
        alt="RippleUGC logo"
        data-logo-variant="light"
        className={cn(className, "hidden dark:block")}
      />
    </>
  );
}

export const SidebarContent = ({ onNavigate, onToggleCollapse, collapsed = false }: SidebarContentProps) => {
  const pathname = usePathname();
  const { data: session, update } = useSession();
  const { theme, toggle } = useTheme();
  const toast = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creatorSaving, setCreatorSaving] = useState(false);
  const [planData, setPlanData] = useState<PlanData>({ plan: "FREE" });
  const [planLoaded, setPlanLoaded] = useState(false);
  // The plan-locked nav row a creator clicked, or null. Holds the row itself so
  // the prompt can name the page and pick its one-line blurb.
  const [planPrompt, setPlanPrompt] = useState<{
    name: string;
    href: string;
    onboardingReason?: string;
  } | null>(null);
  const { roadmap: creatorRoadmap } = useCreatorOnboardingRoadmap();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [brandLogoUrl, setBrandLogoUrl] = useState<string | null>(null);
  // Org-settings feature flags (Roadmap/Alerts master toggles) — gate the
  // corresponding nav items AND the Alerts unread-badge poll below. Default
  // SHOWING/polling until a fetch proves otherwise (never flash-hide).
  const [brandOrgFlags, setBrandOrgFlags] = useState<OrgFeatureFlags>(
    DEFAULT_ORG_FEATURE_FLAGS,
  );
  const [communityOrgFlags, setCommunityOrgFlags] = useState<OrgFeatureFlags>(
    DEFAULT_ORG_FEATURE_FLAGS,
  );
  const menuRef = useRef<HTMLDivElement>(null);

  // Admin "Log in as" (full act-as): while a live session is in effect, the
  // sidebar renders the TARGET account's chrome — its role/orgType pick the
  // nav, its name/email/avatar fill the profile. The httpOnly cookie is
  // unreadable client-side, so the status endpoint supplies the target. All
  // data fetches below (/api/user/plan, /api/user/profile, /api/brand/
  // settings) already resolve to the target server-side via the central
  // session-guard swap.
  const adminActAs = useAdminImpersonationStatus();
  const actingTarget = adminActAs.impersonating ? adminActAs.target : null;

  // Fetch user plan + trial usage — skip for BRAND users (different account type, no plan/trial)
  const sessionRole =
    actingTarget?.role ?? (session?.user as { role?: string })?.role;
  useEffect(() => {
    if (sessionRole === "BRAND") return;

    const fetchPlan = () => {
      fetch("/api/user/plan")
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => { if (data?.plan) { setPlanData(data); setPlanLoaded(true); } })
        .catch(() => { });
    };

    fetchPlan();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        fetchPlan();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [sessionRole]);

  // Does this session see a LIVE Editing row? One cheap read of the SAME
  // endpoint the page itself uses (`visible` = assigned editor, pool-eligible
  // plan, or a job in flight), so the row and the page can never disagree.
  // Ported from `main` (b39221dba) at the v2 merge; the greying it drives is
  // composed with the plan lock in `creatorCoreItems` below.
  //
  // BRAND sessions with no creator account never ask (the route 403s them), and
  // a failed or pending fetch leaves the row GREYED — never a live link that the
  // page guard would immediately bounce.
  const [showEditingNav, setShowEditingNav] = useState(false);
  useEffect(() => {
    if (sessionRole === "BRAND") return;
    fetch("/api/creator/editing-queue")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data?.visible === true) setShowEditingNav(true); })
      .catch(() => { });
  }, [sessionRole]);

  // Fetch avatar from profile API
  useEffect(() => {
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data?.image) setAvatarUrl(data.image); })
      .catch(() => { });
  }, []);


  const userRole =
    actingTarget?.role ??
    (session?.user as { role?: string })?.role ??
    "CREATOR";
  const isBrand = userRole === "BRAND";
  // COMMUNITY orgs are BRAND-role accounts with orgType === "COMMUNITY". The
  // orgType is propagated onto the session by the auth layer; until a session
  // refresh lands it, nav falls back to the standard brand layout (documented
  // acceptable lag, mirrors the existing role-refresh behavior in lib/auth.ts).
  const orgType =
    actingTarget?.orgType ?? (session?.user as { orgType?: string })?.orgType;
  const isCommunity = isBrand && orgType === COMMUNITY_ORG_TYPE;

  // Team memberships (coaching): non-BRAND sessions that belong to a brand /
  // community staff team. `isCoachingAccount` marks accounts auto-provisioned
  // BY a team invite (no creator life of their own) — they live in the org
  // workspace. A creator who ALSO coaches gets a SECTIONED sidebar with BOTH
  // the creator tabs and every org workspace's tabs (see navSections).
  const teamMemberships = actingTarget
    ? actingTarget.teamMemberships
    : ((session?.user as { teamMemberships?: { brandId: string; role: string; orgType?: string }[] })
        ?.teamMemberships ?? []);
  const isCoachingAccount = actingTarget
    ? actingTarget.isCoachingAccount
    : ((session?.user as { isCoachingAccount?: boolean })?.isCoachingAccount ??
      false);

  // Read-only "View as": while a community leader impersonates a creator, swap
  // the sidebar to the creator nav so they can browse the creator's pages. The
  // rc_impersonate cookie is httpOnly, so we detect it via the status endpoint
  // (shared client-safe hook — no server/barrel imports). Reads resolve to the
  // impersonated creator server-side; the middleware non-GET block keeps it
  // read-only regardless of what nav we show.
  const {
    impersonating,
    name: impersonatedName,
    image: impersonatedImage,
    editorRole: impersonatedEditorRole,
  } = useImpersonationStatus();

  // Managed-org logo: show the org's custom logo (fallback: the Ripple logo)
  // on the /brand + /community sections for anyone who may MANAGE that org
  // here — the role-BRAND owner OR a TEAM-MEMBER MANAGER (session role
  // CREATOR) carrying a matching membership. Path-scoped so a hybrid
  // creator+coach keeps the Ripple logo on their own creator pages. Never
  // while impersonating (that path is the creator's own app). The
  // /api/brand/settings + /api/brand/logo reads resolve the managed org
  // SERVER-SIDE (requireBrandSession maps a team member to their org row), so
  // no client-supplied org id is trusted.
  const onBrandSection = pathname.startsWith("/brand");
  const onCommunitySection = pathname.startsWith("/community");
  const canShowOrgLogo =
    !impersonating &&
    (isBrand ||
      (onBrandSection && hasBrandMembership(teamMemberships)) ||
      (onCommunitySection && hasCommunityMembership(teamMemberships)));

  // Fetch brand logo — re-fetches on "brand-logo-updated" and whenever the
  // managed-org eligibility changes (e.g. a hybrid coach crossing into an org
  // section).
  useEffect(() => {
    if (!canShowOrgLogo) {
      setBrandLogoUrl(null);
      return;
    }

    const loadLogo = () => {
      fetch("/api/brand/settings")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.brandLogo) {
            setBrandLogoUrl(`/api/brand/logo?v=${Date.now()}`);
          } else {
            setBrandLogoUrl(null);
          }
        })
        .catch(() => { });
    };

    loadLogo();

    const handler = () => loadLogo();
    window.addEventListener("brand-logo-updated", handler);
    return () => window.removeEventListener("brand-logo-updated", handler);
  }, [canShowOrgLogo]);
  // Pro-only nav links. Free creators get them filtered out — the pages
  // also enforce server-side so a direct URL hit redirects to /billing.
  // MUST mirror lib/plan.ts `isPro` (PRO | MAX | ADMIN; trial counts): this
  // list once missed MAX, so a creator who UPGRADED to Max lost the
  // Inspiration/Tools links while the server gates (requireProUser) would
  // have admitted them fine (live user report).
  const hasProAccess =
    planData.plan === "PRO" ||
    planData.plan === "MAX" ||
    planData.plan === "ADMIN" ||
    Boolean(planData.trial?.isTrialing);
  // ⚠️ SEPARATE FROM `hasProAccess` ABOVE, ON PURPOSE (owner, 2026-08-15:
  // "give LITE everything except boosted"). `hasProAccess` is a TIER test;
  // the SOFTWARE feature set — Drive batch import, AI Video Feedback,
  // Discord/Slack auto-feedback, daily view refreshes — is sold on every paid
  // tier INCLUDING LITE, and gating one of those on `hasProAccess` greys the
  // control out for a paying LITE subscriber whom the server would happily
  // serve. `PlanData.softwareFeaturesAvailable` is kept for exactly that next
  // reader; do not reach for `hasProAccess` instead.
  //
  // ⬅️ THE LOCAL THAT USED TO SIT HERE IS GONE (2026-09-03) BECAUSE ITS ONE
  // READER MOVED, not because the rule changed. It filtered the `proOnly`
  // Inspiration row; the inspiration library left the software set today
  // (owner: *"limit the inspiration page to pro and max plan no lite"*) and
  // that filter now reads `hasInspirationAccess` just below.

  // ⛳ THE `proOnly` GATE'S FIELD SINCE 2026-09-03, AND ITS ONLY READER. (The
  // gate greys the row rather than hiding it since 2026-09-04; the FIELD it
  // asks is unchanged.)
  // Owner: *"limit the inspiration page to pro and max plan no lite"*. Exactly
  // one nav row is `proOnly` — Inspiration — and its gate is now the library's
  // own boolean, so the flag's NAME is finally accurate: PRO / MAX / ADMIN,
  // plus a trial (which resolves to MAX server-side, so it is inside the
  // boolean and needs no `|| trial.isTrialing` here — adding one would
  // reintroduce the tier-vs-entitlement confusion `hasProAccess` above still
  // carries for its own callers).
  //
  // ⚠️ `hasSoftwareFeatureAccess` IS STILL RIGHT FOR EVERYTHING ELSE and is
  // deliberately left alone: Drive batch import, AI Video Feedback,
  // Discord/Slack auto-feedback and view refreshes did NOT move to PRO, so a
  // future `proOnly`-style row for one of those must read that field, not this.
  const hasInspirationAccess = Boolean(planData.inspirationAvailable);
  // Coach-ONLY nav (provisioned coaching accounts with no creator life): the
  // org workspace nav everywhere — the org IS their home. The flavor pick is
  // the SAME deterministic home rule as the /login landing
  // (lib/team/workspace): brand over community, NEVER `teamMemberships[0]`
  // (row order is arbitrary — Bugbot); claims with a missing orgType pick
  // nothing until they refresh (creator nav fallback, fail closed like the
  // layouts).
  const coachOnlyNav = (() => {
    if (isBrand || impersonating || teamMemberships.length === 0) return null;
    if (!isCoachingAccount) return null;
    const home = resolveHomeWorkspace(teamMemberships);
    if (home === COMMUNITY_ORG_TYPE) return communityNavigation;
    if (home) return brandNavigation;
    return null;
  })();

  // ═══ ONLY A LEADER SEAT EARNS THE ORG'S LEADER NAV ═══════════════════════
  // `brandNavigation` / `communityNavigation` are the OWNER-AND-MANAGER nav:
  // Creators, Creator Payments, Team, Settings. An EDITOR / HEAD_EDITOR / VA
  // seat holds none of that — middleware confines those seats to /editor and
  // /va, so every one of those rows bounced straight back the moment it was
  // clicked. Every approved editor with a creator account of their own saw a
  // whole "Brand" section of ten dead rows.
  //
  // Not a data leak (the edge blocks it), but ten rows that cannot work is a
  // broken sidebar. `staffRoleFromSeat` is the same mapping the visibility
  // seam uses — OWNER / role=BRAND / MANAGER → "manager" — so "leader seat"
  // means exactly what it means everywhere else, and an unrecognised seat
  // grants nothing (fail closed).
  const leaderMemberships = teamMemberships.filter(
    (m) => staffRoleFromSeat(m.role) === "manager",
  );

  // HYBRID creator+coach (a creator who was ALSO added to a brand/community
  // staff team AS A LEADER): one sidebar with BOTH full tab sets — their
  // creator tabs plus the tabs of EVERY org they verifiably lead, under
  // labeled section dividers (owner: "creators that are also coaches should be
  // able to see both creator tabs and tabs for that community on their nav
  // bar" — a "coach" here is a manager, not an editor or a VA).
  // Brand section before community, matching the home rule's order. Replaces
  // the old single "workspace" jump-link and the old path-scoped nav swap.
  const isHybridCoach =
    !isBrand &&
    !impersonating &&
    !coachOnlyNav &&
    (hasBrandMembership(leaderMemberships) ||
      hasCommunityMembership(leaderMemberships));

  // Dual-account (round-3 combined nav): an org OWNER — a brand owner (isBrand
  // with a non-community orgType) OR a community leader (isCommunity) — who has
  // opted INTO a creator account gets their CREATOR nav ADDED to this sidebar
  // alongside their brand/community nav (additive, no switcher / switch-back).
  // If they have NOT opted in yet, they get an "Add creator account" button
  // instead (POSTs /api/user/enable-creator, keyed to their own row). Both are
  // scoped to the user's OWN session — never while impersonating or in an admin
  // act-as, which render the TARGET's chrome and must not expose the viewer's
  // opt-in. Staff (editor/VA) opt in from their own WorkspaceSidebar; on creator
  // pages they render this sidebar but isBrand is false, so they never get the
  // owner button/section here (no double affordance).
  const isOwnOrgSession = isBrand && !impersonating && !actingTarget;
  const ownIsCreatorEnabled =
    isOwnOrgSession &&
    (session?.user as { isCreatorEnabled?: boolean })?.isCreatorEnabled === true;
  const canAddCreator = isOwnOrgSession && !ownIsCreatorEnabled;

  const handleAddCreator = async () => {
    if (creatorSaving) return;
    setCreatorSaving(true);
    const result = await toggleCreatorAccount(true, update);
    setCreatorSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    // A qualifying add places the account on the PERMANENT MAX plan (owner
    // directive) — announce it so the grant isn't silent.
    const placedOnMax = result.maxGranted === true;
    toast.success(
      result.sessionRefreshed
        ? placedOnMax
          ? "Creator account added. You're on the MAX plan. Your creator tools are now in the sidebar."
          : "Creator account added. Your creator tools are now in the sidebar."
        : placedOnMax
          ? "Creator account added. You're on the MAX plan. It may take a few minutes to appear."
          : "Creator account added. It may take a few minutes to appear.",
    );
  };

  // Onboarding-locked items STAY in the nav (owner directive: grey out +
  // explain, never remove) - and SINCE 2026-09-04 so do plan-locked ones, so
  // NOTHING here is filtered out by a gate any more. The only `.filter` left
  // is the roadmap's own put-away, which is a display preference, not a gate.
  // ⚠️ NO EDITING ROW IS APPENDED HERE (v2/catchup ← main merge, 2026-08-31).
  // `main` appended `showEditingNav ? editingNavItem : editingComingSoonNavItem`
  // at this point, because on `main` the row was NOT in the module-level table.
  // On this branch it IS — `creatorCoreNavigation` carries exactly one
  // `{ name: "Editing", href: "/editing" }` row — so appending main's would have
  // rendered TWO Editing rows and broken `getByRole("link", { name: /editing/i })`
  // in both sides' suites. Main's rule is preserved, moved to the lock map below.
  const creatorCoreItems: CreatorNavItem[] = [
    ...creatorCoreNavigation,
  ]
    /* ⛳ THE `proOnly` FILTER IS GONE - IT IS A GREYING RULE NOW (2026-09-04).
       Owner: *"pages not accessible to lite plan should still showed up but
       greyed out in nav bar and when you click or hover it tells you to
       upgrade"*. Removing the row told a LITE creator nothing; there was no
       Inspiration entry to hover, so there was nowhere for the sell to live.
       The plan lock is applied BELOW, after `applyOnboardingLock`, so it wins
       the wording on a row that is both (design rule: plan-locked wins).

       ⚠️ `proOnly` KEEPS ITS NAME AND ITS ONE READER. It still marks exactly
       the Inspiration row and is still answered by `hasInspirationAccess`
       (owner 2026-09-03, *"limit the inspiration page to pro and max plan no
       lite"*) - only the CONSEQUENCE changed, from hide to grey. Nothing else
       in the repo reads the flag (grep: this file only). */
    /* ⛳ THE ONBOARDING ROW GOES WHEN A FINISHED CREATOR PUTS IT AWAY
       (2026-09-06). Owner, shown a 100%-complete page: *"You should be able to
       dismiss it. This page should not stay there. Videos will always be in
       settings."*

       ⚠️ `creatorRoadmapHidden`, NOT `creatorRoadmapPutAway`. The bare stamp
       stood here until 2026-09-05 and was deleted for a real reason — it hid
       the row for a creator whose roadmap had RE-OPENED (dismiss at 100%, then
       disconnect every account), i.e. one `creatorOnboardingBounce` is sending
       back here on every navigation, with no row in their own nav to explain
       it. The shared predicate ANDs the stamp with a finished roadmap, so that
       creator gets the row back from live data with nothing to unset. That is
       the whole difference between this filter and the one that was removed.

       ⛳ AND IT HIDES A ROW, NEVER THE DESTINATION. `/roadmap` still renders —
       Settings -> Setup Guide -> "Watch videos" is the door the owner's third
       sentence requires, and it must not lead to the empty `<main>` that a
       hide-the-page rule produced on 2026-09-05.

       Fails OPEN while `creatorRoadmap` is null (the hook has not answered
       yet): never hide a destination on an unresolved read.

       ⚠️ It can never carry a padlock: `CREATOR_ROADMAP_PATH` is in
       `CREATOR_UNGATEABLE_PATHS`, so `applyOnboardingLock` below finds no rule
       naming it. */
    .filter(
      (item) =>
        item.href !== CREATOR_ROADMAP_PATH || !creatorRoadmapHidden(creatorRoadmap),
    )
    .map((item) => applyOnboardingLock(item, creatorRoadmap?.steps, creatorRoadmap?.navRules))
    /* THE PLAN LOCK - greyed, badged, and it OVERWRITES an onboarding reason.
       A row can be both (a LITE creator who has not connected an account), and
       the plan is the one the creator can act on today, so it takes the copy.

       `planLoaded` is required: `planData` defaults to FREE, so an unloaded
       render would flash a lock on a PRO creator. Same fail-safe direction as
       `applyLiteEditingLock` just below, and the pages behind these rows gate
       themselves server-side, so an unlocked first tick grants nothing. */
    .map((item) =>
      item.proOnly && planLoaded && !hasInspirationAccess
        ? {
            ...item,
            locked: true,
            lockReason: PLAN_LOCK_REASON,
            planLocked: true,
            // Read BEFORE the overwrite: `item.lockReason` is about to become
            // the plan sentence, and this is the only place the onboarding one
            // still exists.
            onboardingReason: strippedNavLockReason(item),
          }
        : item,
    )
    // ═══ THE EDITING ROW'S TWO GREYING RULES, COMBINED (merge, 2026-08-31) ═══
    //
    // `v2/catchup` greyed this row by PLAN (`applyLiteEditingLock`, owner
    // 2026-08-17: LITE keeps the row, greyed, "Upgrade to Pro or Max").
    // `main` greyed it by EDITOR ASSIGNMENT (b39221dba, owner 2026-08-31:
    // *"put editing in the navbar and grey it out and when someone clicks or
    // hovers on it, it says coming soon"*). Taking either side alone loses the
    // other's rule, so they are composed here rather than picked between:
    //
    //   LIVE      iff the server says `visible` — which is
    //             `hasAssignedEditor || poolEligible || hasInFlightEditing`
    //             (lib/editor/editing-page-access.ts). This is the arm that
    //             honours the standing rule that A CREATOR WHOSE ORG ASSIGNED
    //             THEM AN EDITOR MUST REACH THE EDITING PAGE — including a LITE
    //             creator, whom the plan lock alone would have walled.
    //   GREYED    otherwise, and the PLAN decides only the WORDING:
    //             "Upgrade to Pro or Max" when the plan is genuinely the
    //             blocker, "Coming soon" for everyone else (main's copy — a
    //             date-less teaser, deliberately not an upgrade prompt, because
    //             no upgrade unlocks an editor that has not been assigned).
    //
    // ⚠️ `showEditingNav` STARTS false AND IS SET ASYNC, so the row paints as
    // "Coming soon" for one tick before flipping live. That is `main`'s shipped
    // behaviour too (its default row was the teaser) and is deliberate: a
    // pending or failed fetch must never render a live link that the page guard
    // then bounces.
    //
    // Authorization is never this row: app/editing/page.tsx re-decides both
    // rules server-side (`redirectIfLiteEditingLocked`, `requireEditingAccess`).
    .map((item) => {
      if (item.href !== LITE_EDITING_NAV_HREF) return item;
      if (showEditingNav) return item;
      // `planLocked: true` is added HERE rather than inside
      // `applyLiteEditingLock`: that helper lives in lib/editor/ and is shared
      // with the server guard, which has no nav affordance to pick.
      //
      // ⚠️ IDENTITY, NOT `.locked`. The helper returns the item UNCHANGED when
      // the plan is fine, and by this point that item may ALREADY be locked by
      // the onboarding roadmap - so `if (result.locked)` is true for a MAX
      // creator who has not set up a campaign, and stamping `planLocked` on
      // that row would sell an upgrade to someone whose plan is already the top
      // tier. A changed reference is the only honest signal that the PLAN is
      // what locked it.
      const onboardingReason = strippedNavLockReason(item);
      const liteLocked = applyLiteEditingLock(item, planData.plan, planLoaded);
      if (liteLocked !== item)
        return { ...liteLocked, planLocked: true, onboardingReason };
      if (item.locked) return item;
      // "Coming soon" is NOT a plan lock - no upgrade unlocks an editor who has
      // not been assigned, so it keeps the padlock and the toast.
      return { ...item, locked: true, lockReason: "Coming soon" };
    });

  // Referrals (account-dropdown item, see referralsNavItem above): same
  // onboarding-roadmap gate ("plan" step, NAV_RULES["/referrals"]) the old nav
  // item carried, applied the same way — never applied while impersonating,
  // matching creatorNavigation's existing bypass (the impersonated creator's
  // plan/roadmap gates pages server-side, so view-as shows the raw item).
  const referralsMenuItem: CreatorNavItem | null = referralsNavItem
    ? impersonating
      ? referralsNavItem
      : applyOnboardingLock(referralsNavItem, creatorRoadmap?.steps, creatorRoadmap?.navRules)
    : null;
  // Mirrors exactly which sessions render creator nav items in navSections
  // below: impersonating always does; coachOnlyNav never does (org-only, no
  // creator identity); a brand/community owner only once they've opted into a
  // creator account (ownIsCreatorEnabled); hybrid coaches and plain creators
  // always do (both fall through to `true` here, same as navSections).
  const hasCreatorIdentity = impersonating
    ? true
    : coachOnlyNav
      ? false
      : isBrand
        ? ownIsCreatorEnabled
        : true;
  const showReferralsInMenu = hasCreatorIdentity && referralsMenuItem !== null;

  // Unread creator-trend-alert badges for the Alerts nav items. Polls ONLY
  // the workspace nav(s) actually shown (enabled flags). Silent failure ⇒
  // badge hidden.
  //
  // These no longer exclude `impersonating`. While a leader views one of their
  // members, the sidebar keeps the leader's OWN org section (see navSections)
  // so there is a route back to the organisation side — these two predicates
  // are what load that section's feature flags and badges. They read the
  // LEADER's own session (isBrand / isCommunity), which is the correct identity
  // for the leader's own org: nothing about the impersonated member is
  // consulted here, and `isHybridCoach` still excludes impersonation so the
  // MEMBER's sections can never be drawn from the leader's memberships.
  // `leaderMemberships`, not `teamMemberships` — these two decide which org
  // nav is DRAWN, and an editor/VA seat draws none. They must stay in step
  // with `navSections` below or a section's alert badges would be polled for a
  // nav that is never rendered.
  const showsBrandNav =
    (isBrand && !isCommunity) ||
    coachOnlyNav === brandNavigation ||
    (isHybridCoach && hasBrandMembership(leaderMemberships));
  const showsCommunityNav =
    isCommunity ||
    coachOnlyNav === communityNavigation ||
    (isHybridCoach && hasCommunityMembership(leaderMemberships));
  // Community program group (leader-UX item 5, extended to OWNED communities).
  //
  // This gate decides ONLY whether <CreatorProgramNav> mounts (its single use,
  // below) — no other nav section depends on it. WHAT appears is decided by the
  // server (GET /api/creator/programs returns joined + owned + staffed rows,
  // each tagged with EVERY `relation` the viewer holds to it) and by
  // CreatorProgramNav, which gives each relation its own collapsible group —
  // owner AND student of one org is two groups, not one. The component
  // self-hides when nothing is left, so mounting it is never a visual
  // commitment.
  //
  // It excludes exactly one session shape:
  //  - `coachOnlyNav` — a provisioned coaching account IS "part of the team",
  //    and the owner's rule is that a community you merely staff must not
  //    clutter the sidebar. Such an account has no creator life of its own, so
  //    it gets no group at all rather than an empty one.
  //
  // The old gate ALSO excluded `isBrand` / `isCommunity`, which is precisely why
  // a community founder could never see the community they created ("I don't
  // see my own community that I've created as a creator"). Note `!isBrand`
  // already implied `!isCommunity` (isCommunity is defined as isBrand && …), so
  // dropping `!isCommunity` alone would have changed nothing — the real gate was
  // `!isBrand`, and both are gone now.
  // It no longer excludes `impersonating`. That exclusion is exactly why a
  // leader viewing one of their members saw no Creator Catalyst surface at all
  // (owner, 2026-08-23 — "cant see what they see for creator catalyst"): the
  // member's community rows were the one thing the preview was missing. The
  // rows now come from /api/creator/programs FENCED to the single org the
  // preview is bound to, so the leader sees the member's community and NEVER
  // a second org the member also belongs to. `/community-view/[communityId]`
  // has enforced that same binding server-side since CJ-7
  // (isImpersonationCommunityMismatch), so the links land on an authorized page.
  const showsCommunityProgramNav = !coachOnlyNav;
  // Org feature flags (Roadmap/Alerts master toggles): fetched from the same
  // settings endpoint the logo fetch already uses, but on its OWN trigger —
  // showsBrandNav/showsCommunityNav (below) already capture EXACTLY when
  // brandNavigation/communityNavigation render (coachOnlyNav, hybrid, or an
  // org's own session), whereas the logo fetch's canShowOrgLogo is
  // path-scoped for a different purpose. Default SHOWING (both true) until
  // the fetch resolves — never flash-hide a nav item.
  useEffect(() => {
    if (!showsBrandNav) return;
    let cancelled = false;
    fetch("/api/brand/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setBrandOrgFlags({
          roadmapEnabled: d.roadmapEnabled ?? true,
          alertsEnabled: d.alertsEnabled ?? true,
          // Brand navs have no Opportunities item — keep it true (inert).
          opportunitiesEnabled: true,
          hiddenNavItems: Array.isArray(d.hiddenNavItems) ? d.hiddenNavItems : [],
        });
      })
      .catch(() => {
        /* leave defaults (showing) on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [showsBrandNav]);

  useEffect(() => {
    if (!showsCommunityNav) return;
    let cancelled = false;
    fetch("/api/community/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setCommunityOrgFlags({
          roadmapEnabled: d.roadmapEnabled ?? true,
          alertsEnabled: d.alertsEnabled ?? true,
          // Default SHOWING until the fetch proves otherwise (never flash-hide).
          opportunitiesEnabled: d.opportunitiesEnabled ?? true,
          hiddenNavItems: Array.isArray(d.hiddenNavItems) ? d.hiddenNavItems : [],
        });
      })
      .catch(() => {
        /* leave defaults (showing) on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [showsCommunityNav]);

  // Badge polling is ALSO gated on alertsEnabled — no point polling unread
  // counts for a workspace whose Alerts feature is off (the display API
  // returns a disabled marker with unreadCount 0 anyway; this just stops the
  // 5-min interval fetch outright).
  const brandAlerts = useUnreadAlerts("brand", {
    enabled: showsBrandNav && brandOrgFlags.alertsEnabled,
    limit: 1,
  });
  const communityAlerts = useUnreadAlerts("community", {
    enabled: showsCommunityNav && communityOrgFlags.alertsEnabled,
    limit: 1,
  });
  const alertsUnreadByHref: Record<string, number> = {
    "/brand/alerts": brandAlerts.unreadCount,
    "/community/alerts": communityAlerts.unreadCount,
  };

  // Filtered nav arrays — Roadmap/Alerts items dropped per the org's feature
  // flags. Built from the UNFILTERED module-level arrays so the
  // `coachOnlyNav === brandNavigation` identity check above (which decides
  // showsBrandNav/showsCommunityNav) keeps working; filtering only happens
  // at the point of use in navSections below.
  const brandStaffRole = viewerStaffRoleFromMemberships(
    userRole,
    teamMemberships,
    "brand",
  );
  const communityStaffRole = viewerStaffRoleFromMemberships(
    userRole,
    teamMemberships,
    "community",
  );
  const orgNavViewer = {
    role: userRole,
    isCoachingAccount,
    // OWNER / role=BRAND / MANAGER all resolve to the "manager" group now
    // (lib/org/staff-role-visibility.ts staffRoleFromSeat), so the org account
    // reports an OWNER seat and is judged by that group's toggles rather than
    // being exempt from them.
    staffSeat:
      communityStaffRole === "manager" || brandStaffRole === "manager"
        ? "OWNER"
        : (teamMemberships[0]?.role ?? null),
  };
  const filteredBrandNavigation = stripStaffNavForCreators(
    filterOrgNavByFeatureFlags(brandNavigation, brandOrgFlags, {
      ...orgNavViewer,
      staffRole: brandStaffRole,
    }),
    sessionSeesStaffNav(orgNavViewer),
  );
  const filteredCommunityNavigation = stripStaffNavForCreators(
    filterOrgNavByFeatureFlags(
      communityNavigation,
      communityOrgFlags,
      { ...orgNavViewer, staffRole: communityStaffRole },
    ),
    sessionSeesStaffNav(orgNavViewer),
  );
  // Non-null by construction: coachOnlyNav is only ever communityNavigation,
  // brandNavigation, or null (see its definition above) — the empty-array
  // fallback is never actually rendered (navSections only reads this inside
  // the `coachOnlyNav ?` truthy branch), it just keeps the type non-null.
  const filteredCoachOnlyNav: typeof brandNavigation =
    coachOnlyNav === communityNavigation
      ? filteredCommunityNavigation
      : coachOnlyNav === brandNavigation
        ? filteredBrandNavigation
        : [];

  // The sidebar renders SECTIONS — label null = no divider (the regular
  // single-surface navs); labeled sections appear only for hybrids.
  // Impersonation wins over everything: the full creator nav (the
  // impersonated creator's plan gates pages server-side, so no Pro filter).

  // GAP B: the previewed member's own editing workspace. Offered ONLY when the
  // status endpoint reports a real EDITOR/HEAD_EDITOR seat for that member IN
  // THE BOUND ORG — a fact the server resolved, never a guess from the leader's
  // session (the leader carries no editor claim at all, which is why this row
  // could not exist before). requireEditor() re-derives and fences the same
  // seat on every read, so an offered link can never outrun the authorization.
  const viewAsCreatorItems: CreatorNavItem[] = impersonatedEditorRole
    ? [...creatorNavigation, { name: "Editing", href: "/editor", icon: Film }]
    : creatorNavigation;

  // The leader's own org nav, kept visible during a preview (gap C above).
  // `filtered*Navigation` already applied that org's hidden-nav-items list.
  const viewAsOrgSection: { label: string; items: typeof creatorNavigation } | null =
    !impersonating
      ? null
      : isCommunity
        ? { label: "Organisation", items: filteredCommunityNavigation }
        : isBrand
          ? { label: "Organisation", items: filteredBrandNavigation }
          : null;
  const navSections: Array<{
    label: string | null;
    items: typeof creatorNavigation;
  }> = impersonating
    ? [
        { label: null, items: viewAsCreatorItems },
        // GAP C: a route back to the organisation side. The leader still holds
        // their own org authority during a preview — the impersonation cookie
        // never touches it — so their own workspace nav is drawn from their own
        // session and rendered as a labelled section. No new mechanism, no new
        // authority: every one of these rows is a page they could already open.
        ...(viewAsOrgSection ? [viewAsOrgSection] : []),
      ]
    : coachOnlyNav
      ? [{ label: null, items: filteredCoachOnlyNav }]
      : isCommunity
        ? ownIsCreatorEnabled
          ? [
              { label: "Creator", items: creatorCoreItems },
              { label: "Community", items: filteredCommunityNavigation },
            ]
          : [{ label: null, items: filteredCommunityNavigation }]
        : isBrand
          ? ownIsCreatorEnabled
            ? [
                { label: "Creator", items: creatorCoreItems },
                { label: "Brand", items: filteredBrandNavigation },
              ]
            : [{ label: null, items: filteredBrandNavigation }]
          : isHybridCoach
            ? [
                { label: "Creator", items: creatorCoreItems },
                ...(hasBrandMembership(leaderMemberships)
                  ? [{ label: "Brand", items: filteredBrandNavigation }]
                  : []),
                ...(hasCommunityMembership(leaderMemberships)
                  ? [{ label: "Community", items: filteredCommunityNavigation }]
                  : []),
              ]
            : [{ label: null, items: creatorCoreItems }];

  // Admin panel link — never while acting-as / impersonating another user
  // (owner ask 2026-07-02).
  //
  // ⚠️ IT USED TO BE `adminRole === "ADMIN"` ALONE, so a SCOPED admin had NO
  // in-app link to /admin at all and had to know the URL. There is deliberately
  // no `UserRole` member for a scoped admin — "is a scoped admin" is
  // `adminCapabilities` being non-empty (lib/admin/surfaces.ts), which is
  // exactly what the partner accounts the owner asked for on 2026-08-26 hold.
  // `hasAnyAdminGrant` runs the SAME sanitiser the server wall runs, so a
  // stale or unrecognised grant string still shows no row.
  //
  // VISIBILITY ONLY: /admin and every route under it re-check for themselves,
  // and the panel already renders only the tabs the grants cover
  // (`scopedAdminTabs`).
  const adminSessionUser = session?.user as
    | { adminRole?: string; adminCapabilities?: string[] }
    | undefined;
  const isAdmin =
    !impersonating &&
    (isFullAdminRole(adminSessionUser?.adminRole) ||
      hasAnyAdminGrant(adminSessionUser?.adminCapabilities));
  if (isAdmin) {
    navSections.push({
      label: navSections.some((sec) => sec.label !== null) ? "Admin" : null,
      items: [{ name: "Admin", href: "/admin", icon: Shield }],
    });
  }

  // While impersonating, the brand logo/name must NOT render (it would show the
  // leader's "Creator Catalyst" branding over the creator's app). Suppress it so
  // the default RippleUGC logo shows instead. While an admin is acting as a
  // brand/community (act-as), show the TARGET org's name instead.
  const brandName = impersonating
    ? null
    : actingTarget
      ? actingTarget.brandName
      : (session?.user as { brandName?: string | null })?.brandName ?? null;

  // Profile identity: while impersonating, the sidebar profile shows the
  // IMPERSONATED CREATOR (name + avatar from the status hook), not the leader.
  // The status route only returns name + image (no email — don't leak the
  // member's email into the leader's UI), so the email line is blank then.
  // While an admin act-as session is live, the profile shows the TARGET
  // (admins see every account's email in the admin panel anyway).
  const userName = impersonating
    ? impersonatedName || "Creator"
    : actingTarget
      ? (isBrand && brandName) || actingTarget.name || actingTarget.email
      : (isBrand && brandName) || session?.user?.name || session?.user?.email || "User";
  const userEmail = impersonating
    ? ""
    : actingTarget
      ? actingTarget.email
      : session?.user?.email ?? "";
  const userImage = impersonating
    ? impersonatedImage
    : actingTarget
      ? // Act-as: the status payload's image is authoritative for the TARGET.
        // avatarUrl was fetched on mount and may still be the REAL admin's
        // picture (the profile fetch doesn't re-run when the act-as status
        // resolves) — never let it win over the target's identity.
        actingTarget.image
      : avatarUrl ?? session?.user?.image ?? null;
  const initials = userName
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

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

  const userPlan = planData.plan;
  const isTrialUser = planData.trialUser ?? false;
  const trialExpired = planData.trial?.trialExpired ?? false;
  // ⚠️ DAYS ONLY (owner, 2026-08-31, narrowing the ruling this block carried a
  // few hours earlier). It read POSTS **AND** DAYS while the trial ended at
  // "whichever comes first"; the owner then struck the post half: *"it should
  // be 7 days, theres no 5 posts and the trial is over, the person can use
  // normal api posting, they have enough credits for 5 boosted posts"*. The
  // widget's own instruction still stands — *"It should be a credits bar not
  // like a videos left bar. Also it should show the bar counting down seven
  // days as well"* — and with one bound left it is simply the day countdown.
  const trialCredits = planData.trial?.creditsRemaining ?? null;

  // Pro expiry countdown — bar fills up as expiry approaches (more filled = less time left)
  const planExpiresAt = planData.planExpiresAt ? new Date(planData.planExpiresAt) : null;
  const isExpiring = userPlan === "PRO" && planExpiresAt && planExpiresAt > new Date();
  const daysLeft = isExpiring
    ? Math.max(0, Math.ceil((planExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0;
  const totalDays = 30;
  // Bar shows time remaining: full = lots of time, drains toward empty as expiry nears
  const expiryProgress = isExpiring ? Math.max(0, Math.min(1, daysLeft / totalDays)) : 0;

  // ═══ THE TRIAL BAR COUNTS DOWN THE DAYS ══════════════════════════════════
  // `isTrialOver` (lib/trial-gate.ts) ends the trial on the clock and on
  // nothing else, so the bar plots the clock. It used to plot
  // `trialClosestBound` — the min of days-left and posts-left — which is now a
  // min over one number.
  //
  // ⚠️ THE DAY COUNT IS RE-EVALUATED ON A TIMER, NOT COMPUTED ONCE. A count
  // taken at mount is wrong within the hour and stays wrong for as long as the
  // tab is open — and this rail is on every page, so a stale "1 day left" is
  // the most-seen wrong thing in the product. One tick a minute is far cheaper
  // than the fetch this component already does and is never more than a minute
  // stale. `trialDaysLeft` clamps at 0, so an expired trial never renders a
  // negative.
  const [clockTick, setClockTick] = useState(() => Date.now());
  useEffect(() => {
    if (!isTrialUser) return;
    const id = setInterval(() => setClockTick(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [isTrialUser]);
  const trialDays = trialDaysLeft(planData.trial?.trialEndsAt, new Date(clockTick));
  const trialProgress = isTrialUser ? trialProgressFraction(trialDays) : 0;

  return (
    <TooltipProvider delayDuration={0}>
      {/* Header. h-14 matches the mobile top bar exactly, so the logo sits on
          one line across every breakpoint, and a hairline separates it from
          the nav instead of a gap (spec §5: elevation from borders). */}
      <div className={cn("flex h-14 shrink-0 items-center gap-2 border-b border-themed", collapsed ? "justify-center px-2" : "px-4")}>
        {!collapsed && (
        <Link href={impersonating ? "/dashboard" : coachOnlyNav ? coachOnlyNav[0].href : isCommunity ? "/community/dashboard" : isBrand ? "/brand/dashboard" : "/dashboard"} className="flex items-center min-w-0 flex-1">
          {canShowOrgLogo && brandLogoUrl ? (
            <>
              {/* A removed org logo 404s on /api/brand/logo; the broken img
                  painted the brand NAME as alt text at full body size across
                  the sidebar header. Fall back to the Ripple wordmark. */}
              <ImageWithFallback
                src={brandLogoUrl}
                alt={brandName ?? "Brand"}
                loading="eager"
                className="h-7 max-w-[168px] w-auto shrink-0 object-contain"
                fallback={<RippleWordmark className="h-7" />}
              />
              {brandName && (
                <span className="sr-only">
                  {brandName}
                </span>
              )}
            </>
          ) : (
            <RippleWordmark className="h-7" />
          )}
        </Link>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="hidden lg:inline-flex shrink-0 rounded-md p-1.5 text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          >
            {collapsed ? (
              <PanelLeft className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <nav data-testid="sidebar-nav" data-tutorial="sidebar-nav" className={cn("relative flex min-h-0 flex-1 flex-col space-y-1 overflow-y-auto py-3", collapsed ? "px-2" : "px-3")}>
        <LayoutGroup>
          {navSections.map((section, sIdx) => (
            <div key={section.label ?? "main"} className="space-y-px">
              {/* Section divider — only hybrids have labeled sections. In the
                  icon rail the text label is suppressed; a plain rule keeps the
                  grouping between sections. */}
              {section.label && !collapsed && (
                <p
                  className={cn(
                    "px-3 pb-1 text-label font-medium uppercase tracking-[0.06em] text-themed-dim",
                    sIdx > 0 && "mt-3 border-t border-themed pt-3",
                  )}
                >
                  {section.label}
                </p>
              )}
              {section.label && collapsed && sIdx > 0 && (
                <div
                  className="mx-1 mt-2 mb-1 border-t border-themed"
                  aria-hidden="true"
                />
              )}
              {section.items.map((item) => {
                const locked = Boolean((item as CreatorNavItem).locked);
                const lockReason = (item as CreatorNavItem).lockReason ?? "Locked";
                const planLocked = Boolean((item as CreatorNavItem).planLocked);
                const isActive =
                  !locked &&
                  (item.href === "/dashboard" ||
                  item.href === "/brand/dashboard" ||
                  item.href === "/community/dashboard"
                    ? pathname === item.href
                    : pathname.startsWith(item.href));
                const linkEl = (
                  <Link
                    key={item.href}
                    href={locked ? "#" : item.href}
                    onClick={
                      locked
                        ? (e) => {
                            e.preventDefault();
                            // Hover/focus has a tooltip; click/tap gets an
                            // explicit "what unlocks this" popup (mobile has no
                            // hover). A PLAN lock opens the upgrade prompt,
                            // which carries the button; every other lock is a
                            // toast, because there is nothing to press.
                            if (planLocked) {
                              setPlanPrompt({
                                name: item.name,
                                href: item.href,
                                onboardingReason: (item as CreatorNavItem)
                                  .onboardingReason,
                              });
                              return;
                            }
                            toast.info(`${item.name}: ${lockReason}`);
                          }
                        : onNavigate
                    }
                    aria-disabled={locked || undefined}
                    /* A plan-locked row is wrapped in a real Tooltip below, so
                       it must NOT also carry a native `title` - the browser
                       would paint a second, slower copy of the same sentence on
                       top of it. Every other lock keeps the native tooltip. */
                    title={locked && !planLocked ? lockReason : undefined}
                    aria-label={
                      locked
                        ? `${item.name}: ${lockReason}`
                        : collapsed
                          ? item.name
                          : undefined
                    }
                    /* 13px at weight 400, 8/12px padding (spec §4). Linear's
                       nav is typography, so an ACTIVE row is stated by colour
                       and the left indicator, never by a tinted pill; the only
                       fill in this list is the hover interaction tint.
                       `min-h-11` is the 44px mobile touch target — the drawer
                       renders this same component below `lg`, so the rule
                       relaxes at `lg` where a pointer is doing the aiming. */
                    className={cn(
                      "group relative flex items-center rounded-md text-control transition-colors duration-state ease-state",
                      "min-h-11 lg:min-h-0",
                      // The kit's CONTROL focus idiom — a detached halo (the
                      // same one Toggle uses). Fields get the blue edge
                      // instead. These rows had neither and fell back to
                      // Chrome's default outline, ~3.2:1 on the sidebar's own
                      // surface, which is the whole keyboard path into the app.
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
                      collapsed
                        ? "justify-center px-2 py-2"
                        : "gap-x-2.5 px-3 py-2",
                      locked && "cursor-not-allowed",
                      /* ⚠️ THE FADE IS NOT ON THE ROW FOR A PLAN LOCK, AND
                         THAT IS THE WHOLE POINT. CSS opacity is cumulative:
                         anything inside an `opacity-40` box is stuck at 40%,
                         so the "Pro" badge measured 1.73:1 against the
                         sidebar, and the one affordance that says "you can buy
                         this" was the least readable thing in the row. A
                         child cannot undo an ancestor's opacity, so the fade
                         moved DOWN onto the icon and the label, which is what
                         the greying was ever about. The badge keeps its own
                         ink and clears 4.5:1. Onboarding locks are untouched:
                         they fade the whole row exactly as before. */
                      locked && !planLocked && "opacity-40",
                      isActive
                        ? "text-[var(--color-primary)]"
                        : "text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed"
                    )}
                  >
                    {/* Accent left-edge indicator — the ONE active signal,
                        sliding between items via the shared layoutId. It sits
                        at the sidebar's inner edge (nav has px-3, so -left-3
                        reaches it). Centred via symmetric inset-y, NOT
                        translate-y: framer-motion overwrites a layoutId
                        element's transform during the layout animation, so a
                        CSS -translate-y-1/2 was silently dropped and the bar
                        rendered off-centre. Suppressed in the icon rail (no
                        room at -left-3). The soft blue pill that used to sit
                        under this is gone: the nav reads as typography, and
                        the only fill left in the list is the hover tint. */}
                    {isActive && !collapsed && (
                      <motion.div
                        layoutId="sidebar-active-bar"
                        className="absolute -left-3 inset-y-1.5 w-[2px] rounded-r-full bg-[var(--color-primary)]"
                        transition={{ type: "spring", stiffness: 350, damping: 30 }}
                      />
                    )}
                    <item.icon
                      strokeWidth={1.75}
                      className={cn(
                        "relative z-10 h-4 w-4 shrink-0 transition-colors duration-state ease-state",
                        // The plan lock's half of the fade (see the row above).
                        locked && planLocked && "opacity-40",
                        isActive
                          ? "text-[var(--color-primary)]"
                          : "text-themed-dim group-hover:text-themed-muted"
                      )}
                      aria-hidden="true"
                    />
                    <span
                      className={cn(
                        collapsed ? "sr-only" : "relative z-10",
                        // The plan lock's other half of the fade. Same 40% the
                        // padlocked rows have always had, so a greyed row still
                        // looks greyed; only the badge is exempt.
                        locked && planLocked && !collapsed && "opacity-40",
                      )}
                    >
                      {item.name}
                    </span>
                    {/* A PLAN lock wears the tier badge instead of the padlock:
                        a padlock says "you have not finished something", and
                        this row is waiting on a purchase, not on the creator's
                        setup. `rounded-sm` is --radius-badge (the vocabulary
                        guard's badge role) - no literal radius. */}
                    {locked && planLocked && !collapsed && (
                      <span
                        aria-hidden="true"
                        data-testid={`nav-plan-badge-${item.href}`}
                        className="relative z-10 ml-auto shrink-0 rounded-sm border border-[var(--glass-border)] bg-[var(--surface-hover)] px-1.5 py-0.5 text-micro font-medium leading-none text-themed-muted"
                      >
                        {PLAN_LOCK_BADGE}
                      </span>
                    )}
                    {locked && !planLocked && !collapsed && (
                      <Lock
                        className="relative z-10 ml-auto h-3 w-3 shrink-0 text-themed-dim"
                        aria-hidden="true"
                      />
                    )}
                    {locked && <span className="sr-only">{lockReason}</span>}
                    {(alertsUnreadByHref[item.href] ?? 0) > 0 && (
                      <span
                        aria-label={`${alertsUnreadByHref[item.href]} unread alerts`}
                        className={cn(
                          "z-10 inline-flex items-center justify-center min-w-[17px] h-[17px] rounded-full bg-[var(--danger-fill)] px-1 text-micro text-[var(--danger-fill-label)]",
                          collapsed
                            ? "absolute -top-0.5 -right-0.5"
                            : "relative ml-auto"
                        )}
                      >
                        {alertsUnreadByHref[item.href] > 99
                          ? "99+"
                          : alertsUnreadByHref[item.href]}
                      </span>
                    )}
                  </Link>
                );
                /* A plan-locked row is tooltipped at EVERY width, not just in
                   the icon rail: the owner asked for hover to say what unlocks
                   it, and Radix opens on keyboard focus too, which a native
                   `title` never does. In the rail the two reasons stack, so the
                   one tooltip carries both the name and the sentence. */
                return collapsed || planLocked ? (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
                    {/* NO TOOLTIP WHILE THE PROMPT IS OPEN. On a narrow window
                        the row is inside the drawer and the tooltip renders in
                        a portal at the document root, so it survived the tap
                        that opened the dialog and sat on the dimmed backdrop
                        beside the modal, a stray label pointing at nothing
                        (seen at 390). Dropping the CONTENT is enough: the
                        trigger stays mounted, so the row keeps its identity and
                        Escape still returns focus to it. */}
                    {planPrompt ? null : (
                      <TooltipContent side="right">
                        {planLocked
                          ? collapsed
                            ? `${item.name}: ${lockReason}`
                            : lockReason
                          : item.name}
                      </TooltipContent>
                    )}
                  </Tooltip>
                ) : (
                  linkEl
                );
              })}
            </div>
          ))}

          {/* Program (community) sections — the member/owner hat, rendered as
              more labelled sections of THIS list rather than a second nav
              underneath it (owner: "combine it into the collapsable one").
              Inside the LayoutGroup and inside the same section flow, so a
              reader scrolls one nav top to bottom; it follows the rail into
              icon-only mode with the rest. `hasLeaderNav` drops an owned
              program's "Leader dashboard" link when the leader nav above
              already carries it. See showsCommunityProgramNav above +
              CreatorProgramNav's docstring for why brand-org rows and
              staff-only rows aren't rendered here. */}
          {showsCommunityProgramNav && (
            <CreatorProgramNav
              onNavigate={onNavigate}
              collapsed={collapsed}
              hasLeaderNav={showsCommunityNav}
            />
          )}
        </LayoutGroup>

        {/* Dual-account opt-in (round-3): an org owner / community leader who
            has NOT yet added a creator account gets this button. Clicking it
            flips their `isCreatorEnabled` (POST /api/user/enable-creator, keyed
            to their own row) and refreshes the session, after which the creator
            nav section above appears additively (no page switch). Editors/VAs
            opt in from their own WorkspaceSidebar, never here. */}
        {canAddCreator && (
          <div className="mt-2 border-t border-themed pt-2">
            {(() => {
              const addBtn = (
                <button
                  type="button"
                  onClick={handleAddCreator}
                  disabled={creatorSaving}
                  data-testid="sidebar-creator-add"
                  aria-label={collapsed ? "Add creator account" : undefined}
                  className={cn(
                    "group relative flex w-full items-center rounded-md text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed disabled:cursor-not-allowed disabled:opacity-50",
                    "min-h-11 lg:min-h-0",
                    collapsed
                      ? "justify-center px-2 py-2"
                      : "gap-x-2.5 px-3 py-2"
                  )}
                >
                  {creatorSaving ? (
                    <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} className="relative z-10 shrink-0 text-themed-dim" />
                  ) : (
                    <Clapperboard
                      className="relative z-10 h-4 w-4 shrink-0 text-themed-dim transition-colors duration-state ease-state group-hover:text-themed-muted"
                      aria-hidden="true"
                    />
                  )}
                  <span className={collapsed ? "sr-only" : "relative z-10 text-left"}>
                    Add creator account
                  </span>
                </button>
              );
              return collapsed ? (
                <Tooltip>
                  <TooltipTrigger asChild>{addBtn}</TooltipTrigger>
                  <TooltipContent side="right">Add creator account</TooltipContent>
                </Tooltip>
              ) : (
                addBtn
              );
            })()}
          </div>
        )}
      </nav>

      {/* Footer stack — plan CTAs + profile menu. Pinned below the scrollable
          nav so a long hybrid nav (Creator + Brand + Community + Admin) never
          paints over the account menu. */}
      <div className="relative z-10 shrink-0 bg-[var(--surface)]">
      {/* Hyper Credits readout (owner: "in the nav bar add the credits bar and
          also getting more credits") — directly below the nav, above the plan
          CTAs and the profile row.

          MOUNTED ONLY FOR AN ACCOUNT THAT COULD BE METERED. `hasCreatorIdentity`
          is the same predicate that decides whether creator nav items render at
          all, and `hasProAccess` (PRO/MAX/ADMIN/trialing) is a superset of the
          credit-metered plans — so a FREE/LITE creator never even issues the
          /api/credits/balance request. SidebarCredits ALSO returns null on a
          non-metered payload, which is the enforcement that matters (owner spec
          Q8); this gate only saves the fetch. */}
      {hasCreatorIdentity && hasProAccess && (
        <SidebarCredits collapsed={collapsed} onError={(m) => toast.error(m)} />
      )}

      {/* Plan CTAs — hidden in the icon rail (no room for the promo cards). */}
      {!collapsed && (
      <>
      {/* Upgrade — for any creator who HAS somewhere to upgrade TO, labelled
          with the plan they are actually on (owner: "in their app they should
          see on the sidebar an option to upgrade").

          WHY IT IS NOT `userPlan === "FREE"` ANY MORE. The V2 launch migration
          (prisma/migrations/20260814120000_v2_all_users_to_lite) moves every
          non-paying account to LITE, so a FREE-only gate renders this for
          almost nobody the day V2 ships.

          AND it showed a PRO creator NOTHING — no upgrade control anywhere in
          the app chrome, even though PRO -> MAX is a real, purchasable upgrade
          (app/api/stripe/checkout/route.ts: "PRO can still upgrade to MAX").
          Owner, 2026-09-05: "make sure a peroson on pro has an upgrade button
          to upgrade to max"; reported again by a live user 2026-09-07.

          VISIBILITY IS {@link UPGRADEABLE_PLANS} — FREE, LITE, PRO. MAX and
          ADMIN are deliberately absent: a permanent dead "Upgrade" link on a
          top-tier account is worse than no link. `planLoaded` is required
          because `planData` defaults to FREE and this now PRINTS the plan — an
          unloaded render would state a plan the user is not on.

          Trial/expired/expiring users keep their own, more specific blocks
          below ("Stay Max", "Choose your plan", "Regain Pro"); a second generic
          upgrade CTA alongside one of those would contradict it. Suppressed
          while the org-workspace (coach) nav is active — coaching is an
          org-side role with no plan. */}
      {!isBrand &&
        !coachOnlyNav &&
        planLoaded &&
        !isTrialUser &&
        !trialExpired &&
        !isExpiring &&
        UPGRADEABLE_PLANS.includes(userPlan) && (
        <div className="mx-3 mb-3">
          <p className="mb-2 text-label font-medium text-themed-dim">
            Current plan · {userPlan}
          </p>
          {/* GHOST, not filled. Spec §6: one filled accent element per view,
              and the page's own primary action owns it — a permanently filled
              blue button in the chrome would out-shout every page it frames. */}
          <Link
            href="/pricing"
            data-testid="sidebar-upgrade"
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-primary-tint bg-primary-tint px-3 py-2 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] lg:min-h-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Upgrade
          </Link>
        </div>
      )}

      {/* ═══ THE TRIAL RAIL — CREDITS, AND THE DAYS ══════════════════════════
          Owner, 2026-08-31: *"It should be a credits bar not like a videos left
          bar. Also it should show the bar counting down seven days as well"*.

          TWO FACTS, IN THE ORDER THEY MATTER:
            1. CREDITS — what the trial actually gives them to spend. Read from
               `trial.creditsRemaining`, which lib/plan.ts resolves from the
               real CreditAccount. ⛔ Never a literal 30: that figure is
               DERIVED from the rate table and moves with a rate version.
            2. THE BAR — the days, which are the whole of what ends the trial.

          ⚠️ THE "N OF 5 FREE VIDEOS LEFT" LINE WAS DELETED (2026-08-31, later
          the same day). It existed to show the OTHER bound while there were
          two. The owner struck that bound — *"theres no 5 posts and the trial
          is over, the person can use normal api posting"* — so the line named
          a limit that no longer exists, on the most-seen surface in the
          product. A counter nobody is gated by is worse than no counter.

          ⛔ NO RATIO ON THE CREDIT FIGURE. `SidebarCredits` and
          `CreditBalanceCard` both had their `/ N` removed today — purchased
          credits stack above the allotment, so a fraction whose numerator can
          exceed its denominator measures nothing. The bar is the DAYS, which
          are genuinely bounded, and never the balance. */}
      {!isBrand && !coachOnlyNav && planLoaded && isTrialUser && (
        <div className="mx-3 mb-3 rounded-xl border border-themed bg-[var(--surface-secondary)] p-3">
          {/* The balance, when the server sent one. Nothing is invented when it
              is absent — a fabricated 0 would tell a funded creator they cannot
              post, the same fail-zero lie SidebarCredits refuses to tell. */}
          {trialCredits !== null && (
            <div className="mb-2 flex items-baseline gap-1.5">
              <span
                className="text-control font-medium text-themed"
                data-testid="sidebar-trial-credits"
              >
                {trialCredits} credits
              </span>
              <span className="text-label text-themed-dim">in your trial</span>
            </div>
          )}
          <div className="mb-2 flex items-center justify-between gap-2">
            <span
              className="text-label font-medium text-themed"
              data-testid="sidebar-trial-days"
            >
              {trialDaysSentence(trialDays)}
            </span>
            <span className="text-label text-themed-dim">
              of {TRIAL_TOTAL_DAYS} days
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-hover)]">
            <div
              className="h-full rounded-full bg-[var(--color-primary)]"
              style={{ width: `${trialProgress * 100}%` }}
            />
          </div>
          <Link
            href="/pricing"
            className="mt-2 flex items-center gap-1 text-label font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:opacity-80"
          >
            <Sparkles className="h-3 w-3" />
            Stay Max
          </Link>
        </div>
      )}

      {/* Trial expired — not subscribed */}
      {!isBrand && !coachOnlyNav && planLoaded && userPlan === "FREE" && trialExpired && (
        <div
          className="mx-3 mb-3 rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
          style={{ boxShadow: "inset 2px 0 0 var(--color-danger)" }}
        >
          <div className="mb-2 flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-[var(--color-danger)]" />
            <span className="text-label font-medium text-themed">
              Trial expired
            </span>
          </div>
          <p className="mb-2 text-label text-themed-dim">
            Choose a plan to continue using RippleUGC.
          </p>
          <Link
            href="/pricing/decide"
            className="flex items-center gap-1 text-label font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:opacity-80"
          >
            <Sparkles className="h-3 w-3" />
            Choose your plan
          </Link>
        </div>
      )}

      {/* Pro expiry countdown */}
      {!isBrand && !coachOnlyNav && planLoaded && isExpiring && (
        <div className="mx-3 mb-3 rounded-xl border border-themed bg-[var(--surface-secondary)] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-label font-medium text-themed">
              Pro expires in {daysLeft} day{daysLeft !== 1 ? "s" : ""}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-hover)]">
            <div
              className="h-full rounded-full bg-[var(--color-primary)] transition-all duration-300"
              style={{ width: `${expiryProgress * 100}%` }}
            />
          </div>
          <Link
            href="/pricing"
            className="mt-2 flex items-center gap-1 text-label font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:opacity-80"
          >
            <Sparkles className="h-3 w-3" />
            Regain Pro
          </Link>
        </div>
      )}
      </>
      )}

      {/* Join Discord — general community invite, shown for every role/org
          kind directly above the account/profile block below. Hidden in the
          icon rail (no room for the fixed h-14 promo pill). */}
      {!collapsed && <JoinDiscordCard />}

      {/* Profile menu */}
      <div className="relative border-t border-themed p-3" ref={menuRef}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.15 }}
              // Opaque and TOKENISED: this used to hardcode `bg-white` /
              // `dark:bg-[#18181b]`, which is a colour that cannot flip with
              // the palette. --glass-bg is the overlay surface in both themes.
              // A dropdown genuinely floats, so it is one of the few places
              // spec §5 allows a real drop shadow (.overlay-shadow).
              className="overlay-shadow absolute bottom-full left-3 z-50 mb-2 min-w-[204px] whitespace-nowrap rounded-md border border-themed bg-[var(--glass-bg)] p-1"
            >
              <Link
                href="/settings"
                onClick={() => setMenuOpen(false)}
                className="flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
              >
                <Settings className="h-4 w-4" />
                Settings
              </Link>
              {/* Billing — `/billing` is the real plan page (billed amount,
                  yearly↔monthly, portal). Checkout already refuses a downgrade
                  with `nextHref: PLAN_BILLING_HREF`, so without this item a
                  customer sent there had no way back to it in-app. Same
                  element, classes and dismiss handler as Settings above: the
                  menu is EXTENDED, never restyled. */}
              <Link
                href={PLAN_BILLING_HREF}
                onClick={() => setMenuOpen(false)}
                className="flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
              >
                <CreditCard className="h-4 w-4" />
                Billing
              </Link>
              {/* Support (owner 2026-08-15): "in the menu that pops up if
                  someone clicks the name in the nav bar should be a support
                  page with faqs on what to do". Ungated on purpose: every role
                  and plan can need help, and the page's Discord routing already
                  handles the not-yet-linked case itself. */}
              <Link
                href="/support"
                onClick={() => setMenuOpen(false)}
                className="flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
              >
                <LifeBuoy className="h-4 w-4" />
                Support
              </Link>
              {showReferralsInMenu && referralsMenuItem && (
                <Link
                  href={referralsMenuItem.locked ? "#" : referralsMenuItem.href}
                  onClick={
                    referralsMenuItem.locked
                      ? (e) => {
                          e.preventDefault();
                          // Hover has the native title tooltip; click/tap gets an
                          // explicit "what unlocks this" popup (mobile has no
                          // hover) — same pattern as the locked nav items above.
                          toast.info(
                            `${referralsMenuItem.name}: ${referralsMenuItem.lockReason ?? "Locked"}`,
                          );
                        }
                      : () => setMenuOpen(false)
                  }
                  aria-disabled={referralsMenuItem.locked || undefined}
                  title={referralsMenuItem.locked ? referralsMenuItem.lockReason : undefined}
                  className={cn(
                    "flex min-h-11 items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0",
                    referralsMenuItem.locked && "opacity-40 cursor-not-allowed",
                  )}
                >
                  <Gift className="h-4 w-4" />
                  Referrals
                  {referralsMenuItem.locked && (
                    <Lock className="ml-auto h-3 w-3 shrink-0 text-themed-dim" aria-hidden="true" />
                  )}
                </Link>
              )}
              {/* ⚠️ `!isTrialUser` IS LOAD-BEARING, AND IT IS NEW HERE. The old
                  inline test was `userPlan === "PRO" || userPlan === "ADMIN"`,
                  and a trial creator's `effectivePlan` resolves to MAX — so
                  they never matched it and correctly fell through to "Stay
                  Max". Widening the test to {@link SUBSCRIBED_PLANS} (which
                  contains MAX) would have swept them in and offered them
                  "Manage Subscription", a button that CANNOT work for them:
                  `trialUser` is defined as trialing AND no Stripe subscription,
                  so POST /api/stripe/portal answers 404 "No billing account
                  found" and the click ends in an alert. `trialUser` is exactly
                  the "has nothing to manage" signal, which is why it is the
                  right guard rather than a plan test. */}
              {isBrand ? null : SUBSCRIBED_PLANS.includes(userPlan) && !isTrialUser && !isExpiring ? (
                <button
                  onClick={async () => {
                    setMenuOpen(false);
                    try {
                      const res = await fetch("/api/stripe/portal", { method: "POST" });
                      const data = await res.json();
                      if (data.url) {
                        window.location.href = data.url;
                      } else {
                        alert(data.error || "Could not open payment portal");
                      }
                    } catch {
                      alert("Could not open payment portal");
                    }
                  }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed lg:min-h-0"
                >
                  <CreditCard className="h-4 w-4" />
                  Manage Subscription
                </button>
              ) : isExpiring ? (
                <Link
                  href="/pricing"
                  onClick={() => setMenuOpen(false)}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:bg-primary-tint lg:min-h-0"
                >
                  <Sparkles className="h-4 w-4" />
                  Regain Pro
                </Link>
              ) : (
                <Link
                  href={trialExpired ? "/pricing/decide" : "/pricing"}
                  onClick={() => setMenuOpen(false)}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:bg-primary-tint lg:min-h-0"
                >
                  <Sparkles className="h-4 w-4" />
                  {trialExpired
                    ? "Choose your plan"
                    : isTrialUser
                      ? "Stay Max"
                      : "Subscribe to Pro"}
                </Link>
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
                {theme === "dark" ? "Light Mode" : "Dark Mode"}
              </button>
              <div className="my-1 border-t border-themed" />
              <button
                onClick={() => fullLogout({ callbackUrl: "/" })}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-control text-[var(--color-danger)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] lg:min-h-0"
              >
                <LogOut className="h-4 w-4" />
                Log Out
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {(() => {
          const profileBtn = (
            <button
              onClick={() => setMenuOpen((p) => !p)}
              aria-label="User menu"
              aria-expanded={menuOpen}
              className={cn(
                "group flex w-full items-center rounded-md text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed",
                "min-h-11 lg:min-h-0",
                collapsed ? "justify-center px-2 py-2" : "gap-2.5 px-2.5 py-1.5"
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
                      "h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform duration-200",
                      menuOpen && "rotate-180"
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
      </div>

      {/* The plan-locked nav row's upgrade prompt. It portals to <body>, so it
          is unaffected by the sidebar's own stacking context, and it is
          rendered once for the whole nav rather than once per row. */}
      <PlanUpgradePrompt
        pageName={planPrompt?.name ?? null}
        blurb={
          (planPrompt && PLAN_LOCK_BLURBS[planPrompt.href]) ??
          PLAN_LOCK_BLURB_FALLBACK
        }
        onboardingReason={planPrompt?.onboardingReason}
        onClose={() => setPlanPrompt(null)}
      />
    </TooltipProvider>
  );
};

interface SidebarProps {
  onToggleCollapse?: () => void;
  collapsed?: boolean;
}

export const Sidebar = ({ onToggleCollapse, collapsed = false }: SidebarProps = {}) => {
  return (
    <aside
      className={cn(
        "flex h-full flex-col bg-[var(--surface)] border-r border-themed relative z-20 transition-[width] duration-200 ease-out",
        collapsed ? "w-16" : "w-60",
      )}
    >
      <SidebarContent onToggleCollapse={onToggleCollapse} collapsed={collapsed} />
    </aside>
  );
};
