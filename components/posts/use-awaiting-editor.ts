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
 *   · a NAMED org editor is `footageAction: "HAND_OFF"`, which stamps the job
 *     clocks (and moves the card to Editing) — visible on `GET /api/posts/[id]`,
 *     and `isOutAtEditor` already owns that predicate;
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
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import {
  EDIT_REQUEST_OPEN_STATUSES,
  isOutAtEditor,
} from "@/lib/posts/editor-hold";
import { shortDate } from "@/lib/editor/creator-request-state-meta";
import { RIPPLE_POOL_LABEL } from "@/lib/editor/send-clips-copy";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";

/** The row columns this hook reads. Same shape `RawClipsArea` already parses. */
export interface AwaitingPostRow {
  readonly creativePhase?: string | null;
  readonly editClaimDueAt?: string | null;
  readonly editDeliveryDueAt?: string | null;
  readonly videoId?: string | null;
  readonly editedVideoId?: string | null;
}

/**
 * The two request states that mean "gone to an editor, not back yet".
 *
 * ⛳ THE SHARED CONSTANT, not a third hand-written copy. It used to be a local
 * `new Set(["AVAILABLE", "CLAIMED"])` alongside `LIVE_EDIT_REQUEST_STATUSES`
 * in lib/editor/requests.ts and `EDIT_REQUEST_OPEN_STATUSES` in
 * lib/posts/editor-hold.ts — and since the last of those became a PUBLISH
 * decision (reason 3 of the hold), a drift between them would let the card say
 * "nothing is in flight" about a post the worker is refusing to publish. This
 * file already imported `isOutAtEditor` from that module, so it costs nothing.
 */
const LIVE_REQUEST_STATES: ReadonlySet<string> = new Set(
  EDIT_REQUEST_OPEN_STATUSES,
);

/**
 * The pool request came back and the creator has not accepted or rejected the
 * cut yet. NOT "awaiting" (the video has arrived) and NOT "nothing happened"
 * (a job ran and 4 credits were spent), which is why it is its own answer.
 *
 * ⚠️ IT IS THE STATE THE OWNER WAS STANDING IN. Their post's request was
 * DELIVERED, so `isAwaitingEditor` said false, the raw-clips section drew its
 * uploader and its send button again, and every further press hashed to the
 * same finished request and was reported as a success that charged nothing and
 * created nothing. The server refuses that press now
 * (`REQUEST_ALREADY_FINISHED`); this is the half that stops OFFERING it.
 */
export function isFinishedByEditor(
  request: Pick<CreatorRequestDto, "state"> | null,
): boolean {
  return request?.state === "DELIVERED";
}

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
  /** Post id whose completed reads produced `post` and `awaiting`. */
  readonly resolvedPostId: string | null;
  readonly awaiting: boolean;
  /**
   * The editor's cut is BACK and undecided. A surface that offers "send these
   * clips" must not render at all in this state: the job is finished, the
   * server refuses a second one, and the accept-or-reject decision lives in the
   * final-video section. See {@link isFinishedByEditor}.
   */
  readonly finished: boolean;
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

/**
 * ═══ HOW A SEND GETS BACK TO THE CARD THAT HAS TO CHANGE ═══════════════════
 *
 * The state above lives in the CARD (`RawClipsArea`, the composer's clips
 * step). The send control lives OUTSIDE it: both surfaces pass
 * `SendClipsToEditorButton` in as `children`, so a successful send had no path
 * back to `refresh()` and nothing re-read. The section kept showing the
 * uploader and the send button until the creator reloaded the page by hand,
 * which is exactly the "I can hit send clips to editor multiple times" the
 * owner reported a second time after the first fix.
 *
 * ⚠️ IT IS A CONTEXT RATHER THAN A PROP BECAUSE THE TWO SURFACES ARE SHAPED
 * DIFFERENTLY. `RawClipsArea` owns its own hook and its own children; the Plan
 * flow frames its own `UploadArea` and holds the hook several hundred lines up
 * in `NewVideoComposer`. A prop would have to be threaded by hand through both,
 * and the surface that got missed is the one the owner would find. A provider
 * either side of the button covers both with the same three lines, and the
 * default no-op means a caller that mounts the button with no card around it
 * (the planner table row) still works untouched.
 */
const AwaitingEditorRefreshContext = createContext<(() => void) | null>(null);

export const AwaitingEditorRefreshProvider = AwaitingEditorRefreshContext.Provider;

/** No-op when there is no card to re-read. Module scope: a stable identity. */
const NO_REFRESH = () => {};

/** The enclosing card's `refresh`, for a control that just mutated the job. */
export function useAwaitingEditorRefresh(): () => void {
  return useContext(AwaitingEditorRefreshContext) ?? NO_REFRESH;
}

export function useAwaitingEditor(
  postId: string | null | undefined,
  /** The assigned editor's name, for the named rail where no request exists. */
  fallbackDestination?: string | null,
): AwaitingEditorState {
  const [post, setPost] = useState<AwaitingPostRow | null>(null);
  const [request, setRequest] = useState<CreatorRequestDto | null>(null);
  const [loading, setLoading] = useState(Boolean(postId));
  const [resolvedPostId, setResolvedPostId] = useState<string | null>(null);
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
      setResolvedPostId(null);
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
      setResolvedPostId(postId);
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
      const res = await fetch(`/api/editing/requests/${request.id}`, {
        method: "DELETE",
      });
      // ⛳ ONLY ON SUCCESS (2026-09-06). Withdrawing refunds the EDIT credits, so
      // the readouts must catch up — but the server REFUSES this when an editor
      // claimed the request a moment before the press, and announcing then would
      // make every rail re-fetch for a balance that never moved. The re-read
      // below still reports the truth either way; this only adds the money half.
      if (res.ok) notifyCreditsChanged();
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
    resolvedPostId,
    awaiting,
    finished: isFinishedByEditor(request),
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
