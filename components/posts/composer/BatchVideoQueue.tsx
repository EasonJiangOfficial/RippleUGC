"use client";

/**
 * BatchVideoQueue — the POST path's batch step body: many FINISHED videos, one
 * per post, spaced out on a schedule.
 *
 * Owner, 2026-08-20: *"when I hit post or plan there should be a single video
 * or batch video option just like v2"*. This is the screen behind "Many at
 * once" on the Post path, and it is the counterpart to
 * `BatchOrganiseScreen` on the Plan path.
 *
 * ── Why there is NO organiser here ──────────────────────────────────────────
 * The organiser answers "which clips belong to which video". On this path each
 * file IS a finished video, so every group would hold exactly one file and the
 * board would be a grouping UI with nothing to group. V2 drew the same line and
 * said so in `BatchOrganiseScreen`'s own docblock: the organiser is the BULK
 * PLAN option, *"the single plan vid should obviouslly just get materials for
 * that one video"*. What this path needs instead is the one thing a pile of
 * finished videos does need: when each of them goes out.
 *
 * ── Files upload AS THEY ARE PICKED, unlike the Plan batch ─────────────────
 * `uploadVideoFile` mints a `Video` row and needs no post, so there is nothing
 * to wait for; the creator gets real progress while they finish choosing. The
 * Plan batch cannot do this — `POST /api/posts/[id]/edit-assets` needs a post
 * that does not exist yet — which is why its files sit in the browser instead.
 * The whole-batch gate still runs BEFORE a single post is created either way.
 *
 * ── ⛳ A FILE IS BOUND TO A VIDEO, NOT TO A POSITION ───────────────────────
 * Owner, 2026-08-23: *"you can upload final video files to the flow but you
 * cant assign it to the video"* and *"it shouldnt go by order"*.
 *
 * Every item here already carried the id of the video it fills (`key` IS the
 * `videos` step's board id) — but that binding was decided purely by the order
 * the browser handed the files over, and NOTHING on this screen showed it. A
 * multi-select drop has an order the creator neither chooses nor sees, so the
 * wrong cut published to the wrong slot, on the wrong date, under the wrong UGC
 * deal, silently.
 *
 * The fix is one control and one line of context per row: a picker naming the
 * video this file fills, and that video's schedule and deal underneath it. The
 * binding is now readable BEFORE Continue, which is the only place it can be
 * checked.
 *
 * ⛳ ORDER IS THE DEFAULT, NEVER THE RULE. Dropping N files for N empty videos
 * still fills them in order in one action — the common case costs zero extra
 * clicks. The picker is the override for when that guess is wrong.
 *
 * ⚠️ RE-PICKING SWAPS, IT DOES NOT DISPLACE. Two files can never claim one
 * video (`batchVideos` looks its file up by video id, so a duplicate would make
 * one file invisible), and a file must never be silently orphaned. Sending
 * file A to a video that already holds file B therefore hands B A's old slot.
 *
 * ⚠️ The retired spinner idiom is banned repo-wide (a guard scans every source
 * file for the literal, comments included). Progress here is a real bar and the
 * busy state is `RippleLoader`.
 * ⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to ZERO CSS, silently.
 */
import { useCallback, useRef, useState, type DragEvent } from "react";
import { AlertTriangle, Check, Film, UploadCloud, X } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { ApprovalDefaultSettingsLink } from "@/components/posts/ApprovalDefaultSettingsLink";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { formatBytes } from "@/lib/editing/edit-assets";
import { MAX_BATCH_HANDOFF_ITEMS } from "@/lib/planner/material-groups";

/** One finished video on its way to becoming one post. */
export interface BatchQueueItem {
  /** Client-local, stable for the life of the batch. */
  readonly key: string;
  readonly filename: string;
  readonly sizeBytes: number;
  /** The minted `Video` row, once the upload has landed. */
  readonly videoId: string | null;
  /** 0-100 while uploading, null when it is not. */
  readonly progress: number | null;
  /** The upload's own refusal, in the server's words. */
  readonly error: string | null;
  /** When this one publishes, already formatted. Null before a start time. */
  readonly goesOut: string | null;
}

