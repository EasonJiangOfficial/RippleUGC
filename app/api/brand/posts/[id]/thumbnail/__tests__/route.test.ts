/**
 * Tests for GET /api/brand/posts/[id]/thumbnail — the BRAND-lens
 * self-healing PlatformPost thumbnail route (B4).
 *
 * Auth contract (must match the surfaces it serves):
 *  - 401 with no brand session;
 *  - 403 for COMMUNITY orgs (metrics-only — mirrors the matching family);
 *  - 404 when the creator is not a member of THIS brand (no existence leak);
 *  - 404 when the post's account is on ANOTHER brand's campaign (#244);
 *  - 200 for on-campaign posts AND the member's personal/no-campaign
 *    accounts (member visibility — the matching panel shows those).
 *
 * Heal flow (expired → refreshed → persisted) is covered in depth by
 * lib/platform-posts/__tests__/thumbnail-heal.test.ts; one integration case
 * here pins the route → heal-core wiring.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireBrandSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => requireBrandSessionMock(...args),
}));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));

const postFindUnique = vi.hoisted(() => vi.fn());
const postUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const userFindUnique = vi.hoisted(() => vi.fn());
const membershipFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: { findUnique: postFindUnique, update: postUpdate },
    user: { findUnique: userFindUnique },
    brandMembership: { findUnique: membershipFindUnique },
  },
}));

vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: vi.fn(async () => ({ id: "brand-camp-1" })),
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn(() => {
    throw new Error("no token in tests");
  }),
}));

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet } }));

import { GET } from "@/app/api/brand/posts/[id]/thumbnail/route";
import { __resetThumbnailHealStateForTests } from "@/lib/platform-posts/thumbnail-heal";

const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00]).buffer;
const STORED_URL = "https://p16-sign.tiktokcdn-us.com/old.jpeg?x-expires=1";
const FRESH_URL = "https://p16-sign.tiktokcdn-us.com/fresh.jpeg?x-expires=2";

function call(id = "pp-1") {
  return GET(new NextRequest(`http://localhost/api/brand/posts/${id}/thumbnail`), {
    params: Promise.resolve({ id }),
  });
}

function postRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    platformPostId: "7345678901234567890",
    mediaUrl: STORED_URL,
    permalinkUrl: null,
    connectedAccount: {
      userId: "creator-1",
      username: "eason.lifts",
      provider: "POST_FOR_ME",
      accessToken: null,
      campaignId: "brand-camp-1",
      campaign: { brandId: "brand-1" },
      ...((overrides.connectedAccount as object) ?? {}),
    },
    ...Object.fromEntries(
      Object.entries(overrides).filter(([k]) => k !== "connectedAccount"),
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetThumbnailHealStateForTests();
  requireBrandSessionMock.mockResolvedValue({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  });
  rateLimitMock.mockResolvedValue({ allowed: true, remaining: 119, retryAfterSec: 0 });
  userFindUnique.mockResolvedValue({ orgType: "BRAND" });
  membershipFindUnique.mockResolvedValue({ id: "m-1" });
  axiosGet.mockResolvedValue({
    status: 200,
    data: IMAGE_BYTES,
    headers: { "content-type": "image/jpeg" },
  });
});

describe("auth scoping", () => {
  it("401s with no brand session", async () => {
    const { NextResponse } = await import("next/server");
    requireBrandSessionMock.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await call();
    expect(res.status).toBe(401);
    expect(postFindUnique).not.toHaveBeenCalled();
  });

  it("404s when the post does not exist", async () => {
    postFindUnique.mockResolvedValue(null);
    const res = await call("nope");
    expect(res.status).toBe(404);
  });

  it("404s when the creator is NOT a member of this brand — no existence leak", async () => {
    postFindUnique.mockResolvedValue(postRow());
    membershipFindUnique.mockResolvedValue(null);

    const res = await call();
    expect(res.status).toBe(404);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("403s for a COMMUNITY org (metrics-only — mirrors the matching family)", async () => {
    postFindUnique.mockResolvedValue(postRow());
    userFindUnique.mockResolvedValue({ orgType: "COMMUNITY" });

    const res = await call();
    expect(res.status).toBe(403);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("404s when the account is on ANOTHER brand's campaign (#244 fail-closed)", async () => {
    postFindUnique.mockResolvedValue(
      postRow({
        connectedAccount: {
          campaignId: "other-brand-camp",
          campaign: { brandId: "other-brand" },
        },
      }),
    );

    const res = await call();
    expect(res.status).toBe(404);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("serves a personal-campaign post (member visibility — display-only in the panel)", async () => {
    postFindUnique.mockResolvedValue(
      postRow({
        connectedAccount: {
          campaignId: "personal-camp",
          campaign: { brandId: null },
        },
      }),
    );

    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  });

  it("429s past the rate limit", async () => {
    rateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });
    const res = await call();
    expect(res.status).toBe(429);
  });
});

describe("heal wiring", () => {
  it("serves the stored bytes on the happy path", async () => {
    postFindUnique.mockResolvedValue(postRow());

    const res = await call();
    expect(res.status).toBe(200);
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(postUpdate).not.toHaveBeenCalled();
  });

  it("expired stored URL → oEmbed refresh → row persisted → bytes served", async () => {
    postFindUnique.mockResolvedValue(postRow());
    axiosGet
      .mockRejectedValueOnce(new Error("403 signature expired"))
      .mockResolvedValueOnce({ data: { thumbnail_url: FRESH_URL } })
      .mockResolvedValueOnce({
        status: 200,
        data: IMAGE_BYTES,
        headers: { "content-type": "image/jpeg" },
      });

    const res = await call();

    expect(res.status).toBe(200);
    expect(String(axiosGet.mock.calls[1][0])).toContain("tiktok.com/oembed");
    expect(postUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pp-1" },
        data: { mediaUrl: FRESH_URL, thumbnailMirroredAt: null },
      }),
    );
  });

  it("total heal failure → 404 (client swaps to the placeholder once)", async () => {
    postFindUnique.mockResolvedValue(
      postRow({ platform: "FACEBOOK" }), // no recovery path
    );
    axiosGet.mockRejectedValue(new Error("expired"));

    const res = await call();
    expect(res.status).toBe(404);
  });
});
