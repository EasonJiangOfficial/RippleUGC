/**
 * Guards for the ONE mapping that turns a raw provider failure into a
 * creator-facing sentence (lib/posts/failure-summary.ts).
 *
 * The bug: the post-detail Activity Log rendered `PostLog.message` verbatim,
 * so a real creator's row was ~900 characters of Google RPC internals, our own
 * Google Cloud project number, and an internal database id. Owner: *"for
 * errors it shouldnt give these big scary looking errors to users, just give a
 * summary of what went wrong when posting"*.
 *
 * Two invariants are load-bearing and neither may be relaxed:
 *   1. NOTHING internal reaches `summary` — no cuid, no project number, no
 *      Google RPC keys, no JSON.
 *   2. `detail` is the ORIGINAL string, byte for byte. Removing the
 *      diagnostics would be a worse bug than the one being fixed.
 */
import { describe, it, expect } from "vitest";
import {
  summarizePostLogMessage,
  isYouTubeUploadQuotaError,
  isTikTokRateCapError,
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
  YOUTUBE_UPLOAD_QUOTA_MESSAGE,
  CREDENTIAL_FAILURE_MESSAGE,
  META_IDENTITY_MESSAGE,
  PAGE_PERMISSION_MESSAGE,
  PROVIDER_BUSY_MESSAGE,
  UNCLASSIFIED_FAILURE_MESSAGE,
  CRASHED_MID_PUBLISH_MESSAGE,
  SETTLING_MESSAGE,
} from "../failure-summary";

/** The exact row the owner was looking at, trimmed only of whitespace. */
const OWNER_YOUTUBE_ROW =
  'Retry failed for target cmti8tzfq0003jv04jyj88ozn: POST_FOR_ME publish failed: Failed to post to Youtube: Failed to start YouTube resumable upload session: 429 Too Many Requests. { "error": { "code": 429, "message": "Quota exceeded for quota metric \'Video Uploads\' and limit \'Video Uploads per day\' of service \'youtube.googleapis.com\' for consumer \'project_number:823315471809\'.", "errors": [], "status": "RESOURCE_EXHAUSTED", "details": [ { "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "RATE_LIMIT_EXCEEDED", "domain": "googleapis.com", "metadata": { "window_start_time": "1788159600", "quota_unit": "1/d/{project}" } } ] } } (status 429)';

const ALL_COPY = [
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
  YOUTUBE_UPLOAD_QUOTA_MESSAGE,
  CREDENTIAL_FAILURE_MESSAGE,
  META_IDENTITY_MESSAGE,
  PAGE_PERMISSION_MESSAGE,
  PROVIDER_BUSY_MESSAGE,
  UNCLASSIFIED_FAILURE_MESSAGE,
  CRASHED_MID_PUBLISH_MESSAGE,
  SETTLING_MESSAGE,
];

describe("summarizePostLogMessage — the owner's YouTube quota row", () => {
  const out = summarizePostLogMessage(OWNER_YOUTUBE_ROW);

  it("shows a plain sentence, not the Google RPC blob", () => {
    expect(out.summary).toContain("Could not post to YouTube");
    expect(out.summary).toContain(YOUTUBE_UPLOAD_QUOTA_MESSAGE);
    expect(out.summary.length).toBeLessThan(OWNER_YOUTUBE_ROW.length);
  });

  it("leaks NO internal identifier", () => {
    expect(out.summary).not.toContain("cmti8tzfq0003jv04jyj88ozn");
    expect(out.summary).not.toContain("823315471809");
    expect(out.summary).not.toMatch(/project_number|quota_metric|quota_unit|consumer/i);
    expect(out.summary).not.toMatch(/RESOURCE_EXHAUSTED|googleapis|@type|\{|\}/);
  });

  it("keeps the FULL original for support, byte for byte", () => {
    expect(out.detail).toBe(OWNER_YOUTUBE_ROW);
  });

  it("says whose problem it is and whether the creator must act", () => {
    // It resets at midnight Pacific, Ripple posts the video automatically
    // after the reset (lib/posts/youtube-quota-defer.ts), and the creator's
    // channel/video is not at fault, so there is nothing for them to do.
    expect(out.summary).toMatch(/Nothing is wrong with your channel/i);
    expect(out.summary).toMatch(/resets at midnight Pacific/i);
    expect(out.summary).toMatch(/posts this video automatically/i);
    expect(out.summary).toMatch(/nothing you need to do/i);
    expect(out.summary).not.toMatch(/retry tomorrow/i);
  });
});

