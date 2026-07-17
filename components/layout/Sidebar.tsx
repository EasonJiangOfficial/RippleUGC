"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  Share2,
  ListVideo,
  LogOut,
  Folders,
  Settings,
  CreditCard,
  DollarSign,
  // Zap, // (hidden: auto-warmup feature disabled in UI — Engagement nav removed)
  ChevronUp,
  Clapperboard,
  Loader2,
  Sun,
  Moon,
  Sparkles,
  AlertCircle,
  AlertTriangle,
  Users,
  UserCog,
  Film,
  Flame,
  Handshake,
  Trophy,
  Brain,
  GraduationCap,
  Map,
  Globe,
  PanelLeftClose,
  PanelLeft,
  Shield,
  Gift,
  Clock,
  Wrench,
  Lock,
  ClipboardCheck,
  ShieldCheck,
  MessageSquare,
} from "lucide-react";
import { useSession } from "next-auth/react";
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
import { useToast } from "@/lib/toast-context";
import { useUnreadAlerts } from "@/components/alerts/useUnreadAlerts";
import { JoinDiscordCard } from "@/components/layout/JoinDiscordCard";
import { useCreatorOnboardingRoadmap } from "@/components/creator/useCreatorOnboardingRoadmap";
import {
  navLockReason,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";

type CreatorNavItem = {
  name: string;
  href: string;
  icon: typeof LayoutDashboard;
  proOnly?: boolean;
  /** MAX-tier gate (MAX/ULTRA/ADMIN, or an active trial — trial resolves to
   *  MAX in `effectivePlan()`, see lib/plan.ts). Mirrors `proOnly` exactly,
   *  one tier up. Used by Video Feedback, whose API-side gate
   *  (lib/sapient/access.ts) already requires MAX/ULTRA/admin — this keeps
   *  the client-side nav filter from ever showing a FREE/PRO creator a link
   *  that 403s on click. */
  maxOnly?: boolean;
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
): CreatorNavItem {
  if (!steps) return item;
  const reason = navLockReason(item.href, steps);
  if (!reason) return item;
  return { ...item, locked: true, lockReason: reason };
}

const creatorCoreNavigation: CreatorNavItem[] = [
  { name: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { name: "Campaigns", href: "/campaigns", icon: Folders },
  { name: "Inspiration", href: "/inspiration", icon: Sparkles, proOnly: true },
  { name: "Post Planner", href: "/posts/create", icon: ListVideo },
  { name: "Finances", href: "/finances", icon: DollarSign },
  // Reachability quick-win (redesign Phase 0): these three were previously
  // reachable ONLY as tabs inside the "Tools" junk-drawer
  // (components/creator/CreatorToolsHub.tsx) — zero inbound nav Link/href.
  // Promoted to first-class items; Tools itself stays (below, extended nav)
  // as the junk-drawer host, but no longer owns their active-highlight (see
  // the isToolsRoute rewire in the render loop).
  { name: "Profile & Portfolio", href: "/dashboard/profile", icon: Globe },
  { name: "Video Feedback", href: "/video-feedback", icon: Brain, maxOnly: true },
  { name: "Accounts", href: "/accounts", icon: Share2 },
  // Redesign Phase 1 (P0 net-new surface): a creator-side mirror of the
  // brand approvals/feedback queue — aggregate rejections + VA revision
  // notes that previously had no in-app list view (only per-post on
  // app/posts/[id]). NOT plan-gated (rejections/revisions can happen on any
  // plan) — locked via NAV_RULES until "publish" like its dashboard/profile
  // + video-feedback siblings (no feedback exists before a first post ships).
  { name: "Feedback Received", href: "/dashboard/feedback", icon: MessageSquare },
];

const creatorExtendedNavigation: CreatorNavItem[] = [
  { name: "Tools", href: "/tools", icon: Wrench },
  ...(process.env.NEXT_PUBLIC_REFERRAL_PROGRAM_ENABLED === "true"
    ? [{ name: "Referrals", href: "/referrals", icon: Gift }]
    : []),
];

/** Full list for impersonation (all creator destinations). */
const creatorNavigation: CreatorNavItem[] = [
  ...creatorCoreNavigation,
  ...creatorExtendedNavigation,
];

const brandNavigation = [
  { name: "Dashboard", href: "/brand/dashboard", icon: LayoutDashboard },
  { name: "Creators", href: "/brand/creators", icon: Users },
  // Reachability quick-win (redesign Phase 0): app/brand/approvals/page.tsx
  // previously had zero inbound nav Link/href. The "Campaigns" nav entry
  // (brand campaign list) is DEFERRED to Phase 6 per the planner's
  // recommendation, to avoid a dead link — Phase 6 builds the list route
  // this would need to point at.
  { name: "Approvals", href: "/brand/approvals", icon: ClipboardCheck },
  { name: "Course", href: "/brand/course", icon: GraduationCap },
  { name: "Roadmap", href: "/brand/roadmap", icon: Map },
  { name: "Alerts", href: "/brand/alerts", icon: AlertCircle },
  { name: "Creator Payments", href: "/brand/payments", icon: DollarSign },
  { name: "Team", href: "/brand/team", icon: UserCog },
  { name: "Editors", href: "/brand/team/editors", icon: Film },
  { name: "VAs", href: "/brand/team/va", icon: Flame },
  // Unified settings (feature #71): the ONE canonical /settings page composes the
  // brand facet group for a brand owner. The legacy /brand/settings redirects here.
  { name: "Settings", href: "/settings", icon: Settings },
];

// COMMUNITY orgs are metrics-only: drops "Creator Payments" (no payouts /
// pay-cycles) and surfaces the community dashboard + leaderboard instead.
const communityNavigation = [
  { name: "Dashboard", href: "/community/dashboard", icon: LayoutDashboard },
  { name: "Creators", href: "/community/creators", icon: Users },
  // Opportunities board (leader). Gated by the community's opportunitiesEnabled
  // master toggle via filterOrgNavByFeatureFlags below (like Roadmap/Alerts).
  // The Creators entry above is ALWAYS shown (Creator List is not flag-gated).
  { name: "Opportunities", href: "/community/opportunities", icon: Handshake },
  { name: "Course", href: "/community/course", icon: GraduationCap },
  { name: "Roadmap", href: "/community/roadmap", icon: Map },
  { name: "Alerts", href: "/community/alerts", icon: AlertCircle },
  { name: "Leaderboard", href: "/community/leaderboard", icon: Trophy },
  { name: "Team", href: "/community/team", icon: UserCog },
  { name: "Editors", href: "/community/team/editors", icon: Film },
  { name: "VAs", href: "/community/team/va", icon: Flame },
  // Reachability quick-win (redesign Phase 0): app/community/warmup-qa/page.tsx
  // (VA product, #172) previously had zero inbound nav Link/href. Flows through
  // filterOrgNavByFeatureFlags unchanged (its href matches none of the gated
  // hrefs, so the filter is a no-op here — same as every other ungated item).
  // NOTE: the "Approvals" item the plan asked to mirror from brandNavigation
  // has NO community route to point at (app/brand/layout.tsx explicitly
  // bounces COMMUNITY-org sessions away from /brand/approvals) — deferred,
  // see CONCERNS. Community "Campaigns" is deferred to Phase 6 per plan.
  { name: "Warmup QA", href: "/community/warmup-qa", icon: ShieldCheck },
  // Unified settings (feature #71): the ONE canonical /settings page composes the
  // community facet group for a leader. The legacy /community/settings redirects here.
  { name: "Settings", href: "/settings", icon: Settings },
];

/** The two org-settings feature flags that gate nav items (see
 *  prisma/schema.prisma User.roadmapEnabled/alertsEnabled). Both default
 *  true — a fetch that hasn't resolved yet, or fails, keeps items SHOWING
 *  (never flash-hide-then-show). */
interface OrgFeatureFlags {
  roadmapEnabled: boolean;
  alertsEnabled: boolean;
  // COMMUNITY-only master toggle. Gates the /community/opportunities nav entry.
  // Brand navs have no Opportunities item, so this flag is inert there; it
  // stays true for a brand so filterOrgNavByFeatureFlags is a no-op on it.
  opportunitiesEnabled: boolean;
}
const DEFAULT_ORG_FEATURE_FLAGS: OrgFeatureFlags = {
  roadmapEnabled: true,
  alertsEnabled: true,
  opportunitiesEnabled: true,
};

/** Filters the Roadmap/Alerts/Opportunities items out of a brand/community nav
 *  array per the org's feature flags. Every other item (incl. Creators) is
 *  unaffected — Creator List is never flag-gated. */
function filterOrgNavByFeatureFlags(
  items: typeof brandNavigation,
  flags: OrgFeatureFlags,
): typeof brandNavigation {
  return items.filter((item) => {
    if (item.href === "/brand/roadmap" || item.href === "/community/roadmap") {
      return flags.roadmapEnabled;
    }
    if (item.href === "/brand/alerts" || item.href === "/community/alerts") {
      return flags.alertsEnabled;
    }
    if (item.href === "/community/opportunities") {
      return flags.opportunitiesEnabled;
    }
    return true;
  });
}

interface PlanData {
  plan: string;
  planExpiresAt?: string | null;
  trialUser?: boolean;
  trial?: {
    isTrialing: boolean;
    trialExpired: boolean;
    daysLeft: number;
    trialEndsAt?: string | null;
    postsUsed: number;
    postsLimit: number;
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
  const [ultraHubStatus, setUltraHubStatus] = useState<string | null>(null);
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

  // Ultra apply hub status — drives the sidebar promo / pending card.
  useEffect(() => {
    if (sessionRole === "BRAND") return;
    fetch("/api/ultra/apply")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.status) setUltraHubStatus(data.status);
      })
      .catch(() => {});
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
  // ULTRA (operator-granted, above MAX) belongs here too — omitting a new
  // paid tier from this list is the exact regression class described above.
  const hasProAccess =
    planData.plan === "PRO" ||
    planData.plan === "MAX" ||
    planData.plan === "ULTRA" ||
    planData.plan === "ADMIN" ||
    Boolean(planData.trial?.isTrialing);
  // MAX-tier gate (redesign Phase 0 — Video Feedback nav item). Mirrors
  // hasProAccess one tier up: MAX/ULTRA/ADMIN, or an active trial (a trial
  // resolves to MAX in effectivePlan(), lib/plan.ts:108) — trial creators
  // must see the item exactly like they see Inspiration. PRO alone does NOT
  // qualify (unlike hasProAccess). Must mirror lib/sapient/access.ts's
  // MAX/ULTRA/admin server-side gate so the nav never dangles a link that
  // 403s on click.
  const hasMaxAccess =
    planData.plan === "MAX" ||
    planData.plan === "ULTRA" ||
    planData.plan === "ADMIN" ||
    Boolean(planData.trial?.isTrialing);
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
    // A first-time add on a below-MAX account also starts a fresh 7-day MAX
    // trial (directive #77) — announce it so the grant isn't silent.
    const grantedTrial = result.trialGranted === true;
    toast.success(
      result.sessionRefreshed
        ? grantedTrial
          ? "Creator account added — your 7-day MAX trial has started. Your creator tools are now in the sidebar."
          : "Creator account added — your creator tools are now in the sidebar."
        : grantedTrial
          ? "Creator account added — your 7-day MAX trial has started. It may take a few minutes to appear."
          : "Creator account added — it may take a few minutes to appear.",
    );
  };

  // Onboarding-locked items STAY in the nav (owner directive: grey out +
  // explain, never remove) — only the `proOnly` plan gate still filters
  // items out entirely (unchanged, out of scope for the onboarding-lock work).
  const extendedItems: CreatorNavItem[] = creatorExtendedNavigation
    .filter((item) => !item.proOnly || hasProAccess)
    .filter((item) => !item.maxOnly || hasMaxAccess)
    .map((item) => applyOnboardingLock(item, creatorRoadmap?.steps));
  const creatorCoreItems: CreatorNavItem[] = creatorCoreNavigation
    .filter((item) => !item.proOnly || hasProAccess)
    .filter((item) => !item.maxOnly || hasMaxAccess)
    .map((item) => applyOnboardingLock(item, creatorRoadmap?.steps));
  const creatorItems: CreatorNavItem[] = [...creatorCoreItems, ...extendedItems];

  // Unread creator-trend-alert badges for the Alerts nav items. Polls ONLY
  // the workspace nav(s) actually shown (enabled flags) — creators and
  // impersonation sessions never fetch. Silent failure ⇒ badge hidden.
  const showsBrandNav =
    !impersonating &&
    ((isBrand && !isCommunity) ||
      coachOnlyNav === brandNavigation ||
      (isHybridCoach && hasBrandMembership(teamMemberships)));
  const showsCommunityNav =
    !impersonating &&
    (isCommunity ||
      coachOnlyNav === communityNavigation ||
      (isHybridCoach && hasCommunityMembership(teamMemberships)));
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
  const filteredBrandNavigation = filterOrgNavByFeatureFlags(
    brandNavigation,
    brandOrgFlags,
  );
  const filteredCommunityNavigation = filterOrgNavByFeatureFlags(
    communityNavigation,
    communityOrgFlags,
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
  const navSections: Array<{
    label: string | null;
    items: typeof creatorNavigation;
  }> = impersonating
    ? [{ label: null, items: creatorNavigation }]
    : coachOnlyNav
      ? [{ label: null, items: filteredCoachOnlyNav }]
      : isCommunity
        ? ownIsCreatorEnabled
          ? [
              { label: "Creator", items: creatorItems },
              { label: "Community", items: filteredCommunityNavigation },
            ]
          : [{ label: null, items: filteredCommunityNavigation }]
        : isBrand
          ? ownIsCreatorEnabled
            ? [
                { label: "Creator", items: creatorItems },
                { label: "Brand", items: filteredBrandNavigation },
              ]
            : [{ label: null, items: filteredBrandNavigation }]
          : isHybridCoach
            ? [
                { label: "Creator", items: creatorItems },
                ...(hasBrandMembership(teamMemberships)
                  ? [{ label: "Brand", items: filteredBrandNavigation }]
                  : []),
                ...(hasCommunityMembership(teamMemberships)
                  ? [{ label: "Community", items: filteredCommunityNavigation }]
                  : []),
              ]
            : extendedItems.length > 0
              ? [
                  { label: null, items: creatorCoreItems },
                  { label: "More", items: extendedItems },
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
  const isTrialing = planData.trial?.isTrialing ?? false;
  const isPaidNonTrialSubscriber =
    (userPlan === "PRO" || userPlan === "MAX") && !isTrialUser && !isTrialing;
  const trialExpired = planData.trial?.trialExpired ?? false;
  const trialDaysLeft = planData.trial?.daysLeft ?? 0;

  // Pro expiry countdown — bar fills up as expiry approaches (more filled = less time left)
  const planExpiresAt = planData.planExpiresAt ? new Date(planData.planExpiresAt) : null;
  const isExpiring = userPlan === "PRO" && planExpiresAt && planExpiresAt > new Date();
  const daysLeft = isExpiring
    ? Math.max(0, Math.ceil((planExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : 0;
  const totalDays = 30;
  // Bar shows time remaining: full = lots of time, drains toward empty as expiry nears
  const expiryProgress = isExpiring ? Math.max(0, Math.min(1, daysLeft / totalDays)) : 0;

  // Trial progress bar: full = lots of time, drains as trial nears end
  // Use isTrialUser (which implies isTrialing) to avoid stale-state issues
  const trialProgress = isTrialUser ? Math.max(0, Math.min(1, trialDaysLeft / 7)) : 0;

  return (
    <TooltipProvider delayDuration={0}>
      <div className={cn("flex h-16 shrink-0 items-center gap-2", collapsed ? "justify-center px-2" : "px-5")}>
        {!collapsed && (
        <Link href={impersonating ? "/dashboard" : coachOnlyNav ? coachOnlyNav[0].href : isCommunity ? "/community/dashboard" : isBrand ? "/brand/dashboard" : "/dashboard"} className="flex items-center min-w-0 flex-1">
          {canShowOrgLogo && brandLogoUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={brandLogoUrl}
                alt={brandName ?? "Brand"}
                className="h-8 max-w-[170px] w-auto object-contain shrink-0"
              />
              {brandName && (
                <span className="sr-only">
                  {brandName}
                </span>
              )}
            </>
          ) : (
            <>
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
                className="h-8 hidden dark:block"
              />
            </>
          )}
        </Link>
        )}
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="hidden lg:inline-flex shrink-0 p-1.5 rounded-lg text-themed-dim hover:bg-[var(--surface-hover)] hover:text-themed transition-colors"
          >
            {collapsed ? (
              <PanelLeft className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <nav data-testid="sidebar-nav" data-tutorial="sidebar-nav" className={cn("relative flex min-h-0 flex-1 flex-col space-y-2 overflow-y-auto pt-4 pb-4", collapsed ? "px-2" : "px-4")}>
        <LayoutGroup>
          {navSections.map((section, sIdx) => (
            <div key={section.label ?? "main"} className="space-y-1">
              {/* Section divider — only hybrids have labeled sections. In the
                  icon rail the text label is suppressed; a plain rule keeps the
                  grouping between sections. */}
              {section.label && !collapsed && (
                <p
                  className={cn(
                    "px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim",
                    sIdx > 0 && "mt-4 border-t border-themed pt-4",
                  )}
                >
                  {section.label}
                </p>
              )}
              {section.label && collapsed && sIdx > 0 && (
                <div
                  className="mx-2 mt-3 mb-1 border-t border-themed"
                  aria-hidden="true"
                />
              )}
              {section.items.map((item) => {
                const locked = Boolean((item as CreatorNavItem).locked);
                const lockReason = (item as CreatorNavItem).lockReason ?? "Locked";
                // Redesign Phase 0: /accounts and /video-feedback each got
                // their OWN dedicated nav item above (Accounts, Video
                // Feedback) — removed from this union so Tools no longer
                // steals their active highlight. Tools itself still hosts
                // them as tabs (CreatorToolsHub) for anyone who lands there
                // directly.
                const isToolsRoute = pathname === "/tools";
                // /dashboard/portfolio (still its own route, reachable via
                // the sub-links the plan describes living inside the new
                // /dashboard/profile hub page) and /dashboard/inbox both need
                // to keep highlighting SOMETHING now that they're out of
                // isToolsRoute — they roll up under the new "Profile &
                // Portfolio" item instead of going dark, mirroring the exact
                // union technique isToolsRoute used before this rewire.
                const isProfileHubRoute =
                  pathname === "/dashboard/profile" ||
                  pathname.startsWith("/dashboard/portfolio") ||
                  pathname.startsWith("/dashboard/inbox");
                const isActive =
                  !locked &&
                  (item.href === "/tools"
                    ? isToolsRoute
                    : item.href === "/dashboard/profile"
                      ? isProfileHubRoute
                      : item.href === "/dashboard" ||
                          item.href === "/brand/dashboard" ||
                          item.href === "/community/dashboard"
                        ? pathname === item.href
                        : pathname.startsWith(item.href));
                const linkEl = (
                  <Link
                    key={item.href}
                    href={locked ? "#" : item.href}
                    onClick={locked ? (e) => e.preventDefault() : onNavigate}
                    aria-disabled={locked || undefined}
                    title={locked ? lockReason : undefined}
                    aria-label={
                      locked
                        ? `${item.name} — ${lockReason}`
                        : collapsed
                          ? item.name
                          : undefined
                    }
                    className={cn(
                      "group relative flex items-center rounded-lg text-sm transition-colors duration-150",
                      collapsed
                        ? "justify-center px-2 py-2"
                        : "gap-x-2.5 px-2.5 py-1.5",
                      locked && "opacity-40 cursor-not-allowed",
                      isActive
                        ? "font-medium text-blue-700 dark:text-blue-300"
                        : "font-medium text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed"
                    )}
                  >
                    {isActive && (
                      <>
                        {/* Soft blue-tinted pill — the redesign's active-item
                            treatment (blue scale, item 3/4), replacing the old
                            neutral surface-secondary fill. */}
                        <motion.div
                          layoutId="sidebar-active"
                          className="absolute inset-0 rounded-lg bg-blue-500/10"
                          transition={{ type: "spring", stiffness: 350, damping: 30 }}
                        />
                        {/* Blue left-edge indicator — slides between items on
                            click via the shared layoutId. Sits at the sidebar's
                            inner edge (nav has px-4, so -left-4 reaches it).
                            Centered via symmetric inset-y (NOT translate-y): a
                            framer-motion layoutId element gets its transform
                            overwritten by the layout animation, so a CSS
                            -translate-y-1/2 was being dropped → misaligned bar.
                            Suppressed in the icon rail (no room at -left-4). */}
                        {!collapsed && (
                          <motion.div
                            layoutId="sidebar-active-bar"
                            className="absolute -left-4 inset-y-1.5 w-[3px] rounded-r-full bg-blue-600 dark:bg-blue-400"
                            transition={{ type: "spring", stiffness: 350, damping: 30 }}
                          />
                        )}
                      </>
                    )}
                    <item.icon
                      strokeWidth={1.75}
                      className={cn(
                        "relative z-10 h-[18px] w-[18px] shrink-0 transition-colors",
                        isActive ? "text-blue-600 dark:text-blue-400" : "text-themed-dim group-hover:text-themed-muted"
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
                          "z-10 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold text-white bg-red-500 rounded-full",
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
                    <TooltipContent side="right">{item.name}</TooltipContent>
                  </Tooltip>
                ) : (
                  linkEl
                );
              })}
            </div>
          ))}
        </LayoutGroup>

        {/* Dual-account opt-in (round-3): an org owner / community leader who
            has NOT yet added a creator account gets this button. Clicking it
            flips their `isCreatorEnabled` (POST /api/user/enable-creator, keyed
            to their own row) and refreshes the session, after which the creator
            nav section above appears additively (no page switch). Editors/VAs
            opt in from their own WorkspaceSidebar, never here. */}
        {canAddCreator && (
          <div className="mt-2 border-t border-themed/60 pt-2">
            {(() => {
              const addBtn = (
                <button
                  type="button"
                  onClick={handleAddCreator}
                  disabled={creatorSaving}
                  data-testid="sidebar-creator-add"
                  aria-label={collapsed ? "Add creator account" : undefined}
                  className={cn(
                    "group relative flex w-full items-center rounded-lg text-sm font-medium text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed",
                    collapsed
                      ? "justify-center px-2 py-2"
                      : "gap-x-2.5 px-2.5 py-1.5"
                  )}
                >
                  {creatorSaving ? (
                    <Loader2
                      className="relative z-10 h-[18px] w-[18px] shrink-0 animate-spin text-themed-dim"
                      aria-hidden="true"
                    />
                  ) : (
                    <Clapperboard
                      className="relative z-10 h-[18px] w-[18px] shrink-0 text-themed-dim group-hover:text-themed-muted transition-colors"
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
        <div className="mx-4 mb-3">
          <Link
            href="/pricing"
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Upgrade to Pro
          </Link>
        </div>
      )}

      {/* Ultra apply promo — paid PRO/MAX subscribers only (not trial). */}
      {!isBrand && !coachOnlyNav && planLoaded && isPaidNonTrialSubscriber && ultraHubStatus !== "APPROVED" && ultraHubStatus === "PENDING" && (
        <div className="mx-4 mb-3 rounded-xl bg-amber-500/10 border border-amber-500/20 p-3">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mb-2">Ultra application pending</p>
          <Link
            href="/dashboard/ultra"
            onClick={onNavigate}
            className="flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 hover:text-amber-600 transition-colors"
          >
            <Clock className="h-3 w-3" />
            View status
          </Link>
        </div>
      )}
      {!isBrand && !coachOnlyNav && planLoaded && isPaidNonTrialSubscriber && ultraHubStatus !== "APPROVED" && ultraHubStatus !== "PENDING" && (
        <div className="mx-4 mb-3">
          <Link
            href="/dashboard/ultra"
            onClick={onNavigate}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-blue-800 text-white text-xs font-medium hover:bg-blue-700 transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Apply for Ultra
          </Link>
        </div>
      )}

      {/* Trial countdown — active trial (PRO plan but no Stripe subscription) */}
      {!isBrand && !coachOnlyNav && planLoaded && isTrialUser && (
        <div className="mx-4 mb-3 rounded-xl bg-blue-500/10 border border-blue-500/20 p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
              {trialDaysLeft} day{trialDaysLeft !== 1 ? "s" : ""} left in free trial
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-blue-500"
              style={{ width: `${trialProgress * 100}%` }}
            />
          </div>
          <Link
            href="/pricing"
            className="mt-2 flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 transition-colors"
          >
            <Sparkles className="h-3 w-3" />
            Stay Max
          </Link>
        </div>
      )}

      {/* Trial expired — not subscribed */}
      {!isBrand && !coachOnlyNav && planLoaded && userPlan === "FREE" && trialExpired && (
        <div className="mx-4 mb-3 rounded-xl bg-red-500/10 border border-red-500/20 p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
            <span className="text-xs font-medium text-red-600 dark:text-red-400">
              Trial expired
            </span>
          </div>
          <p className="text-[11px] text-themed-dim mb-2">
            Choose a plan to continue using RippleUGC.
          </p>
          <Link
            href="/pricing/decide"
            className="flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 transition-colors"
          >
            <Sparkles className="h-3 w-3" />
            Choose your plan
          </Link>
        </div>
      )}

      {/* Pro expiry countdown */}
      {!isBrand && !coachOnlyNav && planLoaded && isExpiring && (
        <div className="mx-4 mb-3 rounded-xl bg-blue-600/10 border border-blue-600/20 p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Pro expires in {daysLeft} day{daysLeft !== 1 ? "s" : ""}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-blue-600/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--color-primary)] transition-all duration-300"
              style={{ width: `${expiryProgress * 100}%` }}
            />
          </div>
          <Link
            href="/pricing"
            className="mt-2 flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 transition-colors"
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
      <div className="relative border-t border-themed/60 p-3" ref={menuRef}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.15 }}
              // Opaque background: --surface is only 6% opacity in dark mode
              // (it's a glass token meant to sit over a blurred backdrop), so
              // this floating menu was see-through. A dropdown needs a solid
              // surface in both themes for readability.
              className="absolute bottom-full left-4 mb-2 z-50 bg-white dark:bg-[#18181b] border border-themed p-2 shadow-xl rounded-lg min-w-[200px] whitespace-nowrap"
            >
              <Link
                href="/settings"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors"
              >
                <Settings className="h-4 w-4" />
                Settings
              </Link>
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
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors"
                >
                  <CreditCard className="h-4 w-4" />
                  Manage Subscription
                </button>
              ) : isExpiring ? (
                <Link
                  href="/pricing"
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 hover:text-blue-500 dark:hover:text-blue-300 transition-colors"
                >
                  <Sparkles className="h-4 w-4" />
                  Regain Pro
                </Link>
              ) : (
                <Link
                  href={trialExpired ? "/pricing/decide" : "/pricing"}
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-blue-500 hover:bg-blue-500/10 hover:text-blue-400 transition-colors"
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
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors"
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
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-red-500 dark:text-red-300/80 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300 transition-colors"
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
                "group flex w-full items-center rounded-lg text-sm font-medium text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors duration-150",
                collapsed ? "justify-center px-2 py-2" : "gap-2.5 px-2.5 py-1.5"
              )}
            >
              {userImage ? (
                <img
                  src={userImage}
                  alt="User profile picture"
                  className="h-6 w-6 shrink-0 rounded-md object-cover border border-themed"
                />
              ) : (
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-blue-600/15 border border-themed text-[10px] font-bold text-themed">
                  {initials}
                </div>
              )}
              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1 text-left leading-tight">
                    <p className="truncate text-sm font-medium text-themed">{userName}</p>
                    {userEmail ? (
                      <p className="truncate text-[11px] text-themed-dim">{userEmail}</p>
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
