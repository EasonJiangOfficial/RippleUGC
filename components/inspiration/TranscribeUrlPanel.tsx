"use client";

/**
 * TranscribeUrlPanel — a standalone "paste a link, get the script" tool on the
 * inspiration page. Owner, 2026-08: *"on the inspiration page add a tool for
 * transcribing any instagram and tiktok video, I know ripple agent does it
 * already but I want a separate section just for that for people"*.
 *
 * ## It composes what already exists — it transcribes nothing itself
 *
 *   1. POST /api/inspiration/transcribe-url resolves the pasted URL into an
 *      inspiration-library row (reuse-or-scrape). That route is the ONLY new
 *      server surface, and it carries the Pro gate + its own rate limit.
 *   2. The resolved { referenceVideoId, referenceType } is handed to the
 *      EXISTING `useReferenceTranscript` hook against the EXISTING
 *      /api/transcribe.
 *
 * Reusing the hook is not tidiness, it is correctness: it already implements
 * the 202-poll contract and — critically — tells a 429 `rate_limited` apart
 * from a 429 `asr_budget_exhausted` (a "come back tomorrow", NOT a failure)
 * and from a terminal 502. A hand-rolled fetch that treated every non-200
 * alike is exactly the bug lib/transcribe-budget.ts exists to prevent.
 *
 * It also means the transcript cache and both ASR budgets stay on the path
 * untouched — nothing here calls Groq, and nothing here bypasses
 * lib/inspiration/transcript-lookup.
 *
 * Placement: between the research console and the niche filter bar. It takes a
 * pasted URL, not a niche, so it does not belong inside the niche-scoped
 * discovery zone below.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Link2 } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { ReferenceVideoType } from "@/lib/planner/reference-video";
import { useReferenceTranscript } from "@/components/posts/useReferenceTranscript";
import { TranscriptStatusLine } from "@/components/posts/TranscriptStatusLine";
import { TRANSCRIBE_STATUS_WORKING } from "@/components/posts/transcript-poll";
import { VideoTranscriptSection } from "./VideoTranscriptSection";

interface ResolvedReference {
  readonly referenceVideoId: string;
  readonly referenceType: ReferenceVideoType;
}

export function TranscribeUrlPanel() {
  const [url, setUrl] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolvedReference | null>(null);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = url.trim();
      if (!trimmed || resolving) return;
      setResolving(true);
      setResolveError(null);
      setResolved(null);
      try {
        const res = await fetch("/api/inspiration/transcribe-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: trimmed }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          referenceVideoId?: string;
          referenceType?: ReferenceVideoType;
          error?: string;
        };
        if (!res.ok || !body.referenceVideoId || !body.referenceType) {
          // The route's message is already written for a creator (per-mode
          // Instagram copy for a private/deleted/age-gated post, the plain
          // "paste a TikTok, Instagram, or YouTube link" for a bad URL).
          // Never replace it with a generic "transcription failed".
          setResolveError(body.error ?? "Could not look up that link.");
          return;
        }
        setResolved({
          referenceVideoId: body.referenceVideoId,
          referenceType: body.referenceType,
        });
      } catch {
        setResolveError("Network error. Please try again.");
      } finally {
        setResolving(false);
      }
    },
    [url, resolving],
  );

  return (
    <section aria-labelledby="transcribe-url-heading">
      <div
        className="relative overflow-hidden rounded-2xl border border-themed surface-card"
        data-testid="transcribe-url-panel"
      >
        <div className="relative p-6 sm:p-7">
          <div className="flex items-start gap-3.5">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-themed bg-[var(--surface-hover)]">
              <FileText className="h-4 w-4 text-[var(--text-muted)]" aria-hidden />
            </span>
            <div className="space-y-1">
              <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--text-faint)]">
                <span
                  className="h-1 w-1 rounded-full bg-[var(--text-faint)]"
                  aria-hidden
                />
                Transcribe a video
              </p>
              <h2
                id="transcribe-url-heading"
                className="text-lg font-medium leading-tight tracking-[-0.012em] text-themed"
              >
                Get the script from any link
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-themed-muted">
                Paste an Instagram or TikTok video link and we&apos;ll write out
                everything that is said in it.
              </p>
            </div>
          </div>

          <form onSubmit={submit} className="mt-5">
            <div className="flex items-center gap-2 rounded-xl border border-themed surface-secondary px-2.5 py-2">
              <Link2
                className="ms-1 h-4 w-4 shrink-0 text-themed-dim"
                aria-hidden
              />
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.instagram.com/reel/… or https://www.tiktok.com/@…"
                aria-label="Instagram or TikTok video link"
                data-testid="transcribe-url-input"
                className="min-w-0 flex-1 bg-transparent text-sm text-themed placeholder:text-themed-dim focus:outline-none"
              />
              <button
                type="submit"
                disabled={resolving || url.trim().length === 0}
                data-testid="transcribe-url-submit"
                className="inline-flex h-9 items-center justify-center rounded-lg bg-[var(--color-primary)] px-4 text-[13px] font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
              >
                {resolving ? (
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Looking up link"
                    size={16}
                  />
                ) : (
                  "Transcribe"
                )}
              </button>
            </div>
          </form>

          {resolveError && (
            <p
              role="alert"
              data-testid="transcribe-url-error"
              className="mt-3 text-sm leading-relaxed text-[var(--color-danger)]"
            >
              {resolveError}
            </p>
          )}

          {resolved && (
            <div className="mt-5">
              <TranscriptRunner
                key={`${resolved.referenceType}:${resolved.referenceVideoId}`}
                referenceVideoId={resolved.referenceVideoId}
                referenceType={resolved.referenceType}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Drives the shared transcript hook for one resolved reference and renders the
 * result in the same block the slide-outs use. Mounted only once a URL has
 * resolved (and remounted per reference via `key`), so the hook is never
 * called conditionally.
 */
