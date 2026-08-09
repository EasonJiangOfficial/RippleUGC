"use client";

/**
 * THE PLANNER ROW'S EDITING SECTION — transport only.
 *
 * Owner, 2026-08-08: *"editing shouldnt be it's own page. this should be built
 * into the plan post flow and also the auto poster slideout when I click on a
 * row."* This is the slideout half of that. The Plan path half is
 * `ComposerAssetsStep`, which this deliberately REUSES rather than re-drawing.
 *
 * ═══ WHY THE SLIDEOUT ONLY GAINS ONE TAG ═══════════════════════════════════
 * `components/posts/PlannerSlideout.tsx` is 4,700 lines and carried, verbatim,
 * *"deliberately untouched"* for the whole life of the standalone board. The
 * 2026-08-08 decision retires that constraint, but not the caution behind it:
 * every fetch, every piece of state and every pixel of this feature lives HERE
 * and in `components/editing/PostEditRequestPanel.tsx`, so the slideout's own
 * diff is a single mounted component.
 *
 * ═══ NO NEW WRITE ENDPOINTS ════════════════════════════════════════════════
 * Everything below is an EXISTING creator route:
 *   - `POST   /api/editing/requests/upload-url` — presign (via the shared
 *     client handshake in lib/editor/ingredient-upload-client.ts);
 *   - `POST   /api/editing/requests`            — create, with `scheduledPostId`
 *     set to this row, which is what makes `addDeliveredEditToPlanner` attach
 *     the finished cut to THIS post instead of minting a second planner row;
 *   - `DELETE /api/editing/requests/[id]`       — withdraw + refund;
 *   - `POST   /api/editing/requests/[id]/add-to-planner` — the Q12.6 return path.
 * The only new one is the READ (`GET /api/posts/[id]/edit-request`), because
 * "does this row have a request?" had no endpoint before.
 */
import { useCallback, useEffect, useState } from "react";
import { PostEditRequestPanel } from "@/components/editing/PostEditRequestPanel";
import { startCreditTopup } from "@/components/credits/start-topup";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  discardStagedIngredients,
  stageIngredientFiles,
  type StagedIngredient,
} from "@/lib/editor/ingredient-upload-client";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import { isEditingSurfaceHiddenForPlan } from "@/lib/editor/editing-surface";
import type {
  CreatorRequestDto,
  EditRequestGateDto,
} from "@/components/editing/edit-request-dto";

export interface PostEditRequestSectionProps {
  readonly postId: string;
  /** This row's campaign — the delivered cut is attached through it. */
  readonly campaignId: string | null;
  /**
   * The row's ATTACHED REFERENCE VIDEO. Q12.3 makes it a hard precondition:
   * `EditRequest.referenceVideoId` is NOT NULL with a non-blank CHECK, so a
   * request cannot be persisted without one. It is passed in rather than
   * re-fetched because the slideout already owns it (and re-renders the moment
   * the creator attaches one through the inspiration picker directly above).
   */
  readonly referenceVideoId: string | null;
  readonly referenceVideoType: string | null;
  readonly referenceVideoSnapshot: unknown;
  /** The row's caption, carried into the brief so the editor has the context. */
  readonly caption: string | null;
  /** A row that already carries a video cannot be overwritten by a delivery. */
  readonly postHasVideo: boolean;
  /** FALSE once the post is PUBLISHING/PUBLISHED — see the panel's prop. */
  readonly canRaiseRequest?: boolean;
  /** Called after the delivered cut lands on this row, so the caller refetches. */
  readonly onPostUpdated?: () => void;
}

interface EditRequestResponse {
  gate?: EditRequestGateDto;
  request?: CreatorRequestDto | null;
}