/** A translucent fill that actually compiles on Tailwind 3.4.19. */
function tint(token: string, percent: number): string {
  return `color-mix(in srgb, var(${token}) ${percent}%, transparent)`;
}

/** One video on the `videos` step's list — what a file can be bound TO. */
export interface BatchQueueSlot {
  /** The board video id. Matches `BatchQueueItem.key` when it holds a file. */
  readonly id: string;
  /** Its name, or the "Video N" fallback. Already resolved by the composer. */
  readonly label: string;
  /** Its UGC deal's name, or null when it has none. */
  readonly dealName: string | null;
  readonly creatorRequireApproval: boolean;
  readonly approvalRequiredByBrand: boolean;
}

export interface BatchVideoQueueProps {
  readonly items: readonly BatchQueueItem[];
  /** Every video on the list, in list order. */
  readonly videos: readonly BatchQueueSlot[];
  readonly onAdd: (files: readonly File[]) => void;
  readonly onRemove: (key: string) => void;
  /** Bind this file to that video instead. Swaps when the target is taken. */
  readonly onAssign: (key: string, videoId: string) => void;
  readonly onRequireApproval: (videoId: string, value: boolean) => void;
  /**
   * The whole-batch refusal, worded by `lib/planner/batch-handoff.ts`.
   * Rendered as VISIBLE text next to the control it blocks, never a tooltip.
   */
  readonly blocked: string | null;
}