function TranscriptRunner({
  referenceVideoId,
  referenceType,
}: ResolvedReference) {
  const {
    transcript,
    transcribing,
    transcriptError,
    transcriptStatus,
    budgetExhausted,
    pollExpired,
    requestTranscript,
  } = useReferenceTranscript({ referenceType, referenceVideoId });

  // Kick the request off once per reference, per mount.
  //
  // `requestTranscript`'s identity changes as the hook's own state flips, so it
  // is held in a ref and kept OUT of the dep list — a dep on it would re-fire
  // the effect on every state change. The dep list is deliberately just the
  // reference id, which also makes this correct under React's double-invoked
  // effects: the hook's unmount cleanup cancels any in-flight poll, so an
  // effect that refused to run a second time would leave the panel stuck on an
  // empty "Script" block forever (observed in the visual harness).
  const requestRef = useRef(requestTranscript);
  requestRef.current = requestTranscript;
  useEffect(() => {
    void requestRef.current();
  }, [referenceVideoId]);

  return (
    <VideoTranscriptSection
      transcript={transcript}
      actions={
        transcriptError && !budgetExhausted ? (
          <button
            type="button"
            onClick={() => void requestTranscript()}
            disabled={transcribing}
            data-testid="transcribe-url-retry"
            className="rounded-md border border-themed px-2.5 py-1 text-[11px] font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            Retry
          </button>
        ) : null
      }
    >
      {transcribing && !transcript && (
        <p
          data-testid="transcribe-url-status"
          className="flex items-center gap-2 text-[13px] text-themed-muted"
        >
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Transcribing"
            size={16}
          />
          {transcriptStatus ?? TRANSCRIBE_STATUS_WORKING}
        </p>
      )}
      {!transcribing && !transcript && (
        <TranscriptStatusLine
          status={transcriptStatus}
          className="block text-[13px] text-themed-muted"
          onResume={
            pollExpired && !budgetExhausted
              ? () => void requestTranscript()
              : null
          }
        />
      )}
      {transcriptError && (
        // Rendered VERBATIM. This is where the TikTok download-quota refusal
        // ("…transcripts are paused to keep video playback working. Try this
        // link again later.") and the daily-ASR-budget "temporarily at
        // capacity" line reach the user as themselves rather than as a
        // generic failure. `budgetExhausted` withdraws the retry affordance
        // above because a re-click before the daily reset is a guaranteed
        // no-op, not a retry.
        <p
          role="alert"
          data-testid="transcribe-url-transcript-error"
          className="text-[13px] leading-relaxed text-[var(--color-danger)]"
        >
          {transcriptError}
        </p>
      )}
    </VideoTranscriptSection>
  );
}