export function PostEditRequestSection({
  postId,
  campaignId,
  referenceVideoId,
  referenceVideoType,
  referenceVideoSnapshot,
  caption,
  postHasVideo,
  canRaiseRequest = true,
  onPostUpdated,
}: PostEditRequestSectionProps) {
  const toast = useToast();
  const hasReferenceVideo = Boolean(referenceVideoId?.trim());
  const [gate, setGate] = useState<EditRequestGateDto | null>(null);
  const [request, setRequest] = useState<CreatorRequestDto | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [assets, setAssets] = useState<StagedIngredient[]>([]);
  /**
   * ⚠️ ON BY DEFAULT HERE, AND OFF BY DEFAULT IN THE COMPOSER. Not an
   * inconsistency — the two surfaces are entered differently.
   *
   * "Auto-editing" is the owner's name for the HUMAN editing service
   * (2026-08-08: *"auto editing is human editing… the editor is doing it for
   * them"*). In the New-video composer the creator WALKS onto the assets step
   * and nothing they did asked for a paid editor job, so it starts off. Here
   * they got in by pressing a button that literally says "Send this to an
   * editor" — the opt-in has already happened, and starting it off would
   * present them with a disabled uploader for a decision they just made.
   * Turning it off is still possible and still means "no editor".
   */
  const [autoEdit, setAutoEdit] = useState(true);
  /** The creator's directions for the editor (owner, 2026-08-08). */
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts/${postId}/edit-request`);
      if (!res.ok) return;
      const body = await safeJson<EditRequestResponse>(res);
      if (body?.gate) setGate(body.gate);
      setRequest(body?.request ?? null);
    } catch {
      // Silent. A failed read leaves the section in its loading shape, which
      // offers nothing and blocks nothing — the rest of the slideout is
      // unaffected, which is the whole point of it being one mounted tag.
    } finally {
      setLoaded(true);
    }
  }, [postId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePickFiles = useCallback(
    async (files: FileList) => {
      setError(null);
      setUploading(true);
      try {
        const res = await stageIngredientFiles(files, assets, {
          max: MAX_INGREDIENTS_PER_REQUEST,
          onStaged: setAssets,
        });
        setAssets(res.staged);
        setError(res.error);
      } finally {
        setUploading(false);
      }
    },
    [assets],
  );

  const handleRemoveAsset = useCallback((storagePath: string) => {
    setAssets((prev) => prev.filter((a) => a.storagePath !== storagePath));
    setError(null);
    void discardStagedIngredients([storagePath]);
  }, []);

  /**
   * Create the request for THIS row.
   *
   * `scheduledPostId` is the whole difference from the retired board's submit:
   * the planner row already exists (it is the post being looked at), so the
   * request points at it and the delivery comes back to it. The server
   * re-proves ownership of that id and DROPS the link rather than refusing if
   * it does not hold — a stale id must never fail a paid action.
   */
  const handleSubmit = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/editing/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referenceVideoId: referenceVideoId?.trim(),
          referenceVideoType: referenceVideoType ?? null,
          referenceVideoSnapshot: referenceVideoSnapshot ?? null,
          campaignId: campaignId || null,
          caption: caption || null,
          // Trimmed to null so an untouched box does not store an empty string
          // the editor board would render as a blank note block.
          notes: notes.trim() || null,
          storagePaths: assets.map((a) => a.storagePath),
          scheduledPostId: postId,
          autoEdit,
        }),
      });
      if (!res.ok) {
        const body = await safeJson<{ error?: string }>(res);
        setError(body?.error ?? "That request couldn't be sent.");
        return;
      }
      setAssets([]);
      setNotes("");
      // Back to the entry-point default, not to false: this section stays
      // mounted, and the next "Send it to an editor again" is the same decision
      // made again.
      setAutoEdit(true);
      // ONE sentence. The old pair distinguished "queued for an automatic first
      // pass" from "your editor cuts it by hand" — two descriptions of the same
      // product in the owner's vocabulary.
      toast.success("Your material is with the editors.");
      await load();
    } catch {
      setError("Couldn't reach the editing marketplace. Try again.");
    } finally {
      setSubmitting(false);
    }
  }, [
    assets,
    autoEdit,
    campaignId,
    caption,
    load,
    notes,
    postId,
    referenceVideoId,
    referenceVideoSnapshot,
    referenceVideoType,
    submitting,
    toast,
  ]);

  const handleWithdraw = useCallback(async () => {
    if (!request || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/editing/requests/${request.id}`, {
        method: "DELETE",
      });
      const body = await safeJson<{ error?: string; refundedCredits?: number }>(res);
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't withdraw that request.");
        return;
      }
      toast.success(
        body?.refundedCredits
          ? `Request withdrawn — ${body.refundedCredits} credits went back to your balance.`
          : "Request withdrawn.",
      );
      await load();
    } catch {
      toast.error("Couldn't withdraw that request.");
    } finally {
      setBusy(false);
    }
  }, [busy, load, request, toast]);

  /**
   * Q12.6's return path, aimed at the row it came from.
   *
   * The campaign is this post's own — there is nothing for the creator to
   * choose, unlike the retired board where the planner row did not exist yet.
   * The server still re-authorizes it against `listPostableCampaigns`.
   */
  const handleAddDelivery = useCallback(async () => {
    if (!request || !campaignId || busy) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/editing/requests/${request.id}/add-to-planner`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ campaignId }),
        },
      );
      const body = await safeJson<{ error?: string }>(res);
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't put that cut on this post.");
        return;
      }
      toast.success("The editor's cut is on this post.");
      await load();
      onPostUpdated?.();
    } catch {
      toast.error("Couldn't put that cut on this post.");
    } finally {
      setBusy(false);
    }
  }, [busy, campaignId, load, onPostUpdated, request, toast]);

  const handleBuyCredits = useCallback(async () => {
    // `/pricing` sells SUBSCRIPTIONS — it could never add credits to a creator
    // who is already on PRO/MAX, which is the only creator who ever sees this
    // button. Straight to the credit-pack Checkout, returning to the planner.
    const res = await startCreditTopup("create");
    if (!res.ok) toast.error(res.error);
  }, [toast]);

  // Nothing renders until the gate lands: a plan-ineligible creator must never
  // see an editing affordance flash before the gate says no.
  if (!loaded || !gate) return null;

  // ⛳ LITE HAS NO EDITING SECTION AT ALL (owner, 2026-08-08: LITE's flow must
  // "not include the auto editing part"). ABSENT, not refused — the same rule
  // the composer applies by dropping its `assets` step, and applied here so the
  // two surfaces cannot diverge.
  //
  // ⚠️ THIS IS NARROWER THAN `!gate.planEligible`, DELIBERATELY. `planEligible`
  // is also false for FREE and for a lapsed trial, and those creators MUST keep
  // the `PLAN_NOT_ELIGIBLE` refusal the panel already renders: their stored plan
  // is still MAX, they had editing yesterday, and the refusal is the only thing
  // that says why it stopped. `isEditingSurfaceHiddenForPlan` is LITE-only for
  // exactly that reason — read lib/editor/editing-surface.ts before widening it.
  //
  // Keyed off `gate.plan`, which is the server-resolved EFFECTIVE plan, so a
  // trialing creator (stored LITE is impossible today, but stored FREE resolving
  // to MAX is not) is judged on what they actually are.
  if (isEditingSurfaceHiddenForPlan(gate.plan)) return null;

  return (
    <PostEditRequestPanel
      gate={gate}
      request={request}
      postId={postId}
      campaignId={campaignId}
      hasReferenceVideo={hasReferenceVideo}
      postHasVideo={postHasVideo}
      canRaiseRequest={canRaiseRequest}
      assets={assets}
      autoEdit={autoEdit}
      notes={notes}
      uploading={uploading}
      submitting={submitting}
      error={error}
      onPickFiles={handlePickFiles}
      onRemoveAsset={handleRemoveAsset}
      onToggleAutoEdit={setAutoEdit}
      onNotesChange={setNotes}
      onSubmit={handleSubmit}
      busy={busy}
      onWithdraw={handleWithdraw}
      onAddDelivery={handleAddDelivery}
      onBuyCredits={handleBuyCredits}
    />
  );
}
