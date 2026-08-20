/**
 * Tests for lib/posts/needs-reauth.ts — the needsReauthAt stamping/clearing
 * that surfaces real PFM publish failures for reconnect (health-sweep #40).
 *
 * Decisive properties:
 *   - CLASSIFICATION: only a known hard-credential-failure shape stamps;
 *     every transient/media/generic shape does not.
 *   - IDEMPOTENCY: a second hard failure on an already-flagged account is a
 *     no-op — the WHERE clause requires needsReauthAt IS NULL, so the
 *     original detection timestamp is never overwritten.
 *   - CLEARING: unconditional, but a no-op for an already-healthy account.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    connectedAccount: {
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  stampNeedsReauthIfHardFailure,
  clearNeedsReauth,
  reauthActionMessage,
  reconnectBadgeLabel,
} from "@/lib/posts/needs-reauth";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stampNeedsReauthIfHardFailure", () => {
  const QUALIFYING_SHAPES: Array<[string, string]> = [
    ["TikTok dead refresh token", "Refresh token is invalid or expired"],
    [
      "Meta session invalidated",
      "Error validating access token: The session has been invalidated",
    ],
    ["Meta permission revoked", "(#200) Permission was revoked for this page"],
  ];

  it.each(QUALIFYING_SHAPES)(
    "stamps needsReauthAt for a qualifying shape: %s",
    async (_label, message) => {
      mocks.prisma.connectedAccount.updateMany.mockResolvedValue({ count: 1 });

      const stamped = await stampNeedsReauthIfHardFailure("acc-1", message);

      expect(stamped).toBe(true);
      expect(mocks.prisma.connectedAccount.updateMany).toHaveBeenCalledWith({
        where: { id: "acc-1", needsReauthAt: null },
        data: { needsReauthAt: expect.any(Date) },
      });
    },
  );

  const NON_QUALIFYING_SHAPES: Array<[string, string]> = [
    ["429 rate limit", "HTTP 429 Too Many Requests"],
    ["5xx gateway error", "HTTP 502 err:frontline:upstream:bad_gateway"],
    ["network timeout", "ETIMEDOUT: connect timed out"],
    ["media processing failure", "Video processing failed: unsupported codec"],
    [
      "TikTok daily rate cap",
      "You have reached the daily maximum posting limit for this creator",
    ],
    ["generic/unknown error", "Unknown error"],
    // Meta's identity checkpoint is a TERMINAL owner action, not a dead
    // credential. Stamping needsReauthAt here would flip tokenExpired and
    // enrol the account in the reconnect-nag cron, pushing the creator to
    // re-run OAuth — which mints a fresh, identically-blocked token and can
    // never clear the checkpoint. Classified as reconnect-worthy until
    // 2026-07-26; it is not.
    [
      "Meta identity checkpoint (verbatim production string)",
      "Failed to post to Facebook Confirm your identity before you can publish as this Page",
    ],
    [
      "Meta identity checkpoint (recon paraphrase)",
      "Please confirm your identity to continue",
    ],
    // Meta's never-granted-Page-permission shape is TRANSIENT, not a dead
    // credential — production proves it self-heals on ~58% of retries with
    // NO reconnect involved (42 of 73 Facebook retries succeeded globally;
    // 14 of 16 on 07-27/07-28; ScheduledPost cms2b7xmo000joj0o3mefk2dq failed
    // at 2026-07-27T02:02:22 and the SAME account/page published at 02:07:04,
    // two more identical cases exist). Stamping needsReauthAt here created a
    // ONE-WAY LATCH with no exit but a successful publish or a reconnect that
    // reconciles the exact PFM account id — mirrors the META_IDENTITY_CONFIRMATION
    // fix above exactly. Classified as a hard/reconnect-worthy failure until
    // 2026-07-29; it is not. See lib/posts/session-invalidated.ts's
    // NEVER_GRANTED_PAGE_PERMISSION comment for the full writeup.
    [
      "Meta never-granted page permission (verbatim production string, 2026-07-21) — reclassified 2026-07-29 as transient, not a hard credential failure",
      "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
    ],
    // YouTube resumable-upload (videos.insert) 403s — see
    // lib/posts/session-invalidated.ts's "DELIBERATELY excluded" comment.
    // These are the exact THREE forbidden(403) reasons Google's own error
    // table documents for this method; none is a broken credential. Message
    // shape mirrors worker/index.ts's `${message} ${apiResponse}` (the axios
    // error message plus the stringified Google API error body).
    [
      "YouTube 403 forbiddenLicenseSetting (invalid license value — our request, not the token)",
      'Request failed with status code 403 {"error":{"errors":[{"domain":"youtube.video","reason":"forbiddenLicenseSetting","message":"The request attempts to set an invalid license for the video."}],"code":403,"message":"The request attempts to set an invalid license for the video."}}',
    ],
    [
      "YouTube 403 forbiddenPrivacySetting (invalid privacy value — our request, not the token)",
      'Request failed with status code 403 {"error":{"errors":[{"domain":"youtube.video","reason":"forbiddenPrivacySetting","message":"The request attempts to set an invalid privacy setting for the video."}],"code":403,"message":"The request attempts to set an invalid privacy setting for the video."}}',
    ],
    [
      "YouTube 403 bare forbidden (no Google-documented reason — ambiguous, stays non-reauth by design)",
      'Request failed with status code 403 {"error":{"errors":[{"domain":"youtube.video","reason":"forbidden","message":"Forbidden"}],"code":403,"message":"Forbidden"}}',
    ],
  ];

  it.each(NON_QUALIFYING_SHAPES)(
    "does NOT stamp for a non-qualifying shape: %s",
    async (_label, message) => {
      const stamped = await stampNeedsReauthIfHardFailure("acc-1", message);

      expect(stamped).toBe(false);
      expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
    },
  );

  it("is idempotent: a second hard failure on an already-flagged account does not restamp", async () => {
    // updateMany's WHERE (needsReauthAt: null) means an already-flagged row
    // matches 0 rows — simulate that DB behavior directly.
    mocks.prisma.connectedAccount.updateMany.mockResolvedValue({ count: 0 });

    const stamped = await stampNeedsReauthIfHardFailure(
      "acc-1",
      "Refresh token is invalid or expired",
    );

    expect(stamped).toBe(false);
    // The call is still made with the null-guard — it's the DB-side
    // predicate, not client logic, that enforces first-detection-wins.
    expect(mocks.prisma.connectedAccount.updateMany).toHaveBeenCalledWith({
      where: { id: "acc-1", needsReauthAt: null },
      data: { needsReauthAt: expect.any(Date) },
    });
  });
});

/**
 * REGRESSION LOCK (2026-07-29): stampNeedsReauthIfHardFailure is the ONE
 * shared function called from all FIVE publish-failure-recording sites
 * (worker/index.ts, lib/posting/batch-publish.ts, lib/posts/retry-publish.ts,
 * lib/posting/publish-recovery.ts x2) — so pinning its behavior here pins it
 * everywhere a Facebook target can be marked FAILED. Before this fix, EVERY
 * one of those five sites would have stamped needsReauthAt for this message
 * and permanently latched the account (retry-publish.ts's terminal precheck
 * then refuses every future retry without even calling the provider). A
 * future edit that re-adds this shape to SESSION_INVALIDATED /
 * isHardCredentialFailureMessage will fail this test.
 */
