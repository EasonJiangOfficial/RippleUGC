"use client";

/**
 * Planner-row footage actions. HAND_OFF is SendClipsToEditorButton
 * (PATCH footageAction, names the editor). APPROVE stays local.
 * Callers: PostPlannerTable rows. Owner: planner must offer upload clips
 * to editor with named copy; Lite/FREE without assignment is disabled.
 */
import { useCallback, useState } from "react";
import { Check } from "lucide-react";
import type { CreativePhase } from "@/lib/planner/creative-phase";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";

interface FootageWorkflowActionsProps {
  readonly postId: string;
  readonly creativePhase: CreativePhase;
  readonly editorState: string;
  readonly hasVideo: boolean;
  readonly footageApprovedAt?: string | null;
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
  footageApprovedAt,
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

  if (
    (creativePhase === "FILMING" || creativePhase === "NOT_STARTED") &&
    hasVideo
  ) {
    return (
      <SendClipsToEditorButton
        postId={postId}
        creativePhase={creativePhase}
        hasVideo={hasVideo}
        onUpdated={onUpdated}
      />
    );
  }

  if (
    creativePhase === "FEEDBACK" &&
    editorState === "DONE" &&
    !footageApprovedAt
  ) {
    return (
      <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => void runApprove()}
          className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/25 disabled:opacity-50 dark:text-emerald-300"
        >
          <Check className="h-3 w-3" />
          {pending === "APPROVE" ? "Saving…" : "Approve video"}
        </button>
        {error ? <span className="text-[10px] text-red-600">{error}</span> : null}
      </div>
    );
  }

  return null;
}
