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
      "Meta confirm-your-identity",
      "Please confirm your identity to continue",
    ],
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
