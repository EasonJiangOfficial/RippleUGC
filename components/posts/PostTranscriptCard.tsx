"use client";

/**
 * Transcript card for the creator post detail page.
 *
 * Drives POST /api/posts/[id]/transcribe:
 *   - no stored transcript yet → "Transcribe" button (loading state while the
 *     sync transcription call runs — seconds-fast).
 *   - stored transcript (seeded from the page GET payload or a fresh run) →
 *     transcript body + Copy + "Re-transcribe" (`force: true`).
 *   - errors render inline with the button doubling as the retry affordance;
 *     failures never crash the page.
 *
 * Renders nothing when the post has no playable uploaded video AND no stored
 * transcript (synced fallback posts, drafts without a video).
 */
import { useEffect, useState } from "react";
import { format } from "date-fns";
import { AlertTriangle, Captions, Copy, RefreshCw } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";

interface PostTranscriptCardProps {
  readonly postId: string;
  /** True when the post has its own uploaded video (page's `videoUrl`). */
  readonly hasVideo: boolean;
  readonly initialTranscript: string | null;
  readonly initialTranscribedAt: string | null;
}

interface TranscribeResponse {
  readonly transcript?: string;
  readonly transcribedAt?: string | null;
  readonly error?: string;
}

export function PostTranscriptCard({
  postId,
  hasVideo,
  initialTranscript,
  initialTranscribedAt,
}: PostTranscriptCardProps) {
  const toast = useToast();
  const [transcript, setTranscript] = useState<string | null>(initialTranscript);
  const [transcribedAt, setTranscribedAt] = useState<string | null>(
    initialTranscribedAt,
  );
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Adopt a transcript arriving via a later page poll (the parent re-renders
  // with fresh props) — but never clobber a fresher local result with null.
  useEffect(() => {
    if (initialTranscript) {
      setTranscript(initialTranscript);
      setTranscribedAt(initialTranscribedAt);
    }
  }, [initialTranscript, initialTranscribedAt]);

  if (!hasVideo && !transcript) return null;

  const handleTranscribe = async (force: boolean) => {
    setIsTranscribing(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/posts/${postId}/transcribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const data = (await res.json().catch(() => null)) as TranscribeResponse | null;
      if (!res.ok || !data?.transcript) {
        setErrorMessage(data?.error ?? "Transcription failed. Please try again.");
        return;
      }
      setTranscript(data.transcript);
      setTranscribedAt(data.transcribedAt ?? null);
      toast.success(force ? "Video re-transcribed" : "Video transcribed");
    } catch {
      setErrorMessage("Transcription failed. Check your connection and try again.");
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleCopy = async () => {
    if (!transcript) return;
    try {
      // Copy the same line-broken (one-sentence-per-line) text the user
      // sees below, not the raw stored block.
      await navigator.clipboard.writeText(normalizeScriptSentences(transcript));
      toast.success("Transcript copied");
    } catch {
      toast.error("Couldn't copy. Select the text manually");
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3 mb-1">
        <div className="flex items-center gap-2">
          <Captions className="w-4 h-4 text-[var(--link)]" />
          <h3 className="text-sm font-semibold text-themed">Transcript</h3>
        </div>
        {transcript ? (
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-themed-muted hover:text-themed surface-secondary border border-themed rounded-lg transition-colors"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
            {hasVideo && (
              <button
                onClick={() => handleTranscribe(true)}
                disabled={isTranscribing}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[var(--link)] hover:underline bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] rounded-lg transition-colors disabled:opacity-50"
              >
                {isTranscribing ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Transcribing" size={12} />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
                {isTranscribing ? "Transcribing..." : "Re-transcribe"}
              </button>
            )}
          </div>
        ) : (
          <Button
            size="sm"
            variant="primary"
            onClick={() => handleTranscribe(false)}
            isLoading={isTranscribing}
          >
            <Captions className="w-3.5 h-3.5 mr-1.5" />
            Transcribe
          </Button>
        )}
      </div>

      {errorMessage && (
        <div className="flex items-start gap-2 mt-3 p-2.5 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)]">
          <AlertTriangle className="w-4 h-4 text-[var(--color-warning)] shrink-0 mt-0.5" />
          <p className="text-xs text-[var(--color-warning)] leading-relaxed">{errorMessage}</p>
        </div>
      )}

      {transcript ? (
        <>
          {/* Display-only reflow — one sentence per line (owner: "it should
           *  not give you a block of text... break it up line by line, for
           *  each sentence"). The STORED transcript is never mutated; this is
           *  purely a render-time pass through normalizeScriptSentences. */}
          <p
            data-testid="transcript-text"
            className="mt-3 text-sm text-themed leading-relaxed whitespace-pre-wrap"
          >
            {normalizeScriptSentences(transcript)}
          </p>
          {transcribedAt && (
            <p className="mt-3 text-[10px] text-themed-dim">
              Transcribed {format(new Date(transcribedAt), "MMM d, yyyy · h:mm a")}
            </p>
          )}
        </>
      ) : (
        !errorMessage && (
          <p className="mt-2 text-xs text-themed-muted">
            Generate a text transcript of this video&apos;s audio, handy for
            captions, scripts, and repurposing.
          </p>
        )
      )}
    </Card>
  );
}
