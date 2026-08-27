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
 * ── ⛳ EACH VIDEO GETS A NAME, ON BOTH BATCH PATHS ─────────────────────────
 * Owner, 2026-08-23: *"when the person adds the video they should be able to
 * name it"*, and *"allow naming videos for both batch flows"* — *"planning and
 * posting"*. `stepsForPath` puts this step at the head of ANY batch, so the one
 * input here serves Plan and Post without a fork.
 *
 * It is the same correction as the file-assignment bug next door. "Video 1,
 * Video 2, Video 3" is a POSITION, not an identity: every later screen that
 * lists the batch — the file step, the reference step, the schedule step, the
 * results — could only say where a video sat, so a creator binding a file to a
 * slot had nothing to recognise. A name makes every one of those rows
 * identifiable, and it is what makes "this file belongs to THAT video" a thing
 * you can read rather than count.
 *
 * ⚠️ OPTIONAL, AND IT NEVER BLOCKS CONTINUE. The placeholder IS the fallback:
 * a blank row is still "Video N" everywhere downstream, exactly as before. The
 * owner has pushed back on front-loaded friction twice today, and demanding a
 * name for ten rows before the flow will move is precisely that.
 *
 * ⚠️ NO "needs a video file" WARNING HERE — owner: *"get rid of needs a video
 * file thats literally the next step"*. It was telling the creator off for not
 * having done a thing they had not been asked to do yet. The equivalent
 * sentence on the FILE step (`postBatchBlocked`) is a different predicate and
 * stays: there the creator HAS been asked, so it is information.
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

import { videoLabel } from "@/lib/planner/material-groups";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import {
  DealEdge,
  DealOptionRow,
  NO_DEAL_LABEL,
  dealEdgeStyle,
  type DealOptionCampaign,
} from "@/components/posts/composer/DealOptionRow";
/** Longest name a row will hold — the planner clamps titles at 80 too. */
export const MAX_VIDEO_NAME_LENGTH = 80;

