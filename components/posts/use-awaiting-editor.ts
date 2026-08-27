"use client";

/**
 * "Have these clips already gone to an editor?" — asked ONCE, for every surface
 * that has a send control.
 *
 * ═══ WHY IT IS A HOOK AND NOT A SECOND COPY IN EACH SURFACE ════════════════
 * Three surfaces put a hand-off control on screen and all three had to stop
 * offering it after the send (owner, 2026-08-27: *"right now im able to hit
 * send clips to editor multiple times, also make sure to change this in the
 * plannign flow too aswell as the slideout"*):
 *
 *   · the planner slide-out and `/editing`'s submit panel, through
 *     `components/posts/RawClipsArea.tsx`;
 *   · the Plan flow's clips step, which frames its own `UploadArea` rather than
 *     mounting `RawClipsArea` (`components/posts/composer/NewVideoComposer.tsx`).
 *
 * The answer is two server reads and a rail distinction; three hand-written
 * copies of it is three chances for one surface to keep taking uploads for a
 * job that has already left.
 *
 * ═══ ⚠️ WHY TWO READS, AND WHY `creativePhase` ALONE CANNOT ANSWER IT ══════
 * The two destinations are two different RAILS (lib/editor/send-clips-copy.ts):
 *
 *   · a NAMED org editor is `footageAction: "HAND_OFF"`, which flips the row to
 *     `EDITING` — visible on `GET /api/posts/[id]`, and `isOutAtEditor` already
 *     owns that predicate;
 *   · RIPPLE'S POOL raises an `EditRequest` and DELIBERATELY leaves the row's
 *     phase alone (`PATCH /api/posts/[id]` returns early on the pool branch, so
 *     the planner never claims a hand-off nobody is holding).
 *
 * So the pool rail is invisible to the post read, and the pool rail is exactly
 * the one the owner pressed repeatedly. `GET /api/posts/[id]/edit-request` is
 * the per-row read `PostEditRequestSection` already uses; reusing it is what
 * keeps the slide-out's two editing surfaces agreeing about one fact.
 *
 * ═══ FAIL OPEN, ON PURPOSE ═════════════════════════════════════════════════
 * An unreadable answer reports "not awaiting", which leaves the uploader and
 * the send control in place. That is safe because the SERVER is the thing that
 * actually stops the double charge: `createEditRequest` mints a deterministic
 * id from `clientKey` and returns the existing request as a duplicate, so a
 * second press reuses one debit. This hook removes the control; it is not what
 * protects the money.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import { isOutAtEditor } from "@/lib/posts/editor-hold";
import { shortDate } from "@/lib/editor/creator-request-state-meta";
import { RIPPLE_POOL_LABEL } from "@/lib/editor/send-clips-copy";

/** The row columns this hook reads. Same shape `RawClipsArea` already parses. */
export interface AwaitingPostRow {
  readonly creativePhase?: string | null;
  readonly videoId?: string | null;
  readonly editedVideoId?: string | null;
}

/** The two request states that mean "gone to an editor, not back yet". */
const LIVE_REQUEST_STATES: ReadonlySet<string> = new Set([
  "AVAILABLE",
  "CLAIMED",
]);

/** Pure, so the rule is testable without a fetch, a session or a database. */
export function isAwaitingEditor(
  post: AwaitingPostRow | null,
  request: Pick<CreatorRequestDto, "state"> | null,
): boolean {
  if (request && LIVE_REQUEST_STATES.has(request.state)) return true;
  return post !== null && isOutAtEditor(post);
}

export interface AwaitingEditorState {
  /** Still resolving. Callers render nothing rather than flashing a control. */
  readonly loading: boolean;
  readonly awaiting: boolean;
  /** Has somebody picked it up? A named hand-off is claimed by definition. */
  readonly claimed: boolean;
  readonly destinationName: string | null;
  readonly deadlineLabel: string | null;
  readonly creditsCharged: number;
  /**
   * `undefined` when there is nothing this creator may cancel: a claimed job
   * (the server's CAS refuses it) or the named-editor rail (no `EditRequest`
   * exists, and no creator-facing take-back has been ruled on).
   */
  readonly cancel: (() => void) | undefined;
  readonly cancelling: boolean;
  /** Re-read both answers. Callers use it after their own mutations. */
  readonly refresh: () => void;
  /**
   * The row itself, so a caller does not fetch `/api/posts/[id]` a SECOND time
   * to answer a second question about it (`RawClipsArea` needs
   * `hasFinalVideo`). `null` while loading and on an unreadable read.
   */
  readonly post: AwaitingPostRow | null;
}

