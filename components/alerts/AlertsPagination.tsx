"use client";

/**
 * Pagination strip for the alerts pages — "Showing 1–20 of 47 alerts",
 * Prev / numbered / Next. Page numbers hide on mobile (Prev/Next only).
 */
import { cn } from "@/lib/utils";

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
      <p className="text-xs text-themed-dim nums">
        Showing {from}-{to} of {total} alert{total !== 1 ? "s" : ""}
      </p>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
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
                "min-w-[30px] rounded-lg px-2 py-1.5 text-xs font-medium transition-colors nums",
                p === page
                  ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                  : "border border-themed text-themed-muted hover:bg-[var(--surface-hover)]",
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
          className="rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </nav>
  );
}
