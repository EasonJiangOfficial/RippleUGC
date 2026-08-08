"use client";

/**
 * ProgressLogFreshnessChip — the compact "who's gone quiet" indicator shown
 * under the status pill on a roster card/row (both org kinds, §4). Sourced
 * from the roster embed's `latestEntry` — NO extra fetch per card.
 *
 *   - has an entry today          → "Logged today" (small green dot)
 *   - has an entry, but stale      → "Last update Nd ago", text-themed-dim
 *   - stale ≥PROGRESS_LOG_STALE_DAYS → same text, amber/warning tone
 *   - no entry ever                → "No updates yet", text-themed-dim, no icon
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
    return <span className="text-xs text-themed-dim">No updates yet</span>;
  }

  if (freshness.kind === "today") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-themed-dim">
        {/* `ok`, the same token the spec spends on "posted" — the freshness
            counterpart of the `--color-warning` stale state below, which was
            already converted. It was a raw `bg-emerald-500`: a frozen hue that
            cannot flip with the theme, so in Night it stayed the Day green.
            The dot keeps `rounded-full` to match its immediate neighbour,
            MemberStatusPill's status dot, which sits on the same row. */}
        <span
          aria-hidden
          className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-success)]"
        />
        Logged today
      </span>
    );
  }

  const label = `Last update ${freshness.daysAgo}d ago`;
  return (
    <span
      className={`text-xs ${
        freshness.kind === "stale"
          ? "font-medium text-[var(--color-warning)]"
          : "text-themed-dim"
      }`}
    >
      {label}
    </span>
  );
}
