/**
 * Tests for GET /api/portfolio/live/[publicId] — the public, tokenized
 * live-data endpoint the deployed static portfolios hydrate from.
 *
 * Coverage:
 *   - authz by unguessable public id ONLY (404 on unknown / malformed)
 *   - disabled / taken-down / deleted portfolios are unservable (404 — the
 *     where-clause excludes them; pinned via the captured query args)
 *   - money-free payload (explicit field allowlist)
 *   - ~10 min CDN cache header + CORS header
 *   - selection is re-read live (queries scoped to the saved user)
 *   - rate limit → 429
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioFindFirstMock = vi.fn();
const fetchCandidatesMock = vi.fn();
const checkRateLimitMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: {
      findFirst: (args: unknown) => portfolioFindFirstMock(args),
    },
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientIp: () => "127.0.0.1",
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

vi.mock("@/lib/portfolio/live-examples-db", () => ({
  fetchLiveExampleCandidates: (args: unknown) => fetchCandidatesMock(args),
}));

import { GET } from "@/app/api/portfolio/live/[publicId]/route";

const PUBLIC_ID = "0123456789abcdef0123456789abcdef";

function makeReq(publicId: string = PUBLIC_ID) {
  return new NextRequest(`https://rippleugc.com/api/portfolio/live/${publicId}`);
}

function call(publicId: string = PUBLIC_ID) {
  return GET(makeReq(publicId), { params: Promise.resolve({ publicId }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  portfolioFindFirstMock.mockResolvedValue({
    liveExamplesEnabled: true,
    liveExampleAccountIds: ["acc1"],
    liveExampleUserId: "user1",
  });
  fetchCandidatesMock.mockResolvedValue([
    {
      postId: "p1",
      platform: "INSTAGRAM",
      viewCount: 1_200_000,
      thumbnailUrl: "https://cdn.example.com/p1.jpg",
      caption: "hi",
      postedAt: new Date("2026-06-01T00:00:00.000Z"),
      markedIrrelevant: false,
      unifiedVideoId: null,
      brandKey: "b1",
      brandName: "Acme",
    },
  ]);
});

describe("GET /api/portfolio/live/[publicId]", () => {
  it("404s on a malformed public id without touching the DB", async () => {
    const res = await call("not-a-token");
    expect(res.status).toBe(404);
    expect(portfolioFindFirstMock).not.toHaveBeenCalled();
  });

  it("404s when no servable portfolio matches the public id", async () => {
    portfolioFindFirstMock.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(404);
    expect(fetchCandidatesMock).not.toHaveBeenCalled();
  });

  it("excludes taken-down / deleted / disabled portfolios in the lookup itself", async () => {
    await call();
    expect(portfolioFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          publicId: PUBLIC_ID,
          liveExamplesEnabled: true,
          status: { notIn: ["TAKEN_DOWN", "DELETED"] },
        }),
      }),
    );
  });

  it("404s when the saved selection is unusable (no user / no accounts)", async () => {
    portfolioFindFirstMock.mockResolvedValue({
      liveExamplesEnabled: true,
      liveExampleAccountIds: [],
      liveExampleUserId: "user1",
    });
    expect((await call()).status).toBe(404);

    portfolioFindFirstMock.mockResolvedValue({
      liveExamplesEnabled: true,
      liveExampleAccountIds: ["acc1"],
      liveExampleUserId: null,
    });
    expect((await call()).status).toBe(404);
  });

  it("re-reads the selection live, scoped to the saved user", async () => {
    await call();
    expect(fetchCandidatesMock).toHaveBeenCalledWith({
      userId: "user1",
      accountIds: ["acc1"],
    });
  });

  it("serves a money-free payload with exactly the allowlisted fields", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      refreshedAt: string;
      items: Record<string, unknown>[];
    };
    expect(typeof body.refreshedAt).toBe("string");
    expect(body.items).toHaveLength(1);
    expect(Object.keys(body.items[0]).sort()).toEqual(
      [
        "brand",
        "caption",
        "id",
        "platform",
        "postedAt",
        "thumbnailUrl",
        "views",
        "viewsDisplay",
      ].sort(),
    );
    expect(JSON.stringify(body)).not.toMatch(
      /pay|earn|cpm|amount|rate|email|token|account/i,
    );
  });

  it("sets the ~10 min CDN cache header and CORS on success", async () => {
    const res = await call();
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=600");
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("does NOT pin 404s at the CDN", async () => {
    portfolioFindFirstMock.mockResolvedValue(null);
    const res = await call();
    expect(res.headers.get("Cache-Control") ?? "").not.toContain("s-maxage");
  });

  it("429s when rate limited", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false });
    const res = await call();
    expect(res.status).toBe(429);
  });

  it("500s gracefully (with CORS) when the DB read throws", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    portfolioFindFirstMock.mockRejectedValue(new Error("db down"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    errSpy.mockRestore();
  });
});
