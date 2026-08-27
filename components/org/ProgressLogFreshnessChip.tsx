"use client";

/**
 * ProgressLogFreshnessChip — the compact "who's gone quiet" indicator shown
 * under the status pill on a roster card/row (both org kinds, §4). Sourced
 * from the roster embed's `latestEntry` — NO extra fetch per card.
 *
 *   - has an entry today          → "Logged today" (small green dot)
 *   - has an entry, but stale      → "Last update Nd ago", text-themed-dim
 *   - stale ≥PROGRESS_LOG_STALE_DAYS → same text, --color-warning tone
 *   - no entry ever                → NOTHING (owner, 2026-08-14: "remove all
 *     the unnecessary fluff like … no updates yet"). An absent update is not
 *     news; the row should stay quiet rather than announce the emptiness.
 */
import {
  computeProgressLogFreshness,
  type LatestProgressLogEntryPayload,
} from "@/lib/org/progress-log";

export function ProgressLogFreshnessChip({
  latestEntry,
}: {
  latestEntry: LatestProgressLogEntryPayload | null;
}) {
  const freshness = computeProgressLogFreshness(latestEntry?.entryDate ?? null);

  if (freshness.kind === "never") {
    return null;
  }

  if (freshness.kind === "today") {
    return (
      <span className="inline-flex items-center gap-1.5 text-caption text-themed-muted">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-success)]" />
        Logged today
      </span>
    );
  }

  const label = `Last update ${freshness.daysAgo}d ago`;
  return (
    <span
      className={`text-caption ${
        freshness.kind === "stale"
          ? "font-medium text-[var(--color-warning)]"
          : "text-themed-muted"
      }`}
    >
      {label}
    </span>
  );
}
