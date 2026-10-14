/**
 * transcribeFailureCopy — turn the INTERNAL reason a transcription job died of
 * into one sentence a creator can act on.
 *
 * ## Why this exists
 *
 * POST /api/transcribe's 502 branch used to return BullMQ's `failedReason`
 * verbatim as the user's whole error message. That string is written for a log,
 * not for a person, and the paste-a-link panel renders it unchanged — so the
 * owner pasting a real Instagram URL was shown, in full:
 *
 *     Video not found: cmti7epkg01bks5qait9jyghh
 *
 * A cuid tells a creator nothing ("is that MY video? did I paste it wrong?")
 * and gives support nothing either, because the id was the message rather than
 * a field anyone could look up. Other reasons on the same path leak worse:
 * `tiktok-api23 download-endpoint quota exhausted for tier=…` (a vendor's
 * billing tier) and raw yt-dlp stderr both reach this branch.
 *
 * ## The split
 *
 * The reason string keeps its two jobs, in the two places that need them:
 * the RAW reason is logged server-side and the videoId rides the response as
 * `reference`, so a failure stays diagnosable; the USER gets plain words.
 *
 * Deliberately NOT handled here: the shared-ASR-budget denial. That is not a
 * failure at all — the route intercepts it earlier via
 * `isAsrBudgetExhaustedReason` and answers 429 `asr_budget_exhausted` with its
 * own "temporarily at capacity" copy, so it must never reach this function.
 * See lib/transcribe-budget.ts.
 *
 * Matching is on the reason TEXT because that is genuinely all that survives:
 * BullMQ persists the message string and nothing else, so the typed error is
 * long gone by the time the route reads a dead job. Every branch falls back to
 * the generic line, so an unrecognised reason is still safe — it just gets
 * less specific advice, never a leaked internal.
 */

/** A row the worker could not load — the pipeline's own bookkeeping broke. */
const NOT_FOUND = /video not found/i;

/**
 * The media downloaded fine and simply has no sound. Groq answers a
 * video-only file with `400 {"message":"no audio track found in file"}`.
 *
 * This is NOT a rare edge. An Instagram `/p/` link can be a CAROUSEL, and its
 * items are frequently silent: the post that started this
 * (instagram.com/p/DcuB2-JmfI6/) is 7 items, and `yt-dlp -J` reports ZERO
 * formats with an acodec across all 7. Every other branch would answer that
 * with "try again" or "check the link is public" — advice that can only send a
 * creator round a loop, because the post is public, the download worked, and
 * retrying will fail identically forever. The only useful thing to say is that
 * there is no speech in it.
 */
const NO_AUDIO = /no audio track|no audio stream|does not contain audio/i;

/**
 * Over the worker's download cap (lib/transcription.ts MEDIA_TOO_LARGE_MESSAGE).
 * Retrying cannot change the size, so the copy must not invite a retry.
 */
const TOO_LARGE = /too large to transcribe/i;

/**
 * Groq ran the whole clip and returned no words, or every segment was text
 * Whisper invents over music (lib/groq-transcription.ts EmptyTranscriptError).
 * Same audio, same answer on a retry.
 */
const NO_SPEECH = /no transcript could be extracted/i;

/**
 * The media itself could not be fetched: private, deleted, age-gated, expired
 * CDN URL, or a platform refusing our request. This is the ONE class where the
 * creator can actually do something (check the link), so it is worth its own
 * sentence rather than a generic retry prompt.
 */
const UNREACHABLE =
  /could not download|couldn't download|expired|inaccessible|unavailable|private|removed|deleted|age.?restrict|login required|requested content is not available|http (?:401|403|404)|\b(?:401|403|404)\b/i;

/**
 * A vendor/plan quota WE hit, not anything wrong with the creator's link.
 *
 * Deliberately does NOT match a bare "rate-limit". yt-dlp's Instagram error is
 * the single sentence "Requested content is not available, rate-limit reached
 * or login required" — that is the login wall, not our billing, and routing it
 * to "we're busy, try in a few minutes" would tell the creator to wait for
 * something that will never clear. It belongs in UNREACHABLE.
 */
const QUOTA = /quota|too many requests|\b429\b/i;

export const TRANSCRIBE_FAILURE_GENERIC =
  "We could not transcribe that video. Please try again.";

export const TRANSCRIBE_FAILURE_NOT_FOUND =
  "We lost track of that video while transcribing it. Please paste the link again.";

export const TRANSCRIBE_FAILURE_UNREACHABLE =
  "We could not download that video. Check that the link is public and still online, then try again.";

/**
 * Deliberately keeps the SENSE of lib/transcription.ts's
 * TIKTOK_DOWNLOAD_QUOTA_MESSAGE, which this branch now supersedes on the
 * /api/transcribe path: transcripts are paused so that video PLAYBACK keeps
 * working, and the same link is worth retrying later. What it drops is the
 * vendor plumbing ("tiktok-api23", "tier=basic"), which no creator can use.
 * Pinned by the "try this link again later" assertion in the test beside it,
 * mirroring lib/__tests__/transcription.test.ts.
 */
export const TRANSCRIBE_FAILURE_QUOTA =
  "Video downloads are paused for now to keep playback working. Please try this link again later.";

export const TRANSCRIBE_FAILURE_NO_AUDIO =
  "That post has no sound, so there is no script to write out. Try a video with talking in it.";

/** Fires on file SIZE (the worker's download cap), not on length. */
export const TRANSCRIBE_FAILURE_TOO_LARGE = "This video is too large to transcribe.";

export const TRANSCRIBE_FAILURE_NO_SPEECH = "We couldn't hear any speech in this video.";

/**
 * Map a worker `failedReason` (or any internal error text) to user-facing copy.
 * Never returns the input, and never returns an empty string.
 */
export function transcribeFailureCopy(reason: string | null | undefined): string {
  if (!reason) return TRANSCRIBE_FAILURE_GENERIC;
  // Order matters: "Video not found: <cuid>" is our own bookkeeping, not an
  // unreachable link, and the UNREACHABLE pattern's bare 404 would otherwise
  // claim it. Quota is checked before UNREACHABLE for the same reason — a
  // "quota exhausted" line is temporary, not a broken link.
  if (NOT_FOUND.test(reason)) return TRANSCRIBE_FAILURE_NOT_FOUND;
  // Before UNREACHABLE: a silent file downloaded perfectly, so "check the link
  // is public" would be a lie the creator cannot act on.
  if (NO_AUDIO.test(reason)) return TRANSCRIBE_FAILURE_NO_AUDIO;
  if (TOO_LARGE.test(reason)) return TRANSCRIBE_FAILURE_TOO_LARGE;
  if (NO_SPEECH.test(reason)) return TRANSCRIBE_FAILURE_NO_SPEECH;
  if (QUOTA.test(reason)) return TRANSCRIBE_FAILURE_QUOTA;
  if (UNREACHABLE.test(reason)) return TRANSCRIBE_FAILURE_UNREACHABLE;
  return TRANSCRIBE_FAILURE_GENERIC;
}
