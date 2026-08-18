"use client";

import Link from "next/link";
import { Activity, Film } from "lucide-react";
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
    <section className="surface-card p-5">
      <div className="flex items-center gap-2">
        <Activity className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
        <h2 className="text-heading-3 text-themed">{title}</h2>
      </div>
      {loading ? (
        <ul className="mt-4 space-y-px" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="h-12 bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="mt-4 text-body-sm text-themed-muted">{emptyMessage}</p>
      ) : (
        <ul className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
          {items.map((item) => {
            const hasThumb = Boolean(item.thumbnailVideoId);
            const row = (
              <div className="flex items-start gap-3 text-body-sm">
                {hasThumb && (
                  <div className="h-10 w-10 shrink-0 overflow-hidden bg-[var(--surface-secondary)]">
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
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-micro uppercase text-themed-muted">
                      {item.subtitle && <span className="truncate">{item.subtitle}</span>}
                      {item.subtitle && item.durationLabel && (
                        <span aria-hidden className="text-themed-dim">·</span>
                      )}
                      {item.durationLabel && (
                        <span className="tabular-nums">{item.durationLabel}</span>
                      )}
                    </p>
                  )}
                </div>
                <time
                  className="shrink-0 font-mono text-micro uppercase tabular-nums text-themed-dim"
                  dateTime={item.timestamp}
                >
                  {formatActivityTime(item.timestamp)}
                </time>
              </div>
            );

            const canOpen = Boolean(onSelect && item.post);

            return (
              <li
                key={item.id}
                className="px-1 py-2.5 transition-colors duration-state ease-state hover:bg-[var(--surface-secondary)]"
              >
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
    </section>
  );
}
