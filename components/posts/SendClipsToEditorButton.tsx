"use client";

/**
 * Shared HAND_OFF control. Wires planner rows, New video upload, and the
 * post slideout to PATCH /api/posts/[id] { footageAction: "HAND_OFF" }.
 * Owner: copy names the editor; Lite/FREE with no assignment is disabled.
 */
import { useCallback, useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import {
  canSeeAutoEditingUi,
  sendClipsRefusalReason,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import { useHasEditAssets } from "@/components/posts/ClipsHandoffPanel";

function canHandOffPhase(phase: string | null | undefined): boolean {
  if (!phase) return true;
  return phase === "FILMING" || phase === "NOT_STARTED";
}

export function SendClipsToEditorButton({
  postId,
  videoIdToAttach,
  ensurePostId,
  creativePhase,
  hasVideo,
  brandId,
  size = "row",
  onUpdated,
}: {
  readonly postId: string | null;
  readonly videoIdToAttach?: string | null;
  readonly ensurePostId?: () => Promise<string | null>;
  readonly creativePhase?: string | null;
  readonly hasVideo: boolean;
  /**
   * The post's campaign org (`campaign.brandId`). Scopes the gate to the SAME
   * org the server HAND_OFF scopes it to (app/api/posts/[id]/route.ts), so an
   * editor assigned in another community can no longer light this button up
   * and then be refused. Omit for a campaign-less post — it has no org.
   */
  readonly brandId?: string | null;
  readonly size?: "row" | "panel";
  readonly onUpdated?: (patch: {
    creativePhase: string;
    editorState?: string;
    footageApprovedAt?: string | null;
  }) => void;
}) {
  const access = useSendClipsAccess(brandId);
  // Inside a ClipsHandoffPanel the FILES are footage too, not just `videoId`.
  // EITHER counts: a legacy post whose raw footage is the attached video hands
  // off exactly as it did, and a post whose footage is six dropped files hands
  // off as well. Overriding `hasVideo` instead of widening it would break the
  // first case, which is the whole planner slide-out.
  const panelHasAssets = useHasEditAssets();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── WHICH editor gets these clips ─────────────────────────────────────────
  //
  // Owner, 2026-08-19: *"creators can have eidtors in more than one org at once
  // ... all editors that theyre assigend should show up in all surfaces where
  // the creator sends raw clips ... the creator should be able to choose which
  // editor its sending it to"*. This control is the ONE the four surfaces share
  // (planner row, slide-out, Plan clips step, /posts/[id]), so the choice lives
  // here and every surface gets it for free.
  //
  // `null` means "whatever the server pre-selected" — derived, not copied into
  // state, so a late-arriving access payload does not need a sync effect and
  // cannot leave a stale id selected.
  const [picked, setPicked] = useState<string | null>(null);
  const selectedId =
    picked && access.editors.some((e) => e.userId === picked)
      ? picked
      : access.defaultEditorUserId;
  const selected =
    access.editors.find((e) => e.userId === selectedId) ?? null;

  const run = useCallback(async () => {
    if (!access.allowed || !access.hasAssignedEditor || pending) return;
    setPending(true);
    setError(null);
    try {
      let id = postId;
      if (!id && ensurePostId) id = await ensurePostId();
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
        if (!attach.ok) {
          const body = (await attach.json().catch(() => ({}))) as {
            error?: string;
          };
          setError(
            typeof body.error === "string"
              ? body.error
              : "Couldn't attach the clips.",
          );
          return;
        }
      }
      const res = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          footageAction: "HAND_OFF",
          // The server re-checks this against the EditorAssignment row and
          // notifies ONLY this editor. Omitted when nothing is assigned.
          ...(selectedId ? { handOffEditorUserId: selectedId } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        creativePhase?: string;
        editorState?: string;
        footageApprovedAt?: string | null;
      };
      if (!res.ok) {
        setError(
          typeof data.error === "string" ? data.error : "Couldn't send clips.",
        );
        return;
      }
      onUpdated?.({
        creativePhase: data.creativePhase ?? "EDITING",
        editorState: data.editorState,
        footageApprovedAt: data.footageApprovedAt ?? null,
      });
      const sentTo = selected?.name ?? access.editorName;
      toast.success(
        sentTo ? `Clips sent to ${sentTo}.` : "Clips sent to your editor.",
      );
    } catch {
      setError("Network error. Try again.");
    } finally {
      setPending(false);
    }
  }, [
    access.allowed,
    access.hasAssignedEditor,
    access.editorName,
    selected,
    selectedId,
    ensurePostId,
    onUpdated,
    pending,
    postId,
    toast,
    videoIdToAttach,
  ]);

  // ── WHAT RENDERS, AND WHY IT IS NEVER NOTHING ─────────────────────────────
  //
  // Two cases still return null, and only two:
  //   · the post is PAST hand-off (already EDITING/FEEDBACK/DONE) — offering
  //     it again would be a lie about where the post is, not a refusal;
  //   · the access fetch has not landed yet — a one-tick flicker, not a state.
  //
  // Everything else RENDERS. It used to be gated on `hasVideo` too, and that
  // is the owner's bug (2026-08-18: *"in the plan flow I didnt see uploading
  // clips nor in the slideout"*): the Plan path has no video step by design
  // (lib/planner/composer-steps.ts — campaign → reference → caption →
  // platforms → schedule), so a planned row has NO video, so every surface
  // returned null and the creator walked the whole flow without ever seeing
  // the words "upload clips". Correct-but-invisible reads exactly like broken.
  //
  // Now the no-video case is a DISABLED control that says what to do next.
  if (!canHandOffPhase(creativePhase)) return null;
  if (access.status === "loading") return null;

  // ⚠️ THE ONE CASE THAT IS ALLOWED TO RENDER NOTHING, and it is deliberate.
  //
  // Owner, 2026-08-18: *"have auto editing as a toggle thats on by defualt, if
  // they turn it off uploading clips disapears"* — DISAPPEARS, not "greys out
  // with a reason". The rule above ("never blank, always explain") exists for
  // states the creator did not choose and cannot fix from here. This state IS
  // their own choice, made on their own settings page, and telling someone why
  // the thing they just switched off is off is noise. Every OTHER refusal
  // still renders and explains itself.
  if (!access.autoEditingEnabled) return null;

  // ⚠️ `canSeeAutoEditingUi` (assigned editor ONLY), NOT `access.allowed`
  // (`canUseEditing` — assigned editor OR Pro tier). Owner 2026-08-18: gate
  // the editing UI on the ASSIGNMENT, not the plan. The narrow rule strictly
  // implies the wide one, so this can never offer what the server refuses.
  // See lib/editor/editing-access.ts for how the two relate.
  const reason = sendClipsRefusalReason({
    hasAssignedEditor: canSeeAutoEditingUi(
      access.hasAssignedEditor,
      access.autoEditingEnabled,
    ),
    hasVideo: hasVideo || panelHasAssets === true,
  });
  const disabled = pending || reason !== null;
  const label = pending
    ? "Sending…"
    : selected
      ? sendClipsToEditorLabel(selected.name)
      : access.label;

  // ONE assigned editor is not a choice, it is friction: the button already
  // carries their name. The picker appears only from two upwards. Zero is the
  // untouched disabled control with its visible reason.
  const picker =
    access.editors.length > 1 ? (
      <label className="flex flex-col gap-1">
        <span className="sr-only">Choose the editor</span>
        <select
          value={selectedId ?? ""}
          disabled={pending}
          onChange={(e) => setPicked(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          data-testid="send-clips-editor-picker"
          className="min-h-8 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed disabled:opacity-50"
        >
          {access.editors.map((e) => (
            <option key={e.userId} value={e.userId}>
              {e.name ?? "Your editor"}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  if (size === "panel") {
    return (
      <div className="mt-3 flex flex-col gap-1">
        {picker}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled}
          title={reason ?? undefined}
          onClick={() => void run()}
          data-testid="send-clips-to-editor"
        >
          <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {label}
        </Button>
        {/* The reason is VISIBLE text, not only a `title`. A greyed control
            with a tooltip is invisible on touch and to a screen reader that
            never focuses a disabled button. */}
        {reason ? (
          <span
            data-testid="send-clips-refusal-reason"
            className="text-xs text-themed-dim"
          >
            {reason}
          </span>
        ) : null}
        {error ? (
          <span className="text-xs text-red-600 dark:text-red-400">{error}</span>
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
        title={reason ?? undefined}
        onClick={() => void run()}
        data-testid="send-clips-to-editor"
        className="inline-flex items-center gap-1 rounded-md bg-blue-500/15 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-500/25 disabled:opacity-50 dark:text-blue-300"
      >
        <Send className="h-3 w-3" aria-hidden />
        {label}
      </button>
      {error ? <span className="text-[10px] text-red-600">{error}</span> : null}
    </div>
  );
}