export interface VideosStepProps {
  /** The planned videos, in order. */
  readonly videos: ReadonlyArray<{ readonly id: string }>;
  /**
   * Every UGC deal this creator can put a video on.
   *
   * ⛳ WIDENED FROM `{id, name}` ON 2026-08-27. Owner: *"the dropdown needs to
   * be custom with the deal name, logo, and boosted status with the deal color
   * aswell"* — none of which a two-field narrowing could carry. The caller
   * (`NewVideoComposer`) already passed the full `ComposerCampaign` array; this
   * type was simply throwing the rest of it away.
   */
  readonly campaigns: ReadonlyArray<DealOptionCampaign>;
  /**
   * Live, postable accounts on a deal. OPTIONAL, and its absence drops the
   * figure rather than printing a zero: "what counts as still postable" is the
   * caller's rule (`composerAccountIsStale`), not this step's, and a step that
   * guessed would promise accounts the platforms screen then refuses.
   */
  readonly accountCountFor?: (campaignId: string) => number | null;
  /** This video's deal, or "" for none chosen. */
  readonly campaignFor: (videoId: string) => string;
  readonly onCampaign: (videoId: string, campaignId: string) => void;
  /** The name the creator typed, or "" — never the "Video N" fallback. */
  readonly nameFor: (videoId: string) => string;
  readonly onName: (videoId: string, name: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (videoId: string) => void;
  /** False at the ceiling; the reason is rendered beside the control. */
  readonly canAdd: boolean;
  readonly max: number;
}

/**
 * Radix `Select` reserves `""` for "nothing is selected", so the real "No UGC
 * deal" ANSWER needs a value of its own. It never leaves this file: the
 * `onValueChange` above maps it straight back to `""`, which is what the
 * composer stores and what every downstream reader already expects.
 */
const NO_DEAL_VALUE = "__no_deal__";

export function VideosStep({
  videos,
  campaigns,
  campaignFor,
  accountCountFor,
  onCampaign,
  nameFor,
  onName,
  onAdd,
  onRemove,
  canAdd,
  max,
}: VideosStepProps) {
  return (
    <div className="space-y-3" data-testid="composer-videos-step">
      <ul className="max-h-96 overflow-y-auto rounded-md border border-themed">
        {videos.map((video, i) => {
          // ⚠️ THE SAME HELPER EVERY OTHER BATCH SCREEN USES, so the row a
          // creator names here is called that on all of them and the blank
          // fallback is identical. This step used to build the string itself.
          const fallback = videoLabel(undefined, i);
          const label = videoLabel({ name: nameFor(video.id) }, i);
          return (
            <li
              key={video.id}
              data-testid={`composer-videos-row-${video.id}`}
              className="flex flex-wrap items-center gap-2 border-b border-themed px-2.5 py-1.5 last:border-b-0"
            >
              <span className="w-6 shrink-0 text-xs tabular-nums text-themed-dim">
                {i + 1}
              </span>
              {/* ⛳ THE NAME IS THE ROW'S LABEL, not a field beside one. A
                  separate "Video 3" caption next to an empty name box would be
                  two names for one thing; the placeholder carries the fallback
                  instead, so what you read here is exactly what every later
                  step will call it. */}
              <input
                type="text"
                value={nameFor(video.id)}
                onChange={(e) => onName(video.id, e.target.value)}
                placeholder={fallback}
                maxLength={MAX_VIDEO_NAME_LENGTH}
                aria-label={`Name for ${fallback}`}
                data-testid={`composer-videos-name-${video.id}`}
                className="min-h-8 min-w-0 flex-1 basis-[60%] rounded-md border border-transparent bg-transparent px-2 py-1 text-xs text-themed transition-colors placeholder:text-themed-dim hover:border-themed focus:border-[var(--color-primary)] focus:outline-none"
              />
              {/* ⛳ PER VIDEO, AND NEVER PRE-PICKED FOR THEM. "No UGC deal" is a
                  real answer and a real planner state, so it is the first option
                  rather than a blank the reader has to interpret. A row that
                  keeps it lands with no deal, which is recoverable on the video
                  later; guessing a deal is not, because the deal decides which
                  accounts the video may reach. */}
              {/* ⛳ A CUSTOM DROPDOWN, NOT A NATIVE `<select>`. Owner,
                  2026-08-27: *"I like the single plan flow step of choosign
                  the campagin I like the component you have for that I dont
                  like the batch plan step where you select the deal from a
                  dropdown, the dropdown needs to be custom with the deal
                  name, logo, and boosted status with the deal color aswell,
                  match it to similar to the single video plan flow"*.

                  A native option list can hold TEXT and nothing else, which
                  is why this rendered "No UGC deal ▾" and a column of bare
                  names while the single flow's step showed logos, live
                  account counts, the boosted mark and each deal's own colour.
                  `SelectItem` takes real children, so the rows here are
                  literally `DealOptionRow` — the SAME component the single
                  flow renders, extracted rather than copied, so the two
                  cannot drift apart again.

                  ⚠️ THE TRIGGER CARRIES THE MARK TOO. Picking a different
                  deal in this dropdown can move a video onto the partner
                  rail, so the boosted state has to be readable on the CLOSED
                  control, not only in the list it came from. Same argument
                  `PlannerSlideout` makes about its own deal Select.

                  ⛳ "No UGC deal" STAYS A REAL, SELECTABLE ANSWER. Planning
                  without a deal is legitimate and is a real planner state, so
                  it is the first row rather than a blank the reader has to
                  interpret. `Select` cannot carry `""` as a value (Radix
                  treats the empty string as "no selection"), so it rides a
                  sentinel that is mapped back to `""` on the way out — the
                  wire shape the caller already stores is unchanged. */}
              {campaigns.length > 0 && (
                <Select
                  value={campaignFor(video.id) || NO_DEAL_VALUE}
                  onValueChange={(next) =>
                    onCampaign(video.id, next === NO_DEAL_VALUE ? "" : next)
                  }
                >
                  <SelectTrigger
                    aria-label={`UGC deal for ${label}`}
                    data-testid={`composer-videos-deal-${video.id}`}
                    className="relative h-8 min-h-8 w-[13rem] shrink-0 overflow-hidden pl-3 text-xs"
                    style={dealEdgeStyle(
                      campaigns.find((c) => c.id === campaignFor(video.id))
                        ?.color,
                    )}
                  >
                    {campaignFor(video.id) ? <DealEdge /> : null}
                    <SelectValue placeholder={NO_DEAL_LABEL}>
                      <DealOptionRow
                        compact
                        campaign={
                          campaigns.find(
                            (c) => c.id === campaignFor(video.id),
                          ) ?? null
                        }
                      />
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_DEAL_VALUE}>
                      <DealOptionRow compact campaign={null} />
                    </SelectItem>
                    {campaigns.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        <DealOptionRow
                          compact
                          campaign={c}
                          accountCount={accountCountFor?.(c.id) ?? null}
                        />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {/* Never down to zero: an empty list is a batch of nothing, which
                  is the state this step exists to make impossible. */}
              {videos.length > 1 && (
                <button
                  type="button"
                  onClick={() => onRemove(video.id)}
                  aria-label={`Take ${label} off the batch`}
                  data-testid={`composer-videos-remove-${video.id}`}
                  className="shrink-0 rounded-md p-1.5 text-themed-dim transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:text-[var(--color-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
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
