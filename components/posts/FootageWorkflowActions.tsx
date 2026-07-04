"use client";

import { useCallback, useState } from "react";
import { Check, RotateCcw, Send } from "lucide-react";
import type { CreativePhase } from "@/lib/planner/creative-phase";

interface FootageWorkflowActionsProps {
  readonly postId: string;
  readonly creativePhase: CreativePhase;
  readonly editorState: string;
  readonly hasVideo: boolean;
  readonly onUpdated: (patch: { creativePhase: string; editorState?: string }) => void;
}

export function FootageWorkflowActions({
  postId,
  creativePhase,
  editorState,
  hasVideo,
  onUpdated,
}: FootageWorkflowActionsProps) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (action: "HAND_OFF" | "APPROVE" | "REQUEST_REVISION") => {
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
        };
        if (!res.ok) {
          setError(typeof data.error === "string" ? data.error : "Action failed");
          return;
        }
        onUpdated({
          creativePhase: data.creativePhase ?? creativePhase,
          editorState: data.editorState ?? editorState,
        });
      } catch {
        setError("Network error — try again");
      } finally {
        setPending(null);
      }
    },
    [postId, creativePhase, editorState, onUpdated],
  );

  if (creativePhase === "FILMING" && hasVideo) {
    return (
      <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => void run("HAND_OFF")}
          className="inline-flex items-center gap-1 rounded-md bg-purple-500/15 px-2 py-1 text-[11px] font-medium text-purple-700 hover:bg-purple-500/25 disabled:opacity-50 dark:text-purple-300"
        >
          <Send className="h-3 w-3" />
          {pending === "HAND_OFF" ? "Sending…" : "Hand off for editing"}
        </button>
        {error ? <span className="text-[10px] text-red-600">{error}</span> : null}
      </div>
    );
  }

  if (creativePhase === "FEEDBACK" && editorState === "DONE") {
    return (
      <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => void run("APPROVE")}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/25 disabled:opacity-50 dark:text-emerald-300"
          >
            <Check className="h-3 w-3" />
            {pending === "APPROVE" ? "Saving…" : "Approve edit"}
          </button>
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => void run("REQUEST_REVISION")}
            className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-300"
          >
            <RotateCcw className="h-3 w-3" />
            {pending === "REQUEST_REVISION" ? "Sending…" : "Request revision"}
          </button>
        </div>
        {error ? <span className="text-[10px] text-red-600">{error}</span> : null}
      </div>
    );
  }

  return null;
}
