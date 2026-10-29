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
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <SelectField
        value={filterCreator}
        onValueChange={onFilterCreator}
        aria-label="Filter by creator"
        className="h-8 w-auto min-w-0 max-w-full text-xs"
        options={[
          { value: "all", label: "All tracked creators" },
          { value: "campaign", label: "Same UGC deal" },
          ...(campaignNicheId ? [{ value: "niche", label: "Same niche" }] : []),
          ...sources.map((s) => ({
            value: s.username,
            label: `${formatHandle(s.username)} (${s.videoCount})`,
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