describe("Facebook transient-permission message is never latched by any publish-failure path (regression)", () => {
  const VERBATIM_NEVER_GRANTED_PAGE_PERMISSION_MESSAGE =
    "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)";

  it("stampNeedsReauthIfHardFailure returns false and never touches the DB for the verbatim message", async () => {
    const stamped = await stampNeedsReauthIfHardFailure(
      "acc-facebook-1",
      VERBATIM_NEVER_GRANTED_PAGE_PERMISSION_MESSAGE,
    );

    expect(stamped).toBe(false);
    expect(mocks.prisma.connectedAccount.updateMany).not.toHaveBeenCalled();
  });

  it("leaves needsReauthAt null end-to-end against a real (mocked) prisma row", async () => {
    // A fresh row starts with needsReauthAt: null in production. Simulate the
    // updateMany the function WOULD issue if it (wrongly) classified this as
    // hard, and assert it never gets called at all — i.e. the row is left
    // exactly as it started.
    let needsReauthAt: Date | null = null;
    mocks.prisma.connectedAccount.updateMany.mockImplementation(
      async ({ data }: { data: { needsReauthAt: Date | null } }) => {
        needsReauthAt = data.needsReauthAt;
        return { count: 1 };
      },
    );

    await stampNeedsReauthIfHardFailure(
      "acc-facebook-1",
      VERBATIM_NEVER_GRANTED_PAGE_PERMISSION_MESSAGE,
    );

    expect(needsReauthAt).toBeNull();
  });
});

describe("clearNeedsReauth", () => {
  it("clears needsReauthAt unconditionally (guarded by not-null in the WHERE)", async () => {
    mocks.prisma.connectedAccount.updateMany.mockResolvedValue({ count: 1 });

    await clearNeedsReauth("acc-1");

    expect(mocks.prisma.connectedAccount.updateMany).toHaveBeenCalledWith({
      where: { id: "acc-1", needsReauthAt: { not: null } },
      data: { needsReauthAt: null },
    });
  });

  it("is a no-op for an already-healthy account (0 rows matched, does not throw)", async () => {
    mocks.prisma.connectedAccount.updateMany.mockResolvedValue({ count: 0 });

    await expect(clearNeedsReauth("acc-healthy")).resolves.toBeUndefined();
  });
});

