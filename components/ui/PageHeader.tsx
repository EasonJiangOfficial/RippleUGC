"use client";

/**
 * PageHeader — the page title block (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Greenfield: zero hits repo-wide, every page hand-rolls its own `<h1>`. The
 * prop set comes from surveying eight real pages rather than from taste —
 * `/va/today`, `/va/overall`, `/settings`, `/dashboard/inbox`,
 * `/dashboard/portfolio`, `/brand/team`, `/brand/approvals`, `/admin/escrow`.
 * Between them they use exactly four things:
 *
 *   title       — every page. ReactNode, because several pages emphasise one
 *                 word inside the heading (`Your <em>team</em>`).
 *   description — 7 of 8.
 *   icon        — 3 of 8 (Flame, ClipboardCheck, …), always leading the title.
 *   actions     — 2 of 8, right-aligned on the title row (a refresh button, a
 *                 view switcher).
 *
 * Nothing else was common enough to be a prop. Back-links sit ABOVE the header
 * on the pages that have them, so they stay the page's business.
 *
 * V2.1: `heading-1` (32 / 1.1 / −2.5% / 620 — the weight rides on the type
 * scale, so no `font-bold` here), body copy in muted, no rule, no chrome.
 * No caller is migrated by this unit — adoption is plan unit 2.3.
 */

import type { ComponentType, ReactNode, SVGProps } from "react";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Lucide (or any) icon component, rendered leading the title. */
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** Right-aligned controls on the title row. */
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  description,
  icon: Icon,
  actions,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn("flex flex-wrap items-start justify-between gap-4", className)}>
      <div className="min-w-0">
        {/* ⚠️ `text-heading-2` (32px / 400), NOT `text-heading-1`.
            Owner, 2026-08-28, looking at /roadmap: *"On this page why is there
            a huge-ass bold font?"*

            `.text-heading-1` is 48px at weight 700 — and app/globals.css's own
            type-scale comment classes it as a DISPLAY role, one of the three
            allowed past the 590 weight ceiling *because* they are 40px and up.
            A page title is not a display moment; it is the top of a working
            screen. Using the display role as the standard page header made
            every one of this primitive's ~29 consumers shout.

            It also made the app incoherent in the other direction: /dashboard
            hand-rolls its own `<h1>` at `text-heading-3` (24px), and
            /pricing/decide at 32px/400 — so page titles ranged 24px to 48px
            across the product. 32/400 is the middle one and the one the
            already-shipped screens use, so this moves the primitive TO the
            de-facto standard rather than inventing a ninth size.

            The icon drops 28px -> 24px to stay proportionate to 32px type. */}
        <h1 className="flex items-center gap-2.5 text-heading-2 text-themed">
          {Icon && (
            <Icon className="h-6 w-6 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
          )}
          <span className="min-w-0">{title}</span>
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-body text-themed-muted">{description}</p>
        )}
      </div>
      {actions && (
        /**
         * OVERFLOW (owner 2026-08-08, /dashboard at a narrow viewport: "the
         * refresh veiews button goes off screen").
         *
         * This block used to be `shrink-0`. Per CSS Flexbox §9.3 a wrapped
         * line either holds items that all FIT, or exactly one item that does
         * not — so `flex-shrink` on this block can only ever matter in that
         * second case, the lone-item-on-its-own-line case. `shrink-0` is
         * therefore not "keep the actions from being squished on desktop"
         * (nothing squishes them there); it is precisely "let this block stay
         * WIDER than the viewport", which is the horizontal overflow.
         *
         * Dropping it — plus `min-w-0`, so the automatic min-content floor
         * cannot re-impose the same overflow — lets the block shrink to the
         * line and its own `flex-wrap` do the wrapping. Desktop layout is
         * unchanged by construction: on a line where every item fits, no item
         * is shrunk at all. The design intent ("wrapping, never stacking")
         * survives — this wraps harder, it never switches to a column.
         */
        <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
