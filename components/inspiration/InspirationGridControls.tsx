"use client";

import {
  INSPIRATION_VIDEO_SORTS,
  type InspirationVideoSort,
} from "@/lib/inspiration/video-sort";
import { formatHandle } from "@/lib/platform-display";
import { SelectField } from "@/components/ui/SelectField";

export interface InspirationGridSourceOption {
  readonly id: string;
  readonly username: string;
  readonly videoCount: number;
}

interface InspirationGridControlsProps {
  readonly filterCreator: string;
  readonly onFilterCreator: (value: string) => void;
  readonly sortBy: InspirationVideoSort;
  readonly onSortBy: (value: InspirationVideoSort) => void;
  readonly sources: readonly InspirationGridSourceOption[];
  readonly campaignNicheId: string | null;
}

/**
 * Creator filter + Most Recent / Most Viewed — the same controls
 * InspirationSection already shows on Video Inspiration.
 */
export function InspirationGridControls({
  filterCreator,
  onFilterCreator,
  sortBy,
  onSortBy,
  sources,
  campaignNicheId,
}: InspirationGridControlsProps) {
  // Sources are unique per (platform, username), and the filter matches a
  // username on every platform, so one handle is one option with the summed count.
  const counts = new Map<string, number>();
  for (const s of sources) counts.set(s.username, (counts.get(s.username) ?? 0) + s.videoCount);
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <SelectField
        value={filterCreator}
        onValueChange={onFilterCreator}
        aria-label="Filter by creator"
        className="h-8 w-auto min-w-0 max-w-full text-xs"
        // A stale handle, or "niche" with no niche, matches no option: show
        // the "all" label, as the native select showed its first option.
        placeholder="All tracked creators"
        options={[
          { value: "all", label: "All tracked creators" },
          { value: "campaign", label: "Same UGC deal" },
          ...(campaignNicheId ? [{ value: "niche", label: "Same niche" }] : []),
          ...Array.from(counts, ([username, n]) => ({
            value: username,
            label: `${formatHandle(username)} (${n})`,
          })),
        ]}
      />
      <div
        className="flex items-center surface-secondary border border-themed rounded-lg overflow-hidden"
        role="group"
        aria-label="Sort inspiration videos"
      >
        {INSPIRATION_VIDEO_SORTS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => onSortBy(opt.value)}
            aria-pressed={sortBy === opt.value}
            className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
              sortBy === opt.value
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "text-themed/60 hover:text-themed"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