describe("reconnectBadgeLabel", () => {
  it('reads "Needs Reconnect" for a POST_FOR_ME account', () => {
    expect(reconnectBadgeLabel("POST_FOR_ME")).toBe("Needs Reconnect");
  });

  it.each(["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"])(
    'reads "Token Expired" for a direct-provider account (%s)',
    (provider) => {
      expect(reconnectBadgeLabel(provider)).toBe("Token Expired");
    },
  );
});

describe("reauthActionMessage", () => {
  it("names the never-granted-Page-permission class for the verbatim Meta production string", () => {
    const msg = reauthActionMessage(
      "FACEBOOK",
      "tradingwifniki",
      "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
    );
    expect(msg).toMatch(/^Reconnect Facebook/);
    expect(msg).toMatch(/permission/i);
    expect(msg).toContain("@tradingwifniki");
  });

  it("names the TikTok dead-refresh-token class", () => {
    const msg = reauthActionMessage(
      "TIKTOK",
      "spc_T328PgqXW49u",
      "Refresh token is invalid or expired.",
    );
    expect(msg).toMatch(/^Reconnect TikTok/);
    expect(msg).toContain("@spc_T328PgqXW49u");
  });

  it("names the generic session-invalidated class for a plain Meta session-invalidated message", () => {
    const msg = reauthActionMessage(
      "INSTAGRAM",
      "reviewer_ig",
      "Error validating access token: The session has been invalidated",
    );
    expect(msg).toMatch(/^Reconnect Instagram/);
    expect(msg).toMatch(/session/i);
  });

  it("falls back to a generic-but-actionable reconnect message with no failure text", () => {
    const msg = reauthActionMessage("YOUTUBE", "studywmariaa", null);
    expect(msg).toMatch(/^Reconnect YouTube/);
    expect(msg).toContain("@studywmariaa");
  });

  it("falls back to the same generic message when the failure text doesn't match any known hard-failure class", () => {
    const msg = reauthActionMessage(
      "FACEBOOK",
      "nik1creates",
      "HTTP 429 Too Many Requests",
    );
    expect(msg).toMatch(/^Reconnect Facebook/);
    expect(msg).toContain("@nik1creates");
  });
});

/**
 * YouTube's own handle format INCLUDES the "@", so a YOUTUBE ConnectedAccount
 * row can store "@name" while every other platform stores "name". These
 * messages are read by a creator on the post page, so every branch must render
 * exactly ONE "@" — the pre-fix `@${username}` concatenation produced
 * "@@writingwitheason" for the 5 affected accounts.
 *
 * The stored column is NOT normalized (lib/accounts/retire-superseded.ts
 * matches on it), so BOTH shapes reach this function forever.
 */
describe("reauthActionMessage — stored YouTube handles already carry the @", () => {
  /** Every "@" run in the message must be exactly one character long. */
  function assertNoDoubledAt(msg: string): void {
    expect(msg).not.toMatch(/@@/);
    expect(msg.match(/@+/g) ?? []).toEqual(
      (msg.match(/@+/g) ?? []).map(() => "@"),
    );
  }

  it("does not double the @ on the generic fallback branch", () => {
    const msg = reauthActionMessage("YOUTUBE", "@writingwitheason", null);
    expect(msg).toContain("@writingwitheason");
    assertNoDoubledAt(msg);
  });

  it("does not double the @ on the never-granted-Page-permission branch", () => {
    const msg = reauthActionMessage(
      "FACEBOOK",
      "@tradingwifniki",
      "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
    );
    expect(msg).toContain("@tradingwifniki");
    assertNoDoubledAt(msg);
  });

  it("does not double the @ on the TikTok dead-refresh-token branch", () => {
    const msg = reauthActionMessage(
      "TIKTOK",
      "@spc_T328PgqXW49u",
      "Refresh token is invalid or expired.",
    );
    expect(msg).toContain("@spc_T328PgqXW49u's access expired");
    assertNoDoubledAt(msg);
  });

  it("does not double the @ on the session-invalidated branch", () => {
    const msg = reauthActionMessage(
      "INSTAGRAM",
      "@reviewer_ig",
      "Error validating access token: The session has been invalidated",
    );
    expect(msg).toContain("@reviewer_ig's session was invalidated");
    assertNoDoubledAt(msg);
  });

  it("collapses a legacy already-doubled handle rather than tripling it", () => {
    const msg = reauthActionMessage("YOUTUBE", "@@writingwitheason", null);
    expect(msg).toContain("@writingwitheason");
    assertNoDoubledAt(msg);
  });

  it("renders no lone @ when the account has no stored handle", () => {
    const msg = reauthActionMessage("YOUTUBE", "", null);
    expect(msg).toMatch(/^Reconnect YouTube/);
    expect(msg).not.toContain("@");
  });
});
