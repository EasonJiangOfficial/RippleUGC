"use client";

import { format, parseISO } from "date-fns";
import { Film, Timer } from "lucide-react";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { formatEditTimeLabel } from "@/components/posts/viewerPostTiming";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

/**
 * One finished post an editor has completed (requirement G drill-down).
 * Money-free — net editing time + closed-break count only, never payout. The
 * optional `post` is the money-free `ViewerPlannerPost` used to open the shared
 * read-only detail on click.
 */
export interface CompletedPost {
  id: string;
  description: string | null;
  editNetMs: number | null;
  editBreakCount: number | null;
  editDoneAt: string | null;
  editRevisionCount: number | null;
  campaign: { id: string; name: string } | null;
  studentName: string | null;
  video: { id: string; thumbnailUrl: string | null } | null;
  post?: ViewerPlannerPost | null;
}

function firstLine(text: string): string {
  const line = text.split("\n")[0]?.trim();
  return line || "(untitled)";
}

export interface CompletedVideosSectionProps {
  readonly posts: CompletedPost[];
  /** Opens the shared read-only detail (requirement B). */
  readonly onSelect: (post: ViewerPlannerPost) => void;
}

/**
 * Completed-videos drill-down (requirement G): every finished edit an editor
 * has done, newest-first, each with its NET editing time + closed-break count —
 * money-free (never payout). Clicking a row (when a money-free post payload is
 * present) opens the SAME shared read-only detail used across editor surfaces.
 */
export function CompletedVideosSection({ posts, onSelect }: CompletedVideosSectionProps) {
  return (
    <div className="space-y-4">
      <h2 className="text-body-sm text-themed">Completed videos</h2>
      {posts.length === 0 ? (
        <div className="surface-card py-10 text-center text-body-sm text-themed-muted">
          No completed videos in this period yet.
        </div>
      ) : (
        /* Swiss-timetable list: one raised frame, hairline row rules, no zebra
           and no nested cards (spec § Components → Tables/Cards). */
        <div className="surface-card divide-y divide-[var(--hairline)]">
          {posts.map((cp) => {
            const timeLabel = formatEditTimeLabel({
              editNetMs: cp.editNetMs,
              editBreakCount: cp.editBreakCount,
            });
            const rounds = cp.editRevisionCount ?? 0;
            const inner = (
              <div className="flex w-full items-start gap-3 text-left">
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-[var(--surface-hover)]">
                  {cp.video?.id ? (
                    <VideoThumbnail
                      videoId={cp.video.id}
                      preloadedUrl={cp.video.thumbnailUrl ?? undefined}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Film className="h-4 w-4 text-themed-dim" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm font-medium text-themed">
                    {firstLine(cp.description ?? "")}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[var(--glass-text-muted)]">
                    {cp.campaign?.name ?? "No UGC deal"}
                    {cp.studentName ? ` · ${cp.studentName}` : ""}
                    {cp.editDoneAt
                      ? ` · ${format(parseISO(cp.editDoneAt), "MMM d")}`
                      : ""}
                    {rounds > 1 ? ` · ${rounds} rounds` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 font-mono text-mono-data nums text-themed-muted">
                  <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{timeLabel ?? "—"}</span>
                </div>
              </div>
            );

            const clickablePost = cp.post;
            return clickablePost ? (
              <button
                key={cp.id}
                type="button"
                onClick={() => onSelect(clickablePost)}
                data-testid="completed-post-row"
                className="block w-full rounded-lg border border-transparent bg-[var(--surface-secondary)] p-3 transition hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:bg-[var(--surface-hover)]"
              >
                {inner}
              </button>
            ) : (
              <div key={cp.id} className="p-4">
                {inner}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
