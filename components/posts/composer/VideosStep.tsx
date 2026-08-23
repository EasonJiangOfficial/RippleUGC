"use client";

/**
 * VideosStep — the batch's list of videos, and the only place one is created or
 * destroyed.
 *
 * Owner, 2026-08-23: *"adding videos should be a different step entirely along
 * with the editing and finsihed video step"*, and *"it shouldnt make me select
 * a campaign for the first step becuase each video can be a different ugc
 * deal"*.
 *
 * ── Why the list is its own step ───────────────────────────────────────────
 * "+ New video" used to live on whichever material step the path happened to
 * have: the organiser on Plan, inside the queue on Post. Two later corrections
 * removed a material step from each path, and in both cases the add control was
 * ON the step being removed — a Plan batch was about to lose the only way to
 * grow its list. A step that OWNS the list cannot be deleted by a decision
 * about material.
 *
 * It is also the answer to the campaign step. That step asked once, per batch,
 * for something that is per video, and its answer was then overridden here
 * anyway. The picker on each row is the real control, so the step in front of
 * it is gone.
 *
 * ⛳ EVERYTHING DOWNSTREAM RENDERS FROM THIS LIST. Clips, reference and
 * schedule all map the same videos in the same order under the same names, so
 * removing one here removes its block everywhere and nothing can be orphaned.
 *
 * ⚠️ "UGC deal", not "campaign", in the copy. The owner uses the two
 * interchangeably and the product-wide rename is queued; the code keeps saying
 * `campaign`.
 *
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently.
 */
import { Plus, Trash2 } from "lucide-react";

export interface VideosStepProps {
  /** The planned videos, in order. Named "Video N" by position, everywhere. */
  readonly videos: ReadonlyArray<{ readonly id: string }>;
  /** Every UGC deal this creator can put a video on. */
  readonly campaigns: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** This video's deal, or "" for none chosen. */
  readonly campaignFor: (videoId: string) => string;
  readonly onCampaign: (videoId: string, campaignId: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (videoId: string) => void;
  /** False at the ceiling; the reason is rendered beside the control. */
  readonly canAdd: boolean;
  readonly max: number;
  /**
   * ⛳ POST ONLY. Every video on this path has to end up carrying a file,
   * because you cannot publish nothing — so the step says which ones still do
   * not. Null on Plan, where an empty video is the whole point.
   */
  readonly missingFiles?: ReadonlyArray<string>;
}

export function VideosStep({
  videos,
  campaigns,
  campaignFor,
  onCampaign,
  onAdd,
  onRemove,
  canAdd,
  max,
  missingFiles,
}: VideosStepProps) {
  return (
    <div className="space-y-3" data-testid="composer-videos-step">
      <ul className="max-h-96 overflow-y-auto rounded-md border border-themed">
        {videos.map((video, i) => (
          <li
            key={video.id}
            data-testid={`composer-videos-row-${video.id}`}
            className="flex flex-wrap items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
          >
            <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
              {i + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-themed">
              Video {i + 1}
              {missingFiles?.includes(video.id) && (
                <span
                  className="ml-2 text-[var(--color-warning)]"
                  data-testid={`composer-videos-nofile-${video.id}`}
                >
                  needs a video file
                </span>
              )}
            </span>
            {/* ⛳ PER VIDEO, AND NEVER PRE-PICKED FOR THEM. "No UGC deal" is a
                real answer and a real planner state, so it is the first option
                rather than a blank the reader has to interpret. A row that
                keeps it lands with no deal, which is recoverable on the video
                later; guessing a deal is not, because the deal decides which
                accounts the video may reach. */}
            {campaigns.length > 0 && (
              <select
                value={campaignFor(video.id)}
                onChange={(e) => onCampaign(video.id, e.target.value)}
                aria-label={`UGC deal for Video ${i + 1}`}
                data-testid={`composer-videos-deal-${video.id}`}
                className="min-h-8 max-w-[12rem] shrink-0 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed"
              >
                <option value="">No UGC deal</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            {/* Never down to zero: an empty list is a batch of nothing, which
                is the state this step exists to make impossible. */}
            {videos.length > 1 && (
              <button
                type="button"
                onClick={() => onRemove(video.id)}
                aria-label={`Take Video ${i + 1} off the batch`}
                data-testid={`composer-videos-remove-${video.id}`}
                className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:text-[var(--color-danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onAdd}
          disabled={!canAdd}
          data-testid="composer-videos-add"
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          New video
        </button>
        <span className="text-xs text-themed-dim">
          {videos.length === 1 ? "1 video" : `${videos.length} videos`}
          {canAdd ? "" : `. One batch carries at most ${max}.`}
        </span>
      </div>
    </div>
  );
}
