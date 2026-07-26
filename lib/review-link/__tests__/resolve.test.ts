/**
 * Token resolution: the revocation check, the expiry check, the two-party
 * re-evaluation, and the non-oracle 404 behaviour.
 *
 * These tests are what kill the "remove the revocation check" and "remove the
 * expiry check" mutations.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { scheduledPost: { findUnique: vi.fn() } },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { resolveReviewLink } from "@/lib/review-link/resolve";

const VALID = "a".repeat(32);
const NOW = new Date("2026-07-24T12:00:00.000Z");
const FUTURE = new Date("2026-07-30T12:00:00.000Z");
const PAST = new Date("2026-07-20T12:00:00.000Z");

function dbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    status: "PENDING_APPROVAL",
    description: "caption",
    videoId: "vid-1",
    rejectionReason: null,
    reviewDecidedVia: null,
    reviewLinkExpiresAt: FUTURE,
    reviewLinkRevokedAt: null,
    autoFeedbackOverride: null,
    user: { name: "Ava", autoFeedbackEnabled: true },
    campaign: {
      name: "Camp",
      brandId: "brand-1",
      brand: { autoFeedbackEnabled: true },
    },
    video: { storagePath: "v.webm", thumbnailPath: null },
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("resolveReviewLink — token shape", () => {
  it.each([
    ["empty", ""],
    ["too short", "abc"],
    ["too long", "a".repeat(33)],
    ["uppercase hex", "A".repeat(32)],
    ["non-hex", "z".repeat(32)],
    ["a cuid", "clx1abcd0000xyz123456789"],
    ["sql-ish", "' OR 1=1 --" + "a".repeat(20)],
  ])("rejects a %s token WITHOUT querying the database", async (_label, token) => {
    const result = await resolveReviewLink(token, NOW);
    expect(result).toEqual({ kind: "NOT_FOUND" });
    // The shape check runs first, so a malformed token never costs a query —
    // which is also what stops the endpoint being a timing oracle.
    expect(mocks.prisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("returns the SAME NOT_FOUND for a well-formed but unknown token", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(null);
    const result = await resolveReviewLink(VALID, NOW);
    // Indistinguishable from the malformed case above — no existence oracle.
    expect(result).toEqual({ kind: "NOT_FOUND" });
  });

  it("keys the lookup on the TOKEN and nothing else (no IDOR surface)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(dbRow());
    await resolveReviewLink(VALID, NOW);
    const call = mocks.prisma.scheduledPost.findUnique.mock.calls[0][0];
    expect(call.where).toEqual({ reviewPublicId: VALID });
    // There is no id/campaignId/userId in the predicate — a caller cannot
    // steer this query at a different post.
    expect(Object.keys(call.where)).toEqual(["reviewPublicId"]);
  });
});

describe("resolveReviewLink — revocation (the off-switch)", () => {
  it("refuses a revoked link", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkRevokedAt: new Date("2026-07-22T00:00:00.000Z") }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "REVOKED",
    });
  });

  it("reports REVOKED (not EXPIRED) when a link is both", async () => {
    // Revocation is a deliberate kill and outranks a passive expiry — the
    // honest message is "the brand turned this off".
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkRevokedAt: PAST, reviewLinkExpiresAt: PAST }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "REVOKED",
    });
  });

  it("revocation beats an otherwise perfectly healthy link", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkRevokedAt: NOW, reviewLinkExpiresAt: FUTURE }),
    );
    const result = await resolveReviewLink(VALID, NOW);
    expect(result.kind).toBe("UNAVAILABLE");
  });
});

describe("resolveReviewLink — expiry", () => {
  it("refuses an expired link", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkExpiresAt: PAST }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "EXPIRED",
    });
  });

  it("refuses a link expiring exactly now (boundary is inclusive)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkExpiresAt: NOW }),
    );
    expect((await resolveReviewLink(VALID, NOW)).kind).toBe("UNAVAILABLE");
  });

  it("treats a NULL expiry as unusable, not immortal (fails closed)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ reviewLinkExpiresAt: null }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "EXPIRED",
    });
  });

  it("allows a link that has not yet expired", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(dbRow());
    expect((await resolveReviewLink(VALID, NOW)).kind).toBe("OK");
  });
});

describe("resolveReviewLink — the gate is re-evaluated on EVERY request", () => {
  it("kills an already-minted link when the CREATOR turns the toggle off", async () => {
    // This is what makes the toggle a real off-switch: the creator does not
    // have to hunt down and revoke each link they ever shared.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ user: { name: "Ava", autoFeedbackEnabled: false } }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "NOT_ENABLED",
    });
  });

  it("kills an already-minted link when the BRAND turns the toggle off", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({
        campaign: {
          name: "Camp",
          brandId: "brand-1",
          brand: { autoFeedbackEnabled: false },
        },
      }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "NOT_ENABLED",
    });
  });

  it("honours a per-post override of false", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ autoFeedbackOverride: false }),
    );
    expect(await resolveReviewLink(VALID, NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "NOT_ENABLED",
    });
  });
});

describe("resolveReviewLink — the OK path stays usable after a decision", () => {
  it("still resolves OK for an approved post so the reviewer sees the outcome", async () => {
    // Eligibility to HOLD a link is separate from eligibility to ACT: a
    // decided post must render its result, not a 404.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      dbRow({ status: "SCHEDULED" }),
    );
    const result = await resolveReviewLink(VALID, NOW);
    expect(result.kind).toBe("OK");
  });
});
