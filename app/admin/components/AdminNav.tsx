"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AdminTab } from "@/lib/admin/admin-tabs";

/**
 * AdminNav — brand-aligned tab strip for the admin dashboard.
 *
 * Why this exists: the previous tab row used `flex flex-wrap` and squeezed
 * 9 pills + a title block onto one row, causing horizontal overflow at
 * common viewport widths (1024px, the sidebar-less laptop default) and a
 * jagged double-row wrap at 1280px. It also used a chaotic palette — each
 * tab activated to a different accent color (blue / red / purple / amber /
 * emerald), with no shared rhythm.
 *
 * New design (matches the brand design system):
 * - Single horizontal pill row.
 * - Below md (≤768px), an edge-faded horizontal scroller — no clipping, no
 *   wrap. Gradient masks at both ends signal scrollability. The active tab
 *   auto-scrolls into view on selection.
 * - At md+, fits the full row inside a `surface-secondary` track with the
 *   active pill rendered as a `layoutId` motion element so flipping between
 *   tabs glides instead of snapping.
 * - One accent color across all tabs (brand primary blue). The Debug tab
 *   keeps a count badge for open requests, but no separate accent.
 * - Active state uses the brand `surface` background + themed text, giving
 *   the same contrast in light and dark mode.
 */

export interface AdminNavItem {
  id: AdminTab;
  label: string;
  icon: LucideIcon;
  /** Optional small numeric badge (e.g. open debug requests). */
  badge?: number;
  /**
   * Optional accent for the badge (defaults to danger when count > 0).
   * `warning` (amber) is the middle rung: nothing is on fire, but something is
   * quietly stuck and needs a person. Keeping it out of `danger` is the point —
   * a badge that is always red stops being read.
   */
  badgeTone?: "danger" | "warning" | "muted";
}

interface AdminNavProps {
  items: AdminNavItem[];
  activeTab: AdminTab;
  onSelect: (tab: AdminTab) => void;
}

export function AdminNav({ items, activeTab, onSelect }: AdminNavProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  // Edge-fade visibility — only show the gradient mask when there's content
  // off-screen in that direction. We poll on resize + scroll so the masks
  // appear/disappear honestly. (No content off-screen → no false promise of
  // a scroll affordance.)
  const [edges, setEdges] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    const update = () => {
      const { scrollLeft, scrollWidth, clientWidth } = el;
      setEdges({
        left: scrollLeft > 4,
        right: scrollLeft + clientWidth < scrollWidth - 4,
      });
    };

    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [items.length]);

  // Auto-scroll the active tab into view when it changes. Important so that
  // when a user navigates via URL (back/forward) on mobile, the active tab
  // doesn't end up off-screen.
  useEffect(() => {
    const btn = activeRef.current;
    if (!btn) return;
    btn.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [activeTab]);

  return (
    <div className="relative w-full">
      {/* Edge-fade masks. `pointer-events-none` so they never swallow clicks. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 z-10 w-8 bg-gradient-to-r from-[var(--background)] to-transparent transition-opacity duration-200",
          edges.left ? "opacity-100" : "opacity-0",
        )}
        aria-hidden
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-gradient-to-l from-[var(--background)] to-transparent transition-opacity duration-200",
          edges.right ? "opacity-100" : "opacity-0",
        )}
        aria-hidden
      />

      <div
        ref={scrollerRef}
        role="tablist"
        aria-label="Admin sections"
        className="surface-secondary -mx-1 flex w-full snap-x snap-mandatory items-center gap-1 overflow-x-auto rounded-2xl border border-themed p-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
      >
        {items.map((item) => {
          const isActive = item.id === activeTab;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              ref={isActive ? activeRef : null}
              role="tab"
              aria-selected={isActive}
              type="button"
              onClick={() => onSelect(item.id)}
              className={cn(
                "relative inline-flex shrink-0 snap-start items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
                isActive
                  ? "text-themed"
                  : "text-themed-muted hover:text-themed",
              )}
            >
              {/* Layout-shared active pill — animates between tabs. */}
              {isActive && (
                <motion.span
                  layoutId="admin-nav-active-pill"
                  className="absolute inset-0 -z-10 rounded-xl bg-[var(--surface)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-[var(--glass-border)]"
                  transition={{ type: "spring", stiffness: 350, damping: 30 }}
                />
              )}
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="whitespace-nowrap">{item.label}</span>
              {typeof item.badge === "number" && item.badge > 0 && (
                <span
                  className={cn(
                    "ml-0.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums",
                    item.badgeTone === "muted"
                      ? "bg-[var(--surface-secondary)] text-themed-muted"
                      : item.badgeTone === "warning"
                        ? "bg-amber-500 text-white"
                        : "bg-red-500 text-white",
                  )}
                  aria-label={
                    item.badgeTone === "warning"
                      ? `${item.badge} open, needs attention`
                      : `${item.badge} open`
                  }
                >
                  {item.badge > 99 ? "99+" : item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
