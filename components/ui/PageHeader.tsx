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
        <h1 className="flex items-center gap-2.5 text-heading-1 text-themed">
          {Icon && (
            <Icon className="h-7 w-7 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
          )}
          <span className="min-w-0">{title}</span>
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-body text-themed-muted">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
