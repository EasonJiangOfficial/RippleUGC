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
import { AssignedEditorContact } from "./AssignedEditorContact";
import { Clock, Coins, RotateCcw, Scissors, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ComposerAssetsStep } from "@/components/posts/composer/ComposerAssetsStep";
import { evaluateEditRequestReadiness } from "@/lib/editor/ingredients";
import {
  CREATOR_REQUEST_STATE_META,
  creatorRequestLabel,
  credits,
  isEditRequestLate,
  shortDate,
} from "@/lib/editor/creator-request-state-meta";
import { LateChoiceCard } from "@/components/editing/LateChoiceCard";
import { paidEditCost } from "@/components/editing/edit-request-dto";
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
/** The states from which sending the row to an editor again is the way forward. */
const RETRYABLE: ReadonlySet<CreatorRequestStateDto> = new Set([
  "TIMED_OUT_UNCLAIMED",
  "TIMED_OUT_UNDELIVERED",
  "WITHDRAWN",
  "CANCELLED",
]);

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
  readonly videoCount?: number;
  readonly onVideoCountChange?: (count: number) => void;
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
  readonly onAddDelivery?: (index?: number) => void;
  readonly onLateChoiceDone?: () => void;
  /** Reject a delivered cut with feedback — same PATCH /auto-edit already uses. */
  readonly onRequestRevision?: (note: string) => void;
  /**
   * FALSE while an admin/leader is viewing this creator. Mutations 403 under
   * impersonation, so Keep / Send-back / withdraw / late-choice render as an
   * explanation rather than as buttons. Defaults TRUE — the raiser.
   */
  readonly canMutate?: boolean;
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
  videoCount = 1,
  onVideoCountChange,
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
  onLateChoiceDone,
  onRequestRevision,
  canMutate = true,
  onBuyCredits,
  initialComposerOpen = false,
}: PostEditRequestPanelProps) {
  const [composerOpen, setComposerOpen] = useState(initialComposerOpen);

  const editCost = paidEditCost(gate, videoCount);
  // THE ONE PREDICATE — the same function the create route runs.
  const readiness = evaluateEditRequestReadiness({
    planEligible: gate?.planEligible ?? false,
    creditMetered: gate?.creditMetered ?? false,
    balanceCredits: gate?.balanceCredits ?? 0,
    // ONLY THE PAID UNITS ARE PRICED (2026-10-23). Editing is included in Pro
    // and Max, so a send inside the month's allowance costs 0 and cannot be
    // short of credits; past it, the shortfall is the MONTHLY_EDIT_LIMIT wall.
    // The predicate takes the PER-VIDEO price plus the count and allowance, and
    // works out the paid units itself (the server runs the same call).
    requiredCredits: gate?.requiredCredits ?? 0,
    videoCount,
    monthlyEditsRemaining: gate?.monthlyEditsRemaining,
    editingPaused: gate?.editingPaused,
    // The free trial's subsidised-edit budget. `?? null` covers BOTH "the gate
    // has not landed yet" and "an older bundle parsed a response without the
    // field" — and null means "do not block", so this can never be the reason
    // a legitimate creator loses their Submit button.
    trialEditsRemaining: gate?.trialEditsRemaining == null ? null : gate.trialEditsRemaining - videoCount + 1,
    hasReferenceVideo,
    ingredientCount: assets.length,
    ingredientBytes: assets.reduce((n, a) => n + a.sizeBytes, 0),
    // The material/editor pairing (owner, 2026-08-08). Passing the REAL toggle
    // is what makes this button and `POST /api/editing/requests` agree about
    // "on with an empty tray" and "material with it off".
    autoEdit,
  });
  const blockedOnCredits = readiness.blockers.includes("MONTHLY_EDIT_LIMIT");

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
  // The price rides the button ONLY when this send goes past the month's
  // included edits AND the balance covers it. Inside the allowance there is no
  // figure; short of credits the refusal below carries the wall instead.
  const submitLabel =
    gate?.creditMetered && editCost > 0 && gate.balanceCredits >= editCost
      ? `Send to editors · ${credits(editCost)}`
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
      <label className="block text-caption font-medium text-themed-dim mb-1.5">
        Editor request
      </label>

      {request ? (
        <CreatorRequestStatePanel
          request={request}
          postId={postId}
          campaignId={campaignId}
          postHasVideo={postHasVideo}
          busy={busy}
          canMutate={canMutate}
          onWithdraw={onWithdraw}
          onAddDelivery={onAddDelivery}
          onLateChoiceDone={onLateChoiceDone}
          onRequestRevision={onRequestRevision}
        />
      ) : null}

      {/* ── Q12.1 + Q5 + Q8: AN INELIGIBLE PLAN IS TOLD — AND NOW SHOWN ──
          PRO/MAX is still the gate and it is still the server's
          (`isEditRequestEligiblePlan`); nothing about ENTITLEMENT moved here.

          ⚠️ 2026-08-15 — WHAT MOVED IS THE PRESENTATION. Owner: *"make sure
          lite auto-editing in any of the flows is greyed out and shows that
          they need to upgrade and allows them to skip it"*. This block used to
          be the ONLY thing rendered for an ineligible plan — the "Send this to
          an editor" button below was hidden outright — so a LITE creator was
          told a feature exists in prose and never shown the control it names.
          The button now renders DISABLED beneath this notice.

          ⚠️ AND THE CREDIT FIGURE IS NOW NAMED, reversing the note that stood
          here. The old argument was that LITE is "outside the credit system,
          not short of credits, so telling them to top up would be a lie". The
          first half is still true and the conclusion no longer follows: the
          copy below does not tell anyone to top up — it states the PRICE of an
          edit and that their plan includes no credits to pay it with. That is
          precisely why the feature is unavailable, and it is the sentence the
          owner asked for. A creator told only "Pro and Max" learns a tier name;
          a creator told "4 credits, and your plan has none" learns what they
          would be buying. */}
      {gate && !gate.planEligible && !request && canRaiseRequest && (
        <div
          className="bg-[var(--surface)] border border-themed p-4"
          data-testid="post-edit-request-plan-gate"
        >
          {/* ⚠️ ONE TEMPLATE LITERAL, NOT `costs {n} credits` interpolated into
              JSX text. The adjacent-text form renders "4credits" in the server
              render — the whitespace either side of the expression collapses
              there but is PRESERVED in jsdom, so a unit test passes while the
              shipped page is wrong. Caught by a screenshot on the sibling copy
              in ComposerAssetsStep; fixed identically here. */}
          <p className="text-body-sm text-themed leading-relaxed">
            {"Editing comes with Pro and Max."}
          </p>
          <a
            href="/pricing"
            className="mt-2 inline-block text-caption font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            See plans
          </a>
        </div>
      )}

      {/* ── THE DISABLED ENTRY POINT (2026-08-15) ─────────────────────────
          The same control the eligible branch renders below, greyed. Hiding it
          meant a LITE creator never learned the feature existed at the moment
          they would have wanted it; showing it disabled teaches them there and
          then, with the reason directly above — visible, not on hover, because
          a tooltip is unreadable on a phone.

          It BLOCKS NOTHING: this panel is a section of the planner row, not a
          step in a flow, so there is no "next" to reach. The creator closes the
          slideout and carries on exactly as before.

          Colour comes from tokens (`text-themed-dim`, `--surface`), never a
          hardcoded hue — a disabled control drawn in fixed white has shipped
          invisible in dark mode here twice. */}
      {gate && !gate.planEligible && !request && canRaiseRequest && (
        <div className="mt-3">
          <button
            type="button"
            disabled
            aria-disabled="true"
            data-testid="post-edit-request-open-locked"
            className="flex w-full cursor-not-allowed items-center gap-2 border border-dashed border-themed surface-secondary p-2.5 text-body text-themed-dim opacity-60"
          >
            <Scissors className="w-4 h-4 shrink-0" />
            Send this to an editor
          </button>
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
                videoCount={videoCount}
                onVideoCountChange={onVideoCountChange}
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
                  <Coins className="w-4 h-4 me-1.5" />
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
                  className="text-caption text-themed-dim hover:text-themed"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const VIEWING_READONLY =
  "You are viewing this account, so you cannot change this job.";

function PlannerRemakeForm({
  busy,
  onRequestRevision,
}: {
  busy: boolean;
  onRequestRevision: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="post-edit-request-open-remake"
        className="mt-3 text-caption font-medium text-[var(--link)] hover:underline"
      >
        Ask for changes
      </button>
    );
  }

  return (
    <div className="mt-3" data-testid="post-edit-request-remake-form">
      <label
        htmlFor="post-edit-request-remake-note"
        className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
      >
        What should the editor change?
      </label>
      <textarea
        id="post-edit-request-remake-note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={4}
        data-testid="post-edit-request-remake-note"
        className="w-full border border-[var(--hairline)] bg-transparent p-2 text-body-sm text-themed focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
      />
      <p className="mt-1 text-caption text-themed-dim">
        Revisions are free, and there is no limit on how many you can ask for.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          disabled={busy || note.trim().length === 0}
          onClick={() => {
            onRequestRevision(note.trim());
            setNote("");
            setOpen(false);
          }}
          data-testid="post-edit-request-submit-remake"
        >
          Send it back
        </Button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-caption text-themed-dim hover:text-themed"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function CreatorRequestStatePanel({
  standalone = false,
  request,
  postId,
  campaignId,
  postHasVideo,
  busy,
  canMutate,
  onWithdraw,
  onAddDelivery,
  onLateChoiceDone,
  onRequestRevision,
}: {
  standalone?: boolean;
  request: CreatorRequestDto;
  postId: string;
  campaignId: string | null;
  postHasVideo: boolean;
  busy: boolean;
  canMutate: boolean;
  onWithdraw?: () => void;
  onAddDelivery?: (index?: number) => void;
  onLateChoiceDone?: () => void;
  onRequestRevision?: (note: string) => void;
}) {
  const meta = CREATOR_REQUEST_STATE_META[request.state];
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
          a micro-caps Inter label. No filled pill. */}
      <div className="flex items-center gap-2 mb-1.5">
        <div className={`w-[7px] h-[7px] shrink-0 bg-current ${meta.tone}`} />
        <span className={`text-[11px] font-semibold uppercase tracking-[0.14em] ${meta.tone}`}>
          {creatorRequestLabel(request)}
        </span>
      </div>
      <p className="text-body-sm text-themed leading-relaxed">{meta.note(request)}</p>
      {request.editorContact ? <div className="mt-2"><AssignedEditorContact contact={request.editorContact} /></div> : null}

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-themed-dim">
        <span>{credits(request.assets.length, "ingredient")}</span>
        <span>{request.videoCount ?? 1} finished video{(request.videoCount ?? 1) === 1 ? "" : "s"}</span>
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
        {request.refundedAt && request.creditsCharged > 0 && (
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
          className="mt-3 border-s-2 border-themed ps-3 text-body-sm text-themed-muted italic"
          data-testid="post-edit-request-delivery-note"
        >
          {request.deliveryNote}
        </p>
      )}

      {/* One low-risk entry point into the deliveries library — NOT a nav
          item (components/layout/Sidebar.tsx pins that editing has no nav
          destination of its own, owner 2026-08-08). This is the same kind of
          contextual link the composer already carries, discoverable exactly
          where a creator is already looking at this request's state. */}
      <a
        href="/auto-edit"
        data-testid="post-edit-request-view-deliveries"
        className="mt-3 inline-block text-caption font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
      >
        View all your deliveries →
      </a>

      {isEditRequestLate(request.state, request.deliveryDeadlineAt) &&
        canMutate && (
        <LateChoiceCard
          requestId={request.id}
          deliveryDeadlineAt={request.deliveryDeadlineAt}
          creditsCharged={request.creditsCharged}
          disabled={busy}
          onDone={onLateChoiceDone}
        />
      )}

      {request.state === "AVAILABLE" &&
        (canMutate && onWithdraw ? (
          <button
            type="button"
            onClick={onWithdraw}
            disabled={busy}
            data-testid="post-edit-request-withdraw"
            className="mt-3 inline-flex items-center gap-1.5 text-caption font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {request.creditsCharged > 0 ? "Withdraw and refund" : "Withdraw"}
          </button>
        ) : !canMutate ? (
          <span
            className="mt-3 block text-caption text-themed-dim"
            data-testid="post-edit-request-withdraw-readonly"
          >
            {VIEWING_READONLY}
          </span>
        ) : null)}

      {/* ── Q12.6, ON THE ROW THE REQUEST CAME FROM ─────────────────────────
          `addDeliveredEditToPlanner` ATTACHES the delivered cut to this
          existing row (it does not mint a second one) precisely because
          `EditRequest.scheduledPostId` points here. The campaign it needs is
          this row's own — there is nothing for the creator to choose. */}
      {landedHere && (
        <p
          className="mt-3 text-body-sm text-[var(--color-success)]"
          data-testid="post-edit-request-landed"
        >
          The editor&apos;s cut is on this post.
        </p>
      )}

      {(request.videoCount ?? 1) > 1 && request.state === "DELIVERED" && request.deliveries?.map((delivery) => <div key={delivery.index} className="mt-3 flex flex-wrap items-center gap-2 text-body-sm text-themed">
        <span className="me-auto">Finished video {delivery.index + 1}</span>
        <a href={`/editing/requests/${encodeURIComponent(request.id)}`} className="text-[var(--link)]">Preview / download</a>
        {delivery.addedScheduledPostId ? <span className="text-[var(--color-success)]">Added to planner</span> : canMutate && campaignId && onAddDelivery ? <Button size="sm" disabled={busy} onClick={() => onAddDelivery(delivery.index)}>Add to planner</Button> : null}
      </div>)}
      {(request.videoCount ?? 1) === 1 && canAdd &&
        (canMutate ? (
          <div className="mt-3">
            <Button
              size="sm"
              onClick={() => onAddDelivery?.(0)}
              disabled={busy || !campaignId}
              data-testid="post-edit-request-add"
            >
              {standalone ? "Add finished cut to planner" : "Put the finished cut on this post"}
            </Button>
            {!campaignId && (
              <p className="mt-2 text-caption text-themed-dim">
                {standalone ? "Choose a UGC Deal first." : "Pick a UGC Deal for this post first: it decides where the video publishes."}
              </p>
            )}
          </div>
        ) : (
          <span
            className="mt-3 block text-caption text-themed-dim"
            data-testid="post-edit-request-add-readonly"
          >
            You are viewing this account, so you cannot put this cut on the post.
          </span>
        ))}

      {request.state === "DELIVERED" &&
        request.hasDelivery &&
        (canMutate ? (
          <PlannerRemakeForm
            busy={busy}
            onRequestRevision={onRequestRevision ?? (() => undefined)}
          />
        ) : (
          <span
            className="mt-3 block text-caption text-themed-dim"
            data-testid="post-edit-request-remake-readonly"
          >
            You are viewing this account, so you cannot ask for changes.
          </span>
        ))}

      {request.state === "DELIVERED" &&
        request.hasDelivery &&
        !request.addedScheduledPostId &&
        postHasVideo && (
          <p
            className="mt-3 text-caption text-themed-dim"
            data-testid="post-edit-request-video-occupied"
          >
            This post already has a video, so the editor&apos;s cut was not put
            on it automatically. Remove the current video to swap it in.
          </p>
        )}
    </div>
  );
}
