/**
 * transcribeFailureCopy — the boundary that keeps internal transcription
 * failure strings off a creator's screen.
 *
 * The invariant under test is blunt and worth stating once: for EVERY reason
 * we know how to produce, the returned copy must contain no cuid, no vendor
 * name, no binary name, and no stack/stderr fragment — and must never be the
 * input string. A leak here is what showed the owner
 * "Video not found: cmti7epkg01bks5qait9jyghh" as an entire error message.
 */
import { describe, it, expect } from "vitest";
import {
  transcribeFailureCopy,
  TRANSCRIBE_FAILURE_GENERIC,
  TRANSCRIBE_FAILURE_NOT_FOUND,
  TRANSCRIBE_FAILURE_UNREACHABLE,
  TRANSCRIBE_FAILURE_QUOTA,
  TRANSCRIBE_FAILURE_NO_AUDIO,
  TRANSCRIBE_FAILURE_TOO_LARGE,
  TRANSCRIBE_FAILURE_NO_SPEECH,
} from "@/lib/inspiration/transcribe-failure-copy";
import { MEDIA_TOO_LARGE_MESSAGE } from "@/lib/transcription";
import { EmptyTranscriptError } from "@/lib/groq-transcription";

/** Every real reason string this path is known to carry. */
const REAL_REASONS = [
  // lib/transcription.ts:351 — the owner's case.
  "Video not found: cmti7epkg01bks5qait9jyghh",
  // lib/transcription.ts's download fallback.
  "Could not download the video for transcription. The video URL may be expired or inaccessible.",
  // lib/scrape/tiktok-download-budget.ts.
  "tiktok-api23 download-endpoint quota exhausted for tier=basic",
  // yt-dlp stderr, as it actually arrives.
  "Command failed: yt-dlp -f bestaudio/best --no-warnings https://www.instagram.com/p/DcuB2-JmfI6/\nERROR: [Instagram] DcuB2-JmfI6: Requested content is not available, rate-limit reached or login required",
  // Groq.
  "Groq transcription failed: 413 Payload Too Large",
  "GROQ_API_KEY is not configured",
  // Groq's answer to a video-only file — what the owner's carousel really hit
  // once the environment mix-up was out of the way.
  'Transcription service error (400): {"error":{"message":"no audio track found in file","type":"invalid_request_error"}}',
  // The worker's long-media path (2026-10-13).
  "The video is too large to transcribe (over 500 MB).",
  "No transcript could be extracted from the audio",
  "Audio extraction failed: /tmp/rt-asr-x/download-1: Invalid data found when processing input",
];

