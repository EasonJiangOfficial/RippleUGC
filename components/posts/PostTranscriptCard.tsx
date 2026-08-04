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
 *
 * V2.1 (Signal · Grid · Klein): flat `surface-card` frame (shadcn's Card still
 * carries a drop shadow the spec kills), the two header controls are real
 * `Button`s instead of two hand-rolled blue/amber chips, and the error notice
 * spends `--color-warning` rather than raw amber-500.
 */
import { useEffect, useState } from "react";
import { format } from "date-fns";
import { AlertTriangle, Captions, Copy, RefreshCw } from "lucide-react";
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
    <section className="surface-card p-5">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-heading-3 text-themed">
          <Captions className="h-4 w-4 shrink-0 text-themed-dim" />
          Transcript
        </h2>
        {transcript ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={handleCopy}>
              <Copy className="mr-1.5 h-3 w-3" />
              Copy
            </Button>
            {hasVideo && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => handleTranscribe(true)}
                disabled={isTranscribing}
              >
                {isTranscribing ? (
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Transcribing"
                    size={12}
                    className="mr-1.5"
                  />
                ) : (
                  <RefreshCw className="mr-1.5 h-3 w-3" />
                )}
                {isTranscribing ? "Transcribing…" : "Re-transcribe"}
              </Button>
            )}
          </div>
        ) : (
          <Button
            size="sm"
            variant="primary"
            onClick={() => handleTranscribe(false)}
            isLoading={isTranscribing}
          >
            <Captions className="mr-1.5 h-3.5 w-3.5" />
            Transcribe
          </Button>
        )}
      </div>

      {errorMessage && (
        <div className="mt-3 flex items-start gap-2 border border-[var(--color-warning)] p-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
          <p className="text-body-sm text-[var(--color-warning)]">{errorMessage}</p>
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
            className="mt-3 whitespace-pre-wrap text-body text-themed"
          >
            {normalizeScriptSentences(transcript)}
          </p>
          {transcribedAt && (
            <p className="mt-3 font-mono text-micro uppercase text-themed-dim">
              Transcribed {format(new Date(transcribedAt), "MMM d, yyyy · h:mm a")}
            </p>
          )}
        </>
      ) : (
        !errorMessage && (
          <p className="mt-2 text-body-sm text-themed-muted">
            Generate a text transcript of this video&apos;s audio, handy for
            captions, scripts, and repurposing.
          </p>
        )
      )}
    </section>
  );
}
