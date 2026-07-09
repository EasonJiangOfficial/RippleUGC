"use client";

import Link from "next/link";
import { Activity, Film } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import type { WorkspaceActivityItem } from "./types";
import { formatActivityTime } from "./format";

export interface WorkspaceActivityFeedProps {
  title?: string;
  items: WorkspaceActivityItem[];
  loading?: boolean;
  emptyMessage?: string;
  /**
   * Optional row-click handler (requirement H). When provided AND an item
   * carries a money-free `post`, the row becomes a button that opens the shared
   * read-only detail instead of navigating. The VA dashboard omits this, so its
   * feed keeps the original message/href behaviour.
   */
  onSelect?: (item: WorkspaceActivityItem) => void;
}

export function WorkspaceActivityFeed({
  title = "Recent activity",
  items,
  loading,
  emptyMessage = "No recent activity",
  onSelect,
}: WorkspaceActivityFeedProps) {
  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-2">
        <Activity className="h-4 w-4 text-[var(--glass-text-dim)]" />
        <h2 className="text-sm font-semibold text-themed">{title}</h2>
      </div>
      {loading ? (
        <ul className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="h-12 animate-pulse rounded-lg bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="text-sm text-[var(--glass-text-muted)]">{emptyMessage}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const hasThumb = Boolean(item.thumbnailVideoId);
            const row = (
              <div className="flex items-start gap-3 text-sm">
                {hasThumb && (
                  <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md bg-black/5 dark:bg-white/10">
                    {item.thumbnailVideoId ? (
                      <VideoThumbnail
                        videoId={item.thumbnailVideoId}
                        preloadedUrl={item.thumbnailUrl ?? undefined}
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Film className="h-4 w-4 text-themed-dim" />
                      </div>
                    )}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-themed">{item.message}</p>
                  {(item.subtitle || item.durationLabel) && (
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[var(--glass-text-muted)]">
                      {item.subtitle && <span className="truncate">{item.subtitle}</span>}
                      {item.subtitle && item.durationLabel && (
                        <span aria-hidden className="text-[var(--glass-text-dim)]">·</span>
                      )}
                      {item.durationLabel && (
                        <span className="tabular-nums">{item.durationLabel}</span>
                      )}
                    </p>
                  )}
                </div>
                <time
                  className="shrink-0 text-xs tabular-nums text-[var(--glass-text-dim)]"
                  dateTime={item.timestamp}
                >
                  {formatActivityTime(item.timestamp)}
                </time>
              </div>
            );

            const canOpen = Boolean(onSelect && item.post);
            const wrapperClass =
              "rounded-lg border border-transparent px-2 py-1.5 transition hover:border-[var(--glass-border)] hover:bg-[var(--surface-secondary)]";

            return (
              <li key={item.id} className={wrapperClass}>
                {canOpen ? (
                  <button
                    type="button"
                    onClick={() => onSelect?.(item)}
                    className="block w-full cursor-pointer text-left"
                  >
                    {row}
                  </button>
                ) : item.href ? (
                  <Link href={item.href} className="block">
                    {row}
                  </Link>
                ) : (
                  row
                )}
              </li>
            );
          })}
        </ul>
      )}
    </GlassCard>
  );
}
