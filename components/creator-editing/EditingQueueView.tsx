"use client";

/**
 * `/editing` — the creator's editing surface. A PORT of V2's edit-request
 * panel onto main's post-centric substrate, including the way IN.
 *
 * ═══ WHAT CAME ACROSS FROM V2, AND WHAT DID NOT ════════════════════════════
 * ACROSS: the send form (V2's "drag in your videos like ingredients"), the
 * state vocabulary with its typographic status marker, the per-state sentence,
 * withdraw, the delivery note, the ask-for-changes round trip, and the empty
 * state.
 *
 * NOT ACROSS: `EditRequest` and its three sibling models, `credits`, the
 * `Coins` icon, "short on credits", "Buy top-up credits", the balance line,
 * the plan gate, and both "Refunded:" timeout labels. Credits are off main by
 * standing rule, and the two timeout states have nothing on main that writes
 * them — see the mapping in `editing-queue-format.ts` for why they are omitted
 * rather than reworded.
 *
 * ═══ NO SECOND SEND PATH, NO SECOND ACCEPT PATH ════════════════════════════
 * The send affordance is `RawClipsArea` + `ClipsHandoffPanel` (the multi-file
 * uploader) wrapping `SendClipsToEditorButton`, imported exactly as the planner
 * and New video mount them. So a file uploaded here goes through the SAME
 * presign/confirm route, and pressing send is the SAME
 * `PATCH /api/posts/[id] { footageAction: "HAND_OFF" }`. Accept / keep / ask
 * for changes render through the SAME `EditorDeliveryCard`. This page adds
 * exactly ONE endpoint of its own, and only because nothing on main had it:
 * `POST /api/creator/editing-queue/[id]/withdraw`.
 *
 * ⚠️ MULTI-EDITOR. A creator can hold assignments in several orgs, and the
 * choice of WHICH editor receives a submission lives on
 * `SendClipsToEditorButton` (PR #1372). It arrived here for FREE, precisely
 * because this page mounts that component rather than a copy of it. `brandId`
 * is deliberately NOT passed: the draft this page mints has no campaign, so
 * the unscoped whole-account answer is the right one and every assigned editor
 * appears in the picker. Nothing here may grow a second picker.
 */
import { UnlinkedEditRequests } from "@/components/editing/UnlinkedEditRequests";
import { AssignedEditorContact } from "@/components/editing/AssignedEditorContact";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Clapperboard, Scissors, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import {
  attachPendingReference,
  BatchSendToEditorPanel,
} from "@/components/posts/composer/BatchSendToEditorPanel";
import {
  InspirationPickerPanel,
  type PendingReference,
} from "@/components/posts/InspirationPickerPanel";
import {
  RIPPLE_POOL_LABEL,
  RIPPLE_POOL_TARGET,
} from "@/lib/editor/send-clips-copy";
import { useToast } from "@/lib/toast-context";
import type { EditingQueueRow } from "@/app/api/creator/editing-queue/route";
import {
  WITHDRAW_DONE,
  WITHDRAW_LABEL,
  rowLabel,
  stateNote,
} from "@/components/creator-editing/editing-queue-format";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import type { EditingJobRow } from "@/lib/editing/jobs-list";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { RESOURCE_ERROR, useResource } from "@/lib/hooks/useResource";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";

interface QueuePayload {
  readonly visible: boolean;
  readonly editorName: string | null;
  /** FALSE until the org assigns someone. Decides send vs ask, never the page. */
  readonly hasAssignedEditor: boolean;
  /**
   * Their plan reaches Ripple's editor pool (owner, 2026-08-27). With NO
   * assignment this is what turns the page from "ask your org for an editor"
   * into a working submit surface — the send control inside `RawClipsArea`
   * carries "Ripple editors" as its destination.
   */
  readonly poolEligible: boolean;
  readonly orgs: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly rows: readonly EditingQueueRow[];
}

/**
 * Same cadence as the planner (`PostPlannerTable` 15s). Without a live
 * re-read, a cut the editor just sent back sits in the DB while this page
 * still says the job is out, until the creator hits a full reload.
 */
export const EDITING_QUEUE_POLL_MS = 15_000;

