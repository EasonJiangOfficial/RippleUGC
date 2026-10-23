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
 *   - `PATCH  /api/editing/requests/[id]`       — send a delivered cut back;
 *   - `POST   /api/editing/requests/[id]/add-to-planner` — the Q12.6 return path.
 * The only new one is the READ (`GET /api/posts/[id]/edit-request`), because
 * "does this row have a request?" had no endpoint before.
 */
import { editorSubmitRefusal, type EditorSubmitRefusal } from "@/lib/editor/submit-refusal";
import { EditorSubmitRefusalNotice } from "@/components/posts/EditorSubmitRefusalNotice";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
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

export function PostEditRequestSection(props: PostEditRequestSectionProps) {
  return <PostEditRequestSectionBody key={props.postId} {...props} />;
}

function PostEditRequestSectionBody({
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
  /**
   * Bound to the raiser. A leader "view as" session must not get Keep /
   * Send-back buttons that the middleware will 403. Fetched here (not via
   * `useImpersonationStatus`) because that hook keys on `usePathname`, and this
   * section is mounted inside PlannerSlideout tests that stub `useRouter`
   * only.
   */
  const [impersonating, setImpersonating] = useState(false);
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
  const [videoCount, setVideoCount] = useState(1);
  /** The creator's directions for the editor (owner, 2026-08-08). */
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const editSubmitKeyRef = useRef<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitRefusal, setSubmitRefusal] = useState<EditorSubmitRefusal | null>(null);
  const submitLock = useRef(false);
  const submitBodyRef = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts/${postId}/edit-request`, { cache: "no-store" });
      if (!res.ok) return;
      const body = await safeJson<EditRequestResponse>(res);
      if (!mounted.current) return;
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

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/community/impersonate/status", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { impersonating?: unknown };
        if (!cancelled && data.impersonating === true) setImpersonating(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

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
    if (submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setError(null);
    try {
      if (!editSubmitKeyRef.current) {
        editSubmitKeyRef.current = crypto.randomUUID();
      }
      if (!submitBodyRef.current) submitBodyRef.current = JSON.stringify({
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
          videoCount,
          clientKey: editSubmitKeyRef.current,
        });
      const res = await fetch("/api/editing/requests", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: submitBodyRef.current,
      });
      if (!mounted.current) { if (res.ok) notifyCreditsChanged(); return; }
      if (!res.ok) {
        const refusal = editorSubmitRefusal(await safeJson(res));
        if (!mounted.current) return;
        setSubmitRefusal(refusal);
        if (refusal.buyCredits) {
          notifyCreditsChanged();
          void load();
        }
        if (refusal.discarded || refusal.invalidFiles) {
          const discarded = new Set<string>(JSON.parse(submitBodyRef.current!).storagePaths);
          setAssets((current) => current.filter((asset) => !discarded.has(asset.storagePath)));
          editSubmitKeyRef.current = null;
          submitBodyRef.current = null;
        }
        return;
      }
      // 4 `EDIT` credits, debited inside `createEditRequest`'s transaction.
      // Fired here and not before the `!res.ok` return above, because a 402
      // shortfall and a 403 plan refusal both spend nothing.
      notifyCreditsChanged();
      setSubmitRefusal(null);
      submitBodyRef.current = null;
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
      editSubmitKeyRef.current = null;
      await load();
    } catch {
      if (mounted.current) setSubmitRefusal(editorSubmitRefusal(null));
    } finally {
      submitLock.current = false;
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
      notifyCreditsChanged(); // the body literally names the refunded credits
      toast.success(
        body?.refundedCredits
          ? `Request withdrawn. ${body.refundedCredits} credits went back to your balance.`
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
   * ═══ THE LATE CHOICE REFUNDS, AND NOTHING TOLD THE READOUTS ═══════════════
   * ⬅️ FIXED 2026-09-06. Past the delivery deadline the creator picks re-pool
   * or refund (`components/editing/LateChoiceCard.tsx` → `POST
   * /api/editing/requests/[id]` → `repoolLateEditRequest` /
   * `refundLateEditRequest`). The refund branch toasts *"N credits went back to
   * your balance"* — and the card's only success callback was `load`, which
   * re-reads the REQUEST and nothing else. So the toast named a number that no
   * balance on screen moved to, until a hard reload. That is the same defect
   * class as the withdraw path above and the planner's deferred delete, both of
   * which announce; this was the last creator-driven refund that did not.
   *
   * ⚠️ IT FIRES ON RE-POOL TOO, AND THAT IS DELIBERATE. `onDone` does not say
   * which button was pressed, and a re-pool keeps the credits ON the job — so
   * this costs one `/api/credits/balance` GET that reports the same figure. A
   * re-read that confirms the server's number is the honest side of the trade;
   * the alternative is inferring the outcome from a callback that does not
   * carry it, and `useCountUp` snaps rather than animating when the value did
   * not move, so nothing flickers. Widening `LateChoiceCard`'s `onDone` to
   * carry the action would remove even that GET — see the report.
   */
  const handleLateChoiceDone = useCallback(() => {
    notifyCreditsChanged();
    void load();
  }, [load]);

  /**
   * Q12.6's return path, aimed at the row it came from.
   *
   * The campaign is this post's own — there is nothing for the creator to
   * choose, unlike the retired board where the planner row did not exist yet.
   * The server still re-authorizes it against `listPostableCampaigns`.
   */
  const handleAddDelivery = useCallback(async (deliveryIndex = 0) => {
    if (!request || !campaignId || busy) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/editing/requests/${request.id}/add-to-planner`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(deliveryIndex === 0 ? { campaignId } : { campaignId, deliveryIndex }),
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

  const handleRequestRevision = useCallback(
    async (note: string) => {
      if (!request || busy) return;
      setBusy(true);
      try {
        const res = await fetch(`/api/editing/requests/${request.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note }),
        });
        const body = await safeJson<{ error?: string }>(res);
        if (!res.ok) {
          toast.error(body?.error ?? "Couldn't send that back to the editor.");
          return;
        }
        toast.success("Sent back to your editor with your notes.");
        await load();
      } catch {
        toast.error("Couldn't send that back to the editor.");
      } finally {
        setBusy(false);
      }
    },
    [busy, load, request, toast],
  );

  const handleBuyCredits = useCallback(async () => {
    // `/pricing` sells SUBSCRIPTIONS — it could never add credits to a PRO/MAX
    // subscriber, so this goes to /credits, which shows the balance, the
    // prices and every pack this runtime can sell.
    //
    // ⛔ THE PREMISE THIS COMMENT USED TO CARRY WAS FALSE, and it is why QA
    // journey-01 shipped: it said a PRO/MAX subscriber is "the only creator
    // who ever sees this button". A funded TRIAL resolves to MAX, IS
    // credit-metered, spends real credits and can be short of the 4 an edit
    // costs — so it sees this button too, and cannot be sold a pack. Where
    // that refusal goes is decided ONCE, inside `startCreditTopup`, which
    // sends the trial to `/pricing/decide` instead of toasting "Your plan
    // doesn't use credits." at somebody who was just told they are 3.5 short.
    const res = await startCreditTopup("create");
    if (!res.ok) toast.error(res.error);
  }, [toast]);

  // Nothing renders until the gate lands: a plan-ineligible creator must never
  // see an editing affordance flash before the gate says no.
  if (!loaded || !gate) return null;

  // ⛳ EVERY TIER GETS THE SECTION. A `if (isEditingSurfaceHiddenForPlan(gate.plan))
  // return null;` used to sit here and delete the whole section for LITE (owner,
  // 2026-08-08: LITE's flow must "not include the auto editing part"). REVERSED
  // by the owner on 2026-08-15: *"make sure lite auto-editing in any of the flows
  // is greyed out and shows that they need to upgrade and allows them to skip
  // it"*. `PostEditRequestPanel` already renders the `PLAN_NOT_ELIGIBLE` refusal
  // card with a "See plans" link for FREE and lapsed trials; LITE now gets the
  // same one instead of a silently missing section. The predicate answers false
  // for every plan now anyway (lib/editor/editing-surface.ts), so the guard was
  // dead as well as wrong.
  //
  // ⚠️ PRESENTATION ONLY. `POST /api/editing/requests` still 403s LITE — the
  // panel's Send control is refused, not enabled, and the slideout closes and
  // saves exactly as it does for a creator who never opens this section.

  return (
    <>
    {submitRefusal && <EditorSubmitRefusalNotice refusal={submitRefusal} onBuyCredits={handleBuyCredits} />}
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
      videoCount={videoCount}
      onVideoCountChange={setVideoCount}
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
      canMutate={!impersonating}
      onWithdraw={handleWithdraw}
      onAddDelivery={handleAddDelivery}
      onLateChoiceDone={handleLateChoiceDone}
      onRequestRevision={handleRequestRevision}
      onBuyCredits={handleBuyCredits}
    />
    </>
  );
}
