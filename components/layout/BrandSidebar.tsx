"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  DollarSign,
  Settings,
  LogOut,
  ChevronUp,
  Sun,
  Moon,
  CreditCard,
  Building2,
  Users,
  UserCog,
  ClipboardCheck,
  AlertCircle,
  Film,
  Flame,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { fullLogout } from "@/lib/auth/logout";
import { AnimatePresence, motion } from "framer-motion";
import { useTheme } from "@/lib/theme-context";
import { useUnreadAlerts } from "@/components/alerts/useUnreadAlerts";
import { readableForegroundForGradient } from "@/lib/brand-theme";

const brandNavigation = [
  { name: "Dashboard", href: "/brand/dashboard", icon: LayoutDashboard },
  { name: "Creators", href: "/brand/creators", icon: Users },
  { name: "Alerts", href: "/brand/alerts", icon: AlertCircle },
  { name: "Approvals", href: "/brand/approvals", icon: ClipboardCheck },
  { name: "Creator Payments", href: "/brand/payments", icon: DollarSign },
  { name: "Team", href: "/brand/team", icon: UserCog },
  { name: "Editors", href: "/brand/team/editors", icon: Film },
  { name: "VAs", href: "/brand/team/va", icon: Flame },
  { name: "Settings", href: "/brand/settings", icon: Settings },
];

export const BrandSidebar = () => {
  const pathname = usePathname();
  const { data: session } = useSession();
  const { theme, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Unread creator-trend-alert badge on the Alerts nav item (5-min poll,
  // silent failure ⇒ badge hidden).
  const { unreadCount: alertsUnread } = useUnreadAlerts("brand", { limit: 1 });

  const userName = session?.user?.name ?? session?.user?.email ?? "Brand";
  const userEmail = session?.user?.email ?? "";
  const initials = userName
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  // Brand theming from session
  const user = session?.user as {
    brandName?: string | null;
    brandLogo?: string | null;
    brandColors?: { primary: string; secondary: string } | null;
  } | undefined;
  const brandName = user?.brandName ?? null;
  const brandLogo = user?.brandLogo ?? null;
  const brandColors = user?.brandColors ?? null;
  const primaryColor = brandColors?.primary ?? "#3B82F6";
  const secondaryColor = brandColors?.secondary ?? "#06B6D4";
  // Readable glyph color for the gradient tiles below (hardcoded `text-white`
  // / `text-themed` was unreadable/inconsistent against a light two-stop
  // brand gradient) — average the two stops' luminance against the same
  // 0.6 threshold used for solid brand colors.
  const gradientTextColor = readableForegroundForGradient(primaryColor, secondaryColor);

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
    <div className="flex h-full w-64 flex-col glass-panel rounded-none border-t-0 border-b-0 border-l-0 border-themed relative z-20">
      <div className="flex h-20 shrink-0 items-center px-6">
        <div className="flex items-center gap-3">
          {brandLogo ? (
            <img
              src={brandLogo}
              alt={brandName ?? "Brand logo"}
              className="h-10 w-10 rounded-xl object-contain shadow-lg"
              style={{ boxShadow: `0 4px 14px ${primaryColor}33` }}
              onError={(e) => {
                // Fallback to icon if logo fails to load
                (e.target as HTMLImageElement).style.display = "none";
                (e.target as HTMLImageElement).nextElementSibling?.classList.remove("hidden");
              }}
            />
          ) : null}
          <div
            className={cn(
              "flex h-10 w-10 items-center justify-center rounded-xl shadow-lg",
              brandLogo && "hidden"
            )}
            style={{
              background: `linear-gradient(135deg, ${primaryColor}, ${secondaryColor})`,
              boxShadow: `0 4px 14px ${primaryColor}33`,
            }}
          >
            <Building2 className="h-5 w-5" style={{ color: gradientTextColor }} />
          </div>
          <span className="text-xl font-bold text-black dark:text-white">
            {brandName ?? "RippleUGC"}
          </span>
        </div>
      </div>

      <nav className="flex flex-1 flex-col px-4 py-8 space-y-2 relative">
        {brandNavigation.map((item) => {
          const isActive = pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "group flex items-center gap-x-3 rounded-xl p-3 text-sm font-medium transition-all duration-200",
                isActive
                  ? "text-themed shadow-[inset_0_1px_1px_var(--glass-highlight)]"
                  : "text-themed-muted hover:bg-themed-hover hover:text-themed"
              )}
              style={isActive ? { backgroundColor: `${primaryColor}1A` } : undefined}
            >
              <item.icon
                className={cn(
                  "h-5 w-5 shrink-0 transition-colors",
                  isActive ? "" : "text-themed-dim group-hover:text-themed-muted"
                )}
                style={isActive ? { color: primaryColor } : undefined}
                aria-hidden="true"
              />
              {item.name}
              {item.href === "/brand/alerts" && alertsUnread > 0 && (
                <span
                  aria-label={`${alertsUnread} unread alerts`}
                  className="ml-auto inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold text-white bg-red-500 rounded-full"
                >
                  {alertsUnread > 99 ? "99+" : alertsUnread}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Profile menu */}
      <div className="p-4 mt-auto relative" ref={menuRef}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.15 }}
              // A floating dropdown needs a SOLID background — `glass-panel` is
              // translucent (a glass token meant to sit over a blurred backdrop),
              // so the nav items behind it bled through. Mirror the main Sidebar's
              // fix: opaque white / near-black + a themed border.
              className="absolute bottom-full left-4 right-4 mb-2 z-50 bg-white dark:bg-[#18181b] border border-themed p-2 shadow-xl rounded-xl"
            >
              <Link
                href="/brand/settings"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-themed-muted hover:bg-themed-hover hover:text-themed transition-colors"
              >
                <Settings className="h-4 w-4" />
                Settings
              </Link>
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
                Payment Portal
              </button>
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

        <button
          onClick={() => setMenuOpen((p) => !p)}
          className="group flex w-full items-center gap-3 rounded-xl p-3 text-sm font-medium text-themed-muted hover:bg-themed-hover hover:text-themed transition-all duration-200"
        >
          <div
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-themed text-xs font-bold"
            style={{
              background: `linear-gradient(135deg, ${primaryColor}4D, ${secondaryColor}4D)`,
              color: gradientTextColor,
            }}
          >
            {initials}
          </div>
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
    </div>
  );
};