function WithdrawButton({
  postId,
  onDone,
}: {
  postId: string;
  onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/creator/editing-queue/${postId}/withdraw`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error ?? "Couldn't pull this back.");
        return;
      }
      notifyCreditsChanged(); // pulling back refunds the edit (2026-09-06)
      toast.success(WITHDRAW_DONE);
      onDone();
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      data-testid="editing-withdraw"
      className="relative mt-3 inline-flex items-center gap-1.5 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] disabled:opacity-50 after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      {WITHDRAW_LABEL}
    </button>
  );
}

function CancelPostButton({ postId, onDone }: { postId: string; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy || !confirm("Cancel this post? Your uploaded files will stay attached.")) return;
    setBusy(true);
    try {
      // The post route also withdraws any still-unclaimed edit request in the
      // same transaction. One request means a failed cancel cannot leave raw
      // footage scheduled after the editing credits were refunded.
      const response = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "CANCELLED" }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        toast.error(body.error ?? "Couldn't cancel this post.");
        onDone();
        return;
      }
      notifyCreditsChanged();
      toast.success("Post cancelled");
      onDone();
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      className="relative mt-3 inline-flex items-center gap-1.5 text-label font-medium text-[var(--color-danger)] transition-colors duration-state ease-state hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] disabled:opacity-50 after:content-[\'\'] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3"
    >
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      {busy ? "Cancelling..." : "Cancel post"}
    </button>
  );
}

const CANCELLABLE_POST_STATUSES = new Set(["SCHEDULED", "PENDING_APPROVAL", "FAILED"]);

function canCancelPostFromEditing(row: EditingQueueRow): boolean {
  if (!CANCELLABLE_POST_STATUSES.has(row.status)) return false;
  if (row.state === "EDITOR_WORKING" || row.state === "REVISING") return false;
  // AWAITING_EDITOR also covers claimed pool work; withdrawable distinguishes
  // the still-unclaimed state without guessing from display copy.
  if (row.state === "AWAITING_EDITOR") return row.withdrawable;
  return true;
}

/**
 * What this creator can DO to a row, drawn under it by `EditingJobsList`.
 *
 * The list itself owns no actions and knows nothing about deliveries, sends or
 * withdrawals: it takes a render slot, and this is what the creator side puts
 * in it. The editor side puts nothing in it today, which is the whole reason
 * the slot exists instead of a `viewer === "CREATOR"` branch inside the list.
 *
 * Every control here is the SAME one the planner mounts. No second accept path
 * and no second send path, exactly as before.
 */
function RowActions({
  row,
  impersonating,
  onChanged,
}: {
  row: EditingQueueRow;
  impersonating: boolean;
  onChanged: () => void;
}) {
  if (impersonating) {
    // Only worth saying on a row that WOULD have offered a choice. On every
    // other row it was a notice about nothing.
    if (row.state !== "DELIVERED" && row.state !== "READY_TO_SEND") return null;
    return (
      <p
        className="text-label leading-relaxed text-themed-dim"
        data-testid="editing-impersonation-notice"
      >
        You are viewing this account read only, so the choice has to be made by
        the creator.
      </p>
    );
  }

  // The list row already prints the state, who has it and how long they have
  // had it. `stateNote` is only worth repeating on a row that ASKS the creator
  // for something, where the sentence explains the choice: on every other row
  // it restated the line directly above it.
  //
  // ⚠️ EMPTY IS A REAL ANSWER, not a bug. `stateNote` returns "" for
  // READY_TO_SEND (owner, 2026-09-01: *"add anything else send it remove that
  // text"*), and rendering an empty <p> would leave the hole the deletion was
  // meant to close.
  const explains = row.state === "DELIVERED" || row.state === "READY_TO_SEND";
  const note = explains ? stateNote(row.state, row) : "";

  return (
    <>
      {note ? (
        <p className="text-caption leading-relaxed text-themed-muted">{note}</p>
      ) : null}
      {row.state === "DELIVERED" ? (
        <EditorDeliveryCard
          postId={row.id}
          editedVideo={row.editedVideo}
          editedVideoUrl={row.editedVideoUrl}
          currentVideoId={row.videoId}
          onUsed={onChanged}
          onDismissed={onChanged}
          onRevisionRequested={onChanged}
        />
      ) : null}
      {row.state === "READY_TO_SEND" ? (
        <div className="mt-1">
          <SendClipsToEditorButton
            postId={row.id}
            status={row.status}
            creativePhase="FILMING"
            hasVideo={Boolean(row.videoId) || row.editAssetCount > 0}
            size="panel"
            // Owner, 2026-09-01: *"the costs 4... subtext remove that"*. The
            // figure stays on the button; the paragraph goes. See `costNote`.
            costNote={false}
            onUpdated={onChanged}
          />
        </div>
      ) : null}
      {row.withdrawable ? (
        <WithdrawButton postId={row.id} onDone={onChanged} />
      ) : null}
      {canCancelPostFromEditing(row) ? (
        <CancelPostButton postId={row.id} onDone={onChanged} />
      ) : null}
    </>
  );
}

/**
 * The wire row this page already fetched, as the shared jobs list reads it.
 *
 * ⚠️ ONE MAPPING, HERE. The editor's route builds the same shape from its own
 * columns. Neither side may add a field the other cannot fill, which is what
 * keeps `EditingJobsList` a single component rather than two that drift.
 */
function toJobRow(row: EditingQueueRow): EditingJobRow {
  return {
    id: row.id,
    state: row.state,
    // The BRAND is the counterpart a creator recognises. Their editor is named
    // in the sentence under the row, so falling back to the editor keeps a
    // campaign-less draft from rendering an anonymous avatar.
    /**
     * ⚠️ THE POST, THEN THE DEAL — NEVER THE EDITOR. Owner, 2026-08-28, on a
     * card whose title, picker and send button all read "afableogs": *"fix this
     * ui"*.
     *
     * This fell back to `editorName` when a draft had no campaign, so the card
     * was titled with the destination while the send control one line below
     * named it twice more. Three copies of one word, and the row's actual
     * subject — the post — demoted to grey subtitle.
     *
     * `rowLabel(row)` is the post's own name and is already computed for the
     * headline below, so the title costs nothing new. The editor is not lost:
     * the picker and the button both state it, and for a job already at an
     * editor the sentence under the row says who has it.
     */
    counterpartName: row.campaignName ?? rowLabel(row),
    counterpartImage: row.campaignLogo,
    headline: rowLabel(row),
    clipCount: row.clipCount,
    refCount: row.refCount,
    // A job that has not started has no hand-off stamp, so the schedule date is
    // the only honest "when did this appear" the row has.
    submittedAt: row.editStartedAt ?? row.scheduledAt,
    editStartedAt: row.editStartedAt,
    editorDeliveredAt: row.editorDeliveredAt,
    editClaimDueAt: row.editClaimDueAt,
    editDeliveryDueAt: row.editDeliveryDueAt,
    paused: row.paused,
    href: `/posts/${row.id}`,
    detail: row.detail,
  };
}

/**
 * "Your org has not given you an editor yet."
 *
 * ⚠️ WHO STILL REACHES THIS, AS OF 2026-08-21. The page no longer opens for an
 * unassigned creator at all (owner: *"… and also dont see the editing page"*),
 * so this is NOT the general "waiting for an editor" state any more. It is the
 * creator whose assignment was taken away while a job was still IN FLIGHT:
 * `resolveEditingPageAccess` keeps their page open so the held post is not
 * stranded, and this card is how they get an editor back.
 *
 * There is no editor picker and never will be (owner, 2026-08-19: *"actual
 * dont implament editor choosing, only allow the org to assign it to them"*).
 * One button, which tells the people who can make an assignment.
 *
 * ⚠️ NO DISABLED HAND-OFF IS RENDERED HERE, and none anywhere else either. A
 * hand-off with no assignment is refused by `PATCH /api/posts/[id]` and, worse,
 * notifies nobody even if it were not. Every send control is now HIDDEN in this
 * state, not greyed. This card is the one control the server really does accept
 * for this creator, which is why it is the only thing rendered.
 *
 * It renders only when there is an org that COULD assign: the route 409s with
 * "None of your orgs has an editor to assign" otherwise, and a button whose
 * only outcome is that sentence is worse than no button.
 */
function AskForEditorCard({ orgs }: { orgs: QueuePayload["orgs"] }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  // "A, B has editors" is the plural bug a screenshot caught. One org keeps
  // "has", several get "and" plus "have".
  const names = orgs.map((o) => o.name);
  const who =
    names.length === 0
      ? null
      : names.length === 1
        ? `${names[0]} has editors`
        : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} have editors`;

  const ask = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/creator/editing-queue/request-editor", {
        method: "POST",
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(body.error ?? "Couldn't send the request.");
        return;
      }
      setAsked(true);
      toast.success("Your org has been told you are waiting for an editor.");
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      data-testid="editing-no-editor"
      className="mt-6 rounded-xl border border-themed bg-[var(--surface)] p-5"
    >
      <h2 className="text-body-sm font-medium text-themed">
        You do not have an editor yet
      </h2>
      <p className="mt-1.5 max-w-prose text-caption leading-relaxed text-themed-muted">
        {who
          ? `${who}. Your org assigns one to you, so ask and they will pair you up. Once you have an editor you can send clips from right here.`
          : "Your org assigns editors, so ask and they will pair you up. Once you have an editor you can send clips from right here."}
      </p>
      {asked ? (
        <p
          data-testid="editing-no-editor-asked"
          className="mt-3 text-caption text-[var(--color-success)]"
        >
          Asked. You will see the send controls here as soon as someone is
          assigned to you.
        </p>
      ) : (
        <Button
          type="button"
          size="sm"
          className="mt-4"
          isLoading={busy}
          disabled={busy}
          onClick={() => void ask()}
          data-testid="editing-request-editor"
        >
          Ask for an editor
        </Button>
      )}
    </section>
  );
}