export function useAwaitingEditor(
  postId: string | null | undefined,
  /** The assigned editor's name, for the named rail where no request exists. */
  fallbackDestination?: string | null,
): AwaitingEditorState {
  const [post, setPost] = useState<AwaitingPostRow | null>(null);
  const [request, setRequest] = useState<CreatorRequestDto | null>(null);
  const [loading, setLoading] = useState(Boolean(postId));
  const [cancelling, setCancelling] = useState(false);
  /**
   * ⚠️ A REF BESIDE THE STATE, AND BOTH ARE NEEDED. `setCancelling(true)` does
   * not change `cancelling` until the next render, so two clicks inside one
   * frame both read `false` and both reach `fetch`. The ref flips
   * synchronously. The state is what makes the button LOOK busy; this is what
   * makes it BE busy.
   */
  const cancelInFlight = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!postId) {
      setPost(null);
      setRequest(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const [row, req] = await Promise.all([
        fetch(`/api/posts/${postId}`)
          .then((r) => (r.ok ? (r.json() as Promise<AwaitingPostRow>) : null))
          .catch(() => null),
        fetch(`/api/posts/${postId}/edit-request`)
          .then((r) =>
            r.ok
              ? (r.json() as Promise<{ request?: CreatorRequestDto | null }>)
              : null,
          )
          .then((b) => b?.request ?? null)
          .catch(() => null),
      ]);
      if (cancelled) return;
      setPost(row);
      setRequest(req);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [postId, reloadKey]);

  const refresh = useCallback(() => setReloadKey((n) => n + 1), []);

  /**
   * ⚠️ THE EXISTING ROUTE, NOT A SECOND WAY TO CANCEL.
   * `DELETE /api/editing/requests/[id]` → `cancelEditRequestByCreator`, which
   * does the `status = AVAILABLE AND editorUserId IS NULL` CAS and then the
   * same idempotent refund the Q14 timeout sweep uses. A repeat press finds the
   * row already CANCELLED, the CAS matches nothing, the route answers 409 and
   * no second refund is issued. Nothing about money is decided here, which is
   * the whole reason this reuses it rather than adding a path beside it.
   */
  const runCancel = useCallback(async () => {
    if (!request || cancelling || cancelInFlight.current) return;
    cancelInFlight.current = true;
    setCancelling(true);
    try {
      await fetch(`/api/editing/requests/${request.id}`, { method: "DELETE" });
    } catch {
      /* the re-read below reports the truth either way */
    } finally {
      cancelInFlight.current = false;
      setCancelling(false);
      // Re-read rather than assume. If an editor claimed it a moment before the
      // press the server refused, and the card must stay awaiting.
      setReloadKey((n) => n + 1);
    }
  }, [request, cancelling]);

  const awaiting = isAwaitingEditor(post, request);
  const claimed = request ? request.state === "CLAIMED" : awaiting;

  return {
    loading,
    awaiting,
    claimed,
    destinationName: request
      ? (request.editor?.name ?? RIPPLE_POOL_LABEL)
      : (fallbackDestination ?? null),
    deadlineLabel:
      request?.state === "CLAIMED" && request.deliveryDeadlineAt
        ? `Due back ${shortDate(request.deliveryDeadlineAt)}`
        : request?.state === "AVAILABLE"
          ? `Offer expires ${shortDate(request.claimDeadlineAt)}`
          : null,
    creditsCharged: request?.creditsCharged ?? 0,
    cancel:
      request?.state === "AVAILABLE" ? () => void runCancel() : undefined,
    cancelling,
    refresh,
    post,
  };
}
