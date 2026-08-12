"use client";

/**
 * ONE PLANNER ROW'S EDITING REQUEST — the state, and the way in.
 *
 * ═══ THE 2026-08-08 REVERSAL, IN FULL ══════════════════════════════════════
 * Owner, 2026-08-08, verbatim: *"editing shouldnt be it's own page. this should
 * be built into the plan post flow and also the auto poster slideout when I
 * click on a row."*
 *
 * ⚠️ THAT SUPERSEDES AN EARLIER OWNER DECISION, AND THE EARLIER ONE IS QUOTED
 * HERE ON PURPOSE. `components/editing/EditRequestBoard.tsx` (deleted with this
 * change) carried, verbatim:
 *
 *   > "Make this a separate page where creators have to drag in their videos
 *   > like ingredients and then make a request per video with the reference
 *   > video attachment. It should not be a part of the post planner."
 *
 * …and, as a consequence of it: *"components/posts/PlannerSlideout.tsx (4,074
 * lines) is deliberately untouched."* Both were TRUE and both are now
 * SUPERSEDED — not lost, not overlooked. The separate page became a redirect
 * (app/editing/page.tsx) and the slideout gained exactly one section: this one.
 * Anyone who finds the old quote in git history should know it was overridden
 * deliberately, on 2026-08-08, by the person who wrote it.
 *
 * ═══ PRESENTATIONAL. EVERY FETCH IS THE CALLER'S. ══════════════════════════
 * Same split the deleted board used and the composer's assets step still uses:
 * transport lives in `components/posts/PostEditRequestSection.tsx`, pixels live
 * here, every input arrives as a prop. That is what lets the states which
 * matter — short on credits, plan not eligible, claimed, delivered, refunded
 * after a timeout — be rendered and asserted without a session, a database or
 * S3, and it is why the visual harness can mount the REAL component.
 *
 * ═══ NO SECOND IMPLEMENTATION OF THE STATE VOCABULARY ══════════════════════
 * `CreatorRequestState` (lib/editor/creator-requests.ts) is the server's
 * vocabulary and `STATE_META` below is its ONE rendering. The uploader is
 * `ComposerAssetsStep` — the Plan path's own component, imported, not copied —
 * and the send predicate is `evaluateEditRequestReadiness`, the same function
 * `POST /api/editing/requests` runs. A button this enables is a request that
 * endpoint accepts.
 */