describe("transcribeFailureCopy", () => {
  it("never returns the internal reason, a cuid, or a vendor/binary name", () => {
    for (const reason of REAL_REASONS) {
      const copy = transcribeFailureCopy(reason);
      expect(copy).not.toBe(reason);
      expect(copy).not.toContain(reason);
      expect(copy).not.toMatch(/\bcm[a-z0-9]{20,}\b/); // cuid
      expect(copy).not.toMatch(
        /yt-dlp|tiktok-api23|rapidapi|groq|GROQ_API_KEY|tier=|ERROR:|Command failed/i,
      );
      expect(copy.length).toBeGreaterThan(0);
    }
  });

  it("says it in plain words a creator can act on — no em dashes, no jargon", () => {
    for (const reason of REAL_REASONS) {
      const copy = transcribeFailureCopy(reason);
      expect(copy).not.toContain("—");
      // A sentence, not a code. Ends like copy, starts like copy.
      expect(copy).toMatch(/^[A-Z]/);
      expect(copy).toMatch(/[.!]$/);
    }
  });

  it("maps our own bookkeeping miss to the paste-again line", () => {
    expect(transcribeFailureCopy("Video not found: cmti7epkg01bks5qait9jyghh")).toBe(
      TRANSCRIBE_FAILURE_NOT_FOUND,
    );
  });

  it("maps an unreachable link to the check-the-link line", () => {
    for (const reason of [
      "Could not download the video for transcription. The video URL may be expired or inaccessible.",
      "ERROR: [Instagram] DcuB2-JmfI6: Requested content is not available, rate-limit reached or login required",
      "HTTP 403 Forbidden",
      "This video has been removed",
    ]) {
      expect(transcribeFailureCopy(reason)).toBe(TRANSCRIBE_FAILURE_UNREACHABLE);
    }
  });

  it("maps a vendor quota to a temporary line, NOT to a broken-link line", () => {
    const copy = transcribeFailureCopy(
      "tiktok-api23 download-endpoint quota exhausted for tier=basic",
    );
    expect(copy).toBe(TRANSCRIBE_FAILURE_QUOTA);
    // Telling a creator their public link is broken when WE ran out of quota
    // sends them to fix something that is not wrong.
    expect(copy).not.toBe(TRANSCRIBE_FAILURE_UNREACHABLE);
    // This branch supersedes lib/transcription.ts's TIKTOK_DOWNLOAD_QUOTA_MESSAGE
    // on the /api/transcribe path, so it must carry that message's intent.
    // Same two assertions as lib/__tests__/transcription.test.ts makes of the
    // original: it is not a download failure, and the link is worth retrying.
    expect(copy).not.toMatch(/could not download/i);
    expect(copy).toMatch(/try this link again later/i);
  });

  /**
   * The owner's link, instagram.com/p/DcuB2-JmfI6/, is a 7-item carousel whose
   * every item is a SILENT video (`yt-dlp -J` reports 0 formats with an acodec
   * across all 7). The download succeeds; Groq then rejects the video-only
   * file. Any "try again" or "check the link" wording here is a loop the
   * creator can never exit, because nothing is broken.
   */
  it("tells the creator a silent post is silent, not that it is broken or retryable", () => {
    const copy = transcribeFailureCopy(
      'Transcription service error (400): {"error":{"message":"no audio track found in file","type":"invalid_request_error"}}',
    );
    expect(copy).toBe(TRANSCRIBE_FAILURE_NO_AUDIO);
    expect(copy).not.toBe(TRANSCRIBE_FAILURE_UNREACHABLE);
    expect(copy).not.toBe(TRANSCRIBE_FAILURE_GENERIC);
    // No false promise that waiting or retrying changes anything.
    expect(copy).not.toMatch(/try again|later|few minutes/i);
    expect(copy).toMatch(/no sound/i);
  });

  /**
   * The verifier's copy.mts repro (2026-10-13): these two reached the creator
   * as "Please try again", a retry that can never succeed.
   */
  it("says an over-cap video is too LARGE (the cap is file size, not length), without inviting a retry", () => {
    expect(transcribeFailureCopy(MEDIA_TOO_LARGE_MESSAGE)).toBe(TRANSCRIBE_FAILURE_TOO_LARGE);
    expect(TRANSCRIBE_FAILURE_TOO_LARGE).toBe("This video is too large to transcribe.");
    expect(TRANSCRIBE_FAILURE_TOO_LARGE).not.toMatch(/try again|later/i);
  });

  it("says no speech was heard when Groq returned nothing (or everything was invented text)", () => {
    expect(transcribeFailureCopy(new EmptyTranscriptError(125).message)).toBe(
      TRANSCRIBE_FAILURE_NO_SPEECH,
    );
    expect(TRANSCRIBE_FAILURE_NO_SPEECH).not.toMatch(/try again|later/i);
  });

  it("keeps an audio-extraction failure on the generic line", () => {
    expect(
      transcribeFailureCopy(
        "Audio extraction failed: /tmp/rt-asr-x/download-1: Invalid data found when processing input",
      ),
    ).toBe(TRANSCRIBE_FAILURE_GENERIC);
  });

  it("falls back to the generic line for an unrecognised reason", () => {
    for (const reason of ["", null, undefined, "kaboom", "ECONNRESET"]) {
      expect(transcribeFailureCopy(reason)).toBe(TRANSCRIBE_FAILURE_GENERIC);
    }
  });

  /**
   * Ordering guard. "Video not found: <cuid>" contains no 404, but a reason
   * that mentions BOTH must resolve as our-bookkeeping, and a quota line must
   * not be captured by the unreachable pattern's bare status-code alternation.
   */
  it("resolves overlapping reasons by specificity, not by regex order luck", () => {
    expect(transcribeFailureCopy("Video not found: x (404)")).toBe(
      TRANSCRIBE_FAILURE_NOT_FOUND,
    );
    expect(transcribeFailureCopy("429 quota exhausted, content unavailable")).toBe(
      TRANSCRIBE_FAILURE_QUOTA,
    );
  });
});