export function BatchVideoQueue({
  items,
  videos,
  onAdd,
  onRemove,
  onAssign,
  onRequireApproval,
  blocked,
}: BatchVideoQueueProps) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const addFiles = useCallback(
    (list: FileList | null) => {
      if (!list || list.length === 0) return;
      onAdd(Array.from(list));
    },
    [onAdd],
  );

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  };

  const full = items.length >= MAX_BATCH_HANDOFF_ITEMS;

  return (
    <div className="space-y-4" data-testid="batch-video-queue">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        style={
          dragging ? { backgroundColor: tint("--color-primary", 6) } : undefined
        }
        className={`rounded-2xl border border-dashed px-4 py-6 text-center transition-colors ${
          dragging ? "border-[var(--color-primary)]" : "border-themed"
        }`}
      >
        <UploadCloud className="mx-auto h-6 w-6 text-themed-dim" aria-hidden />
        <p className="mt-2 text-sm font-medium text-themed">
          Drop your finished videos here
        </p>
        <p className="mt-0.5 text-xs text-themed-dim">
          One post per file, up to {MAX_BATCH_HANDOFF_ITEMS} in a batch. MP4 or
          MOV. They fill your videos in order, change any of them below.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-3"
          disabled={full}
          onClick={() => inputRef.current?.click()}
        >
          Choose videos
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept="video/*"
          className="hidden"
          data-testid="batch-video-input"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {items.length > 0 && (
        <ul className="rounded-xl border border-themed">
          {/* ⛳ IN LIST ORDER, NOT UPLOAD ORDER. Once a file can be re-pointed
              the queue's own order is the order the browser handed the files
              over, which is exactly the thing the creator was never able to see
              or control. The list is what they DID choose, so the list is what
              this reads. */}
          {[...items]
            .sort(
              (a, b) =>
                videos.findIndex((v) => v.id === a.key) -
                videos.findIndex((v) => v.id === b.key),
            )
            .map((item) => {
            const slot = videos.findIndex((v) => v.id === item.key);
            const bound = slot < 0 ? null : videos[slot]!;
            return (
            <li
              key={item.key}
              data-testid={`batch-queue-${item.key}`}
              className="border-b border-themed px-3 py-2.5 last:border-b-0"
            >
              <div className="flex flex-wrap items-center gap-2">
                {/* THE VIDEO'S PLACE ON THE LIST, not this row's place in the
                    queue. Once a file can be re-pointed the two differ, and the
                    queue's own index would be a number that means nothing. */}
                <span className="w-5 shrink-0 text-xs tabular-nums text-themed-dim">
                  {slot < 0 ? "" : slot + 1}
                </span>
                {item.error ? (
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]"
                    aria-hidden
                  />
                ) : item.videoId ? (
                  <Check
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
                    aria-hidden
                  />
                ) : (
                  <Film
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]"
                    aria-hidden
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-themed">
                  {item.filename}
                </span>
                <span className="hidden shrink-0 text-xs tabular-nums text-themed-dim sm:inline">
                  {formatBytes(item.sizeBytes)}
                </span>
                {/* ⛳ THE BINDING, AS A CONTROL. Reads "this file is Video 2",
                    and changing it is one press — no drag, no re-drop, no
                    re-upload. A picker rather than drag-to-reorder because the
                    rows are already dense, drag has no keyboard story, and
                    "which video is this" is a choice from a named list, which
                    is what a select is for. */}
                {bound && (
                  <select
                    value={item.key}
                    onChange={(e) => onAssign(item.key, e.target.value)}
                    aria-label={`Which video is ${item.filename}?`}
                    data-testid={`batch-queue-assign-${item.key}`}
                    className="min-h-8 max-w-[12rem] shrink-0 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed"
                  >
                    {videos.map((v, n) => (
                      <option key={v.id} value={v.id}>
                        {n + 1}. {v.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => onRemove(item.key)}
                  aria-label={`Remove ${item.filename}`}
                  className="shrink-0 rounded-md p-1 text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {item.progress !== null && (
                <div className="mt-2 space-y-1.5 pl-7">
                  <span className="flex items-center gap-2 text-xs text-themed-muted">
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Uploading"
                      size={12}
                    />
                    Uploading {Math.round(item.progress)}%
                  </span>
                  <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
                    <div
                      className="h-full rounded-full bg-[var(--color-primary)] transition-all"
                      style={{
                        width: `${Math.min(100, Math.max(0, item.progress))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {item.error && (
                <p className="mt-1 pl-7 text-xs text-[var(--color-danger)]">
                  {item.error}
                </p>
              )}

              {/* WHEN IT GOES OUT, on the row it belongs to. A batch whose
                  spacing you can only read as a start time and a gap is a
                  batch you have to do arithmetic on before you trust it. */}
              {/* ⛳ THE WHOLE BINDING ON ONE LINE — which video, when it goes
                  out, and whose deal it lands on. Those are the three things a
                  mis-bound file gets wrong, so they are the three things that
                  have to be checkable without leaving this step. */}
              {!item.error && (bound || item.goesOut) && (
                <p
                  data-testid={`batch-queue-when-${item.key}`}
                  className="mt-1 pl-7 text-xs text-themed-dim"
                >
                  {[
                    bound ? bound.label : null,
                    item.goesOut ? `goes out ${item.goesOut}` : null,
                    bound?.dealName ?? null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
              {bound && (
                <Toggle
                  checked={bound.approvalRequiredByBrand || bound.creatorRequireApproval}
                  onChange={(value) => onRequireApproval(bound.id, value)}
                  disabled={bound.approvalRequiredByBrand}
                  tone="blue"
                  size="sm"
                  className="mt-2 rounded-xl border border-themed px-3 py-2.5 !mx-0"
                  testId={`composer-require-approval-${bound.id}`}
                  label={bound.approvalRequiredByBrand ? "Approval required by brand" : "Require approval before publishing"}
                />
              )}
              {bound && !bound.approvalRequiredByBrand && (
                <ApprovalDefaultSettingsLink className="ml-3 mt-1 block" />
              )}
            </li>
            );
          })}
        </ul>
      )}

      {full && (
        <p className="text-xs text-themed-dim">
          One batch carries at most {MAX_BATCH_HANDOFF_ITEMS} videos. Send the
          rest as a second batch.
        </p>
      )}

      {/* ⛳ ONE SENTENCE FOR THE WHOLE BATCH — see BatchOrganiseScreen. */}
      {blocked && (
        <p
          role="status"
          data-testid="batch-queue-blocked"
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] px-3 py-2 text-xs text-themed"
          style={{ backgroundColor: "color-mix(in srgb, var(--color-warning) 10%, transparent)" }}
        >
          {blocked}
        </p>
      )}
    </div>
  );
}
