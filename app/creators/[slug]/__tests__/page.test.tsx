/**
 * Tests for /creators/[slug] generateMetadata — the INDEXABILITY gate.
 *
 * A verified creator's profile always RESOLVES (they can share their own link),
 * but generateMetadata must emit `robots: { index:false, follow:false }` for an
 * unsubstantiated ("empty shell") profile so Googlebot cannot DISCOVER a
 * low-quality/abusive page — while an ESTABLISHED profile (connected-account
 * activity OR portfolio content) stays indexable.
 *
 * The REAL `isEstablishedPublicProfile` runs (it's the unit under scrutiny); only
 * the data fetch (`getPublicCreatorProfile`) is stubbed. The heavy transitive
 * deps profile.ts pulls in are mocked exactly as in profile.test.ts so the module
 * imports cleanly, and the presentational view is stubbed (metadata-only test).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetPublicCreatorProfile = vi.hoisted(() => vi.fn());

// Keep the REAL isEstablishedPublicProfile; mock only the DB-backed fetch.
vi.mock("@/lib/marketplace/profile", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/marketplace/profile")>();
  return { ...actual, getPublicCreatorProfile: mockGetPublicCreatorProfile };
});
// profile.ts's transitive deps (same stubs profile.test.ts uses) so importing
// the real module is inert — no prisma client, no storage/env reads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: () => null,
  proxiedThumbUrl: (url: string | null | undefined) => url ?? null,
  marketplaceThumbUrl: () => null,
}));
vi.mock("@/lib/account-profile-url", () => ({
  buildProfileUrlMap: async () => new Map(),
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.example.com/${path}`,
}));
// Presentational only — irrelevant to metadata.
vi.mock("@/components/marketplace/CreatorProfileView", () => ({
  CreatorProfileView: () => null,
}));

import { generateMetadata } from "@/app/creators/[slug]/page";
import type { CreatorPublicProfile } from "@/lib/marketplace/types";

function profile(
  over: Partial<CreatorPublicProfile> = {},
): CreatorPublicProfile {
  return {
    slug: "katie",
    displayName: "Katie Creator",
    headline: null,
    bio: null,
    location: null,
    avatarUrl: null,
    tags: [],
    totalViews: 0,
    videoCount: 0,
    followers: 0,
    followersByPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    topVideos: [],
    trendingVideos: [],
    topAccounts: [],
    brands: [],
    generatedSiteUrl: null,
    ...over,
  } as CreatorPublicProfile;
}

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

beforeEach(() => vi.clearAllMocks());

describe("creators/[slug] generateMetadata · index gate", () => {
  it("ESTABLISHED profile (connected-account stats) → indexable (no noindex robots)", async () => {
    mockGetPublicCreatorProfile.mockResolvedValue(
      profile({ followers: 12000, totalViews: 900000, videoCount: 40 }),
    );
    const meta = await generateMetadata(params("katie"));
    expect(meta.robots).toBeUndefined();
    expect(meta.title).toContain("Katie Creator");
  });

  it("NOT-established empty shell (verified, nothing connected, no portfolio) → noindex + nofollow", async () => {
    mockGetPublicCreatorProfile.mockResolvedValue(profile());
    const meta = await generateMetadata(params("shell"));
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  it("established via portfolio content (headline) → indexable", async () => {
    mockGetPublicCreatorProfile.mockResolvedValue(
      profile({ headline: "Top 1% beauty UGC" }),
    );
    const meta = await generateMetadata(params("katie"));
    expect(meta.robots).toBeUndefined();
  });

  it("established via a live generated portfolio site → indexable", async () => {
    mockGetPublicCreatorProfile.mockResolvedValue(
      profile({ generatedSiteUrl: "https://katie.rippleugc.com" }),
    );
    const meta = await generateMetadata(params("katie"));
    expect(meta.robots).toBeUndefined();
  });

  it("unresolved slug → not-found title, no crash", async () => {
    mockGetPublicCreatorProfile.mockResolvedValue(null);
    const meta = await generateMetadata(params("nope"));
    expect(meta.title).toBe("Creator not found — RippleUGC");
  });
});
