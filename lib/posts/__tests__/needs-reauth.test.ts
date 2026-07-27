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
    [
      "Meta never-granted page permission (verbatim production string, 2026-07-21)",
      "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
    ],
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
