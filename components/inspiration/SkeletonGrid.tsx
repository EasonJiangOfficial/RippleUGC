"use client";

import { cn } from "@/lib/utils";

interface SkeletonGridProps {
  /** Number of placeholder tiles to render. */
  count?: number;
  /** Aspect ratio of each tile — "9/16" for video grids, "card" for content cards. */
  shape?: "9/16" | "card";
  /** Grid column classes (responsive). */
  gridClassName?: string;
}

/**
 * Layout-matched loading skeleton for Inspiration grids. Reserves the same
 * footprint as the real content so there is no layout shift when data arrives.
 */
export function SkeletonGrid({
  count = 6,
  shape = "9/16",
  gridClassName = "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3",
}: SkeletonGridProps) {
  return (
    <div className={gridClassName} aria-hidden>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className={cn(
            "overflow-hidden rounded-[14px] border border-themed surface-card",
            shape === "card" ? "p-4" : "p-0",
          )}
        >
          <div
            className={cn(
              "skeleton-shimmer w-full rounded-lg surface-secondary",
              shape === "9/16" ? "aspect-[9/16]" : "aspect-[4/3]",
            )}
          />
          {shape === "card" ? (
            <div className="mt-3 space-y-2">
              <div className="skeleton-shimmer h-3 w-2/3 rounded surface-secondary" />
              <div className="skeleton-shimmer h-3 w-1/3 rounded surface-secondary" />
            </div>
          ) : (
            <div className="space-y-2 p-2.5">
              <div className="skeleton-shimmer h-2.5 w-3/4 rounded surface-secondary" />
              <div className="skeleton-shimmer h-2.5 w-1/2 rounded surface-secondary" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
