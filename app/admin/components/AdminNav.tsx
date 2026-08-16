"use client";

import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { tabClass } from "@/components/ui/Tabs";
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
 * V2.1 (redesign unit 6.1): a single underline strip, not a pill track. The
 * button styling is `tabClass("underline", …)` imported from the canonical
 * `components/ui/Tabs` — a 14th tab implementation with its own hover and
 * active rules is exactly what that primitive exists to prevent, and this way
 * admin can never drift from the rest of the product.
 *
 * What survives, because ui/Tabs does not do it and admin needs it:
 * - The edge-faded horizontal scroller (13 tabs never fit): gradient masks at
 *   both ends, shown only when there IS content off-screen in that direction.
 * - Auto-scrolling the active tab into view, so a URL/back-forward navigation
 *   on mobile can't leave the active tab off-screen.
 * - The System Health count badge.
 *
 * What went: the `layoutId` spring pill, its drop shadow and its ring. Active
 * is now a 2px Klein underline — accent means selection, and depth is
 * structural (visual spec § Space, edge, depth).
 */

export interface AdminNavItem {
  id: AdminTab;
  label: string;
  icon: LucideIcon;
  /**
   * A two-or-three word disambiguator rendered dimmed AFTER the label, for tabs
   * whose names alone do not say them apart.
   *
   * It exists for one real collision: "Editor Roadmap" and "Creator Roadmap"
   * sit side by side, read almost identically, and are opposite mechanisms —
   * one is a full org-scoped CMS of weeks, steps and lessons for Ripple's own
   * editors, the other edits the copy of a fixed, code-owned onboarding
   * checklist every creator follows. The owner has already gone to the wrong
   * one.
   *
   * INLINE, not a second line, and that is forced: this strip is a
   * `whitespace-nowrap` horizontal scroller that already overflows at 13 tabs,
   * so a stacked subtitle would change every tab's height. Pair it with `title`
   * on the item's own entry when the full sentence is worth a hover.
   */
  hint?: string;
  /** Optional small numeric badge (e.g. open debug requests). */
  badge?: number;
  /** Optional accent for the badge (defaults to danger when count > 0). */
  badgeTone?: "danger" | "muted";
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
        className="flex w-full snap-x snap-mandatory items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-[var(--hairline)] [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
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
                tabClass("underline", isActive),
                "shrink-0 snap-start",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="whitespace-nowrap">{item.label}</span>
              {item.hint && (
                // Part of the tab's accessible name, deliberately: the hint is
                // what tells two near-identical tabs apart, so a screen-reader
                // user needs it as much as a sighted one. Hence a plain span
                // inside the button, not `aria-hidden` decoration.
                <span className="whitespace-nowrap font-mono text-micro uppercase text-themed-dim">
                  {item.hint}
                </span>
              )}
              {typeof item.badge === "number" && item.badge > 0 && (
                <span
                  className={cn(
                    "ml-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm px-1 font-mono text-[10px] font-medium tabular-nums",
                    item.badgeTone === "muted"
                      ? "bg-[var(--surface-secondary)] text-themed-muted"
                      : "bg-[var(--danger-fill)] text-[var(--danger-fill-label)]",
                  )}
                  aria-label={`${item.badge} open`}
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
