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
  Zap,
  ChevronUp,
  Sun,
  Moon,
  Sparkles,
  AlertTriangle,
  CheckSquare,
  Users,
  UserCog,
} from "lucide-react";
import { signOut, useSession } from "next-auth/react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useTheme } from "@/lib/theme-context";
import { POSTING_ENABLED } from "@/lib/feature-flags";

interface NavItem {
  name: string;
  href: string;
  icon: typeof LayoutDashboard;
  /** When true, the link is rendered greyed-out and non-clickable. */
  disabled?: boolean;
  /** Optional badge text shown next to the label (e.g. "Soon"). */
  badge?: string;
}

const creatorNavigation: NavItem[] = [
  { name: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { name: "Campaigns", href: "/campaigns", icon: Folders },
  {
    name: "Post Planner",
    href: "/posts/create",
    icon: ListVideo,
    disabled: !POSTING_ENABLED,
    badge: !POSTING_ENABLED ? "Soon" : undefined,
  },
  { name: "Accounts", href: "/accounts", icon: Share2 },
  { name: "Finances", href: "/finances", icon: DollarSign },
  { name: "Engagement", href: "/engagement", icon: Zap },
];

const brandNavigation: NavItem[] = [
  { name: "Dashboard", href: "/brand/dashboard", icon: LayoutDashboard },
  { name: "Creators", href: "/brand/creators", icon: Users },
  {
    name: "Content Approval",
    href: "/brand/approval",
    icon: CheckSquare,
    disabled: !POSTING_ENABLED,
    badge: !POSTING_ENABLED ? "Soon" : undefined,
  },
  { name: "Creator Payments", href: "/brand/payments", icon: DollarSign },
  { name: "Team", href: "/brand/team", icon: UserCog },
  { name: "Settings", href: "/brand/settings", icon: Settings },
];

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
}

