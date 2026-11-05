"use client";

/**
 * "Awaiting final video" — what the raw-clips section BECOMES once the clips
 * have gone to an editor.
 *
 * Owner, 2026-08-27, verbatim: *"when I say sent to editors the whole section
 * should transform to 'awaiting final video' with good ui right now im able to
 * hit send clips to editor multiple times, also make sure to change this in the
 * plannign flow too aswell as the slideout, also mention how it'll be back
 * within 24 hours"*, and *"also put cancel job options in slidout, editing page
 * job slideout and component, and the planning flow"*.
 *
 * ═══ IT REPLACES THE SECTION. IT DOES NOT SIT UNDER IT. ════════════════════
 * `RawClipsArea` renders this INSTEAD OF `ClipsHandoffPanel` and the send
 * control inside it. That is what makes the repeat press impossible rather than
 * merely discouraged: there is no send button in the DOM to press twice, and no
 * drop zone still accepting files for a job that has already left. Disabling
 * the button alone was the smaller diff and it would have left a live uploader
 * feeding a request nobody re-reads.
 *
 * ═══ PRESENTATIONAL. THE STATE IS THE CALLER'S, AND THE CALLER'S IS THE
 *     SERVER'S. ══════════════════════════════════════════════════════════════
 * Every input is a prop, so the whole card renders in a test and in the visual
 * harness with no session, no database and no S3 — the same split
 * `PostEditRequestPanel` and `ComposerAssetsStep` already use. The caller
 * derives `claimed` from the request row off the wire, never from local state,
 * so a refresh shows the same thing (owner brief: the awaiting state must be
 * driven by SERVER state).
 *
 * ═══ THE CANCEL IS THE SERVER'S RULE, RENDERED ═════════════════════════════
 * `cancelEditRequestByCreator` does an atomic CAS on
 * `status = AVAILABLE AND editorUserId IS NULL`; a claimed job matches nothing
 * and the route answers 409. So `onCancel` is offered on exactly the state that
 * server accepts, and `CANCEL_JOB_BLOCKED_NOTE` stands in its place otherwise.
 * The refund is that same function's, is idempotent by `editRequestRefundKey`,
 * and is NOT re-implemented here — this component never touches money.
 *
 * The confirm is a two-press inline swap rather than a modal. It destroys work
 * in progress, so a stray click must not do it; a dialog for one sentence is a
 * heavier answer than the sentence needs, and the swap keeps the explanation on
 * screen next to the button that acts on it.
 *
 * Colour is tokens only. The status square is the same 7px typographic marker
 * `PostEditRequestPanel`'s `RequestState` uses, so the two editing surfaces read
 * as one product rather than two.
 */
