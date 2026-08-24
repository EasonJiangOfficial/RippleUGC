"use client";

/**
 * Planner-row footage actions. APPROVE stays local; the row reviews a
 * delivered cut by opening the slide-out.
 * Callers: PostPlannerTable rows.
 *
 * ── WHY THE ROW NO LONGER OFFERS "Send clips to {editor}" ──────────────────
 *
 * Owner, 2026-08-19, on a screenshot of the pill inside a planner row:
 * *"remove this from post planner rows"*.
 *
 * It stays on every OTHER surface: the planner slide-out, the Plan flow's
 * clips step, and /posts/[id]. This is deliberately a PARTIAL reversal of
 * PR #1364, which dropped a `hasVideo` gate so the control would stop
 * vanishing on plan-created rows. That fix was right and is untouched where it
 * mattered; the owner simply does not want the control in the row itself,
 * where a table cell has no room for the drop zone, the editor picker or the
 * refusal sentence that make it usable.
 *
 * ── WHY THE ROW NO LONGER OFFERS "Approve video" ON A DELIVERED CUT ────────
 *
 * It used to render a green, check-marked "Approve video" whenever the row was
 * FEEDBACK + DONE, and that button PATCHes `{ footageAction: "APPROVE" }`,
 * which stamps `footageApprovedAt` and NEVER touches `videoId`. `videoId` is
 * what the publish path posts, so on a row with a delivered cut the creator
 * pressed a green approve-shaped button, believed they had accepted the edit,
 * and Ripple published their RAW CLIPS to real accounts. lib/posts/editor-hold.ts
 * says it in as many words: "footageApprovedAt is deliberately NOT the signal".
 *
 * The real acceptance control is "Use this video" in EditorDeliveryCard, and
 * two controls must not both look like acceptance. So the row asks the SAME
 * question the publish hold asks — `hasUnacceptedEdit`, the very predicate that
 * holds the post, so the button and the hold can never drift — and when there
 * IS an unaccepted delivery it renders a neutral "Review the edit" that opens
 * the slide-out where the real accept / request-changes / keep-original
 * decision lives. Nothing on that path can stamp an approval.
 *
 * APPROVE survives for the case it was honest in: a FEEDBACK row with NO
 * delivered cut (the editor sent the file out of band). There is no hold to
 * release there, so "the edit looks good" is exactly what it says.
 */
import { useCallback, useState } from "react";
import { Check, Scissors } from "lucide-react";
import type { CreativePhase } from "@/lib/planner/creative-phase";
import { hasUnacceptedEdit } from "@/lib/posts/editor-hold";

interface FootageWorkflowActionsProps {
  readonly postId: string;
  readonly creativePhase: CreativePhase;
  readonly editorState: string;
  readonly hasVideo: boolean;
  /** The row's current `videoId` — what would publish today. */
  readonly videoId?: string | null;
  /** The editor's delivered cut (`ScheduledPost.editedVideoId`). */
  readonly editedVideoId?: string | null;
  /** The post's campaign org — scopes the send-clips gate to match the server. */
  readonly brandId?: string | null;
  readonly footageApprovedAt?: string | null;
  /** Opens this row's slide-out, where EditorDeliveryCard lives. */
  readonly onReviewDelivery?: () => void;
  readonly onUpdated: (patch: {
    creativePhase: string;
    editorState?: string;
    footageApprovedAt?: string | null;
  }) => void;
}

export function FootageWorkflowActions({
  postId,
  creativePhase,
  editorState,
  hasVideo,
  videoId,
  editedVideoId,
  brandId,
  footageApprovedAt,
  onReviewDelivery,
  onUpdated,
}: FootageWorkflowActionsProps) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runApprove = useCallback(async () => {
    setPending("APPROVE");
    setError(null);
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ footageAction: "APPROVE" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        creativePhase?: string;
        editorState?: string;
        footageApprovedAt?: string | null;
      };
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Action failed");
        return;
      }
      onUpdated({
        creativePhase: data.creativePhase ?? creativePhase,
        editorState: data.editorState ?? editorState,
        footageApprovedAt: data.footageApprovedAt ?? footageApprovedAt ?? null,
      });
    } catch {
      setError("Network error. Try again.");
    } finally {
      setPending(null);
    }
  }, [postId, creativePhase, editorState, footageApprovedAt, onUpdated]);

  // FILMING / NOT_STARTED renders NOTHING here. The hand-off moved off the row
  // (owner, 2026-08-19) and lives in the slide-out, the Plan flow's clips step
  // and /posts/[id]. Opening the row is one click and gives the creator the
  // drop zone, the editor picker and the reason line the cell cannot hold.
  if (creativePhase === "FILMING" || creativePhase === "NOT_STARTED") {
    return null;
  }

  // ── ONE treatment for both row actions ──────────────────────────────────
  // "Review the edit" and "Approve video" do the same job — they are the
  // decision this row is waiting on — so they look the same. They used to be
  // an amber tint and a green tint: two status hues spent on ACTIONS, while
  // the nav tab above them wore the solid accent. The row's own state is
  // already said by its status chip and its left rule (the `/editing` idiom),
  // so the button is now the neutral raised plate `/editing` uses for "Use
  // this video", and no row action outranks the view's one filled accent.
  //
  // It is a RAISED plate, not a flush one: on `--surface-secondary` with a
  // hairline border it read QUIETER than the tinted status chip beside it,
  // so the row's decision looked less important than the row's state. Same
  // hue, same size — `--surface` over the row, the strong hairline, a
  // shadow and a semibold label are what make it read as the foreground
  // object. Still no accent fill: the view keeps its zero filled buttons.
  //
  // An undecided delivery outranks everything else on this row, and it is NOT
  // gated on `footageApprovedAt`: a creator who already pressed the old
  // "Approve video" still has an unaccepted cut and still needs the way out.
  if (hasUnacceptedEdit({ videoId, editedVideoId })) {
    return (
      <div className="flex flex-col gap-0.5" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => onReviewDelivery?.()}
          data-testid="review-editor-delivery"
          className="inline-flex items-center gap-1 rounded-md border border-themed-strong bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-themed shadow-sm transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
        >
          <Scissors className="h-3 w-3" aria-hidden />
          Review the edit
        </button>
        <span className="text-[10px] text-themed-dim">Not published yet</span>
      </div>
    );
  }

  if (
    creativePhase === "FEEDBACK" &&
    editorState === "DONE" &&
    !footageApprovedAt
  ) {
    return (
      <div className="flex flex-col gap-0.5" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => void runApprove()}
          className="inline-flex items-center gap-1 rounded-md border border-themed-strong bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-themed shadow-sm transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
        >
          <Check className="h-3 w-3" />
          {pending === "APPROVE" ? "Saving…" : "Approve video"}
        </button>
        {error ? <span className="text-[10px] text-[var(--color-danger)]">{error}</span> : null}
      </div>
    );
  }

  return null;
}
