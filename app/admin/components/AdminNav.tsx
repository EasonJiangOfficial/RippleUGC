"use client";

import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { tabClass } from "@/components/ui/Tabs";
import type { AdminTab } from "@/lib/admin/admin-tabs";
import { motion } from "framer-motion";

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
 * Current design (RIPPLE x LINEAR, docs/design/RIPPLE-LINEAR-SPEC.md):
 * - Single horizontal row, sized to its content, in a hairline-framed track.
 * - Below md (≤768px) an edge-faded horizontal scroller: no clipping, no
 *   wrap. The two gradient masks are an affordance, not decoration - they
 *   appear only on a side that genuinely has more row. The active tab
 *   auto-scrolls into view on selection.
 * - The track sits on surface rung 1 and the active pill on rung 2, so the
 *   selection ELEVATES in both themes. The previous pairing was the other
 *   way round, which raised the pill in dark and sank it in light.
 * - No tab is ever chromatic: the accent is reserved for the one action on
 *   a view (§6). Only the System Health count badge carries a hue, and only
 *   because a count of open failures is genuine state.
 * - 13px control text, 8/12px padding, 44px hit area on a thumb.
 */

export interface AdminNavItem {
  id: AdminTab;
  label: string;
  icon: LucideIcon;
  /** Short disambiguator after the label (Editor vs Creator Roadmap). */
  hint?: string;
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
        /* The track sits on rung 1 and the active pill on rung 2, so the
           selected tab elevates in BOTH themes. The old pairing (track on
           rung 2, pill on rung 1) elevated in dark and sank in light. */
        className="-mx-1 flex w-fit max-w-full snap-x snap-mandatory items-center gap-1 overflow-x-auto rounded-xl border border-themed bg-[var(--surface)] p-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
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
                /* 44px tall on a thumb, 32px on a pointer — the hit area is
                   padded, the visual box is not (spec §4). */
                "text-control relative inline-flex min-h-[44px] shrink-0 snap-start items-center gap-1.5 rounded-md px-3 py-2 transition-colors duration-state ease-state sm:min-h-[32px]",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
                isActive
                  ? "text-themed"
                  : "text-themed-muted hover:text-themed",
              )}
            >
              {/* Layout-shared active pill — animates between tabs. Elevation
                  is the rung plus a hairline; the 1px drop shadow it used to
                  carry is the kind of decorative depth spec §5 removes. */}
              {isActive && (
                <motion.span
                  layoutId="admin-nav-active-pill"
                  className="absolute inset-0 -z-10 rounded-md bg-[var(--surface-secondary)] ring-1 ring-[var(--glass-border)]"
                  transition={{ type: "spring", stiffness: 350, damping: 30 }}
                />
              )}
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="whitespace-nowrap">{item.label}</span>
              {item.hint && (
                <span className="whitespace-nowrap font-mono text-micro uppercase text-themed-dim">
                  {item.hint}
                </span>
              )}
              {typeof item.badge === "number" && item.badge > 0 && (
                <span
                  className={cn(
                    "text-micro nums ml-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-sm px-1",
                    item.badgeTone === "muted"
                      ? "bg-[var(--surface-hover)] text-themed-muted"
                      : item.badgeTone === "warning"
                        ? "bg-[var(--warning-fill)] text-[var(--warning-fill-label)]"
                        : "bg-[var(--danger-fill)] text-[var(--danger-fill-label)]",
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
