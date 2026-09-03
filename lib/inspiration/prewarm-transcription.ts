/**
 * Pre-warm on paste — start a reference video's transcription in the
 * BACKGROUND, the moment a pasted URL resolves to a row.
 *
 * The user's next action after pasting is always "Transcribe", so waiting for
 * the click wastes the seconds they spend reaching for it. Starting here means
 * the click usually finds a persisted transcript (200) instead of opening a
 * fresh job and waiting on it (202 + poll).
 *
 * ## Every gate the explicit request passes, this passes too
 *
 * A paste must NOT be a second, cheaper door onto ASR. This reuses, in the
 * same order and with the SAME keys as `app/api/transcribe/route.ts`:
 *
 *   - the free short-circuits first (this row's transcript, then the
 *     cross-table cache) — a pre-warm that re-transcribes cached media is
 *     pure waste;
 *   - `transcribe:<userId>`, the per-user hourly limit, at the identical
 *     20/hour window, so a pre-warm SPENDS the user's allowance exactly as a
 *     click would and cannot be used to get twice the real budget;
 *   - the shared daily ASR budget, RELEASED once the job is queued — the same
 *     admission-check accounting the route documents at its own enqueue (the
 *     worker books the authoritative minutes), so one transcription is never
 *     charged to the day twice.
 *
 * Best-effort by construction: every failure is swallowed, including
 * `AsrBudgetExhaustedError`. A denial here means "do not pre-warm", never
 * anything the user sees — their click still drives the real request.
 */
import type { ReferenceVideoType } from "@prisma/client";
import { checkRateLimit } from "@/lib/rate-limit";
import { loadReferenceVideoMedia } from "@/lib/transcription";
import { findCachedTranscript } from "@/lib/inspiration/transcript-lookup";
import { reserveTranscriptionBudget } from "@/lib/transcribe-budget";
import { enqueueTranscription } from "@/lib/queue";

export async function prewarmTranscription(
  videoId: string,
  referenceType: ReferenceVideoType,
  userId: string,
): Promise<void> {
  try {
    const video = await loadReferenceVideoMedia(videoId, referenceType);
    if (!video || video.transcript) return;
    if (await findCachedTranscript(video.postUrl)) return;
    if (!process.env.GROQ_API_KEY) return;

    const rl = await checkRateLimit(`transcribe:${userId}`, {
      maxRequests: 20,
      windowSec: 3600,
    });
    if (!rl.allowed) return;

    const reservation = await reserveTranscriptionBudget();
    try {
      await enqueueTranscription(videoId, referenceType);
    } finally {
      await reservation.release();
    }
  } catch (err) {
    console.warn(
      `[prewarm-transcription] skipped for ${videoId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
