"use client";

/**
 * BatchSendToEditorPanel — "many at once", on the two surfaces that only ever
 * had "one at a time".
 *
 * Owner, 2026-08-20: *"on the editing page sending a new video should have 2
 * options, single video, or batch, get this from v2, it's already built, also
 * batch video sendign to editor should work too with clip to video matching"*.
 *
 * ── What was already built, and is therefore NOT re-built here ──────────────
 * The clip-to-video matching is `lib/planner/material-groups.ts` (#1400), the
 * screen that drives it is {@link BatchOrganiseScreen} (drag AND a per-row
 * `<select>`, because `dragstart` does not exist on touch), the whole-batch
 * refusal is `lib/planner/batch-handoff.ts` (#1403) and the per-item results
 * screen is {@link BatchResults}. This component owns NO rule: it is board
 * state, one gate call, one run call, and three screens.
 *
 * What it adds is the only thing that was missing — a way to run that board
 * OUTSIDE `NewVideoComposer`. The composer's batch loop is welded to its
 * schedule, campaign and account state; a send from the editing page or the
 * planner slide-out has none of those. The loop is
 * `lib/planner/batch-send-run.ts`.
 *
 * ── Ported from V2 WITHOUT the money ────────────────────────────────────────
 * V2's `evaluateBatchEditAssign` priced this batch in credits and disabled the
 * button on a balance (`batchEditCostNote`, `requiredCredits`,
 * `balanceCredits`, `creditMetered`, `trialEditsRemaining`). Main has no credit
 * system and is not getting one, so there is no total to quote and no sentence
 * to write. The gate is `resolveSendClipsAccess().allowed` — an assigned editor
 * — plus the ceilings in `batch-handoff.ts`. V2's `NO_REFERENCE_VIDEO` is gone
 * with it: main's reference video is optional.
 *
 * ⚠️ NO ASSIGNED EDITOR RENDERS NOTHING, the same choke point
 * `SendClipsToEditorButton` documents (owner 2026-08-21: *"make sure if theres
 * no editors assigned to creators htey dont see a place to submit clips for
 * videos to be edited across all surfaces"*). The caller shows the chooser only
 * when this component would render, so a creator with nobody assigned never
 * meets a "Many at once" card that leads to an empty box.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { Layers, Plus } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { uploadEditAssetFile } from "@/lib/upload/edit-asset-upload";
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import {
  BatchOrganiseScreen,
  stageBatchFiles,
  type StagedBatchFile,
} from "@/components/posts/composer/BatchOrganiseScreen";
import { BatchResults } from "@/components/posts/composer/BatchResults";
import {
  batchHandoffLabel,
  evaluateBatchHandoff,
  retryableHandoffRefs,
  type BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";
import {
  assignMaterial,
  dropMaterial,
  newMaterialVideo,
  removeMaterialVideo,
  videoLabel,
  MAX_MATERIAL_VIDEOS,
  type MaterialVideo,
} from "@/lib/planner/material-groups";
import {
  browserBatchSendDeps,
  runBatchSendToEditor,
  type BatchSendDeps,
  type BatchSendProgress,
} from "@/lib/planner/batch-send-run";

export interface BatchSendToEditorPanelProps {
  /** The post's `campaign.brandId`, for the org-scoped access answer. */
  readonly brandId?: string | null;
  /** The batch reached the editor (whole or in part) — refresh the queue. */
  readonly onSent: () => void;
  /** Leave the batch and go back to the single-video form. */
  readonly onCancel: () => void;
  /**
   * The transport seam, and the ONLY one. Production leaves it undefined and
   * gets {@link browserBatchSendDeps}; the visual harness and the tests replace
   * it whole. Same shape `BatchPlanPanel` exposes for `BatchRunDeps`, and for
   * the same reason: the states worth looking at are the ones a real network
   * cannot be asked to produce on demand.
   */
  readonly deps?: BatchSendDeps;
}

