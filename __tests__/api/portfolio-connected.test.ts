/**
 * Tests for the session-authed connected-account routes feeding the
 * portfolio form:
 *
 *   GET  /api/portfolio/connected/accounts   — IG/TikTok accounts only
 *   GET  /api/portfolio/connected/top-videos — owner-scoped pick preview
 *   GET  /api/portfolio/connected/brands     — brand auto-detection
 *   POST /api/portfolio/connected/brand-logo — relationship-gated logo copy
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSessionMock = vi.fn();
const accountFindManyMock = vi.fn();
const membershipFindManyMock = vi.fn();
const fetchCandidatesMock = vi.fn();
const downloadFileMock = vi.fn();
const uploadBufferMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (args: unknown) => accountFindManyMock(args),
    },
    platformPost: {
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(accountFindManyMock)(a),
    },
    brandMembership: {
      findMany: (args: unknown) => membershipFindManyMock(args),
    },
  },
}));

vi.mock("@/lib/portfolio/live-examples-db", () => ({
  fetchLiveExampleCandidates: (args: unknown) => fetchCandidatesMock(args),
}));

vi.mock("@/lib/storage", () => ({
  downloadFile: (path: string) => downloadFileMock(path),
  uploadBuffer: (...args: unknown[]) => uploadBufferMock(...args),
}));

import { GET as getAccounts } from "@/app/api/portfolio/connected/accounts/route";
import { GET as getTopVideos } from "@/app/api/portfolio/connected/top-videos/route";
import { GET as getBrands } from "@/app/api/portfolio/connected/brands/route";
import { POST as postBrandLogo } from "@/app/api/portfolio/connected/brand-logo/route";

function authed(userId = "user1") {
  requireSessionMock.mockResolvedValue({ userId, error: null });
}

function unauthed() {
  requireSessionMock.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authed();
  accountFindManyMock.mockResolvedValue([]);
  membershipFindManyMock.mockResolvedValue([]);
  fetchCandidatesMock.mockResolvedValue([]);
});

// ─── accounts ────────────────────────────────────────────────────────────────

describe("GET /api/portfolio/connected/accounts", () => {
  it("401s when signed out", async () => {
    unauthed();
    const res = await getAccounts();
    expect(res.status).toBe(401);
    expect(accountFindManyMock).not.toHaveBeenCalled();
  });

  it("queries ONLY the session user's live Instagram/TikTok accounts", async () => {
    await getAccounts();
    expect(accountFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user1",
          disconnectedAt: null,
          platform: { in: ["INSTAGRAM", "TIKTOK"] },
        },
      }),
    );
  });

  it("maps accounts to a display-safe shape (no tokens, no campaign ids)", async () => {
    accountFindManyMock.mockResolvedValue([
      {
        id: "acc1",
        platform: "INSTAGRAM",
        username: "ava.creates",
        displayName: "Ava",
        profilePictureUrl: "https://cdn/p.jpg",
        followersCount: 1200,
        campaign: { name: "Spring", brand: { brandName: "Acme" } },
        _count: { platformPosts: 42 },
      },
    ]);
    const res = await getAccounts();
    const body = (await res.json()) as { accounts: Record<string, unknown>[] };
    expect(body.accounts).toEqual([
      {
        id: "acc1",
        platform: "INSTAGRAM",
        username: "ava.creates",
        displayName: "Ava",
        profilePictureUrl: "https://cdn/p.jpg",
        followersCount: 1200,
        postCount: 42,
        brandName: "Acme",
        campaignName: "Spring",
      },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/token|cookie|proxy/i);
  });
});

// ─── top-videos preview ──────────────────────────────────────────────────────

describe("GET /api/portfolio/connected/top-videos", () => {
  function req(accountIds: string) {
    return new NextRequest(
      `https://rippleugc.com/api/portfolio/connected/top-videos?accountIds=${encodeURIComponent(accountIds)}`,
    );
  }

  it("401s when signed out", async () => {
    unauthed();
    const res = await getTopVideos(req("a,b"));
    expect(res.status).toBe(401);
  });

  it("scopes the candidate fetch to the session user (ownership)", async () => {
    await getTopVideos(req("acc1,acc2,acc1"));
    expect(fetchCandidatesMock).toHaveBeenCalledWith({
      userId: "user1",
      accountIds: ["acc1", "acc2"], // deduped
    });
  });

  it("returns empty items for an empty selection without querying", async () => {
    const res = await getTopVideos(req(""));
    expect((await res.json()).items).toEqual([]);
    expect(fetchCandidatesMock).not.toHaveBeenCalled();
  });

  it("serves the picked preview in the live payload shape", async () => {
    fetchCandidatesMock.mockResolvedValue([
      {
        postId: "p1",
        platform: "TIKTOK",
        viewCount: 88_000,
        thumbnailUrl: "https://cdn/t.jpg",
        caption: null,
        postedAt: new Date("2026-06-01T00:00:00.000Z"),
        markedIrrelevant: false,
        unifiedVideoId: null,
        brandKey: null,
        brandName: null,
      },
    ]);
    const res = await getTopVideos(req("acc1"));
    const body = (await res.json()) as { items: Record<string, unknown>[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      id: "p1",
      platform: "TIKTOK",
      viewsDisplay: "88K",
      brand: null,
    });
  });
});

// ─── brand detection ─────────────────────────────────────────────────────────

describe("GET /api/portfolio/connected/brands", () => {
  it("401s when signed out", async () => {
    unauthed();
    const res = await getBrands();
    expect(res.status).toBe(401);
  });

  it("detects brands from memberships + brand campaigns, deduped, with hasLogo", async () => {
    membershipFindManyMock.mockResolvedValue([
      { brand: { id: "b1", brandName: "Acme", brandLogo: "brand-logos/b1.png" } },
    ]);
    accountFindManyMock.mockResolvedValue([
      // Same brand again via a campaign — must dedupe.
      {
        campaign: {
          brand: { id: "b1", brandName: "Acme", brandLogo: "brand-logos/b1.png" },
        },
      },
      // A second brand with NO logo → hasLogo false (form prompts upload).
      { campaign: { brand: { id: "b2", brandName: "Beta", brandLogo: null } } },
      // Nameless brand → dropped (cannot display).
      { campaign: { brand: { id: "b3", brandName: null, brandLogo: null } } },
    ]);
    const res = await getBrands();
    const body = (await res.json()) as { brands: Record<string, unknown>[] };
    expect(body.brands).toEqual([
      { brandUserId: "b1", name: "Acme", hasLogo: true },
      { brandUserId: "b2", name: "Beta", hasLogo: false },
    ]);
    // The logo path itself must NEVER leak through this route.
    expect(JSON.stringify(body)).not.toContain("brand-logos/");
  });
});

// ─── brand-logo copy ─────────────────────────────────────────────────────────

describe("POST /api/portfolio/connected/brand-logo", () => {
  function req(body: unknown) {
    return new NextRequest(
      "https://rippleugc.com/api/portfolio/connected/brand-logo",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  }

  function seedRelationship() {
    membershipFindManyMock.mockResolvedValue([
      { brand: { id: "b1", brandName: "Acme", brandLogo: "brand-logos/b1.png" } },
      { brand: { id: "b2", brandName: "Beta", brandLogo: null } },
    ]);
    accountFindManyMock.mockResolvedValue([]);
  }

  it("401s when signed out", async () => {
    unauthed();
    const res = await postBrandLogo(req({ brandUserId: "b1" }));
    expect(res.status).toBe(401);
  });

  it("404s for a brand the creator does NOT work with (no logo lift)", async () => {
    seedRelationship();
    const res = await postBrandLogo(req({ brandUserId: "someone-elses-brand" }));
    expect(res.status).toBe(404);
    expect(downloadFileMock).not.toHaveBeenCalled();
  });

  it("404s when the related brand has no logo on file", async () => {
    seedRelationship();
    const res = await postBrandLogo(req({ brandUserId: "b2" }));
    expect(res.status).toBe(404);
    expect(downloadFileMock).not.toHaveBeenCalled();
  });

  it("copies the logo into portfolio-assets/ and returns a regular AssetRef", async () => {
    seedRelationship();
    const bytes = Buffer.from("png-bytes");
    downloadFileMock.mockResolvedValue(new Blob([bytes]));
    uploadBufferMock.mockResolvedValue(undefined);

    const res = await postBrandLogo(req({ brandUserId: "b1" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      assetRef: { storagePath: string; mimeType: string; sizeBytes: number };
      name: string;
    };
    expect(downloadFileMock).toHaveBeenCalledWith("brand-logos/b1.png");
    // The COPY lands under the portfolio-assets prefix — the deployed site
    // then bakes its own public copy; no private endpoint is referenced.
    expect(body.assetRef.storagePath).toMatch(/^portfolio-assets\/.+\.png$/);
    expect(body.assetRef.mimeType).toBe("image/png");
    expect(body.assetRef.sizeBytes).toBe(bytes.byteLength);
    expect(body.name).toBe("Acme");
    expect(uploadBufferMock).toHaveBeenCalledWith(
      body.assetRef.storagePath,
      expect.anything(),
      "image/png",
    );
  });

  it("400s on a malformed body", async () => {
    const res = await postBrandLogo(req({ nope: true }));
    expect(res.status).toBe(400);
  });
});