export const SidebarContent = ({ onNavigate }: SidebarContentProps) => {
  const pathname = usePathname();
  const { data: session } = useSession();
  const { theme, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [planData, setPlanData] = useState<PlanData>({ plan: "FREE" });
  const [planLoaded, setPlanLoaded] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [brandLogoUrl, setBrandLogoUrl] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Fetch user plan + trial usage — skip for BRAND users (different account type, no plan/trial)
  const sessionRole = (session?.user as { role?: string })?.role;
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

  const userRole = (session?.user as { role?: string })?.role ?? "CREATOR";
  const isBrand = userRole === "BRAND";

  // Fetch brand logo (only for brand users) — re-fetches on "brand-logo-updated"
  useEffect(() => {
    if (!isBrand) return;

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
  }, [isBrand]);
  const navigation = isBrand ? brandNavigation : creatorNavigation;

  const brandName = (session?.user as { brandName?: string | null })?.brandName ?? null;
  const userName = (isBrand && brandName) || session?.user?.name || session?.user?.email || "User";
  const userEmail = session?.user?.email ?? "";
  const userImage = avatarUrl ?? session?.user?.image ?? null;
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
    <>
      <div className="flex h-16 shrink-0 items-center px-5">
        <Link href={isBrand ? "/brand/dashboard" : "/dashboard"} className="flex items-center min-w-0">
          {isBrand && brandLogoUrl ? (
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
                className="h-8 dark:hidden"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-white.webp"
                alt="RippleUGC logo"
                className="h-8 hidden dark:block"
              />
            </>
          )}
        </Link>
      </div>

      <nav data-tutorial="sidebar-nav" className="flex flex-1 flex-col px-4 pt-4 pb-8 space-y-2 relative">
        <LayoutGroup>
          {navigation.map((item) => {
            const isActive = item.href === "/dashboard" || item.href === "/brand/dashboard"
              ? pathname === item.href
              : pathname.startsWith(item.href);
            const isDisabled = item.disabled === true;
            const baseClass = cn(
              "group relative flex items-center gap-x-3 rounded-lg p-2.5 text-sm font-medium transition-colors duration-150",
              isDisabled
                ? "text-themed-dim opacity-60 cursor-not-allowed"
                : isActive
                  ? "text-themed"
                  : "text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed"
            );
            const inner = (
              <>
                {isActive && !isDisabled && (
                  <motion.div
                    layoutId="sidebar-active"
                    className="absolute inset-0 rounded-lg bg-[var(--surface-secondary)]"
                    transition={{ type: "spring", stiffness: 350, damping: 30 }}
                  />
                )}
                <item.icon
                  className={cn(
                    "relative z-10 h-[18px] w-[18px] shrink-0 transition-colors",
                    isDisabled
                      ? "text-themed-dim"
                      : isActive
                        ? "text-themed"
                        : "text-themed-dim group-hover:text-themed-muted"
                  )}
                  aria-hidden="true"
                />
                <span className="relative z-10 flex-1">{item.name}</span>
                {item.badge && (
                  <span className="relative z-10 rounded-full bg-blue-600/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-blue-600 dark:text-blue-400">
                    {item.badge}
                  </span>
                )}
              </>
            );

            if (isDisabled) {
              return (
                <div
                  key={item.href}
                  className={baseClass}
                  aria-disabled="true"
                  title="Coming soon"
                >
                  {inner}
                </div>
              );
            }

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                className={baseClass}
              >
                {inner}
              </Link>
            );
          })}
        </LayoutGroup>
      </nav>

      {/* Upgrade to Pro — visible for all non-Pro creators (hidden for brands) */}
      {!isBrand && userPlan !== "PRO" && userPlan !== "ADMIN" && (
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

      {/* Trial countdown — active trial (PRO plan but no Stripe subscription) */}
      {!isBrand && planLoaded && isTrialUser && (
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
            Subscribe to Pro
          </Link>
        </div>
      )}

      {/* Trial expired — not subscribed */}
      {!isBrand && planLoaded && userPlan === "FREE" && trialExpired && (
        <div className="mx-4 mb-3 rounded-xl bg-red-500/10 border border-red-500/20 p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
            <span className="text-xs font-medium text-red-600 dark:text-red-400">
              Trial expired
            </span>
          </div>
          <p className="text-[11px] text-themed-dim mb-2">
            Subscribe to continue using RippleUGC.
          </p>
          <Link
            href="/pricing"
            className="flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 transition-colors"
          >
            <Sparkles className="h-3 w-3" />
            Subscribe to Pro
          </Link>
        </div>
      )}

      {/* Pro expiry countdown */}
      {!isBrand && planLoaded && isExpiring && (
        <div className="mx-4 mb-3 rounded-xl bg-blue-600/10 border border-blue-600/20 p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Pro expires in {daysLeft} day{daysLeft !== 1 ? "s" : ""}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-blue-600/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 transition-all duration-300"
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

      {/* Profile menu */}
      <div className="p-4 mt-auto relative" ref={menuRef}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.15 }}
              className="absolute bottom-full left-4 mb-2 bg-[var(--surface)] border border-themed p-2 shadow-xl rounded-lg min-w-[200px] whitespace-nowrap"
            >
              <Link
                href={isBrand ? "/brand/settings" : "/settings"}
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
                  href="/pricing"
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-blue-500 hover:bg-blue-500/10 hover:text-blue-400 transition-colors"
                >
                  <Sparkles className="h-4 w-4" />
                  {trialExpired ? "Subscribe to Pro" : "Subscribe to Pro"}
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
                onClick={() => signOut({ callbackUrl: "/" })}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-red-500 dark:text-red-300/80 hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300 transition-colors"
              >
                <LogOut className="h-4 w-4" />
                Log Out
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <button
          onClick={() => setMenuOpen((p) => !p)}
          aria-label="User menu"
          aria-expanded={menuOpen}
          className="group flex w-full items-center gap-3 rounded-xl p-3 text-sm font-medium text-themed-muted hover:bg-themed-hover hover:text-themed transition-all duration-200"
        >
          {userImage ? (
            <img
              src={userImage}
              alt="User profile picture"
              className="h-8 w-8 rounded-lg object-cover border border-themed"
            />
          ) : (
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600/30 to-cyan-500/30 border border-themed text-xs font-bold text-themed">
              {initials}
            </div>
          )}
          <div className="flex-1 text-left min-w-0">
            <p className="truncate text-sm font-medium text-themed">{userName}</p>
            <p className="truncate text-xs text-themed-dim">{userEmail}</p>
          </div>
          <ChevronUp
            className={cn(
              "h-4 w-4 text-themed-dim transition-transform duration-200",
              menuOpen && "rotate-180"
            )}
          />
        </button>
      </div>
    </>
  );
};

export const Sidebar = () => {
  return (
    <aside className="flex h-full w-60 flex-col bg-[var(--surface)] border-r border-themed relative z-20">
      <SidebarContent />
    </aside>
  );
};
