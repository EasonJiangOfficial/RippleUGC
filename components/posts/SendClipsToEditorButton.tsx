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
import { SEND_CLIPS_UPGRADE_TOOLTIP } from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";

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
  size = "row",
  onUpdated,
}: {
  readonly postId: string | null;
  readonly videoIdToAttach?: string | null;
  readonly ensurePostId?: () => Promise<string | null>;
  readonly creativePhase?: string | null;
  readonly hasVideo: boolean;
  readonly size?: "row" | "panel";
  readonly onUpdated?: (patch: {
    creativePhase: string;
    editorState?: string;
    footageApprovedAt?: string | null;
  }) => void;
}) {
  const access = useSendClipsAccess();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    if (!access.allowed || pending) return;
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
        body: JSON.stringify({ footageAction: "HAND_OFF" }),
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
      toast.success(
        access.editorName
          ? `Clips sent to ${access.editorName}.`
          : "Clips sent to your editor.",
      );
    } catch {
      setError("Network error. Try again.");
    } finally {
      setPending(false);
    }
  }, [
    access.allowed,
    access.editorName,
    ensurePostId,
    onUpdated,
    pending,
    postId,
    toast,
    videoIdToAttach,
  ]);

  if (!hasVideo || !canHandOffPhase(creativePhase)) return null;
  if (access.status === "loading") return null;

  const disabled = pending || !access.allowed;
  const title = access.allowed ? undefined : SEND_CLIPS_UPGRADE_TOOLTIP;
  const label = pending ? "Sending…" : access.label;

  if (size === "panel") {
    return (
      <div className="mt-3 flex flex-col gap-1">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled}
          title={title}
          onClick={() => void run()}
          data-testid="send-clips-to-editor"
        >
          <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {label}
        </Button>
        {error ? (
          <span className="text-xs text-red-600 dark:text-red-400">{error}</span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={disabled}
        title={title}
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