import { useState } from "react";
import { Clock, Coins, Scissors } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  AWAITING_CLAIMED_NOTE,
  AWAITING_FINAL_VIDEO_TITLE,
  AWAITING_UNCLAIMED_NOTE,
  CANCEL_JOB_BLOCKED_NOTE,
  CANCEL_JOB_CONFIRM_LABEL,
  CANCEL_JOB_LABEL,
  awaitingFinalVideoNote,
  cancelJobConfirmNote,
} from "@/lib/editor/send-clips-copy";
import { EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";

export interface AwaitingFinalVideoCardProps {
  /** Has an editor picked it up? Drives the wait copy AND the cancel offer. */
  readonly claimed: boolean;
  /** "Ripple editors", the named editor, or null when neither is known. */
  readonly destinationName?: string | null;
  /**
   * What was actually debited, off the wire (`EditRequest.creditsCharged`).
   * Never a literal: the price is the versioned rate table's and a hardcoded 4
   * goes stale the moment a rate version is appended. `0` on the free rail (a
   * named org editor) and on a plan outside the credit system, and the card
   * then says nothing about money at all.
   */
  readonly creditsCharged?: number;
  /** When the pool offer lapses, or when the claiming editor is due back. */
  readonly deadlineLabel?: string | null;
  /**
   * Absent on the free rail, where there is no `EditRequest` to cancel and no
   * creator-facing take-back exists yet. The card then shows the wait alone
   * rather than a button that would 404.
   */
  readonly onCancel?: () => void;
  readonly cancelling?: boolean;
  /** Impersonation: mutations 403, so explain rather than offer. */
  readonly canMutate?: boolean;
  /** Harness seam. Never set by a real caller. */
  readonly initialConfirming?: boolean;
}

export function AwaitingFinalVideoCard({
  claimed,
  destinationName,
  creditsCharged = 0,
  deadlineLabel,
  onCancel,
  cancelling = false,
  canMutate = true,
  initialConfirming = false,
}: AwaitingFinalVideoCardProps) {
  const [confirming, setConfirming] = useState(initialConfirming);
  const canCancel = !claimed && !!onCancel && canMutate;

  return (
    <section
      data-testid="awaiting-final-video"
      data-state={claimed ? "CLAIMED" : "AVAILABLE"}
      /* ⛳ THE "HANDLED ELSEWHERE" TREATMENT, borrowed verbatim in KIND from
         components/campaigns/BoostedAccountCards.tsx — the one card in this
         product that already means "someone else is doing this, there is
         nothing for you to press". Radius 0, a 3px left edge, and a 5% ground,
         so it does not read as another box you are supposed to fill in. Three
         redundant channels, colour LAST: the square edge and the caps status
         label survive greyscale, the words say it outright, and the tint only
         reinforces. The edge takes the state's own colour, so waiting quiet and
         work-in-progress pigment are told apart before a word is read. */
      className={`mt-3 border border-themed border-l-[3px] p-4 ${
        claimed
          ? "border-l-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]"
          : "border-l-[var(--foreground)] bg-[var(--surface)]"
      }`}
    >
      {/* Typographic status, not a filled pill: a 7px square in the state
          colour plus a micro-caps label. Identical to the marker
          `PostEditRequestPanel` uses, so one editing vocabulary covers both. */}
      <div className="mb-1.5 flex items-center gap-2">
        <div
          className={`h-[7px] w-[7px] shrink-0 bg-current ${
            claimed ? "text-[var(--color-primary)]" : "text-themed-muted"
          }`}
        />
        <span
          className={`text-[11px] font-semibold uppercase tracking-[0.14em] ${
            claimed ? "text-[var(--color-primary)]" : "text-themed-muted"
          }`}
        >
          {AWAITING_FINAL_VIDEO_TITLE}
        </span>
      </div>

      <p className="text-body-sm leading-relaxed text-themed">
        {awaitingFinalVideoNote(destinationName)}
      </p>

      <p className="mt-1 text-body-sm leading-relaxed text-themed-muted">
        {claimed ? AWAITING_CLAIMED_NOTE : AWAITING_UNCLAIMED_NOTE}{" "}
        {EDITOR_DELIVERY_PROMISE}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-themed-dim">
        <span className="inline-flex items-center gap-1">
          <Scissors className="h-3 w-3" aria-hidden />
          With the editors
        </span>
        {deadlineLabel ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" aria-hidden />
            {deadlineLabel}
          </span>
        ) : null}
        {creditsCharged > 0 ? (
          <span
            className="inline-flex items-center gap-1 tabular-nums"
            data-testid="awaiting-final-video-charge"
          >
            <Coins className="h-3 w-3" aria-hidden />
            {creditsCharged} credit{creditsCharged === 1 ? "" : "s"} charged
          </span>
        ) : null}
      </div>

      {/* ── THE WAY BACK OUT ─────────────────────────────────────────────── */}
      {canCancel ? (
        confirming ? (
          <div className="mt-3" data-testid="awaiting-final-video-confirm">
            <p className="text-caption text-themed-muted">
              {cancelJobConfirmNote(creditsCharged)}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="secondary"
                isLoading={cancelling}
                disabled={cancelling}
                onClick={onCancel}
                data-testid="awaiting-final-video-cancel-confirm"
              >
                {CANCEL_JOB_CONFIRM_LABEL}
              </Button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="text-caption text-themed-dim hover:text-themed"
              >
                Keep it with the editors
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            data-testid="awaiting-final-video-cancel"
            className="mt-3 inline-flex items-center text-caption font-medium text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)]"
          >
            {CANCEL_JOB_LABEL}
          </button>
        )
      ) : claimed ? (
        <p
          className="mt-3 text-caption text-themed-dim"
          data-testid="awaiting-final-video-cancel-blocked"
        >
          {CANCEL_JOB_BLOCKED_NOTE}
        </p>
      ) : null}
    </section>
  );
}