import { useState } from "react";
import { Clock, Coins, RotateCcw, Scissors, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import { evaluateEditRequestReadiness } from "@/lib/editor/ingredients";
import type {
  CreatorRequestDto,
  CreatorRequestStateDto,
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

/**
 * ⚠️ Q14: THE TWO TIMEOUT OUTCOMES ARE NOT THE SAME EVENT. "Nobody claimed it"
 * and "an editor took it and never delivered" have different implications for
 * whether the creator should try again, and collapsing them into one
 * "cancelled" is the dishonest status display this product is required not to
 * ship. Each label also names what became of the money.
 *
 * TONE IS A TOKEN, NEVER A RAW HUE. V2.1 is one pigment plus ok/warn/danger:
 * waiting is quiet, work-in-progress is the pigment, an arrival is success, a
 * timeout is a warning, a closed row is quiet again.
 */
const STATE_META: Record<
  CreatorRequestStateDto,
  { label: string; tone: string; note: (r: CreatorRequestDto) => string }
> = {
  AVAILABLE: {
    label: "Waiting for an editor",
    tone: "text-themed-muted",
    note: (r) => `Open to the editor pool since ${shortDate(r.createdAt)}.`,
  },
  CLAIMED: {
    label: "Editor working",
    tone: "text-primary",
    note: (r) =>
      r.deliveryDeadlineAt
        ? `An editor claimed this — due back by ${shortDate(r.deliveryDeadlineAt)}.`
        : "An editor claimed this and is working on it.",
  },
  DELIVERED: {
    label: "Delivered",
    tone: "text-[var(--color-success)]",
    note: (r) =>
      r.deliveredAt
        ? `Your edit came back on ${shortDate(r.deliveredAt)}.`
        : "Your edit is ready.",
  },
  TIMED_OUT_UNCLAIMED: {
    label: "Refunded — nobody claimed it",
    tone: "text-[var(--color-warning)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `No editor picked this up in time, so it was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "No editor picked this up in time, so it was cancelled.",
  },
  TIMED_OUT_UNDELIVERED: {
    label: "Refunded — editor didn't deliver",
    tone: "text-[var(--color-warning)]",
    note: (r) =>
      r.creditsCharged > 0
        ? `The editor who claimed this didn't deliver in time. It was cancelled and ${credits(r.creditsCharged)} went back to your balance.`
        : "The editor who claimed this didn't deliver in time, so it was cancelled.",
  },
  WITHDRAWN: {
    label: "Withdrawn",
    tone: "text-themed-dim",
    note: (r) =>
      r.creditsCharged > 0
        ? `You withdrew this request. ${credits(r.creditsCharged)} went back to your balance.`
        : "You withdrew this request.",
  },
  CANCELLED: {
    label: "Cancelled",
    tone: "text-themed-dim",
    note: () => "This request was cancelled.",
  },
};

/** The states from which sending the row to an editor again is the way forward. */
const RETRYABLE: ReadonlySet<CreatorRequestStateDto> = new Set([
  "TIMED_OUT_UNCLAIMED",
  "TIMED_OUT_UNDELIVERED",
  "WITHDRAWN",
  "CANCELLED",
]);

/** `1 credit` / `4 credits` — a hard-coded plural reads as a bug to the person
 *  being told what their balance is. */
function credits(n: number, noun = "credit"): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface PostEditRequestPanelProps {
  /** `null` while the gate is still loading — nothing is offered until it lands. */
  readonly gate: EditRequestGateDto | null;
  /** The request raised FOR THIS ROW (`EditRequest.scheduledPostId`), or null. */
  readonly request: CreatorRequestDto | null;
  /** This planner row's id — decides whether a delivery landed HERE. */
  readonly postId: string;
  /** The row's campaign. The delivered cut attaches through it (Q12.6). */
  readonly campaignId: string | null;
  /** Does the row have a reference video? Q12.3 makes it a hard precondition. */
  readonly hasReferenceVideo: boolean;
  /** Does the row already carry a video? Then a delivery cannot overwrite it. */
  readonly postHasVideo: boolean;
  /**
   * FALSE once the post is out of the door (PUBLISHING / PUBLISHED). An editor
   * cannot help a video that has already gone live, so the entry point is not
   * offered — but an EXISTING request's state still renders, because a request
   * raised before publish is still the creator's money and still resolves.
   */
  readonly canRaiseRequest?: boolean;

  // ── creation (mirrors the composer's assets step, prop for prop) ─────────
  readonly assets: ReadonlyArray<StagedIngredient>;
  /** "Have an editor edit this for me". ⚠️ Defaults ON here — see the note on
   *  `PostEditRequestSection`'s state: the creator got in by pressing a button
   *  that says "Send this to an editor", so the opt-in already happened. */
  readonly autoEdit: boolean;
  /** The creator's directions for the editor (owner, 2026-08-08). */
  readonly notes: string;
  readonly uploading: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onPickFiles: (files: FileList) => void;
  readonly onRemoveAsset: (storagePath: string) => void;
  readonly onToggleAutoEdit: (next: boolean) => void;
  readonly onNotesChange: (next: string) => void;
  readonly onSubmit: () => void;

  // ── an existing request ─────────────────────────────────────────────────
  readonly busy?: boolean;
  readonly onWithdraw?: () => void;
  readonly onAddDelivery?: () => void;
  readonly onBuyCredits?: () => void;

  /** Harness seam — never set by the real slideout section. */
  readonly initialComposerOpen?: boolean;
}

export function PostEditRequestPanel({
  gate,
  request,
  postId,
  campaignId,
  hasReferenceVideo,
  postHasVideo,
  canRaiseRequest = true,
  assets,
  autoEdit,
  notes,
  uploading,
  submitting,
  error,
  onPickFiles,
  onRemoveAsset,
  onToggleAutoEdit,
  onNotesChange,
  onSubmit,
  busy = false,
  onWithdraw,
  onAddDelivery,
  onBuyCredits,
  initialComposerOpen = false,
}: PostEditRequestPanelProps) {
  const [composerOpen, setComposerOpen] = useState(initialComposerOpen);

  // THE ONE PREDICATE — the same function the create route runs.
  const readiness = evaluateEditRequestReadiness({
    planEligible: gate?.planEligible ?? false,
    creditMetered: gate?.creditMetered ?? false,
    balanceCredits: gate?.balanceCredits ?? 0,
    requiredCredits: gate?.requiredCredits ?? 0,
    // The free trial's subsidised-edit budget. `?? null` covers BOTH "the gate
    // has not landed yet" and "an older bundle parsed a response without the
    // field" — and null means "do not block", so this can never be the reason
    // a legitimate creator loses their Submit button.
    trialEditsRemaining: gate?.trialEditsRemaining ?? null,
    hasReferenceVideo,
    ingredientCount: assets.length,
    ingredientBytes: assets.reduce((n, a) => n + a.sizeBytes, 0),
    // The material/editor pairing (owner, 2026-08-08). Passing the REAL toggle
    // is what makes this button and `POST /api/editing/requests` agree about
    // "on with an empty tray" and "material with it off".
    autoEdit,
  });
  const blockedOnCredits = readiness.blockers.includes("INSUFFICIENT_CREDITS");

  /**
   * ⛳ THE SUBMIT LABEL — IT NAMES THE PRICE (owner, 2026-08-08: *"the button at
   * the bottom should tell me how much credits it costs"*).
   *
   * ═══ THREE RULES, EACH OF WHICH HAS A WAY OF GOING WRONG ══════════════════
   *
   * 1. THE NUMBER IS `gate.requiredCredits`, NEVER A LITERAL. That field is
   *    `priceCredits("EDIT", 1)` resolved SERVER-SIDE from the same versioned
   *    rate table `POST /api/editing/requests` debits against
   *    (lib/editor/creator-requests.ts → lib/credits/rates.ts). A hard-coded 4
   *    would have been wrong the moment a rate version is appended — which
   *    happened in the very change that added this label — and a button that
   *    under-quotes is worse than one that says nothing.
   *
   * 2. A NON-METERED PLAN SEES NO CREDIT WORDING AT ALL. Spec Q8: LITE is
   *    outside the credit system, not short of credits, and there is an existing
   *    test pinning that a non-metered plan never renders the word "credit".
   *    ADMIN is non-metered too and would otherwise be quoted a price it is
   *    never charged. So the price is appended ONLY when `gate.creditMetered`.
   *
   * 3. IT QUOTES THE **TOTAL** THIS BUTTON CAUSES, AND TODAY THAT IS EXACTLY THE
   *    EDIT. ⚠️ Worth stating because the ladder makes it a live question: a
   *    PREMIUM (partner warmup+post) post costs a separate 0.5 credits per platform
   *    (`PREMIUM_POST`, lib/credits/rates.ts). This control does NOT cause one —
   *    it raises an `EditRequest` against a planner row that already exists and
   *    was scheduled separately, and the posting rail is chosen at schedule
   *    time, not here. If a future version of this button ever also schedules
   *    the post, this label MUST become the sum; a button that quotes 4 while
   *    debiting 6 is the failure this note exists to prevent.
   */
  const submitLabel =
    gate?.creditMetered && gate.requiredCredits > 0
      ? `Send to editors · ${credits(gate.requiredCredits)}`
      : "Send to editors";
  /**
   * ⚠️ THE ONE RULE THIS SURFACE ADDS ON TOP OF THE SHARED PREDICATE.
   *
   * `autoEdit: false` with an EMPTY tray is a shape the API still accepts — it
   * is every request the retired /editing board ever raised, and the domain
   * layer documents it ("a creator may want a re-cut of footage already in
   * Drive"). It is no longer a shape this PRODUCT offers: owner, 2026-08-08,
   * *"material is exclusive to auto edit input… if the toggle is off then dont
   * allow user to upload material"*, and a request with neither material nor
   * the toggle is an editor job with nothing in it. So the button requires the
   * toggle, and the step below says why it is off.
   */
  const canSend = readiness.canSubmit && autoEdit;

  return (
    <div data-testid="post-edit-request">
      <label className="block text-xs font-medium text-themed-dim mb-1.5">
        Editor request
      </label>

      {request ? (
        <RequestState
          request={request}
          postId={postId}
          campaignId={campaignId}
          postHasVideo={postHasVideo}
          busy={busy}
          onWithdraw={onWithdraw}
          onAddDelivery={onAddDelivery}
        />
      ) : null}

      {/* ── Q12.1 + Q5 + Q8: AN INELIGIBLE PLAN IS TOLD, NOT OFFERED ──────
          PRO/MAX is the gate, it did not move when the feature moved, and it
          is still the server's (`isEditRequestEligiblePlan`). Rendering the
          uploader for a plan that can never send would be an affordance that
          exists to fail. ⚠️ NOT ONE CREDIT FIGURE HERE: LITE is outside the
          credit system, not short of credits, and telling them to top up would
          be a lie about a product they are not metered on. */}
      {gate && !gate.planEligible && !request && canRaiseRequest && (
        <div
          className="bg-[var(--surface)] border border-themed p-4"
          data-testid="post-edit-request-plan-gate"
        >
          <p className="text-sm text-themed leading-relaxed">
            Editor requests are on Pro and Max. Send your raw footage to
            Ripple&apos;s editors and the finished cut comes back onto this post.
          </p>
          <a
            href="/pricing"
            className="mt-2 inline-block text-xs font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            See plans
          </a>
        </div>
      )}

      {/* ── THE ENTRY POINT ───────────────────────────────────────────────
          Offered when this row has no live request. A finished, refunded or
          withdrawn one is not "live": the credits came back and sending the
          material again is exactly what the creator wants next. */}
      {gate?.planEligible &&
        canRaiseRequest &&
        (!request || RETRYABLE.has(request.state)) && (
        <div className={request ? "mt-3" : undefined}>
          {!composerOpen ? (
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              data-testid="post-edit-request-open"
              className="flex items-center gap-2 w-full surface-secondary border border-dashed border-themed p-2.5 text-body text-themed-muted hover:text-themed hover:border-[var(--color-primary)] transition-colors duration-state ease-state"
            >
              <Scissors className="w-4 h-4 shrink-0" />
              {request ? "Send it to an editor again" : "Send this to an editor"}
            </button>
          ) : (
            <div
              className="bg-[var(--surface)] border border-themed p-4 space-y-4"
              data-testid="post-edit-request-composer"
            >
              <ComposerAssetsStep
                gate={gate}
                hasReferenceVideo={hasReferenceVideo}
                assets={assets}
                autoEdit={autoEdit}
                notes={notes}
                uploading={uploading}
                error={error}
                onPickFiles={onPickFiles}
                onRemove={onRemoveAsset}
                onToggleAutoEdit={onToggleAutoEdit}
                onNotesChange={onNotesChange}
              />

              {/* Q6 — THE BLOCK COMES BEFORE THE WORK, NOT AFTER IT. The
                  refusal copy above already names the shortfall (it is derived
                  from the same predicate); this is the way out of it. Never
                  rendered for a plan that is not credit-metered — Q8: LITE is
                  outside the credit system, not short of credits. */}
              {blockedOnCredits && onBuyCredits && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onBuyCredits}
                  data-testid="post-edit-request-buy-credits"
                >
                  <Coins className="w-4 h-4 mr-1.5" />
                  Buy top-up credits
                </Button>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="sm"
                  onClick={onSubmit}
                  isLoading={submitting}
                  disabled={!canSend || submitting || busy}
                  data-testid="post-edit-request-submit"
                >
                  {submitLabel}
                </Button>
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="text-xs text-themed-dim hover:text-themed"
                >
                  Cancel
                </button>
                {/* The BALANCE context, beside the price ON the button. Owner,
                    2026-08-08: "the button at the bottom should tell me how much
                    credits it costs." The cost moved onto the control itself;
                    what is left here is what a bare number cannot say — how much
                    is left afterwards. Q8: never rendered for a non-metered
                    plan, which is why it stays inside the same guard. */}
                {gate?.creditMetered && (
                  <span className="ml-auto text-xs text-themed-dim">
                    {credits(gate.balanceCredits)} left
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RequestState({
  request,
  postId,
  campaignId,
  postHasVideo,
  busy,
  onWithdraw,
  onAddDelivery,
}: {
  request: CreatorRequestDto;
  postId: string;
  campaignId: string | null;
  postHasVideo: boolean;
  busy: boolean;
  onWithdraw?: () => void;
  onAddDelivery?: () => void;
}) {
  const meta = STATE_META[request.state];
  const landedHere = request.addedScheduledPostId === postId;
  const canAdd =
    request.state === "DELIVERED" &&
    request.hasDelivery &&
    !request.addedScheduledPostId &&
    !postHasVideo;

  return (
    <div
      className="bg-[var(--surface)] border border-themed p-4"
      data-testid="post-edit-request-state"
      data-state={request.state}
    >
      {/* Status is TYPOGRAPHIC in V2.1: a 7px square in the status colour plus
          a micro-caps mono label. No filled pill. */}
      <div className="flex items-center gap-2 mb-1.5">
        <div className={`w-[7px] h-[7px] shrink-0 bg-current ${meta.tone}`} />
        <span className={`text-micro font-mono uppercase ${meta.tone}`}>
          {meta.label}
        </span>
      </div>
      <p className="text-sm text-themed leading-relaxed">{meta.note(request)}</p>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-themed-dim">
        <span>{credits(request.assets.length, "ingredient")}</span>
        {request.state === "AVAILABLE" && (
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3 h-3" />
            Expires {shortDate(request.claimDeadlineAt)}
          </span>
        )}
        {request.reclaimCount > 0 && (
          <span className="inline-flex items-center gap-1 text-[var(--color-warning)]">
            <RotateCcw className="w-3 h-3" />
            Re-offered once after being abandoned
          </span>
        )}
        {request.refundedAt && (
          <span className="inline-flex items-center gap-1 text-[var(--color-success)]">
            <Coins className="w-3 h-3" />
            Refunded
          </span>
        )}
      </div>

      {/* The editor's own words about the cut they handed back. The board had
          this field on the wire and never rendered it — the creator was told a
          delivery existed but not what was in it. */}
      {request.deliveryNote && (
        <p
          className="mt-3 border-l-2 border-themed pl-3 text-sm text-themed-muted italic"
          data-testid="post-edit-request-delivery-note"
        >
          {request.deliveryNote}
        </p>
      )}

      {request.state === "AVAILABLE" && onWithdraw && (
        <button
          type="button"
          onClick={onWithdraw}
          disabled={busy}
          data-testid="post-edit-request-withdraw"
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Withdraw and refund
        </button>
      )}

      {/* ── Q12.6, ON THE ROW THE REQUEST CAME FROM ─────────────────────────
          `addDeliveredEditToPlanner` ATTACHES the delivered cut to this
          existing row (it does not mint a second one) precisely because
          `EditRequest.scheduledPostId` points here. The campaign it needs is
          this row's own — there is nothing for the creator to choose. */}
      {landedHere && (
        <p
          className="mt-3 text-sm text-[var(--color-success)]"
          data-testid="post-edit-request-landed"
        >
          The editor&apos;s cut is on this post.
        </p>
      )}

      {canAdd && (
        <div className="mt-3">
          <Button
            size="sm"
            onClick={onAddDelivery}
            disabled={busy || !campaignId}
            data-testid="post-edit-request-add"
          >
            Put the finished cut on this post
          </Button>
          {!campaignId && (
            <p className="mt-2 text-xs text-themed-dim">
              Pick a campaign for this post first — it decides where the video
              publishes.
            </p>
          )}
        </div>
      )}

      {request.state === "DELIVERED" &&
        request.hasDelivery &&
        !request.addedScheduledPostId &&
        postHasVideo && (
          <p
            className="mt-3 text-xs text-themed-dim"
            data-testid="post-edit-request-video-occupied"
          >
            This post already has a video, so the editor&apos;s cut was not put
            on it automatically. Remove the current video to swap it in.
          </p>
        )}
    </div>
  );
}
