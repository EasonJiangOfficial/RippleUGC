/**
 * Tests for GET /api/platform-posts/[id]/thumbnail — the CREATOR-lens
 * self-healing PlatformPost thumbnail route (B4).
 *
 * Auth contract: strict ownership — the post must live on one of the
 * session user's OWN connected accounts, enforced INSIDE the where clause
 * (foreign ids 404 with no existence leak). Heal-flow depth is covered by
 * lib/platform-posts/__tests__/thumbnail-heal.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => requireSessionMock(...args),
}));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));

const postFindFirst = vi.hoisted(() => vi.fn());
const postUpdate = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/prisma", () => ({
  prisma: { platformPost: { findFirst: postFindFirst, update: postUpdate } },
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: vi.fn(() => {
    throw new Error("no token in tests");
  }),
}));

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { get: axiosGet } }));

import { GET } from "@/app/api/platform-posts/[id]/thumbnail/route";
import { __resetThumbnailHealStateForTests } from "@/lib/platform-posts/thumbnail-heal";

const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00]).buffer;

function call(id = "pp-1") {
  return GET(
    new NextRequest(`http://localhost/api/platform-posts/${id}/thumbnail`),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetThumbnailHealStateForTests();
  requireSessionMock.mockResolvedValue({
    session: {},
    userId: "user-1",
    error: null,
  });
  rateLimitMock.mockResolvedValue({ allowed: true, remaining: 119, retryAfterSec: 0 });
  axiosGet.mockResolvedValue({
    status: 200,
    data: IMAGE_BYTES,
    headers: { "content-type": "image/jpeg" },
  });
});

describe("auth scoping", () => {
  it("401s with no session", async () => {
    const { NextResponse } = await import("next/server");
    requireSessionMock.mockResolvedValue({
      session: null,
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await call();
    expect(res.status).toBe(401);
    expect(postFindFirst).not.toHaveBeenCalled();
  });

  it("scopes the lookup to the session user's OWN accounts and 404s foreign posts", async () => {
    postFindFirst.mockResolvedValue(null);

    const res = await call("someone-elses-post");
    expect(res.status).toBe(404);

    // Ownership lives IN the where clause — never query-then-check.
    const { where } = postFindFirst.mock.calls[0][0] as {
      where: { id: string; connectedAccount: { userId: string } };
    };
    expect(where.id).toBe("someone-elses-post");
    expect(where.connectedAccount).toEqual({ userId: "user-1" });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("429s past the rate limit", async () => {
    rateLimitMock.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });
    const res = await call();
    expect(res.status).toBe(429);
    expect(postFindFirst).not.toHaveBeenCalled();
  });
});

describe("heal wiring", () => {
  it("serves the owner's stored thumbnail bytes", async () => {
    postFindFirst.mockResolvedValue({
      id: "pp-1",
      platform: "TIKTOK",
      platformPostId: "734",
      mediaUrl: "https://p16-sign.tiktokcdn-us.com/old.jpeg",
      permalinkUrl: null,
      connectedAccount: {
        username: "eason.lifts",
        provider: "POST_FOR_ME",
        accessToken: null,
      },
    });

    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  });
});