/**
 * The way IN — V2's "Send this to an editor" entry point, over main's uploader.
 *
 * ═══ ONE FLOW, OPEN ON ARRIVAL, ASKING ONE QUESTION ════════════════════════
 * Owner, 2026-08-28, five complaints that are one page:
 *   *"It should just be expanded in the first place and then ask for a single
 *   video or batch videos"*
 *   *"why is there 'Choose video to edit' when you're supposed to edit, like,
 *   upload the clips? Those should be combined not like two separate things.
 *   Clips include the video"*
 *   *"On the single option there's not even a reference video selector."*
 *   *"Each single video should have a reference video"*
 *   *"it should use the reference video slide out selector not like forcing
 *   someone to paste in the Instagram or Tik Tok link"*
 *
 * So: no collapsed dashed opener, no second "what are you sending?" screen.
 * The panel is open, and the ONE question it asks is one video or several.
 * Everything else follows from that answer.
 *
 * ═══ WHY THERE IS NO LONGER A "VIDEO TO EDIT" BOX ══════════════════════════
 * This panel used to carry TWO uploads: a single `videoId` through
 * `uploadVideoFile` ("The video to edit"), and the clip tray under it. The
 * argument was that `PATCH /api/posts/[id] { footageAction: "HAND_OFF" }` gated
 * on `Boolean(post.videoId)` and a clips-only post would be refused.
 *
 * ⛳ THAT IS NO LONGER TRUE, AND HAS NOT BEEN SINCE THE MULTI-FILE HAND-OFF.
 * The route computes `hasStagedClips` — `post.videoId` **or** at least one
 * `PostEditAsset` — and hands `THAT` to `planFootageTransition`
 * (app/api/posts/[id]/route.ts, the `footageAction` branch). A clips-only
 * hand-off is accepted server-side, `SendClipsToEditorButton` already enables
 * on the panel's stored/pending readiness plus `hasVideo`, and the Plan flow has shipped clips-only
 * hand-offs for weeks. The second box was asking the creator to answer, twice
 * and in two vocabularies, a question the server stopped asking.
 *
 * One area now: everything they shot, in one place, which is the owner's
 * *"Clips include the video"*.
 *
 * The draft is minted LAZILY by `ensureDraft`, on the first file and never
 * before: opening the page must not litter the planner with empty rows. That is
 * the same `POST /api/posts/draft` the planner's "+ Add" uses, and the send is
 * the same `SendClipsToEditorButton` every other surface mounts.
 */
