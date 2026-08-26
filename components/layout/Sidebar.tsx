"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  TRIAL_FREE_POSTS,
  trialPostsRemaining,
  trialRemainingSentence,
} from "@/app/trial-copy";
import {
  LayoutDashboard,
  ListVideo,
  LogOut,
  Settings,
  CreditCard,
  DollarSign,
  // Zap, // (hidden: auto-warmup feature disabled in UI — Engagement nav removed)
  ChevronUp,
  Clapperboard,

  Sun,
  Moon,
  Sparkles,
  // The creator "Editing" mark. Chosen over `Film` (already the BRAND nav's
  // Editors item) and over `Clapperboard`, and it collides with neither
  // `ListVideo` (Auto Poster) nor `Sparkles` (Inspiration). It is also the mark
  // the editing surface already wears (components/auto-edit/*), so the nav and
  // the destination agree.
  Scissors,
  AlertCircle,
  AlertTriangle,
  Users,
  UserCog,
  Handshake,
  Trophy,
  GraduationCap,
  FolderOpen,
  Map,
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
} from "lucide-react";
import { useSession } from "next-auth/react";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { fullLogout } from "@/lib/auth/logout";
import { AnimatePresence, motion } from "framer-motion";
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
import { useToast } from "@/lib/toast-context";
import { useUnreadAlerts } from "@/components/alerts/useUnreadAlerts";
import { JoinDiscordCard } from "@/components/layout/JoinDiscordCard";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import {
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
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import { applyLiteEditingLock } from "@/lib/editor/lite-editing-lock";
import { staffNavHiddenForViewer } from "@/lib/org/staff-nav-access";
import {
  staffNavHiddenForRole,
  staffRoadmapHiddenForRole,
  viewerStaffRoleFromMemberships,
} from "@/lib/org/staff-role-visibility";
import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import { Avatar } from "@/components/ui/Avatar";

/**
 * The Ripple wordmark, light/dark pair — one copy, two call sites (here and
 * AppLayout's mobile top bar; it was duplicated verbatim in both).
 *
 * `data-logo-variant` is LOAD-BEARING, not decoration: lib/brand-theme.ts emits
 * `img[data-logo-variant=…] { display: … !important }` so a themed org shows the
 * variant that is readable on ITS background regardless of the page theme.
 * Keep both attributes and both <img> tags.
 */
export const RippleWordmark = ({ className }: { className?: string }) => (
  <>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img
      src="/logo-black.webp"
      alt="RippleUGC logo"
      data-logo-variant="dark"
      className={cn("h-8 dark:hidden", className)}
    />
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img
      src="/logo-white.webp"
      alt="RippleUGC logo"
      data-logo-variant="light"
      className={cn("hidden h-8 dark:block", className)}
    />
  </>
);

/**
 * A footer plate (plan CTAs). V2.1 depth is structural: a hairline frame plus a
 * 2px inset accent edge — never a tinted pill, never a shadow. Consolidates
 * three near-identical rounded blue/red-tinted promo blocks.
 *
 * (Class-shaped literals are kept out of these comments on purpose: Tailwind's
 * scanner reads the raw file, so a retired utility named in a comment would be
 * emitted back into the bundle.)
 */
const PlanNote = ({
  tone = "accent",
  children,
}: {
  tone?: "accent" | "danger";
  children: ReactNode;
}) => (
  <div
    className={cn(
      "mx-4 mb-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3",
      tone === "danger"
        ? "shadow-[inset_2px_0_0_var(--color-danger)]"
        : "shadow-[inset_2px_0_0_var(--color-primary)]",
    )}
  >
    {children}
  </div>
);

/** Remaining-budget meter (trial VIDEOS left + Pro expiry days). Drains toward
 *  empty. The trial half counts posted videos, not days — there is no clock. */
const PlanMeter = ({ progress }: { progress: number }) => (
  <div className="h-1 overflow-hidden bg-[var(--surface-hover)]">
    <div
      className="h-full bg-[var(--color-primary)]"
      style={{ width: `${progress * 100}%` }}
    />
  </div>
);

/** Micro-caps mono readout — the spec's label voice. */
const PLAN_LABEL = "font-mono text-micro uppercase text-[var(--link)]";
/** Footer CTA link under a plan note. */
const PLAN_LINK =
  "mt-2 flex items-center gap-1 text-body-sm font-medium text-[var(--link)] hover:underline";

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

type CreatorNavItem = {
  name: string;
  href: string;
  icon: typeof LayoutDashboard;
  proOnly?: boolean;
  locked?: boolean;
  lockReason?: string;
};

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
  // "Auto Poster" (renamed from "Auto Posting") is the creator home. It hosts
  // the Plan | Calendar | Campaigns | Accounts tabs — the old standalone
  // Campaigns nav item is gone (/campaigns redirects into the tab), and the
  // Tools item is retired (/tools redirects to the Accounts tab).
  { name: "Auto Poster", href: "/posts/create", icon: ListVideo },
  // Owner directive 2026-08-01: Inspiration moved directly under Auto Poster
  // (was third, after Analytics) — order-only swap, route/icon/proOnly gate
  // and the onboarding-lock condition below are unchanged for both items.
  //
  // MERGE NOTE (V2 <- main): V2 had put "Editing" in this slot. That was an
  // agent's placement; "Inspiration directly under Auto Poster" is an explicit
  // owner directive, so the directive keeps the slot and Editing follows it.
  { name: "Inspiration", href: "/inspiration", icon: Sparkles, proOnly: true },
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

/**
 * The `/editing` row. NOT in `creatorCoreNavigation` because it is the only
 * creator row whose visibility depends on a SERVER answer (does this creator
 * belong to an org that employs editors, and is their auto-editing switch on)
 * rather than on the session or a plan tier.
 *
 * ⚠️ The row appearing is VISIBILITY, never authorization. `/editing` itself
 * re-decides the same rule server-side in app/editing/require-editing-access.ts,
 * so a creator who types the URL with no editor is redirected either way. Both
 * sides read `resolveEditingPageAccess`, so a dead row is impossible.
 */
const editingNavItem: CreatorNavItem = {
  name: "Editing",
  href: "/editing",
  icon: Film,
};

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
  /**
   * Server's isProTierFeatureEligible answer (lib/plan.ts getPlanStatus) —
   * excludes a trial-funded account, unlike `plan`/`trial.isTrialing`.
   *
   * ⚠️ NOT what the nav filter reads any more. Since 2026-08-15 the nav's only
   * plan-gated item (Inspiration) is a SOFTWARE feature available on every sold
   * tier, so it reads `softwareFeaturesAvailable` below. This field is kept on
   * the type because it is still the honest name for the PRO-only answer (the
   * VA seats) and a future PRO-only nav item would want it.
   */
  proFeaturesAvailable?: boolean;
  /**
   * Server's isSoftwareFeatureEligible answer (lib/plan.ts getPlanStatus) —
   * every SOLD tier including LITE, and still NOT a trial-funded account. See
   * the `hasSoftwareFeatureAccess` note below.
   */
  softwareFeaturesAvailable?: boolean;
  trial?: {
    isTrialing: boolean;
    trialExpired: boolean;
    trialPostsUsed: number;
    trialPostsLimit: number;
    trialEndsAt?: string | null;
    /**
     * ⚠️ `daysLeft` IS GONE (owner ruling, 2026-08-15). The trial is 5 posted
     * videos with NO time limit, so the server stopped sending a day count —
     * see lib/plan.ts#getPlanStatus. The meter below reads these instead.
     */
    postsUsed: number;
    postsLimit: number;
    postsRemaining: number;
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

/** The Ripple wordmark, theme-swapped. Local static assets, so no fallback. */
function RippleWordmark({ className }: { readonly className?: string }) {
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

  // Fetch avatar from profile API
  useEffect(() => {
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data?.image) setAvatarUrl(data.image); })
      .catch(() => { });
  }, []);

  // Does this session see the Editing row? One cheap read of the SAME endpoint
  // the page itself uses, so the row and the page can never disagree. BRAND
  // sessions with no creator account never ask (the route 403s them), and a
  // failed/pending fetch leaves the row hidden — never a row that 404s on click.
  const [showEditingNav, setShowEditingNav] = useState(false);
  useEffect(() => {
    if (sessionRole === "BRAND") return;
    fetch("/api/creator/editing-queue")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data?.visible === true) setShowEditingNav(true); })
      .catch(() => { });
  }, [sessionRole]);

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
  // Plan-gated nav links (currently just Inspiration). FREE creators get them
  // filtered out — the pages also enforce server-side so a direct URL hit
  // redirects to /billing.
  //
  // ⚠️ 2026-08-14 — SEPARATE FROM `hasProAccess` ABOVE, ON PURPOSE. This reads
  // a SERVER-COMPUTED entitlement answer, which EXCLUDES a trial-funded
  // account — the Inspiration/research-agent feature was never one of the
  // trial's three promised capabilities (auto-posting/auto-warmup/
  // auto-editing). Using `hasProAccess` here (as this used to) shows the nav
  // link to a trial user and then 403s the moment they try to use the page.
  //
  // ⚠️ 2026-08-15 — `softwareFeaturesAvailable`, NOT `proFeaturesAvailable`.
  // LITE now HAS the inspiration library (owner: "make sure the lite plan has
  // the inspiration library"), so filtering the nav item on the PRO answer
  // would hide, from a paying LITE creator, the single feature the owner named
  // by name. PRO/MAX/ADMIN pass exactly as before; LITE is newly included;
  // FREE and trial-funded are still excluded.
  const hasSoftwareFeatureAccess = Boolean(planData.softwareFeaturesAvailable);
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

  // HYBRID creator+coach (a creator who was ALSO added to a brand/community
  // staff team): one sidebar with BOTH full tab sets — their creator tabs
  // plus the tabs of EVERY org they verifiably belong to, under labeled
  // section dividers (owner: "creators that are also coaches should be able
  // to see both creator tabs and tabs for that community on their nav bar").
  // Brand section before community, matching the home rule's order. Replaces
  // the old single "workspace" jump-link and the old path-scoped nav swap.
  const isHybridCoach =
    !isBrand &&
    !impersonating &&
    !coachOnlyNav &&
    (hasBrandMembership(teamMemberships) ||
      hasCommunityMembership(teamMemberships));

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
  // explain, never remove) — only the `proOnly` plan gate still filters
  // items out entirely (unchanged, out of scope for the onboarding-lock work).
  const creatorCoreItems: CreatorNavItem[] = [
    ...creatorCoreNavigation,
    // Appended, not spliced into the module-level array: the array identity of
    // `creatorNavigation`/`creatorCoreNavigation` is compared elsewhere, and a
    // per-session item must not mutate a module-level constant.
    ...(showEditingNav ? [editingNavItem] : []),
  ]
    .filter((item) => !item.proOnly || hasProAccess)
    .map((item) => applyOnboardingLock(item, creatorRoadmap?.steps));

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
  const showsBrandNav =
    (isBrand && !isCommunity) ||
    coachOnlyNav === brandNavigation ||
    (isHybridCoach && hasBrandMembership(teamMemberships));
  const showsCommunityNav =
    isCommunity ||
    coachOnlyNav === communityNavigation ||
    (isHybridCoach && hasCommunityMembership(teamMemberships));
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
                ...(hasBrandMembership(teamMemberships)
                  ? [{ label: "Brand", items: filteredBrandNavigation }]
                  : []),
                ...(hasCommunityMembership(teamMemberships)
                  ? [{ label: "Community", items: filteredCommunityNavigation }]
                  : []),
              ]
            : [{ label: null, items: creatorCoreItems }];

  // Admin panel link — shown for any account whose adminRole is ADMIN, but
  // never while acting-as / impersonating another user (owner ask 2026-07-02).
  const isAdmin =
    !impersonating &&
    (session?.user as { adminRole?: string })?.adminRole === "ADMIN";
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
  // ⚠️ POSTS, NOT DAYS (owner ruling 2026-08-15). The trial ends after
  // TRIAL_FREE_POSTS posted videos and has no clock, so this rail renders
  // videos remaining. `trial.daysLeft` no longer exists in the payload.
  const trialPostsUsed = planData.trial?.trialPostsUsed ?? 0;
  const trialPostsLeft = trialPostsRemaining(trialPostsUsed);

  // Pro expiry countdown — bar fills up as expiry approaches (more filled = less time left)
  const planExpiresAt = planData.planExpiresAt ? new Date(planData.planExpiresAt) : null;
  const isExpiring = userPlan === "PRO" && planExpiresAt && planExpiresAt > new Date();
  const daysLeft = isExpiring
    ? Math.max(0, Math.ceil((planExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0;
  const totalDays = 30;
  // Bar shows time remaining: full = lots of time, drains toward empty as expiry nears
  const expiryProgress = isExpiring ? Math.max(0, Math.min(1, daysLeft / totalDays)) : 0;

  // Trial progress bar: full = all five videos left, drains as they are posted.
  // Use isTrialUser (which implies isTrialing) to avoid stale-state issues.
  const trialProgress = isTrialUser
    ? Math.max(0, Math.min(1, trialPostsLeft / TRIAL_FREE_POSTS))
    : 0;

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
                            // Hover has the native title tooltip; click/tap gets an
                            // explicit "what unlocks this" popup (mobile has no hover).
                            toast.info(`${item.name}: ${lockReason}`);
                          }
                        : onNavigate
                    }
                    aria-disabled={locked || undefined}
                    title={locked ? lockReason : undefined}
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
                      locked && "opacity-40 cursor-not-allowed",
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
                        isActive
                          ? "text-[var(--color-primary)]"
                          : "text-themed-dim group-hover:text-themed-muted"
                      )}
                      aria-hidden="true"
                    />
                    <span className={collapsed ? "sr-only" : "relative z-10"}>{item.name}</span>
                    {locked && !collapsed && (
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
                          "z-10 inline-flex items-center justify-center min-w-[17px] h-[17px] rounded-full bg-[var(--color-danger)] px-1 text-micro text-white",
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
                return collapsed ? (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
                    <TooltipContent side="right">
                      {locked ? lockReason : item.name}
                    </TooltipContent>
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
                    <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={18} className="relative z-10 shrink-0 text-themed-dim" />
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
          all (a coach-only session has no creator life; a brand owner needs the
          opt-in), and `hasProAccess` (PRO/MAX/ADMIN/trialing) is a superset of
          the credit-metered plans — so a FREE/LITE creator never even issues the
          /api/credits/balance request. The component ALSO returns null on a
          non-metered payload, which is the enforcement that matters (owner spec
          Q8); this gate is only there to save the fetch. */}
      {hasCreatorIdentity && hasProAccess && (
        <SidebarCredits collapsed={collapsed} onError={(m) => toast.error(m)} />
      )}

      {/* Plan CTAs — hidden in the icon rail (no room for the promo cards). */}
      {!collapsed && (
      <>
      {/* Upgrade to Pro — only for genuine FREE creators. Trial users are on
          MAX (effectivePlan) and get the "Stay Max" trial block below; expired
          users get the "Choose your plan" block. Showing "Upgrade to Pro" to a
          MAX trial user would contradict the trial CTA. Suppressed while the
          org-workspace (coach) nav is active — coaching is an org-side role
          with no plan, so creator plan CTAs would only confuse. */}
      {!isBrand && !coachOnlyNav && userPlan === "FREE" && !isTrialUser && !trialExpired && (
        <div className="mx-3 mb-3">
          {/* GHOST, not filled. Spec §6: one filled accent element per view,
              and the page's own primary action owns it — a permanently filled
              blue button in the chrome would out-shout every page it frames. */}
          <Link
            href="/pricing"
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-primary-tint bg-primary-tint px-3 py-2 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] lg:min-h-0"
          >
            <Sparkles className="h-3 w-3" />
            Upgrade
          </Link>
        </PlanNote>
      )}

      {/* Trial budget — active trial (stored MAX but no Stripe subscription).
          ⚠️ Was a "N days left in free trial" countdown with a time-draining
          meter. The trial has no clock (owner, 2026-08-15); it is 5 posted
          videos, so this counts VIDEOS. Both the number and the meter's
          denominator come from the server's `trial.postsLimit`, never a
          hardcoded 5, so this block cannot drift from lib/trial-gate.ts. */}
      {!isBrand && !coachOnlyNav && planLoaded && isTrialUser && (
        <div className="mx-3 mb-3 rounded-xl border border-themed bg-[var(--surface-secondary)] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-label font-medium text-themed">
              {trialRemainingSentence(trialPostsUsed)}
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
        </PlanNote>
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
              Free posts used up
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
        </PlanNote>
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
        </PlanNote>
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
              <Link
                href={PLAN_BILLING_HREF}
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-3 px-3 py-2.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
              >
                <CreditCard className="h-4 w-4" />
                Billing
              </Link>
              {/* Support (owner 2026-08-15): "in the menu that pops up if
                  someone clicks the name in the nav bar should be a support
                  page with faqs on what to do". Same element, classes and
                  dismiss handler as Settings above — this menu is not being
                  restyled, only extended. Ungated on purpose: every role and
                  plan can need help, and the page's Discord routing already
                  handles the not-yet-linked case itself. */}
              <Link
                href="/support"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-3 px-3 py-2.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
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
              {isBrand ? null : (userPlan === "PRO" || userPlan === "ADMIN") && !isExpiring ? (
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
              <div className="my-1 border-t border-[var(--hairline)]" />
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
                      "h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform duration-reveal ease-state",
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
        "relative z-20 flex h-full flex-col border-r border-[var(--hairline)] bg-[var(--surface)] transition-[width] duration-reveal ease-state",
        collapsed ? "w-16" : "w-60",
      )}
    >
      <SidebarContent onToggleCollapse={onToggleCollapse} collapsed={collapsed} />
    </aside>
  );
};
