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
 *
 * ── Why there are TWO buttons ─────────────────────────────────────────────
 * While a delivered cut is not the post's video the publish path HOLDS the row
 * (lib/posts/editor-hold.ts) — otherwise the scheduled slot would publish the
 * raw clips and leave the finished cut unused. A hold needs an exit for every
 * creator, including one who decided to publish the footage they filmed, so
 * "Keep my original" clears `editedVideoId` (`PATCH { editedVideoId: null }`)
 * and releases the hold. Without it a creator who wants the original could
 * never publish at all, which is worse than the bug the hold fixes.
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
  onDismissed,
}: {
  readonly postId: string;
  readonly editedVideo: { id: string; filename: string } | null | undefined;
  readonly editedVideoUrl: string | null | undefined;
  /** The post's current `videoId` — what would actually publish today. */
  readonly currentVideoId: string | null | undefined;
  readonly onUsed?: (videoId: string) => void;
  /** Fired after "Keep my original" clears the delivered cut. */
  readonly onDismissed?: () => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState<"use" | "keep" | null>(null);

  if (!editedVideo) return null;
  const inUse = currentVideoId === editedVideo.id;

  const patch = async (
    which: "use" | "keep",
    body: Record<string, unknown>,
    ok: string,
    fail: string,
  ) => {
    if (saving) return;
    setSaving(which);
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(typeof payload.error === "string" ? payload.error : fail);
        return;
      }
      if (which === "use") onUsed?.(editedVideo.id);
      else onDismissed?.();
      toast.success(ok);
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setSaving(null);
    }
  };

  const use = () =>
    patch(
      "use",
      { videoId: editedVideo.id },
      "The edited video is now the one this post publishes.",
      "Couldn't use the delivered video.",
    );

  const keepOriginal = () =>
    patch(
      "keep",
      { editedVideoId: null },
      "This post will publish the video you filmed.",
      "Couldn't keep your original video.",
    );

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
        <>
          <p
            data-testid="editor-delivery-hold-notice"
            className="mt-3 text-xs text-themed-dim"
          >
            This post will not publish until you choose. Pick the edited video,
            or keep the one you filmed.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              isLoading={saving === "use"}
              disabled={saving !== null}
              onClick={() => void use()}
              data-testid="editor-delivery-use"
            >
              Use this video
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              isLoading={saving === "keep"}
              disabled={saving !== null}
              onClick={() => void keepOriginal()}
              data-testid="editor-delivery-keep-original"
            >
              Keep my original
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