export function BatchSendToEditorPanel({
  brandId,
  onSent,
  onCancel,
  deps,
}: BatchSendToEditorPanelProps) {
  const access = useSendClipsAccess(brandId);

  const [material, setMaterial] = useState<readonly StagedBatchFile[]>([]);
  // ONE empty video to start: an organiser with no target is a tray with
  // nowhere to drop, and "+ Add another video" is the same one press either way.
  const [videos, setVideos] = useState<readonly MaterialVideo[]>(() => [
    newMaterialVideo([]),
  ]);
  /**
   * ⚠️ A REF, NOT STATE, AND THAT IS THE BUG THIS COMMENT EXISTS FOR.
   *
   * It was `useState` with the staging done INSIDE the updater. React invokes a
   * state updater twice under StrictMode, so every drop staged its files twice
   * and the tray filled with duplicate rows under duplicate keys — seen
   * rendered: four chosen files became nine. A key counter is not render state
   * (nothing displays it, and it must survive without a re-render), so it is a
   * ref and the staging is a plain effect-free call.
   */
  const nextKey = useRef(1);
  const [editorId, setEditorId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchSendProgress | null>(null);
  const [outcomes, setOutcomes] = useState<readonly BatchHandoffOutcome[] | null>(
    null,
  );

  const chosenEditor = editorId ?? access.defaultEditorUserId;

  /**
   * ⛳ THE GATE IS NULL WHILE THE ACCESS FETCH IS IN FLIGHT — fail closed.
   * `evaluateBatchHandoff` turns that into `GATE_UNKNOWN` with a sentence,
   * rather than a permissive control that 403s on press.
   */
  const offer = useMemo(
    () =>
      evaluateBatchHandoff(
        access.status === "loading"
          ? null
          : {
              allowed: access.allowed,
              remainingPostsToday: access.remainingPostsToday,
            },
        videos,
        material,
      ),
    [access, videos, material],
  );

  const addFiles = useCallback((files: readonly File[]) => {
    const { staged } = stageBatchFiles(files, nextKey.current);
    nextKey.current += files.length;
    setMaterial((cur) => [...cur, ...staged]);
  }, []);

  const removeFile = useCallback((storagePath: string) => {
    setMaterial((cur) => cur.filter((m) => m.storagePath !== storagePath));
    setVideos((cur) => dropMaterial(cur, storagePath));
  }, []);

  const run = useCallback(
    async (only?: readonly string[]) => {
      if (running) return;
      setRunning(true);
      setProgress(null);
      try {
        const results = await runBatchSendToEditor({
          videos,
          material,
          editorUserId: chosenEditor,
          only,
          deps:
            deps ??
            browserBatchSendDeps((postId, file) =>
              uploadEditAssetFile(postId, file),
            ),
          onProgress: setProgress,
        });
        // A retry re-runs ONLY the retryable failures, so its results REPLACE
        // those rows and leave every already-created row alone. Concatenating
        // would list video 3 twice.
        setOutcomes((prev) => {
          if (!prev) return results;
          const replaced = new Map(results.map((o) => [o.ref, o]));
          return prev.map((o) => replaced.get(o.ref) ?? o);
        });
        onSent();
      } finally {
        setRunning(false);
        setProgress(null);
      }
    },
    [running, videos, material, chosenEditor, onSent, deps],
  );

  // ── Screen ③: what happened to each one ───────────────────────────────────
  if (outcomes) {
    const labels = Object.fromEntries(
      videos.map((v, i) => [v.id, videoLabel(v, i)]),
    );
    return (
      <section className="mt-6" data-testid="batch-send-results">
        <BatchResults
          outcomes={outcomes}
          labels={labels}
          handsOff
          retrying={running}
          onRetry={() => void run(retryableHandoffRefs(outcomes))}
          onDone={onCancel}
        />
      </section>
    );
  }

  // ── Screen ②: the run ─────────────────────────────────────────────────────
  if (running) {
    const label = progress
      ? labelFor(videos, progress.ref)
      : "your first video";
    return (
      <section
        className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-6 text-center"
        data-testid="batch-send-running"
      >
        <RippleLoader className="mx-auto" />
        <p className="mt-3 text-body-sm text-themed">
          {progress?.phase === "upload" && progress.totalFiles
            ? `Uploading ${label}: file ${progress.file} of ${progress.totalFiles}`
            : progress?.phase === "handoff"
              ? `Sending ${label} to your editor`
              : `Creating ${label}`}
        </p>
        <p className="mt-1 text-caption text-themed-muted">
          Keep this page open until it finishes.
        </p>
      </section>
    );
  }

  // ── Screen ①: the organiser ───────────────────────────────────────────────
  const videoCount = videos.length;
  /**
   * ⛳ NOT `material.length === 0` — SEEN RENDERED, AND IT MATTERED.
   *
   * With four files in the tray and none of them yet dropped into a video, the
   * submit was live and read "Send 1 video to Maya". Pressing it would have
   * minted one empty planner row and handed the editor nothing, because every
   * item would be `handoffSkipped`. That outcome is legitimate on the PLAN
   * path — planning is what you do before you film, which is why
   * `batch-handoff.ts` deliberately stopped refusing an empty video — but this
   * panel is the SEND surface, reached from "send a new video to your editor",
   * and a send that sends nothing is not a batch, it is a mis-click.
   *
   * It stays a DISABLED control with a visible sentence, never a hidden one:
   * the creator has an editor and can fix this from where they stand.
   */
  const nothingAssigned = !videos.some((v) => v.materialPaths.length > 0);
  const blocked = offer.offered ? (offer.blocked?.detail ?? null) : offer.detail;
  const canSend = offer.offered && !offer.blocked && !nothingAssigned;

  return (
    <section className="mt-6" data-testid="batch-send-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-body-sm font-medium text-themed">
          <Layers className="h-4 w-4 text-themed-dim" aria-hidden="true" />
          Sort your clips into videos
        </h3>
        {access.editors.length > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="sr-only">Choose the editor</span>
            <select
              value={chosenEditor ?? ""}
              onChange={(e) => setEditorId(e.target.value)}
              data-testid="batch-send-editor-picker"
              className="min-h-8 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed"
            >
              {access.editors.map((e) => (
                <option key={e.userId} value={e.userId}>
                  {e.name ?? "Your editor"}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <p className="mt-1 text-caption leading-relaxed text-themed-muted">
        Drop everything in, then put each clip in the video it belongs to. Your
        editor gets one video per card, with only that card&apos;s clips on it.
      </p>

      <div className="mt-3">
        <BatchOrganiseScreen
          material={material}
          videos={videos}
          onAdd={addFiles}
          onRemove={removeFile}
          onAssign={(path, videoId) =>
            setVideos((cur) => assignMaterial(cur, path, videoId))
          }
          onNewVideo={() =>
            setVideos((cur) =>
              cur.length >= MAX_MATERIAL_VIDEOS ? cur : [...cur, newMaterialVideo(cur)],
            )
          }
          onRemoveVideo={(id) => setVideos((cur) => removeMaterialVideo(cur, id))}
          blocked={blocked}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!canSend}
          onClick={() => void run()}
          data-testid="batch-send-submit"
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {batchHandoffLabel(videoCount, access.editorName)}
        </Button>
        <button
          type="button"
          onClick={onCancel}
          className="relative min-h-11 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
        >
          Cancel
        </button>
      </div>
      {/* VISIBLE TEXT, never a tooltip — the defect this area has shipped
          twice (lib/editor/send-clips-copy.ts). `blocked` already prints inside
          the organiser; this covers the one refusal it cannot know about. */}
      {nothingAssigned && !blocked ? (
        <p className="mt-2 text-caption text-themed-muted">
          {material.length === 0
            ? "Add your clips above, then send them all in one press."
            : "Put at least one clip in a video. Anything left unassigned is not sent."}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The one-line mount: the opener, the panel behind it, and the no-editor guard.
 *
 * ⚠️ THE GUARD IS HERE AND NOT AT THE CALL SITE, deliberately — it is the same
 * choke-point argument `SendClipsToEditorButton` makes. Owner, 2026-08-21:
 * *"make sure if theres no editors assigned to creators htey dont see a place
 * to submit clips for videos to be edited across all surfaces"*. A caller that
 * has to remember `canSeeAutoEditingUi` is a caller that will eventually
 * forget, and the failure mode is invisible: a "Many at once" link that leads
 * to a box a creator can never use.
 *
 * The editing page does NOT use this — it has its own two-card chooser, which
 * is what the owner asked that surface for, and it already sits behind the same
 * guard one level up.
 */
export function BatchSendToEditorEntry({
  brandId,
  onSent,
}: {
  readonly brandId?: string | null;
  readonly onSent: () => void;
}) {
  const access = useSendClipsAccess(brandId);
  const [open, setOpen] = useState(false);

  // A one-tick flicker, not a state.
  if (access.status === "loading") return null;
  // ⛔ DELIBERATELY `hasAssignedEditor`, NOT `access.allowed` — the one
  // surface that did NOT widen on 2026-08-27.
  //
  // The batch rail is `footageAction: "HAND_OFF"` per row, and a hand-off to a
  // NAMED editor is free (the org employs them). Ripple's pool is not free: an
  // `EditRequest` costs 4 credits, charged in `createEditRequest`. Admitting
  // pool-eligible creators here would send N jobs to Ripple's editors for 0
  // credits while the single-post path charges 4 — the exact free-versus-paid
  // asymmetry this repo already shipped once through batch send-to-editors.
  //
  // Batch-to-pool is a real feature (N charges, one quote, one refund path)
  // and it is NOT this change. Until it exists, batch stays the org rail.
  if (!canSeeAutoEditingUi(access.hasAssignedEditor, access.autoEditingEnabled))
    return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="batch-send-open"
        className="relative mt-2 inline-flex min-h-11 items-center gap-1.5 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
      >
        <Layers className="h-3.5 w-3.5" aria-hidden="true" />
        Sending several? Send many at once
      </button>
    );
  }

  return (
    <BatchSendToEditorPanel
      brandId={brandId}
      onSent={onSent}
      onCancel={() => setOpen(false)}
    />
  );
}

function labelFor(videos: readonly MaterialVideo[], ref: string): string {
  const index = videos.findIndex((v) => v.id === ref);
  return index < 0 ? "this video" : videoLabel(videos[index], index);
}
