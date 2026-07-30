/**
 * Token generation, lazy minting, rotation, and revocation.
 *
 * The generator tests kill the "weaken the token to something guessable"
 * mutation; the revocation tests back the off-switch requirement.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  generateReviewToken,
  mintReviewLink,
  revokeReviewLink,
  revokeReviewLinksForVideo,
  buildReviewLinkUrl,
} from "@/lib/review-link/token";
import {
  REVIEW_TOKEN_RE,
  REVIEW_LINK_TTL_MS,
} from "@/lib/review-link/constants";

const NOW = new Date("2026-07-24T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.update.mockResolvedValue({});
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

describe("generateReviewToken — unguessable capability token", () => {
  it("is always 32 lowercase hex chars", () => {
    for (let i = 0; i < 200; i++) {
      expect(generateReviewToken()).toMatch(REVIEW_TOKEN_RE);
    }
  });

  it("produces no duplicates across many draws", () => {
    // A weakened generator (Math.random, a counter, a timestamp, a short
    // token) collides or clusters; 5000 unique 128-bit draws does not.
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) seen.add(generateReviewToken());
    expect(seen.size).toBe(5000);
  });

  it("carries ~128 bits of entropy, not a predictable structure", () => {
    // Sequential ids, timestamps, and cuids all share long prefixes between
    // consecutive draws. CSPRNG output does not.
    const a = generateReviewToken();
    const b = generateReviewToken();
    let sharedPrefix = 0;
    while (sharedPrefix < a.length && a[sharedPrefix] === b[sharedPrefix]) {
      sharedPrefix++;
    }
    expect(sharedPrefix).toBeLessThan(8);

    // Every hex position should vary across a sample — a fixed nibble anywhere
    // would mean lost entropy.
    const samples = Array.from({ length: 300 }, () => generateReviewToken());
    for (let pos = 0; pos < 32; pos++) {
      const distinct = new Set(samples.map((s) => s[pos]));
      expect(distinct.size).toBeGreaterThan(4);
    }
  });

  it("is not derived from any post identifier", () => {
    // Two tokens minted for the "same" conceptual post must differ — the token
    // can never be a function of the cuid id.
    expect(generateReviewToken()).not.toBe(generateReviewToken());
  });
});

describe("mintReviewLink — LAZY, idempotent, rotatable", () => {
  it("mints a fresh token + 7-day expiry for a post that has none", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
      reviewPublicId: null,
      reviewLinkExpiresAt: null,
      reviewLinkRevokedAt: null,
      reviewLinkCreatedAt: null,
    });

    const link = await mintReviewLink("post-1", {}, NOW);

    expect(link.token).toMatch(REVIEW_TOKEN_RE);
    expect(link.expiresAt.getTime()).toBe(NOW.getTime() + REVIEW_LINK_TTL_MS);

    const data = mocks.prisma.scheduledPost.update.mock.calls[0][0].data;
    expect(data.reviewPublicId).toBe(link.token);
    expect(data.reviewLinkRevokedAt).toBeNull();
  });

  it("returns the EXISTING token on a repeat share (does not churn the URL)", async () => {
    const existing = "b".repeat(32);
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
      reviewPublicId: existing,
      reviewLinkExpiresAt: new Date(NOW.getTime() + 1000),
      reviewLinkRevokedAt: null,
      reviewLinkCreatedAt: NOW,
    });

    const link = await mintReviewLink("post-1", {}, NOW);

    expect(link.token).toBe(existing);
    // A brand clicking "share" twice must not invalidate the URL they just
    // pasted into an email.
    expect(mocks.prisma.scheduledPost.update).not.toHaveBeenCalled();
  });

  it("rotate:true mints a NEW token, killing the old URL", async () => {
    const existing = "c".repeat(32);
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
      reviewPublicId: existing,
      reviewLinkExpiresAt: new Date(NOW.getTime() + 1000),
      reviewLinkRevokedAt: null,
      reviewLinkCreatedAt: NOW,
    });

    const link = await mintReviewLink("post-1", { rotate: true }, NOW);

    expect(link.token).not.toBe(existing);
    expect(link.token).toMatch(REVIEW_TOKEN_RE);
  });

  it("re-mints (rather than reusing) an EXPIRED link", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
      reviewPublicId: "d".repeat(32),
      reviewLinkExpiresAt: new Date(NOW.getTime() - 1000),
      reviewLinkRevokedAt: null,
      reviewLinkCreatedAt: NOW,
    });

    const link = await mintReviewLink("post-1", {}, NOW);

    // Expiry is never quietly extended — a fresh token with a fresh 7 days.
    expect(link.token).not.toBe("d".repeat(32));
    expect(link.expiresAt.getTime()).toBe(NOW.getTime() + REVIEW_LINK_TTL_MS);
  });

  it("re-mints (rather than reusing) a REVOKED link, clearing the tombstone", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
      reviewPublicId: "e".repeat(32),
      reviewLinkExpiresAt: new Date(NOW.getTime() + 100000),
      reviewLinkRevokedAt: NOW,
      reviewLinkCreatedAt: NOW,
    });

    const link = await mintReviewLink("post-1", {}, NOW);

    expect(link.token).not.toBe("e".repeat(32));
    // The NEW token is a new capability and must not inherit the old
    // token's tombstone.
    expect(
      mocks.prisma.scheduledPost.update.mock.calls[0][0].data.reviewLinkRevokedAt,
    ).toBeNull();
  });
});

describe("revokeReviewLink — the off-switch", () => {
  it("tombstones a live link", async () => {
    const result = await revokeReviewLink("post-1", NOW);
    expect(result.revoked).toBe(true);

    const call = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(call.data.reviewLinkRevokedAt).toEqual(NOW);
    // Guarded so an already-revoked link is not re-stamped (the original
    // revocation time is the audit trail).
    expect(call.where.reviewLinkRevokedAt).toBeNull();
    expect(call.where.reviewPublicId).toEqual({ not: null });
  });

  it("is idempotent — revoking twice is a no-op, not an error", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    const result = await revokeReviewLink("post-1", NOW);
    expect(result.revoked).toBe(false);
  });

  it("keeps the dead token in place rather than nulling it", async () => {
    await revokeReviewLink("post-1", NOW);
    const data = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].data;
    // Keeping it means a later request carrying that token resolves to THIS
    // row and can be answered "revoked" instead of a bare 404.
    expect(data).not.toHaveProperty("reviewPublicId");
  });
});

describe("buildReviewLinkUrl", () => {
  it("builds a /review/<token> URL", () => {
    expect(buildReviewLinkUrl("f".repeat(32))).toMatch(
      /\/review\/f{32}$/,
    );
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * DELETING THE VIDEO MUST KILL THE LINK — owner-reported 2026-07-30:
 * "if I delete a video from a row it should delete the link right now it still
 *  shows the page and the vid attached"
 *
 * `ScheduledPost.video` is `onDelete: Cascade`, so deleting a Video normally
 * takes the whole post row (and its token) with it. That is NOT a revocation
 * and it is not enough, because `DELETE /api/videos` deletes the STORAGE OBJECT
 * FIRST and only then the row: if `video.delete` fails after the bytes are gone
 * the post survives carrying a LIVE token pointing at a video that no longer
 * exists — a public URL that still renders the review page. Revoking first
 * turns that failure mode into a dead link instead.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("revokeReviewLinksForVideo — kill every link pointing at a video", () => {
  it("revokes by videoId, scoped to links that are live", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 2 });

    const res = await revokeReviewLinksForVideo("vid-1", NOW);

    expect(res).toEqual({ revoked: 2 });
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: {
        videoId: "vid-1",
        reviewPublicId: { not: null },
        reviewLinkRevokedAt: null,
      },
      data: { reviewLinkRevokedAt: NOW },
    });
  });

  it("is idempotent — nothing live to revoke reports 0, not an error", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    await expect(revokeReviewLinksForVideo("vid-none", NOW)).resolves.toEqual({
      revoked: 0,
    });
  });

  it("never revokes links belonging to a DIFFERENT video", async () => {
    // The where clause is the whole guarantee: a videoId filter, nothing
    // broader. A mutation that dropped it would revoke every link in the table.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    await revokeReviewLinksForVideo("vid-7", NOW);
    const where = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].where;
    expect(where.videoId).toBe("vid-7");
  });
});
