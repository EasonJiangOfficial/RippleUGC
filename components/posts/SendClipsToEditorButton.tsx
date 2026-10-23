"use client";

/**
 * Shared HAND_OFF control. Wires planner rows, New video upload, and the
 * post slideout to PATCH /api/posts/[id] { footageAction: "HAND_OFF" }.
 * Owner: copy names the editor; Lite/FREE with no assignment is disabled.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import {
  RIPPLE_POOL_LABEL,
  RIPPLE_POOL_TARGET,
  canSeeAutoEditingUi,
  sendClipsRefusalReason,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import { EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";
import { useHasEditAssets } from "@/components/posts/ClipsHandoffPanel";
import { canSendClipsToEditor, type SendClipsRow } from "@/lib/posts/editor-hold";
import { useAwaitingEditorRefresh } from "@/components/posts/use-awaiting-editor";

import {
  credits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
import { EditCostNote } from "@/components/credits/ActionCostNote";
import { EditorNoteField } from "@/components/editing/EditorNoteField";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
export function SendClipsToEditorButton({
  postId,
  videoIdToAttach,
  ensurePostId,
  status,
  creativePhase,
  job,
  hasVideo,
  referenceVideoId,
  brandId,
  size = "row",
  costNote = true,
  onUpdated,
  beforeHandOff,
  onChooseReference,
}: {
  readonly postId: string | null;
  readonly videoIdToAttach?: string | null;
  readonly ensurePostId?: () => Promise<string | null>;
  /**
   * `ScheduledPost.status`. Omit ONLY where no row exists yet (the New video
   * composer, the /editing submit panel) — see `canSendClipsToEditor`.
   */
  readonly status?: string | null;
  /** Not a gate: Editing is a column anyone may use (owner, 2026-10-13). */
  readonly creativePhase?: string | null;
  /**
   * The post's JOB state (`editClaimDueAt`, `editDeliveryDueAt`, `videoId`,
   * `editedVideoId`, `editorState`, `openPaidEditRequest`). A job already out,
   * a cut awaiting the creator's choice, or a finished round hides the
   * control. Omit only where no row exists yet.
   */
  readonly job?: Omit<SendClipsRow, "status">;
  readonly hasVideo: boolean;
  /** Current post reference, or a pending reference that beforeHandOff will attach. */
  readonly referenceVideoId?: string | null;
  /** Open this surface's reference picker without discarding its upload state. */
  readonly onChooseReference?: () => void;
  /**
   * The post's campaign org (`campaign.brandId`). Scopes the gate to the SAME
   * org the server HAND_OFF scopes it to (app/api/posts/[id]/route.ts), so an
   * editor assigned in another community can no longer light this button up
   * and then be refused. Omit for a campaign-less post — it has no org.
   */
  readonly brandId?: string | null;
  /**
   * Draw the credit sentence under a `size="panel"` button. Owner, 2026-09-01,
   * on the /editing job card: *"the costs 4... subtext remove that"*. It is the
   * PARAGRAPH he deleted, not the price — the figure stays on the button label,
   * which is where this repo puts the cost of a control that spends. Every
   * roomier surface (the slide-out, the composer's video step, /posts/[id])
   * keeps it, so the sentence is only gone from the one cramped card.
   */
  readonly costNote?: boolean;
  /**
   * ⛳ ONE STEP THE CALLER OWNS, RUN BETWEEN THE ROW AND THE HAND-OFF.
   *
   * It exists for the /editing submit panel's REFERENCE VIDEO. That surface
   * mints its draft lazily, so the reference the creator picked has nothing to
   * attach to until this control has already run `ensurePostId` — and it must
   * be attached BEFORE the hand-off, because `createEditRequest` refuses
   * `NO_REFERENCE_VIDEO` (Q12.3) on the pool rail.
   *
   * Resolves with a sentence to ABORT (shown exactly where a server refusal
   * would be), or `null` to carry on. It is handed the destination the creator
   * chose in THIS control's own picker. Every destination requires a reference;
   * pending references must be attached before sending.
   *
   * ⚠️ It must not spend anything and must not hand off. This is the same
   * shape `videoIdToAttach` already has (a PATCH before the PATCH), kept as a
   * callback rather than a second data prop because what it does is the
   * caller's business, not this control's.
   */
  readonly beforeHandOff?: (
    postId: string,
    editorUserId: string | null,
  ) => Promise<string | null>;
  readonly size?: "row" | "panel";
  readonly onUpdated?: (patch: {
    creativePhase: string;
    editorState?: string;
    footageApprovedAt?: string | null;
    /** The named job's claim clock, so the caller stops offering a re-send. */
    editClaimDueAt?: string | null;
    /** True after a pool send: a paid request is now open on this post. */
    openPaidEditRequest?: boolean;
  }) => void;
}) {
  const access = useSendClipsAccess(brandId);
  // ⚠️ UNCONDITIONAL, AND UP HERE WITH THE OTHER HOOKS. This component has
  // several early `return null` guards below (no editor assigned, auto editing
  // off, the post already out at an editor), so a `useCreditBalance()` placed
  // next to the value it feeds renders a different NUMBER OF HOOKS on
  // different passes — React throws "Rendered more hooks than during the
  // previous render" and the whole tree dies. Q8 and the price both come off
  // this one read; see `cost` further down.
  const { balance } = useCreditBalance();
  // Inside a ClipsHandoffPanel, confirmed FILES are footage too. Pending rows
  // are stronger than the legacy `hasVideo` fallback: an existing planner
  // video must not make Send eligible while a newly selected batch is still
  // uploading, or the successful handoff can unmount the queue mid-transfer.
  // `null` means there is no panel, so legacy callers still use `hasVideo`.
  const panelAssets = useHasEditAssets();
  const toast = useToast();
  /**
   * ⛳ THE ENCLOSING CARD'S RE-READ. This control is passed into
   * `RawClipsArea` (and the Plan step's `UploadArea`) as CHILDREN, so it can
   * never reach that card's `useAwaitingEditor` state by prop. A no-op where
   * there is no card — the planner table row has none. See
   * components/posts/use-awaiting-editor.ts.
   */
  const refreshAwaiting = useAwaitingEditorRefresh();
  // Ties the visually-hidden refusal text to the button it refuses. Up here
  // with the other hooks: several `return null` guards sit below.
  const reasonId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState({ postId, text: "" });
  const notes = noteDraft.postId === null || noteDraft.postId === postId ? noteDraft.text : "";
  useEffect(() => {
    setNoteDraft((current) => current.postId === postId ? current : {
      postId,
      // Creating this draft's row must not erase its brief. Selecting a
      // different existing post must not inherit it.
      text: current.postId === null ? current.text : "",
    });
  }, [postId]);
  /**
   * ⚠️ A REF, NOT THE `pending` STATE, AND BOTH ARE KEPT.
   *
   * `setPending(true)` does not change `pending` until the next render, and the
   * `disabled` attribute only lands on the DOM after that render. Two clicks
   * inside one frame therefore both read `pending === false` and both fire.
   * The ref flips SYNCHRONOUSLY, inside the first handler, so the second press
   * returns before it reaches `fetch`. `pending` stays because it is what makes
   * the control LOOK busy; this is what makes it BE busy.
   *
   * The server is still the authority — `createEditRequest`'s deterministic
   * `clientKey` id collapses a duplicate pool send into one request and one
   * 4-credit debit — but a client that can fire twice is a client that shows
   * two toasts and races two responses for one action.
   */
  const inFlight = useRef(false);
  const currentPost = useRef(postId);
  const requestOwner = useRef<{ postId: string | null } | null>(null);
  useEffect(() => {
    currentPost.current = postId;
    const owner = requestOwner.current;
    if (owner && owner.postId !== null && owner.postId !== postId) {
      requestOwner.current = null;
      inFlight.current = false;
      setPending(false);
      setError(null);
    }
  }, [postId]);
  useEffect(() => () => {
    requestOwner.current = null;
  }, []);

  // ── WHICH editor gets these clips ─────────────────────────────────────────
  //
  // Owner, 2026-08-19: *"creators can have eidtors in more than one org at once
  // ... all editors that theyre assigend should show up in all surfaces where
  // the creator sends raw clips ... the creator should be able to choose which
  // editor its sending it to"*. This control is the ONE the four surfaces share
  // (planner row, slide-out, Plan clips step, /posts/[id]), so the choice lives
  // here and every surface gets it for free.
  //
  // ⚠️ AND "RIPPLE EDITORS" IS ONE OF THE CHOICES (owner, 2026-08-27):
  // *"you as the creator should be able to submit videos to either your
  // assigned editor or to Ripple editors"*. It is a DESTINATION in the SAME
  // picker, not a second control — one list, one press, so the creator never
  // has to work out which of two send buttons applies to them.
  //
  // `null` means "whatever the server pre-selected" — derived, not copied into
  // state, so a late-arriving access payload does not need a sync effect and
  // cannot leave a stale id selected.
  const [picked, setPicked] = useState<string | null>(null);
  /**
   * Every destination this creator has, in the order the picker shows them:
   * their assigned editors first (the org rail), Ripple's pool last (ours).
   *
   * `access.poolEligible` is the SERVER's plan answer, never re-derived here.
   */
  const destinations: ReadonlyArray<{ id: string; label: string }> = [
    ...access.editors.map((e) => ({
      id: e.userId,
      label: e.name ?? "Your editor",
    })),
    ...(access.poolEligible
      ? [{ id: RIPPLE_POOL_TARGET, label: RIPPLE_POOL_LABEL }]
      : []),
  ];
  const selectedId =
    picked && destinations.some((d) => d.id === picked)
      ? picked
      : (access.defaultEditorUserId ?? destinations[0]?.id ?? null);
  const toPool = selectedId === RIPPLE_POOL_TARGET;
  const selected =
    access.editors.find((e) => e.userId === selectedId) ?? null;

  const run = useCallback(async () => {
    // ⚠️ NOT `!selectedId`. A legacy payload can report `hasAssignedEditor`
    // with an EMPTY `editors` list; the field is then omitted and the server
    // notifies every assigned editor, which is the pre-2026-08-19 behaviour
    // and still correct. A POOL send always HAS an id, because the pool option
    // is itself a destination entry.
    if (!access.allowed || pending || inFlight.current || !referenceVideoId?.trim()) return;
    inFlight.current = true;
    const owner = { postId };
    requestOwner.current = owner;
    const stillOwned = () => requestOwner.current === owner &&
      (currentPost.current === null || currentPost.current === owner.postId);
    setPending(true);
    setError(null);
    try {
      let id = postId;
      if (!id && ensurePostId) id = await ensurePostId();
      owner.postId = id;
      if (!stillOwned()) return;
      if (!id) {
        setError("Couldn't start a post to send.");
        return;
      }
      if (videoIdToAttach) {
        const attach = await fetch(`/api/posts/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videoId: videoIdToAttach }),
        });
        if (!stillOwned()) return;
        if (!attach.ok) {
          const body = (await attach.json().catch(() => ({}))) as {
            error?: string;
          };
          if (!stillOwned()) return;
          setError(
            typeof body.error === "string"
              ? body.error
              : "Couldn't attach the clips.",
          );
          return;
        }
      }
      if (beforeHandOff) {
        const refused = await beforeHandOff(id, selectedId ?? null);
        if (!stillOwned()) return;
        if (refused) {
          setError(refused);
          return;
        }
      }
      if (!referenceVideoId?.trim()) {
        setError("Add a reference video before sending clips to an editor.");
        return;
      }
      const res = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          footageAction: "HAND_OFF",
          ...(notes.trim() ? { handOffNotes: notes.trim() } : {}),
          // The server re-checks a NAMED editor against the EditorAssignment
          // row and notifies only them. The `RIPPLE_POOL_TARGET` sentinel is
          // re-checked against the POOL PLAN GATE instead and takes the
          // EditRequest rail (4 credits, charged there). Same field, one
          // shared constant, so the two can never be spelled differently.
          ...(selectedId ? { handOffEditorUserId: selectedId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        creativePhase?: string;
        editorState?: string;
        footageApprovedAt?: string | null;
        editClaimDueAt?: string | null;
        /**
         * The pool rail's answer: this press reused an EXISTING live request
         * rather than raising one (the deterministic `clientKey` collapsing a
         * genuine double press). Nothing was charged and nothing was created,
         * so it must not be reported as a fresh send.
         */
        duplicate?: boolean;
      };
      if (!res.ok) {
        if (!stillOwned()) return;
        setError(
          typeof data.error === "string" ? data.error : "Couldn't send clips.",
        );
        return;
      }
      // ⛳ ONLY THE POOL RAIL COSTS, AND ONLY A REAL SEND. A NAMED editor is a
      // notification and charges nothing; `duplicate` means the server matched
      // an EXISTING live request and charged nothing either (the deterministic
      // clientKey collapsing a genuine double press). Firing on those two would
      // repaint a figure that did not move.
      if (toPool && !data.duplicate) notifyCreditsChanged();
      // A completed send still changed the global balance, but its response
      // must never repaint whichever post the creator opened in the meantime.
      if (!stillOwned()) return;
      // A POOL send does NOT move the row: its state is reported by the
      // request, not by `creativePhase` (see the route's HAND_OFF branch), so
      // pushing "EDITING" into the caller here would be a lie the planner then
      // renders. The server echoes the row's real phase either way.
      onUpdated?.({
        creativePhase: data.creativePhase ?? (toPool ? "NOT_STARTED" : "EDITING"),
        editorState: data.editorState,
        footageApprovedAt: data.footageApprovedAt ?? null,
        editClaimDueAt: data.editClaimDueAt ?? null,
        ...(toPool ? { openPaidEditRequest: true } : {}),
      });
      const sentTo = toPool
        ? RIPPLE_POOL_LABEL
        : (selected?.name ?? access.editorName);
      // ⛳ THE TOAST NAMES THE 24 HOURS (owner, 2026-08-27: *"also for the
      // toast notificatoin mention 24 hours aswell"*), and it names them with
      // `EDITOR_DELIVERY_PROMISE` — the SAME sentence the composer's toggle
      // card and the awaiting card render, derived from
      // `EDIT_REQUEST_DELIVERY_WINDOW_MS`, the constant the sweep measures
      // against. A second hand-written "back in 24 hours" here is how a promise
      // outlives the timeout behind it, and this repo has already shipped that
      // exact drift once (72h enforced, 24h promised, for a week).
      //
      // ⚠️ A PRESS THAT CHANGED NOTHING IS NOT A SEND. `duplicate` means the
      // server matched an EXISTING live request and charged nothing, so
      // "Clips sent" would be the second telling of a story that happened
      // once. It is still not an ERROR — the job really is with the editors,
      // which is a different sentence, not a red one.
      if (data.duplicate) {
        toast.info(
          sentTo
            ? `These clips are already with ${sentTo}.`
            : "These clips are already with your editor.",
        );
      } else {
        toast.success(
          `${sentTo ? `Clips sent to ${sentTo}.` : "Clips sent to your editor."} ${EDITOR_DELIVERY_PROMISE}`,
        );
      }
      // ⛳ RE-READ THE JOB, LAST. The section this button sits in decides
      // between "upload your clips" and "awaiting final video" from server
      // state, and until this line nothing told it to look again: the owner
      // could press send over and over because the uploader and the button
      // simply stayed there. It runs on the duplicate arm too — that arm means
      // a job IS out, which is precisely the state the card must show.
      refreshAwaiting();
    } catch {
      if (stillOwned()) setError("Network error. Try again.");
    } finally {
      if (requestOwner.current === owner) {
        requestOwner.current = null;
        inFlight.current = false;
        setPending(false);
      }
    }
  }, [
    access.allowed,
    access.editorName,
    beforeHandOff,
    selected,
    selectedId,
    toPool,
    notes,
    ensurePostId,
    onUpdated,
    pending,
    postId,
    referenceVideoId,
    refreshAwaiting,
    referenceVideoId,
    toast,
    videoIdToAttach,
  ]);

  // ── WHAT RENDERS, AND WHAT DOES NOT ───────────────────────────────────────
  //
  // Returns null for:
  //   · a job is already out or its cut awaits the creator's choice (the
  //     column is never read — Editing is just a stage), OR its
  //     status means what it publishes can no longer change (PUBLISHED,
  //     PUBLISHING, PARTIALLY_PUBLISHED, CANCELLED) — offering it again would
  //     be a lie about where the post is, not a refusal. Both halves are ONE
  //     predicate in lib/posts/editor-hold.ts, which owns the editor round
  //     trip's relationship to the post lifecycle;
  //   · the access fetch has not landed yet — a one-tick flicker, not a state;
  //   · no DESTINATION at all (no assigned editor and not pool-eligible), or
  //     auto-editing switched off (owner 2026-08-21, narrowed 2026-08-27 —
  //     see the guard below, and lib/editor/send-clips-copy.ts).
  //
  // It is still NOT gated on `hasVideo`, and that stays. The owner's 2026-08-18
  // bug (*"in the plan flow I didnt see uploading clips nor in the slideout"*)
  // was exactly that: the Plan path has no video step by design
  // (lib/planner/composer-steps.ts), so a planned row has NO video and every
  // surface returned null. A creator WITH an editor and no clips yet still gets
  // a DISABLED control that says what to do next.
  if (!canSendClipsToEditor({ ...job, status, creativePhase })) return null;
  if (access.status === "loading") return null;

  // ⚠️ NO DESTINATION RENDERS NOTHING. Owner, 2026-08-21: *"make sure if
  // theres no editors assigned to creators htey dont see a place to submit
  // clips for videos to be edited across all surfaces"*. This used to be a
  // DISABLED button carrying `SEND_CLIPS_NO_EDITOR_REASON` as visible text —
  // "dont see" makes that wrong, because a greyed control with a sentence
  // beside it is still seeing it.
  //
  // ⚠️ THE INPUT CHANGED ON 2026-08-27, THE RULE DID NOT. It reads the
  // SERVER's `access.allowed` (`canUseEditing` — an assignment OR a
  // pool-eligible plan) instead of `access.hasAssignedEditor`, because a
  // pool-eligible creator with no assignment DOES have somewhere to send
  // clips: Ripple's editors. Hiding is still the answer when there is nowhere.
  //
  // This is THE choke point for that instruction: the planner slide-out, the
  // Plan flow's clips step, /posts/[id] and the /editing submit panel all
  // mount THIS component, so one guard covers every surface and no caller can
  // forget it. `RawClipsArea` collapses the card around it for the same
  // reason (see that file) — hiding the control alone would leave a titled
  // empty box.
  //
  // It also covers the creator's own auto-editing switch, which used to be
  // checked one line above: `canSeeAutoEditingUi` is the AND of both.
  if (!canSeeAutoEditingUi(access.allowed, access.autoEditingEnabled))
    return null;

  // Only the has-no-clips-yet refusal can reach here now, and it still
  // EXPLAINS rather than hides: this creator has an editor and can fix it from
  // where they are standing. See lib/editor/send-clips-copy.ts.
  const hasUsableFootage = panelAssets === null
    ? hasVideo
    : !panelAssets.hasPendingUploads &&
      (hasVideo || panelAssets.hasStoredAssets);
  const reason = sendClipsRefusalReason({
    hasAssignedEditor: true,
    hasVideo: hasUsableFootage,
  });
  const missingReference = !referenceVideoId?.trim();
  const referenceReason = missingReference
    ? "Add a reference video before sending clips to an editor."
    : null;
  const refusal = reason ?? referenceReason;
  const disabled = pending || refusal !== null;
  /**
   * ⛳ THE PRICE, ON THE CONTROL THAT SPENDS IT (owner, 2026-08-27: *"you need
   * to mention the cost of editing in all these surfaces involvign sendign
   * clips to be edited into a vieo, I dont see a credit cost for anythign
   * right now in the ui"*, naming the *"post planner slideout when sending to
   * editor"* among them).
   *
   * This is the SAME `EditRequest` charge `PostEditRequestPanel` has always
   * put on its own button ("Send to editors · 4 credits"), and this rail is
   * the one that carried no figure at all. So it is deliberately the same
   * shape and the same separator rather than a second idiom, and it is on the
   * LABEL rather than beside it so the row size gets it too: a planner table
   * cell has no room for a sentence, and a cost that only exists on the wide
   * surface is a cost half the presses never see.
   *
   * ⛔ READ, NEVER RESTATED. `editCostCredits` is `priceCredits("EDIT", 1)`
   * resolved server-side from the versioned rate table
   * (app/api/credits/balance/route.ts), and `credits()` is the shared
   * pluraliser — a rate table may price an action at exactly 1, and
   * "1 credits" reads as a bug to whoever sees it.
   *
   * Spec Q8 falls out of the `metered` narrowing: a creator outside the credit
   * system, an ADMIN, an in-flight fetch and a failed one all leave `cost`
   * null and the label exactly as it was.
   *
   * ═══ ⛔ ONLY THE POOL RAIL CHARGES — `toPool` GATES IT (fixed 2026-08-28) ══
   * A NAMED editor is FREE: the org already employs them, and `PATCH
   * /api/posts/[id]`'s HAND_OFF branch only mints an `EditRequest` (and only
   * `createEditRequest` charges the 4 `EDIT` credits) when the destination is
   * the `RIPPLE_POOL_TARGET` sentinel. Quoting the pool's price on "Send clips
   * to Dana" invented a charge the server never takes — the most expensive
   * kind of wrong number, because it talks a creator out of a free action.
   * `components/posts/composer/BatchSendToEditorPanel.tsx` already gates its
   * own cost line on the same `toPool`; this is that rule, on this rail.
   */
  const cost =
    toPool && balance?.metered ? credits(balance.editCostCredits) : null;
  const base = pending
    ? "Sending…"
    : toPool
      ? sendClipsToEditorLabel(RIPPLE_POOL_LABEL)
      : selected
        ? sendClipsToEditorLabel(selected.name)
        : access.label;
  // Never on the in-flight label: "Sending… · 4 credits" reads as a second
  // charge about to happen.
  const label = cost && !pending ? `${base} · ${cost}` : base;

  // ONE destination is not a choice, it is friction: the button already
  // carries its name ("Send clips to Dana", "Send clips to Ripple editors").
  // The picker appears only from two upwards. Zero cannot reach here — the
  // guard above already returned null.
  const picker =
    destinations.length > 1 ? (
      <label className="flex flex-col gap-1">
        <span className="sr-only">Choose where these clips go</span>
        <select
          value={selectedId ?? ""}
          disabled={pending}
          onChange={(e) => setPicked(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          data-testid="send-clips-editor-picker"
          className="min-h-8 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed disabled:opacity-50"
        >
          {destinations.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  if (size === "panel") {
    return (
      <div className="mt-3 flex flex-col gap-1">
        {picker}
        {/* ONE post, ONE finished video. Several videos back is the
            "Several" tab (BatchSendToEditorPanel), not a count on this rail. */}
        {/* Every destination takes a note: a named editor gets it on the
            post (`handOffNotes`), the pool on its EditRequest. */}
        <EditorNoteField
          className="mb-2"
          value={notes}
          onChange={(text) => setNoteDraft({ postId, text })}
          disabled={pending}
          testId="send-clips-note"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-auto min-h-9 whitespace-normal py-2 text-center"
          disabled={disabled}
          title={refusal ?? undefined}
          aria-describedby={refusal ? reasonId : undefined}
          onClick={() => void run()}
          data-testid="send-clips-to-editor"
        >
          <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {label}
        </Button>
        {/* WHAT THE CHARGE ACTUALLY IS, in a sentence, where there is room for
            one. The label carries the figure on both sizes; this adds the two
            things a bare number cannot say: WHEN it is taken, and that it
            comes back if nobody picks the job up. That refund promise is real
            and server-side, and it was traced before it was repeated here —
            see components/credits/ActionCostNote.tsx.
            ⛔ POOL RAIL ONLY, for the same reason the label's figure is —
            "Costs 4 credits, taken when it is sent" is false on a NAMED
            editor, who is free. See the `cost` docblock above. */}
        {toPool && costNote ? <EditCostNote testId="send-clips-cost"/> : null}
        {missingReference ? (
          <div className="text-xs text-themed-muted" data-testid="send-clips-reference-missing">
            <p>Add a reference video before sending clips to an editor.</p>
            {onChooseReference ? (
              <button type="button" className="mt-1 text-[var(--link)] hover:underline" onClick={onChooseReference}>Choose a reference video</button>
            ) : postId ? (
              <a className="mt-1 inline-block text-[var(--link)] hover:underline" href={`/posts/create?tab=planner&post=${encodeURIComponent(postId)}`}>Add a reference in the planner</a>
            ) : null}
          </div>
        ) : null}
        {/* ── THE REFUSAL: OFF SCREEN, STILL ANNOUNCED ──────────────────────
            Owner, 2026-08-31, from a screenshot: the grey sentence under this
            button ("Attach your clips to this post first…") is gone.

            It was there for a reason that has NOT gone away — a greyed control
            with only a `title` is invisible on touch and to a screen reader
            that never focuses a disabled button — so the sentence is kept in
            the DOM as VISUALLY HIDDEN text and wired to the button with
            `aria-describedby`. Assistive tech still reads it; nothing renders.
            `title` stays on top of that for the pointer, because `title`
            ALONE is exactly the failure this note used to name.

            ⛔ Do not delete the span, and do not make `sendClipsRefusalReason`
            return null: `disabled` above is `reason !== null`, so a null
            reason ENABLES a button the server refuses. Only the pixels went. */}
        {refusal ? (
          <span
            id={reasonId}
            data-testid="send-clips-refusal-reason"
            className="sr-only"
          >
            {refusal}
          </span>
        ) : null}
        {error ? (
          <span className="text-xs text-[var(--color-danger)]">{error}</span>
        ) : null}
      </div>
    );
  }

  // Row size — the planner table. No reason line here: a table cell has no
  // room for a sentence, and the row's slide-out (size="panel") carries it.
  return (
    <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
      {picker}
      <button
        type="button"
        disabled={disabled}
        title={refusal ?? undefined}
        onClick={() => void run()}
        data-testid="send-clips-to-editor"
        className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] px-2 py-1 text-[11px] font-medium text-[var(--link)] hover:bg-[color-mix(in_srgb,var(--color-primary)_25%,transparent)] disabled:opacity-50 dark:text-[var(--link)]"
      >
        <Send className="h-3 w-3" aria-hidden />
        {label}
      </button>
      {missingReference ? <span className="text-[10px] text-themed-muted">Add a reference video first.</span> : null}
      {error ? <span className="text-[10px] text-[var(--color-danger)]">{error}</span> : null}
    </div>
  );
}
