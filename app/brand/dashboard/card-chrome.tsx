"use client";

/**
 * The three chrome blocks every brand-dashboard card renders, extracted from
 * the byte-identical copies that lived in BrandTopVideosSection,
 * BrandTopCreatorsSection and LatestPostsSection (Ripple V2.1 · unit 4.1
 * consolidation — three copies each of the error panel, the inline pager
 * alert and the Prev/Next pager, ~110 duplicated lines).
 *
 *   SECONDARY_BUTTON — the spec's non-primary control: 1px `border` outline
 *                      (load-bearing, ≥3:1), radius 0, NO filled pill.
 *   CardError        — an INITIAL load failed; replaces the card body.
 *   PagerError       — a Prev/Next navigation failed; an inline alert that
 *                      KEEPS the rows already on screen.
 *   CardPager        — Prev/Next over a server offset cursor with the
 *                      1-based "X–Y of N" indicator (the unified dashboard
 *                      pager standard). Renders nothing on a single page.
 *
 * Behaviour is unchanged from the copies: same roles, same aria-labels, same
 * disabled rules, same RippleLoader in the indicator while a page is in
 * flight (`animate-spin` stays banned).
 */

import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";

/** Secondary control: outline, no fill, radius 0 (globals `--radius`). */
export const SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-60";

export function CardError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-10 text-center">
      <p className="text-body-sm text-themed-muted">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className={cn(SECONDARY_BUTTON, "mt-3")}
      >
        Retry
      </button>
    </div>
  );
}

export function PagerError({
  message,
  onRetry,
  disabled,
}: {
  message: string;
  onRetry: () => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="alert"
      className="mt-4 flex flex-wrap items-center justify-center gap-2 text-center"
    >
      <span className="text-body-sm text-themed-muted">{message}</span>
      <button
        type="button"
        onClick={onRetry}
        disabled={disabled}
        className={SECONDARY_BUTTON}
      >
        Retry
      </button>
    </div>
  );
}

export interface CardPagerProps {
  /** Accessible name of the page indicator, e.g. "Top videos page". */
  ariaLabel: string;
  /** 0-based offset of the current page's first row. */
  pageOffset: number;
  /** Rows on the current page. */
  count: number;
  /** Total rows across all pages, when the server reported one. */
  total: number | null;
  /** Server cursor for the next page; null when this is the last one. */
  nextOffset: number | null;
  /** Fixed page size — "Prev" steps back by exactly this. */
  pageSize: number;
  isLoading: boolean;
  /** Load the page starting at `offset` (a Prev/Next navigation). */
  onNavigate: (offset: number) => void;
}

export function CardPager({
  ariaLabel,
  pageOffset,
  count,
  total,
  nextOffset,
  pageSize,
  isLoading,
  onNavigate,
}: CardPagerProps) {
  const hasPrev = pageOffset > 0;
  const hasNext = nextOffset != null;
  // Hidden when everything fits on one page.
  if (!hasPrev && !hasNext) return null;
  const label =
    count > 0
      ? `${pageOffset + 1}–${pageOffset + count}${
          total != null ? ` of ${total}` : ""
        }`
      : "";

  return (
    <div className="mt-4 flex items-center justify-center gap-3">
      <button
        type="button"
        onClick={() => onNavigate(Math.max(0, pageOffset - pageSize))}
        disabled={isLoading || !hasPrev}
        className={SECONDARY_BUTTON}
      >
        Prev
      </button>
      <span
        aria-label={ariaLabel}
        className="nums inline-flex items-center gap-1.5 font-mono text-mono-data text-themed-muted"
      >
        {isLoading && (
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Loading"
            size={14}
          />
        )}
        {label}
      </span>
      <button
        type="button"
        onClick={() => {
          if (nextOffset != null) onNavigate(nextOffset);
        }}
        disabled={isLoading || !hasNext}
        className={SECONDARY_BUTTON}
      >
        Next
      </button>
    </div>
  );
}
