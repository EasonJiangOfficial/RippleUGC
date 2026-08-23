"use client";

import {
  INSPIRATION_VIDEO_SORTS,
  type InspirationVideoSort,
} from "@/lib/inspiration/video-sort";
import { formatHandle } from "@/lib/platform-display";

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
      <select
        value={filterCreator}
        onChange={(e) => onFilterCreator(e.target.value)}
        aria-label="Filter by creator"
        className="surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] min-w-0 max-w-full"
      >
        <option value="all">All tracked creators</option>
        <option value="campaign">Same campaign</option>
        {campaignNicheId ? <option value="niche">Same niche</option> : null}
        {sources.map((s) => (
          <option key={s.id} value={s.username}>
            {formatHandle(s.username)} ({s.videoCount})
          </option>
        ))}
      </select>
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
