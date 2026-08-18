"use client";

/**
 * ProgressLogFreshnessChip — the compact "who's gone quiet" indicator shown
 * under the status pill on a roster card/row (both org kinds, §4). Sourced
 * from the roster embed's `latestEntry` — NO extra fetch per card.
 *
 *   - has an entry today          → "Logged today" (small green dot)
 *   - has an entry, but stale      → "Last update Nd ago", text-themed-dim
 *   - stale ≥PROGRESS_LOG_STALE_DAYS → same text, amber/warning tone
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
      <span className="inline-flex items-center gap-1.5 text-xs text-themed-dim">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
        Logged today
      </span>
    );
  }

  const label = `Last update ${freshness.daysAgo}d ago`;
  return (
    <span
      className={`text-xs ${
        freshness.kind === "stale"
          ? "font-medium text-amber-600 dark:text-amber-400"
          : "text-themed-dim"
      }`}
    >
      {label}
    </span>
  );
}
