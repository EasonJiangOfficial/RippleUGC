/**
 * transcript-poll — the ONE place the client's poll cadence and its
 * in-flight copy live. Imported by `useReferenceTranscript` (the single
 * polling loop) and by `TranscriptStatusLine` (the single renderer of that
 * copy), so a change here reaches every transcript surface at once.
 *
 * ## Why this replaced `24 × 5s`
 *
 * The old loop was a flat 5s interval capped at 24 attempts — a hard 120s
 * ceiling — and nothing in the codebase recorded how long transcription
 * actually takes, so that ceiling was never checked against reality. It is
 * now: `lib/transcription.ts` logs `[transcribe] timing … totalMs=…` for
 * every worker job. Measured locally on 2026-09-01 (see the PR body), the
 * download rung dominates and the slow tail runs well past two minutes, so a
 * real share of jobs were still running when the client stopped watching.
 *
 * ## Two rules
 *
 * 1. **Back off.** A flat 5s stretched to a five-minute window would be 60
 *    requests per viewer. Most jobs finish early, so poll tightly at first
 *    and widen as the job runs long: same wall-clock window, ~a third of the
 *    requests.
 * 2. **Never promise a duration.** The old line said "this can take up to a
 *    minute" while the ceiling was two minutes and jobs routinely exceeded
 *    one. Copy describes what is happening, not when it will stop.
 */

/**
 * How long the client keeps watching one in-flight job before it stops and
 * offers to resume. Sized to cover the measured slow tail with headroom, not
 * the median.
 */
export const TRANSCRIBE_POLL_WINDOW_MS = 300_000; // 5 min.

/**
 * Delay before poll number `attempt` (0-based). 4 polls at each step, then
 * double, to a 20s ceiling: 3s, 6s, 12s, then 20s forever. That reaches the
 * five-minute window in ~23 requests — fewer than the old loop spent
 * covering two minutes.
 */
export function transcribePollDelayMs(attempt: number): number {
  return Math.min(3_000 * 2 ** Math.floor(attempt / 4), 20_000);
}

/**
 * After this much elapsed time the copy switches from "just started" to an
 * honest "still going". No number in either line.
 */
export const TRANSCRIBE_LONG_JOB_MS = 45_000;

/** Shown while a job is young. */
export const TRANSCRIBE_STATUS_WORKING = "Transcribing your video…";

/** Shown once a job has run past {@link TRANSCRIBE_LONG_JOB_MS}. */
export const TRANSCRIBE_STATUS_STILL_WORKING =
  "Still transcribing. Longer videos take longer.";

/**
 * Shown when the window expires. It must NOT read as a failure: the worker
 * job is still running, and the accompanying resume control picks the watch
 * back up in place (no page reload, and the module-level transcript cache
 * survives).
 */
export const TRANSCRIBE_STATUS_EXPIRED =
  "This one is taking a while. It is still running in the background.";

/** Label on the resume control offered alongside the expired line. */
export const TRANSCRIBE_RESUME_LABEL = "Keep checking";

/** Every line this module can put in `transcriptStatus`. */
export const TRANSCRIBE_STATUS_LINES: readonly string[] = [
  TRANSCRIBE_STATUS_WORKING,
  TRANSCRIBE_STATUS_STILL_WORKING,
  TRANSCRIBE_STATUS_EXPIRED,
];
