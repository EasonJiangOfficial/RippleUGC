"use client";

/**
 * "Your editor sent the finished video back."
 *
 * Owner, 2026-08-18: *"when the editor gets done and attaches it on their end
 * it should show up on the creator's end"*. Before this the editor's Finish
 * moved the row to Feedback and attached nothing, so the only way a cut ever
 * reached a creator was out of band.
 *
 * ── Why there is a button and not an automatic swap ───────────────────────
 * The delivery lands on `ScheduledPost.editedVideoId`, NOT on `videoId`.
 * `videoId` is what the publish path posts. Silently repointing it would
 * change what goes live with nobody in the loop, and would drop the creator's
 * own footage link. So the creator watches the cut and presses once; that
 * press is the ordinary `PATCH /api/posts/[id] { videoId }` every other attach
 * already uses. Nothing new happens on the publish path.
 *
 * Renders nothing when no cut has been delivered, and collapses to a plain
 * "in use" line once the delivered cut IS the post's video.
 */
import { useState } from "react";
import { Check, Scissors } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";

export function EditorDeliveryCard({
  postId,
  editedVideo,
  editedVideoUrl,
  currentVideoId,
  onUsed,
}: {
  readonly postId: string;
  readonly editedVideo: { id: string; filename: string } | null | undefined;
  readonly editedVideoUrl: string | null | undefined;
  /** The post's current `videoId` — what would actually publish today. */
  readonly currentVideoId: string | null | undefined;
  readonly onUsed?: (videoId: string) => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  if (!editedVideo) return null;
  const inUse = currentVideoId === editedVideo.id;

  const use = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: editedVideo.id }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(
          typeof body.error === "string"
            ? body.error
            : "Couldn't use the delivered video.",
        );
        return;
      }
      onUsed?.(editedVideo.id);
      toast.success("The edited video is now the one this post publishes.");
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="editor-delivery-card"
      className="mt-4 rounded-2xl border border-emerald-500/30 p-4"
      style={{
        backgroundColor:
          "color-mix(in srgb, var(--color-success, #10b981) 8%, transparent)",
      }}
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-themed">
        <Scissors className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
        Your editor sent the finished video
      </h3>
      <p className="mt-0.5 text-xs text-themed-dim">
        {editedVideo.filename}
      </p>

      {editedVideoUrl && (
        <video
          data-testid="editor-delivery-preview"
          src={editedVideoUrl}
          controls
          playsInline
          className="mt-3 w-full max-w-[220px] rounded-xl bg-black"
        />
      )}

      {inUse ? (
        <p
          data-testid="editor-delivery-in-use"
          className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          <Check className="h-3.5 w-3.5" aria-hidden />
          This is the video the post publishes.
        </p>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="mt-3"
          isLoading={saving}
          onClick={() => void use()}
          data-testid="editor-delivery-use"
        >
          Use this video
        </Button>
      )}
    </section>
  );
}
