/**
 * Tests for lib/inspiration/media-fetch-error.ts.
 *
 * The load-bearing property: ONLY a stale/expired media-URL fetch failure
 * (403 / "failed to retrieve media") returns true — every transient / quota /
 * config / no-speech signal returns false so it never triggers a wasteful
 * re-scrape. Heavy on negatives (≥2 per positive) because a false positive here
 * burns scrape-provider budget and a false negative permanently strands a row.
 */
import { describe, it, expect } from "vitest";
import { isMediaFetchError } from "@/lib/inspiration/media-fetch-error";

describe("isMediaFetchError — positive (re-scrape-worthy)", () => {
  const positives = [
    "Transcription service error (403): failed to retrieve media",
    "failed to retrieve media from the provided url",
    "Transcription service error (400): failed to fetch the provided url",
    "the url could not be retrieved",
    "the media could not be downloaded",
    "unable to fetch the media file",
    "403 Forbidden while fetching media from the cdn",
    "media unavailable at the given url",
    "the signed url has expired",
    "unable to reach the media url",
  ];
  for (const msg of positives) {
    it(`true for: ${msg}`, () => {
      expect(isMediaFetchError(msg)).toBe(true);
    });
  }

  it("accepts an Error instance, not just a string", () => {
    expect(
      isMediaFetchError(new Error("Transcription service error (403): failed to retrieve media")),
    ).toBe(true);
  });
});

describe("isMediaFetchError — negative (NOT a re-scrape)", () => {
  const negatives = [
    // Rate-limits — retry the SAME url later.
    "Transcription service error (429): too many requests",
    "rate limit exceeded, retry later",
    "429 Too Many Requests",
    // Quota / billing — a re-scrape won't help today.
    "insufficient_quota: you have exceeded your quota",
    "quota exceeded for this month",
    // Transient server / network — transient, not a stale URL.
    "Transcription service error (500): internal server error",
    "Transcription service error (503): service unavailable",
    "request timed out after 120000ms",
    "socket hang up",
    "ECONNRESET",
    "ETIMEDOUT while connecting",
    // Config — not a media problem.
    "GROQ_API_KEY is not configured",
    // No-speech — the media WAS fetched.
    "No transcript could be extracted from the audio",
    // A 403 that is NOT about the media fetch.
    "403: insufficient permissions for this endpoint",
    // Unsupported-format — terminal but NOT re-scrapeable (different fix).
    "Transcription service error (400): unsupported file format",
    // Empty / junk input.
    "",
    "   ",
  ];
  for (const msg of negatives) {
    it(`false for: ${JSON.stringify(msg)}`, () => {
      expect(isMediaFetchError(msg)).toBe(false);
    });
  }

  it("exclusion wins when a message mixes a rate-limit AND a fetch phrase", () => {
    // A 429 that also says 'failed to retrieve' must NOT re-scrape — the 429 is
    // the real cause; the same url will work once the limit clears.
    expect(
      isMediaFetchError("429 too many requests: failed to retrieve media"),
    ).toBe(false);
  });

  it("exclusion wins when a 5xx also mentions the media url", () => {
    expect(
      isMediaFetchError("503 service unavailable: could not fetch media url"),
    ).toBe(false);
  });
});