/**
 * ⛳ THE ONE STEP BETWEEN THE ROW AND THE HAND-OFF, on the single path.
 *
 * Exported and pure-ish (one `fetch`) because it is the only piece of this
 * panel that can lose a creator money, and driving it through the DOM means
 * first getting a file past jsdom's file-input handling. Mounted as
 * `SendClipsToEditorButton`'s `beforeHandOff`.
 *
 * Two rules, and the second is a rail check, not a preference:
 *   1. A picked reference is ATTACHED FIRST. `createEditRequest` refuses
 *      `NO_REFERENCE_VIDEO` (Q12.3) before it debits, so a hand-off sent first
 *      comes back as a 400 the creator cannot act on.
 *   2. NO reference and the destination is Ripple's pool ⇒ refuse here, in
 *      words, rather than let the server say it in an error code. A hand-off to
 *      the org's OWN editor raises no EditRequest and needs none.
 */
export async function replayReferenceBeforeHandOff(
  reference: PendingReference | null,
  postId: string,
  editorUserId: string | null,
): Promise<string | null> {
  if (reference) return attachPendingReference(postId, reference);
  return editorUserId === RIPPLE_POOL_TARGET
    ? `Pick a reference video first. ${RIPPLE_POOL_LABEL} need a video to cut toward.`
    : null;
}

