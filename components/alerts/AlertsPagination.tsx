"use client";

/**
 * Pagination strip for the alerts pages — "Showing 1–20 of 47 alerts",
 * Prev / numbered / Next. Page numbers hide on mobile (Prev/Next only).
 */
import { cn } from "@/lib/utils";

/**
 * Prev / Next. Same control geometry as the numbered pages, no accent.
 * V2.2: sentence case at `text-control` — these are word controls, so they take
 * the UI voice. The numbered pages keep `font-mono text-micro` because digits
 * have no case and belong to the data voice.
 */
const STEP_CLASS =
  "h-8 border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40";

interface AlertsPaginationProps {
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}

export function AlertsPagination({
  page,
  limit,
  total,
  onPageChange,
}: AlertsPaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / limit));
  if (total <= 0) return null;

  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  const pages = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <nav
      aria-label="Alerts pagination"
      className="flex items-center justify-between gap-3"
    >
      <p className="nums font-mono text-micro text-themed-dim">
        Showing {from}-{to} of {total} alert{total !== 1 ? "s" : ""}
      </p>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className={STEP_CLASS}
        >
          Prev
        </button>
        <div className="hidden items-center gap-1 sm:flex">
          {pages.map((p) => (
            <button
              key={p}
              type="button"
              aria-current={p === page ? "page" : undefined}
              onClick={() => onPageChange(p)}
              className={cn(
                "nums h-8 min-w-[32px] px-2 font-mono text-micro transition-colors duration-state ease-state",
                p === page
                  ? "border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                  : "border border-[var(--border-strong)] text-themed-muted hover:bg-[var(--surface-hover)]",
              )}
            >
              {p}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
          className={STEP_CLASS}
        >
          Next
        </button>
      </div>
    </nav>
  );
}
