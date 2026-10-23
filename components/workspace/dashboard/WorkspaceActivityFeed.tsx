"use client";

import Link from "next/link";
import { Activity, Film } from "lucide-react";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { WorkspaceActivityItem } from "./types";
import { formatActivityTime } from "./format";
import { formatEditTimeLabel } from "@/components/posts/viewerPostTiming";
import type { Translator } from "@/lib/i18n/catalogue";

/**
 * The row's "took 42m · 2 breaks" line, in the reader's language when the
 * payload carried the raw figures and in whatever the builder wrote when it
 * did not. See `WorkspaceActivityItem.durationLabel`.
 */
function durationLabel(
  item: WorkspaceActivityItem,
  t: Translator<"workspace">,
): string | null {
  if (item.editNetMs == null && item.editBreakCount == null) {
    return item.durationLabel ?? null;
  }
  return (
    formatEditTimeLabel(
      { editNetMs: item.editNetMs ?? null, editBreakCount: item.editBreakCount ?? null },
      t,
    ) ?? item.durationLabel ?? null
  );
}

export interface WorkspaceActivityFeedProps {
  title?: string;
  items: WorkspaceActivityItem[];
  loading?: boolean;
  emptyMessage?: string;
  /**
   * The supporting line under `emptyMessage`: the fact behind the blank, then
   * the next move. Same contract as the creator analytics page's `ChartEmpty`
   * (`app/community/dashboard/charts/chart-kit.tsx`) — "an empty state that
   * does not explain itself reads as a broken feature".
   */
  emptyHint?: string;
  /**
   * Optional row-click handler (requirement H). When provided AND an item
   * carries a money-free `post`, the row becomes a button that opens the shared
   * read-only detail instead of navigating. The VA dashboard omits this, so its
   * feed keeps the original message/href behaviour.
   */
  onSelect?: (item: WorkspaceActivityItem) => void;
  /**
   * Show this many rows and SCROLL IN PLACE for the rest. `undefined` (the
   * default) keeps the old behaviour of rendering every row, so `VaDashboardView`
   * and every other caller is untouched.
   *
   * Owner, 2026-08-27, about a long queue. Finished work does not deserve
   * pagination chrome: a pager makes the reader operate a control to see a
   * list they could have flicked. Same two lines `RecentPostsCompact` uses.
   */
  maxVisibleRows?: number;
}

/** Row height used to turn `maxVisibleRows` into a pixel cap. Approximate on
 *  purpose — it only has to cut the list mid-row so the overflow is visible. */
const ACTIVITY_ROW_HEIGHT_PX = 64;

export function WorkspaceActivityFeed({
  title,
  items,
  loading,
  emptyMessage,
  emptyHint,
  onSelect,
  maxVisibleRows,
}: WorkspaceActivityFeedProps) {
  // The two defaults moved out of the parameter list because a hook cannot be
  // called there. Outside `EditorLocaleProvider` `t` is the English
  // translator, so every existing caller renders the same two words.
  const t = useEditorT("workspace");
  const heading = title ?? t("dashboard.activity.title");
  const empty = emptyMessage ?? t("dashboard.activity.empty");
  return (
    <section className="surface-card p-5">
      <div className="flex items-center gap-2">
        <Activity className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
        <h2 className="text-body-sm text-themed">{heading}</h2>
      </div>
      {loading ? (
        <ul className="mt-4 space-y-px" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="h-12 bg-[var(--surface-secondary)]" />
          ))}
        </ul>
      ) : items.length === 0 ? (
        <div className="mt-4 min-w-0 py-1 text-left" data-chart-empty="true">
          <p className="text-body-sm text-themed-muted">{empty}</p>
          {emptyHint && (
            <p className="text-label mt-1 max-w-[56ch] leading-relaxed text-themed-dim">
              {emptyHint}
            </p>
          )}
        </div>
      ) : (
        <ul
          className="mt-4 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]"
          style={
            maxVisibleRows
              ? {
                  overflowY: "auto",
                  maxHeight: ACTIVITY_ROW_HEIGHT_PX * maxVisibleRows,
                }
              : undefined
          }
        >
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
                  {(item.subtitle || durationLabel(item, t)) && (
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 font-mono text-micro uppercase text-themed-muted">
                      {item.subtitle && <span className="truncate">{item.subtitle}</span>}
                      {item.subtitle && durationLabel(item, t) && (
                        <span aria-hidden className="text-themed-dim">·</span>
                      )}
                      {durationLabel(item, t) && (
                        <span className="tabular-nums">
                          {durationLabel(item, t)}
                        </span>
                      )}
                    </p>
                  )}
                </div>
                <time
                  className="shrink-0 font-mono text-micro uppercase tabular-nums text-themed-dim"
                  dateTime={item.timestamp}
                >
                  {formatActivityTime(item.timestamp, t)}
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
