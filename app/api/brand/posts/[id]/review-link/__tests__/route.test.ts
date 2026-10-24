/**
 * POST / DELETE /api/brand/posts/[id]/review-link
 *
 * This route had NO tests, which was the worst gap in the feature: it is the
 * only authenticated writer of a public capability token, and it is the file
 * that changed most when the two-party consent gate was removed.
 *
 * Focus, in priority order:
 *  - NO IDOR, and specifically 404 (never 403) so post ids under other brands
 *    stay non-enumerable — the same shape as posts/[id]/approve;
 *  - the gate that changed: minting no longer requires anyone's consent, but
 *    it still refuses a videoless post and still honours both kill switches;
 *  - the token never appears in a response except inside the share URL;
 *  - revoke is idempotent and is a real off-switch.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  checkRateLimit: vi.fn(),
  prisma: { scheduledPost: { findUnique: vi.fn() } },
  mintReviewLink: vi.fn(),
  revokeReviewLink: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/review-link/token", async (orig) => {
  // Keep the REAL buildReviewLinkUrl so the URL assembly (and therefore what a
  // brand actually copies) is exercised, not stubbed.
  const actual = await orig<typeof import("@/lib/review-link/token")>();
  return {
    ...actual,
    mintReviewLink: mocks.mintReviewLink,
    revokeReviewLink: mocks.revokeReviewLink,
  };
});

import { POST, DELETE } from "@/app/api/brand/posts/[id]/review-link/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const POST_ID = "post-1";
const TOKEN = "c".repeat(32);
const EXPIRES = new Date("2026-08-02T12:00:00.000Z");

const params = (id = POST_ID) => ({ params: Promise.resolve({ id }) });

function req(method: "POST" | "DELETE", query = "") {
  return new NextRequest(
    `http://localhost/api/brand/posts/${POST_ID}/review-link${query}`,
    { method },
  );
}

/**
 * The brand's own campaign with approval FORCED ON (owner 2026-10-23, "do A":
 * a post has a link only while its effective approval is on).
 */
const BRAND_APPROVAL_ON = {
  brandId: BRAND_ID,
  requireApproval: true,
  approvalMode: "ON_SITE",
  brand: { orgType: "BRAND" },
};

/** A post this brand owns, with a video, approval on and no kill switch thrown. */
function eligiblePost(over: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    videoId: "vid-1",
    autoFeedbackOverride: null,
    creatorRequireApproval: null,
    user: { reviewLinksDisabled: false },
    campaign: BRAND_APPROVAL_ON,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: "user-1",
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
  mocks.mintReviewLink.mockResolvedValue({
    token: TOKEN,
    expiresAt: EXPIRES,
    createdAt: new Date("2026-07-26T12:00:00.000Z"),
  });
  mocks.revokeReviewLink.mockResolvedValue({ revoked: true });
});

describe("POST — authorization and the no-IDOR guard", () => {
  it("propagates the session error unchanged when not a brand", async () => {
    const { NextResponse } = await import("next/server");
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("404s — NOT 403 — for a post owned by ANOTHER brand", async () => {
    // 403 would confirm the id exists and make post ids enumerable across
    // tenants. A missing post and someone else's post must be indistinguishable.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ campaign: { brandId: "brand-OTHER" } }),
    );
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Post not found" });
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });

  it("404s for a post that does not exist — byte-identical to the above", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(null);
    const missing = await POST(req("POST"), params());
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Post not found" });
  });

  it("404s for a post on a campaign with NO brand at all", async () => {
    // A creator-own row may now HOLD a link, but a brand may not mint one for
    // a campaign it does not own — the ownership check is unchanged.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ campaign: { brandId: null } }),
    );
    expect((await POST(req("POST"), params())).status).toBe(404);
  });

  it("429s when the mint rate limit is exhausted", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSec: 30 });
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(429);
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });
});

describe("POST — the gate that changed", () => {
  it("mints WITHOUT any consent flag on either party", async () => {
    // The removed two-party gate: this row carries no `autoFeedbackEnabled`
    // anywhere and mints anyway.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(eligiblePost());
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      url: expect.stringContaining(`/review/${TOKEN}`),
      expiresAt: EXPIRES.toISOString(),
      createdAt: "2026-07-26T12:00:00.000Z",
      rotated: false,
    });
    expect(mocks.mintReviewLink).toHaveBeenCalledWith(POST_ID, {
      rotate: false,
    });
  });

  it("409s for a post with NO video — a link to nothing is not reviewable", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ videoId: null }),
    );
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(409);
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });

  it("409s when the PER-POST kill switch is thrown", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ autoFeedbackOverride: false }),
    );
    expect((await POST(req("POST"), params())).status).toBe(409);
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });

  it("409s when the brand's approval is OFF, even with the creator's flag on (owner 2026-10-23)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({
        creatorRequireApproval: true,
        campaign: { ...BRAND_APPROVAL_ON, requireApproval: false },
      }),
    );
    const res = await POST(req("POST"), params());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/approval is off/);
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });

  it("409s when the ACCOUNT-WIDE kill switch is thrown", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ user: { reviewLinksDisabled: true } }),
    );
    expect((await POST(req("POST"), params())).status).toBe(409);
    expect(mocks.mintReviewLink).not.toHaveBeenCalled();
  });

  it("never returns a BARE token — only the assembled share URL", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(eligiblePost());
    const body = (await (await POST(req("POST"), params())).json()) as Record<
      string,
      unknown
    >;
    expect(Object.keys(body).sort()).toEqual([
      "createdAt",
      "expiresAt",
      "rotated",
      "url",
    ]);
    expect(body.token).toBeUndefined();
    expect(body.reviewPublicId).toBeUndefined();
  });

  it("?rotate=1 forces a NEW token, killing the previous URL", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(eligiblePost());
    const res = await POST(req("POST", "?rotate=1"), params());
    expect(mocks.mintReviewLink).toHaveBeenCalledWith(POST_ID, { rotate: true });
    expect((await res.json()).rotated).toBe(true);
  });
});

describe("DELETE — revoke is the off-switch", () => {
  it("revokes a link on a post this brand owns", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(eligiblePost());
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, revoked: true });
    expect(mocks.revokeReviewLink).toHaveBeenCalledWith(POST_ID);
  });

  it("is idempotent — revoking twice reports success with revoked:false", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(eligiblePost());
    mocks.revokeReviewLink.mockResolvedValue({ revoked: false });
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, revoked: false });
  });

  it("404s — NOT 403 — for another brand's post, and revokes nothing", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ campaign: { brandId: "brand-OTHER" } }),
    );
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(404);
    expect(mocks.revokeReviewLink).not.toHaveBeenCalled();
  });

  it("revokes even a post whose kill switch already blocks minting", async () => {
    // Revocation must never be gated on eligibility: a link minted before a
    // video was detached still needs killing, and refusing here would strand it.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValue(
      eligiblePost({ videoId: null }),
    );
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect(mocks.revokeReviewLink).toHaveBeenCalledWith(POST_ID);
  });
});