function ModeTab({
  active,
  label,
  testId,
  onClick,
}: {
  active: boolean;
  label: string;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      data-testid={testId}
      className={`min-h-8 rounded-md px-3 text-label font-medium transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
        active
          ? "bg-[var(--surface)] text-themed shadow-sm"
          : "text-themed-dim hover:text-themed"
      }`}
    >
      {label}
    </button>
  );
}

function SubmitPanel({
  editorName,
  onSent,
}: {
  editorName: string | null;
  onSent: () => void;
}) {
  /**
   * ⛳ THE ONE QUESTION, AND IT IS ALWAYS ON SCREEN. It was a two-card screen
   * behind a collapsed row, which is two presses before a creator reaches an
   * upload control on the page whose whole job is uploading.
   */
  const [mode, setMode] = useState<"single" | "batch">("single");
  const [postId, setPostId] = useState<string | null>(null);
  /**
   * ⛳ THE SINGLE PATH'S REFERENCE VIDEO — it had none at all, which on the
   * POOL rail meant a send the server was always going to refuse
   * (`createEditRequest` → `NO_REFERENCE_VIDEO`, Q12.3).
   *
   * Held pending, not attached on pick: the draft does not exist until the
   * first file lands, and a creator may pick the reference first.
   * {@link attachPendingReference} replays it in `beforeHandOff`, which is the
   * same replay the batch rail runs.
   */
  const [reference, setReference] = useState<PendingReference | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const toast = useToast();
  const drafting = useRef(false);

  const ensureDraft = useCallback(async (): Promise<string | null> => {
    if (postId) return postId;
    if (drafting.current) return null;
    drafting.current = true;
    try {
      const res = await fetch("/api/posts/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (!res.ok || !body.id) {
        toast.error(body.error ?? "Couldn't start a post to send.");
        return null;
      }
      setPostId(body.id);
      return body.id;
    } catch {
      toast.error("Network error starting a post.");
      return null;
    } finally {
      drafting.current = false;
    }
  }, [postId, toast]);

  const reset = () => {
    setPostId(null);
    setReference(null);
  };

  return (
    <section className="mt-6" data-testid="editing-submit">
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-body-sm font-medium text-themed">
            {editorName ? `Send to ${editorName}` : "Send for editing"}
          </h2>
          {/* ⛳ THE ANSWER IS A TAB, NOT A SCREEN. The two flows still run end
              to end differently, but the QUESTION is small enough to live on
              one row, and a creator who picked wrong changes it in one press
              instead of backing out of a screen. */}
          <div
            role="radiogroup"
            aria-label="How many videos are you sending?"
            className="flex items-center gap-0.5 rounded-lg bg-[var(--surface-secondary)] p-0.5"
          >
            <ModeTab
              active={mode === "single"}
              label="One video"
              testId="editing-submit-single"
              onClick={() => setMode("single")}
            />
            <ModeTab
              active={mode === "batch"}
              label="Several"
              testId="editing-submit-batch"
              onClick={() => setMode("batch")}
            />
          </div>
        </div>

        {mode === "batch" ? (
          <BatchSendToEditorPanel
            onSent={onSent}
            // Back to ONE VIDEO, not to a chooser that no longer exists.
            onCancel={() => setMode("single")}
          />
        ) : (
          /* ⛳ THE REFERENCE IS FIRST IN THE DOM AND SECOND ON A WIDE SCREEN.
             Source order is what a 430px column and a screen reader follow, and
             stacked BELOW the footage the reference control sat under the send
             button — seen rendered at 430, and a control a creator only meets
             after the press is a control they never use. `lg:order` puts it back
             on the right where the width allows both. */
          <div className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-start">
            {/* ⛳ THE REFERENCE SELECTOR THE SINGLE PATH NEVER HAD. Same
                slide-out the batch cards open, same pick-only replay. */}
            <div className="rounded-md border border-themed p-3 lg:order-2 lg:w-80 lg:shrink-0">
              <h3 className="flex items-center gap-2 text-[13px] font-medium text-themed">
                <Clapperboard
                  className="h-3.5 w-3.5 text-themed-muted"
                  aria-hidden="true"
                />
                Reference video
              </h3>
              <p className="mt-0.5 mb-2 text-[12px] text-themed-dim">
                The video you want this cut like.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                data-testid="editing-pick-reference"
                className={`min-h-9 w-full truncate rounded-md border px-2.5 py-1.5 text-left text-caption transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
                  reference
                    ? "border-themed text-themed"
                    : "border-dashed border-themed-strong text-themed-muted hover:text-themed"
                }`}
              >
                {reference
                  ? reference.snapshot?.title?.trim() || "Reference added"
                  : "Choose a reference video"}
              </button>
              {reference ? (
                <button
                  type="button"
                  onClick={() => setReference(null)}
                  data-testid="editing-clear-reference"
                  className="relative mt-2 min-h-11 text-label font-medium text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:min-h-0"
                >
                  Remove
                </button>
              ) : null}
            </div>
            {/* ⛳ ONE AREA FOR EVERYTHING THEY SHOT. The clips ARE the video;
                see the module note above for why the second box is gone. */}
            <div className="min-w-0 lg:order-1 lg:flex-1">
              <RawClipsArea postId={postId} ensurePostId={ensureDraft} showSendToggle={false}>
                <SendClipsToEditorButton
                  postId={postId}
                  ensurePostId={ensureDraft}
                  creativePhase="NOT_STARTED"
                  hasVideo={false}
                  size="panel"
                  beforeHandOff={(id, editorUserId) =>
                    replayReferenceBeforeHandOff(reference, id, editorUserId)
                  }
                  onUpdated={() => {
                    // The draft has left for the editor, so the next send needs
                    // a NEW draft. Forgetting this is how a second submission
                    // would pile more clips onto the post already out at the
                    // editor.
                    reset();
                    onSent();
                  }}
                />
              </RawClipsArea>
            </div>

          </div>
        )}
      </div>

      {/* Pick-only: the draft may not exist yet, so the choice is replayed
          against the row in `beforeHandOff` above. */}
      {pickerOpen ? (
        <InspirationPickerPanel
          postId={null}
          open
          onClose={() => setPickerOpen(false)}
          onPicked={() => {}}
          onPickOnly={(picked) => {
            setReference(picked);
            setPickerOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

export function EditingQueueView() {
  const { impersonating } = useImpersonationStatus();

  // ⚠️ THIS LOADER MUST THROW ON A NON-2xx, and that is the whole fix here.
  // It used to be `if (res.ok) setData(...)` with a `finally { setLoaded(true) }`
  // and no error branch, so a 500 or an expired session rendered the SAME page
  // as an empty queue: "Nothing is with your editor right now" / "You do not
  // have an editor" to a creator with live jobs and an assigned editor — and,
  // because the send panel hangs off `hasAssignedEditor`, no way to submit
  // either. See lib/hooks/useResource.ts.
  const loadQueue = useCallback(async (): Promise<QueuePayload> => {
    const res = await fetch("/api/creator/editing-queue");
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Request failed (${res.status})`);
    }
    return (await res.json()) as QueuePayload;
  }, []);

  const { status, data: payload, error, reload } = useResource(loadQueue);
  const load = reload;

  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    };
    const id = setInterval(tick, EDITING_QUEUE_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  if (status === "loading") {
    return (
      <div className="flex items-center justify-center py-24">
        <RippleLoader label="Loading" />
      </div>
    );
  }

  if (status === "error" || !payload) {
    return (
      <div className="mx-auto w-full max-w-7xl" data-testid="editing-page">
        <h1 className="text-heading-3 text-themed">Editing</h1>
        <section
          data-testid="editing-load-error"
          className="mt-8 rounded-xl border border-themed bg-[var(--surface)] p-8 text-center"
        >
          <h2 className="text-body-sm font-medium text-themed">
            We couldn&apos;t load your editing queue
          </h2>
          <p className="mx-auto mt-2 max-w-md text-caption leading-relaxed text-themed-muted">
            {error ?? RESOURCE_ERROR} Nothing has been lost. Any job already
            with your editor is still there.
          </p>
          <Button
            variant="secondary"
            className="mt-4"
            onClick={() => void reload()}
          >
            Try again
          </Button>
        </section>
      </div>
    );
  }

  const data = payload;
  const { rows, editorName } = data;
  const who = editorName ?? "your editor";
  // The landing view is no longer a tab that can be empty while the work sits
  // one click away: the list opens on ALL, ordered by whose turn it is.
  const jobs = rows.map(toJobRow);

  return (
    <SendClipsAccessProvider>
      <div
        className="mx-auto w-full max-w-7xl"
        data-testid="editing-page"
      >
        <h1 className="text-heading-3 text-themed">Editing</h1>
        {/* ⛳ ONE LINE. It read: "…follow every job here: who has it, what they
            are doing with it, and the finished cut the moment it comes back."
            Every one of those three facts is a column on the row below it, and
            the empty state said the same sentence a second time. Owner,
            2026-08-28: *"It's hella cramped and it's hella wordy"*. */}
        <p className="mt-1.5 max-w-prose text-body-sm text-themed-muted">
          {data.hasAssignedEditor
            ? `Send clips to ${who} and follow every job here.`
            : "Send clips for editing and follow every job here."}
        </p>

        {/* The way in sits ABOVE the queue on purpose. The owner asked for a
            page a creator can submit from, and a send control under three
            sections of history is a control nobody finds on a full account. */}
        {/* ⚠️ `|| poolEligible` (owner, 2026-08-27). A creator with no
            assignment but a pool-eligible plan gets the SUBMIT panel, not the
            ask: their destination is Ripple's editors and it works today. The
            ask card survives for the creator who has neither — an unassigned
            FREE creator in an org that employs editors. */}
        {impersonating ? null : data.hasAssignedEditor || data.poolEligible ? (
          <SubmitPanel editorName={editorName} onSent={() => void load()} />
        ) : data.orgs.length > 0 ? (
          <AskForEditorCard orgs={data.orgs} />
        ) : null}

        {rows.length === 0 ? (
          <section
            data-testid="editing-empty"
            className="mt-8 rounded-xl border border-themed bg-[var(--surface)] p-8 text-center"
          >
            <Scissors
              className="mx-auto h-5 w-5 text-themed-dim"
              aria-hidden="true"
            />
            <h2 className="mt-3 text-body-sm font-medium text-themed">
              Nothing is with your editor right now
            </h2>
            <p className="mx-auto mt-2 max-w-md text-caption leading-relaxed text-themed-muted">
              {data.hasAssignedEditor
                ? `Drop your clips in above and send them to ${who}.`
                : data.poolEligible
                  ? "Drop your clips in above and send them to Ripple editors."
                  : "You do not have an editor right now. Once your org assigns you one, send your clips from here."}
            </p>
            <Link
              href="/posts/create"
              data-testid="editing-empty-cta"
              className="mt-4 inline-flex min-h-11 items-center text-control font-medium text-[var(--link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
            >
              Go to your planner
            </Link>
          </section>
        ) : null}

        <UnlinkedEditRequests />

        {rows.length > 0 ? (
          <div className="mt-8">
            <EditingJobsList
              viewer="CREATOR"
              rows={jobs}
              emptyTitle="Nothing is with your editor right now"
              emptyBody="Send your clips above and every job shows up here."
              /* ⚠️ NO `assetsEndpoint` ON THIS SIDE, AND THAT IS DELIBERATE.
                 `ReadOnlyPostDetail` hands the endpoint to `EditorClipAssets`,
                 which derives an OUTBOUND delivery tray from it, headed "Files
                 you delivered" and carrying an upload control. That is the
                 EDITOR's half of the hand-off, written in the editor's voice;
                 on the creator's page it is the wrong sentence and a write path
                 they do not own. The creator still gets the post, the caption,
                 the script, their video and the REFERENCE VIDEO, and the cut
                 their editor sent back is already on the row through
                 `EditorDeliveryCard`. A read-only file list for this side is
                 its own ticket. */
              renderRowActions={(job) => {
                const row = rows.find((r) => r.id === job.id);
                return row ? (
                  <div className="space-y-2">
                  <AssignedEditorContact contact={row.editorContact} />
                  <RowActions
                    row={row}
                    impersonating={impersonating}
                    onChanged={() => void load()}
                  />
                  </div>
                ) : null;
              }}
            />
          </div>
        ) : null}
      </div>
    </SendClipsAccessProvider>
  );
}