describe("summarizePostLogMessage — TikTok's active-user cap", () => {
  const row =
    "Retry failed for TIKTOK @spc_T328PgqXW49u: POST_FOR_ME publish failed: Failed to post to TikTok (reached_active_user_cap) | HTTP 429 | API: {\"error\":\"reached_active_user_cap\"}";
  const out = summarizePostLogMessage(row);

  it("uses the corrected cap copy", () => {
    expect(out.summary).toContain("Could not post to TikTok @spc_T328PgqXW49u");
    expect(out.summary).toContain(TIKTOK_RATE_CAP_MESSAGE);
    expect(out.detail).toBe(row);
  });

  /**
   * ⛔ THE REGRESSION THIS FILE EXISTS FOR. The pre-2026-08-15 copy said the
   * cap was a "daily posting cap" on the publishing app that "resets within
   * ~24 hours" and that the creator "doesn't need to do anything". Every
   * mechanical claim was false: it is a limit on how many DISTINCT CREATORS
   * may post through ONE API client in a rolling 24h window, shared across
   * every Ripple creator, and it is lifted by an audit / quota increase, NOT
   * by waiting.
   */
  it("never revives the false 'daily posting cap that resets' model", () => {
    for (const copy of [out.summary, ...ALL_COPY]) {
      expect(copy).not.toMatch(/daily posting cap/i);
      expect(copy).not.toMatch(/resets? within/i);
      expect(copy).not.toMatch(/you don't need to do anything/i);
      expect(copy).not.toMatch(/once the cap resets/i);
    }
  });
});

describe("summarizePostLogMessage — the other failure classes", () => {
  it("a dead credential asks for a reconnect", () => {
    const row =
      "[1/2] Failed instagram @lucy: POST_FOR_ME publish failed: Error validating access token: The session has been invalidated | HTTP 400 | API: {\"error\":{\"code\":190}}";
    const out = summarizePostLogMessage(row);
    expect(out.summary).toContain("Could not post to Instagram @lucy");
    expect(out.summary).toContain(CREDENTIAL_FAILURE_MESSAGE);
    expect(out.summary).not.toMatch(/\{|HTTP 400/);
    expect(out.detail).toBe(row);
  });

  it("Meta's identity checkpoint never tells the creator to reconnect", () => {
    const out = summarizePostLogMessage(
      "[1/1] Failed facebook @page: Failed to post to Facebook Confirm your identity before you can publish as this Page | HTTP 400 | API: {}",
    );
    expect(out.summary).toContain(META_IDENTITY_MESSAGE);
    expect(out.summary).toMatch(/Reconnecting will not clear it/i);
  });

  it("never-granted Page permissions get their own instruction", () => {
    const out = summarizePostLogMessage(
      "[1/1] Failed facebook @page: Any of the pages_read_engagement permission(s) must be granted before impersonating a user's page. | HTTP 400 | API: {}",
    );
    expect(out.summary).toContain(PAGE_PERMISSION_MESSAGE);
  });

  it("a 5xx blip says Ripple retries on its own", () => {
    const out = summarizePostLogMessage(
      "[1/1] Failed tiktok @lu: Request failed with status code 503 | HTTP 503 | API: {\"err\":\"err:frontline:upstream:bad_gateway\"}",
    );
    expect(out.summary).toContain(PROVIDER_BUSY_MESSAGE);
  });

  it("an unrecognised blob falls back rather than guessing", () => {
    const out = summarizePostLogMessage(
      'Retry failed for target cmti8tzfq0003jv04jyj88ozn: POST_FOR_ME publish failed: {"unknown_provider_shape":{"trace":"cmzzzzzzzzzzzzzzzzzzzzzzz"}}',
    );
    expect(out.summary).toBe(UNCLASSIFIED_FAILURE_MESSAGE);
    expect(out.summary).not.toMatch(/cm[a-z0-9]{20,}/);
  });

  it("keeps a SHORT, clean provider sentence rather than blanking it", () => {
    const out = summarizePostLogMessage(
      "[1/1] Failed tiktok @lu: Video is too long for TikTok",
    );
    expect(out.summary).toBe("Could not post to TikTok @lu. Video is too long for TikTok.");
  });

  it("a crashed publish says it never reached the platform", () => {
    const out = summarizePostLogMessage(
      "Recovered stuck INSTAGRAM @lucy — was PUBLISHING with no provider post id (worker likely crashed before posting). Marked FAILED so it can be retried.",
    );
    expect(out.summary).toContain(CRASHED_MID_PUBLISH_MESSAGE);
  });

  it("PFM's own settled failure is humanised too", () => {
    const row =
      "Recovered stuck TIKTOK @lu — PFM reports failure: Failed to post to TikTok (reached_active_user_cap)";
    expect(summarizePostLogMessage(row).summary).toContain(TIKTOK_RATE_CAP_MESSAGE);
  });

  it("an accepted-upstream row never reads as 'could not post'", () => {
    const out = summarizePostLogMessage(
      "Retry left INSTAGRAM @lucy PUBLISHING for reconciliation — Post for Me accepted the post but polling didn't confirm it | providerPostId=cmabcdefghijklmnopqrstuv",
    );
    expect(out.summary).not.toMatch(/Could not post/i);
    expect(out.summary).not.toMatch(/providerPostId|cmabcdefghijklmnopqrstuv/);
    expect(out.detail).not.toBeNull();
  });
});

describe("summarizePostLogMessage — rows that are not provider failures", () => {
  it.each([
    "All 3 target(s) published successfully",
    "2/3 target(s) published — 1 still processing (finalizing shortly)",
    "Published to tiktok @lu — post ID: 7412345",
    "TikTok's posting cap is full, so tiktok @lu could not go out.",
  ])("passes %s through untouched with no details toggle", (row) => {
    expect(summarizePostLogMessage(row)).toEqual({ summary: row, detail: null });
  });

  it("handles an empty message without throwing", () => {
    expect(summarizePostLogMessage("")).toEqual({ summary: "", detail: null });
  });
});

describe("the copy itself", () => {
  it("uses no em dashes (owner rule for user-facing copy)", () => {
    for (const copy of ALL_COPY) expect(copy).not.toContain("—");
  });

  it("says 'UGC Deal', never 'campaign'", () => {
    for (const copy of ALL_COPY) expect(copy).not.toMatch(/campaign/i);
  });

  it("never blames the creator's account for a Ripple-side quota", () => {
    expect(YOUTUBE_UPLOAD_QUOTA_MESSAGE).toMatch(/shared by everyone/i);
    expect(TIKTOK_RATE_CAP_MESSAGE).toMatch(/Nothing is wrong with your account/i);
  });
});

describe("the two quota classifiers stay disjoint", () => {
  it("a YouTube quota 429 is NOT a TikTok cap", () => {
    expect(isYouTubeUploadQuotaError(OWNER_YOUTUBE_ROW)).toBe(true);
    expect(isTikTokRateCapError(OWNER_YOUTUBE_ROW)).toBe(false);
  });

  it("a TikTok cap is NOT a YouTube quota", () => {
    const row = "Failed to post to TikTok (reached_active_user_cap)";
    expect(isTikTokRateCapError(row)).toBe(true);
    expect(isYouTubeUploadQuotaError(row)).toBe(false);
  });

  it("a plain YouTube failure with no quota signal is not a quota error", () => {
    expect(
      isYouTubeUploadQuotaError("Failed to post to Youtube: forbiddenPrivacySetting"),
    ).toBe(false);
  });
});

describe("untrusted payloads of unbounded length", () => {
  /**
   * The input is third-party provider text with no size contract. Every
   * template is anchored and every capture bounded precisely so a long
   * NON-matching string cannot backtrack catastrophically. This test fails
   * (by timing out) the moment someone adds an unbounded lazy run.
   */
  it("stays fast on a 200KB blob that matches nothing", () => {
    const blob = `Retry failed for ${"a".repeat(200_000)}`;
    const started = Date.now();
    const out = summarizePostLogMessage(blob);
    expect(Date.now() - started).toBeLessThan(500);
    // No label fits the 120-char bound, so it falls through untouched.
    expect(out.detail).toBeNull();
  });

  it("stays fast on a 200KB nested-JSON payload", () => {
    const nested = `{"a":${'{"b":'.repeat(2000)}1${"}".repeat(2000)}}`;
    const row = `[1/1] Failed youtube @chan: quota exceeded ${nested}`;
    const started = Date.now();
    const out = summarizePostLogMessage(row);
    expect(Date.now() - started).toBeLessThan(500);
    expect(out.summary).toContain(YOUTUBE_UPLOAD_QUOTA_MESSAGE);
  });
});

describe("the deferred-to-reconciliation rows", () => {
  it.each([
    "[2/3] instagram @lucy still processing — leaving PUBLISHING for reconciliation cron | providerPostId=cmabcdefghijklmnopqrstuv",
    "[publish] left PUBLISHING for reconciliation cron (PFM accepted the post; poll window elapsed) | providerPostId=cmabcdefghijklmnopqrstuv",
  ])("never reads as a failure and never shows the provider id", (row) => {
    const out = summarizePostLogMessage(row);
    expect(out.summary).toContain(SETTLING_MESSAGE);
    expect(out.summary).not.toMatch(/Could not post/i);
    expect(out.summary).not.toMatch(/providerPostId|cmabcdefghijklmnopqrstuv/);
    expect(out.detail).toBe(row);
  });
});

describe("the Boosted block line (K20)", () => {
  it("never shows the machine reason code the retry sweep reads back", async () => {
    const { SWELLO_BLOCK_LOG_PREFIX } = await import("@/lib/swello/ready-post");
    const row = `${SWELLO_BLOCK_LOG_PREFIX} [VIDEO_NOT_READY]. This post's video is not ready yet.`;
    const out = summarizePostLogMessage(row);
    expect(out.summary).toBe(`${SWELLO_BLOCK_LOG_PREFIX}. This post's video is not ready yet.`);
    expect(out.summary).not.toMatch(/[A-Z_]{6,}/);
    expect(out.detail).toBe(row);
  });
});
