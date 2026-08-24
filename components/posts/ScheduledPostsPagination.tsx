"use client";

/**
 * Pagination strip for the Scheduled Posts list on the campaign detail page —
 * numbered pages + left/right chevron arrows. Modeled on
 * components/alerts/AlertsPagination.tsx (the repo's proven button-based
 * pagination idiom — native `disabled`, no anchor-href workarounds) with
 * chevron icons in place of Prev/Next text.
 *
 * Renders nothing when there's only one page — callers don't need to guard.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface ScheduledPostsPaginationProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Overrides the nav's accessible name for non-scheduled-posts callers
   * (e.g. the matched-videos list) reusing this same control. */
  ariaLabel?: string;
}

export function ScheduledPostsPagination({
  page,
  pageCount,
  onPageChange,
  ariaLabel = "Scheduled posts pagination",
}: ScheduledPostsPaginationProps) {
  if (pageCount <= 1) return null;

  const pages = Array.from({ length: pageCount }, (_, i) => i + 1);

  return (
    <nav
      aria-label={ariaLabel}
      className="flex items-center justify-center gap-1 pt-1"
    >
      <button
        type="button"
        aria-label="Previous page"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className="rounded-lg border border-themed p-1.5 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      {pages.map((p) => (
        <button
          key={p}
          type="button"
          aria-current={p === page ? "page" : undefined}
          onClick={() => onPageChange(p)}
          className={cn(
            "min-w-[30px] rounded-lg px-2 py-1.5 text-xs font-medium transition-colors nums",
            p === page
              ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
              : "border border-themed text-themed-muted hover:bg-[var(--surface-hover)]",
          )}
        >
          {p}
        </button>
      ))}
      <button
        type="button"
        aria-label="Next page"
        disabled={page >= pageCount}
        onClick={() => onPageChange(page + 1)}
        className="rounded-lg border border-themed p-1.5 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </nav>
  );
}
