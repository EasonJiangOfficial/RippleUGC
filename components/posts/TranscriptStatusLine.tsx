"use client";

/**
 * TranscriptStatusLine — the ONE renderer of `useReferenceTranscript`'s
 * `transcriptStatus`, and the ONE place the resume affordance lives.
 *
 * Every transcript surface used to render the status string in its own
 * `<span>`; they all still show it identically, but a bare string is a dead
 * end once the poll window expires. Passing `onResume` (callers pass it only
 * when `pollExpired && !budgetExhausted`) puts a live control next to the
 * line that picks the watch back up in place — no page reload, so the
 * module-level transcript cache survives.
 *
 * ⚠️ `onResume` must be null while `budgetExhausted` is true. A budget denial
 * is a guaranteed no-op until the daily counter resets, so it never gets a
 * retry affordance — the same rule the "Transcribe" buttons follow.
 */
import { TRANSCRIBE_RESUME_LABEL } from "./transcript-poll";

export function TranscriptStatusLine({
  status,
  onResume,
  className = "block text-[10px] text-themed-dim",
}: {
  readonly status: string | null;
  readonly onResume?: (() => void) | null;
  readonly className?: string;
}) {
  if (!status) return null;
  return (
    <span className={className} role="status" aria-live="polite">
      {status}
      {onResume ? (
        <>
          {" "}
          <button
            type="button"
            onClick={onResume}
            data-testid="transcript-resume"
            className="underline underline-offset-2 font-medium text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
          >
            {TRANSCRIBE_RESUME_LABEL}
          </button>
        </>
      ) : null}
    </span>
  );
}
