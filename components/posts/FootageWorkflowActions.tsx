"use client";

import { useCallback, useState } from "react";
import { Check, Send } from "lucide-react";
import type { CreativePhase } from "@/lib/planner/creative-phase";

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

  const run = useCallback(
    async (action: "HAND_OFF" | "APPROVE") => {
      setPending(action);
      setError(null);
      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ footageAction: action }),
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
        setError("Network error — try again");
      } finally {
        setPending(null);
      }
    },
    [postId, creativePhase, editorState, footageApprovedAt, onUpdated],
  );

  if (creativePhase === "FILMING" && hasVideo) {
    return (
      <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => void run("HAND_OFF")}
          className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] px-2 py-1 text-[11px] font-medium text-[var(--color-primary)] hover:bg-[color-mix(in_srgb,var(--color-primary)_25%,transparent)] disabled:opacity-50"
        >
          <Send className="h-3 w-3" />
          {pending === "HAND_OFF" ? "Sending…" : "Hand off for editing"}
        </button>
        {error ? <span className="text-[10px] text-[var(--color-danger)]">{error}</span> : null}
      </div>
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
          onClick={() => void run("APPROVE")}
          className="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] px-2 py-1 text-[11px] font-medium text-[var(--color-success)] hover:bg-[color-mix(in_srgb,var(--color-success)_25%,transparent)] disabled:opacity-50"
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
