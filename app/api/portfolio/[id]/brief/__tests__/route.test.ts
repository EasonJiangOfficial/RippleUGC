/**
 * Tests for the creator self-serve brief edit + regenerate endpoints
 * (app/api/portfolio/[id]/brief/route.ts).
 *
 * Invariants pinned:
 *  - MANAGE-token only (a missing/invalid/mismatched link → 401).
 *  - Identity is pinned server-side: the saved brief's `email` + `preferredSlug`
 *    are forced to the existing portfolio, so an edit can never change the
 *    live subdomain/URL no matter what the client sends.
 *  - The PortfolioAsset rows are rebuilt to mirror the saved brief, and S3
 *    objects for removed assets are cleaned up.
 *  - Regeneration respects the soft cap: under cap → enqueue + GENERATING;
 *    at/over cap → the brief is still saved but the job is NEEDS_APPROVAL and
 *    nothing is enqueued.
 *  - A build already in progress (PENDING/GENERATING) → 409.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    portfolio: { findUnique: vi.fn(), update: vi.fn() },
    portfolioAsset: { deleteMany: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  verifyManageLink: vi.fn(),
  enqueuePortfolioJob: vi.fn(),
  limitRegenerate: vi.fn(),
  limitTokenVerify: vi.fn(),
  getClientIp: vi.fn(() => "1.2.3.4"),
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/portfolio/magic-link", () => ({
  verifyManageLink: mocks.verifyManageLink,
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: mocks.enqueuePortfolioJob,
}));
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitRegenerate: mocks.limitRegenerate,
  limitTokenVerify: mocks.limitTokenVerify,
}));
vi.mock("@/lib/rate-limit", () => ({ getClientIp: mocks.getClientIp }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: mocks.createSignedDownloadUrl,
  deleteStorageObject: mocks.deleteStorageObject,
}));

import { GET, PUT } from "@/app/api/portfolio/[id]/brief/route";

const ID = "p1";
const params = Promise.resolve({ id: ID });

/** A valid brief whose email + slug DIFFER from the portfolio (to prove pinning). */
function validBrief(over: Record<string, unknown> = {}) {
  return {
    email: "attacker@evil.com",
    displayName: "Jane",
    preferredSlug: "hijacked-slug",
    niches: ["beauty"],
    handles: [{ platform: "INSTAGRAM", handle: "jane" }],
    profilePic: {
      storagePath: "portfolio-assets/newasset0000000000000000.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1000,
    },
    lifestylePhotos: [],
    metrics: [],
    metricScreenshots: [],
    viralScreenshots: [],
    exampleVideos: [],
    brands: [],
    testimonials: [],
    ...over,
  };
}

function existingPortfolio(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    slug: "janeslug",
    email: "owner@example.com",
    status: "LIVE_TRIAL",
    formData: { displayName: "Jane (old)" },
    regenerationCount: 0,
    regenLimit: 5,
    assets: [{ storagePath: "portfolio-assets/oldasset0000000000000000.jpg" }],
    ...over,
  };
}

function req(method: string, body?: unknown, token: string | null = "tok") {
  const url = `http://localhost/api/portfolio/${ID}/brief${token ? `?token=${token}` : ""}`;
  return new NextRequest(url, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.limitTokenVerify.mockResolvedValue({ allowed: true });
  mocks.limitRegenerate.mockResolvedValue({ allowed: true });
  mocks.verifyManageLink.mockResolvedValue({
    portfolioId: ID,
    email: "owner@example.com",
    purpose: "MANAGE",
    linkId: "l1",
  });
  mocks.prisma.portfolio.findUnique.mockResolvedValue(existingPortfolio());
  mocks.createSignedDownloadUrl.mockResolvedValue("https://signed/x");
  mocks.deleteStorageObject.mockResolvedValue(undefined);
  mocks.enqueuePortfolioJob.mockResolvedValue("bull-1");
  // $transaction runs the callback against a tx that mirrors the methods used.
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        portfolio: {
          findUnique: vi.fn().mockResolvedValue({ status: "LIVE_TRIAL" }),
          update: mocks.prisma.portfolio.update.mockResolvedValue({}),
        },
        portfolioAsset: {
          deleteMany: mocks.prisma.portfolioAsset.deleteMany.mockResolvedValue({
            count: 1,
          }),
        },
        portfolioJob: {
          create: mocks.prisma.portfolioJob.create.mockResolvedValue({
            id: "job1",
          }),
        },
      }),
  );
});

// ─── GET ────────────────────────────────────────────────────────────────────

describe("GET brief", () => {
  it("401 without a token", async () => {
    const res = await GET(req("GET", undefined, null), { params });
    expect(res.status).toBe(401);
  });

  it("401 when the manage link doesn't match the portfolio", async () => {
    mocks.verifyManageLink.mockResolvedValue({ portfolioId: "other" });
    const res = await GET(req("GET"), { params });
    expect(res.status).toBe(401);
  });

  it("404 when the portfolio is missing/deleted", async () => {
    mocks.prisma.portfolio.findUnique.mockResolvedValue(null);
    const res = await GET(req("GET"), { params });
    expect(res.status).toBe(404);
  });

  it("returns the brief, signed assets, and canEdit=true when live", async () => {
    const res = await GET(req("GET"), { params });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brief).toEqual({ displayName: "Jane (old)" });
    expect(body.assets[0].downloadUrl).toBe("https://signed/x");
    expect(body.canEdit).toBe(true);
    expect(body.slug).toBe("janeslug");
  });

  it("canEdit=false while a build is in progress", async () => {
    mocks.prisma.portfolio.findUnique.mockResolvedValue(
      existingPortfolio({ status: "GENERATING" }),
    );
    const res = await GET(req("GET"), { params });
    const body = await res.json();
    expect(body.canEdit).toBe(false);
  });
});

// ─── PUT ────────────────────────────────────────────────────────────────────

describe("PUT brief — save + regenerate", () => {
  it("401 without a token", async () => {
    const res = await PUT(req("PUT", { brief: validBrief() }, null), { params });
    expect(res.status).toBe(401);
  });

  it("400 on an invalid brief", async () => {
    const res = await PUT(req("PUT", { brief: { email: "x" } }), { params });
    expect(res.status).toBe(400);
  });

  it("409 when a build is already in progress", async () => {
    mocks.prisma.portfolio.findUnique.mockResolvedValue(
      existingPortfolio({ status: "GENERATING" }),
    );
    const res = await PUT(req("PUT", { brief: validBrief() }), { params });
    expect(res.status).toBe(409);
  });

  it("under cap: pins identity, rebuilds assets, regenerates, cleans removed S3", async () => {
    const res = await PUT(req("PUT", { brief: validBrief() }), { params });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ saved: true, queued: true });

    // Identity pinned to the existing portfolio — NOT the attacker values.
    const updateArgs = mocks.prisma.portfolio.update.mock.calls[0][0];
    expect(updateArgs.data.formData.email).toBe("owner@example.com");
    expect(updateArgs.data.formData.preferredSlug).toBe("janeslug");
    expect(updateArgs.data.briefVersion).toEqual({ increment: 1 });
    expect(updateArgs.data.regenerationCount).toEqual({ increment: 1 });
    expect(updateArgs.data.status).toBe("GENERATING");

    // Asset rows rebuilt from the new brief.
    expect(mocks.prisma.portfolioAsset.deleteMany).toHaveBeenCalledWith({
      where: { portfolioId: ID },
    });
    expect(updateArgs.data.assets.create).toEqual([
      expect.objectContaining({
        kind: "PROFILE_PIC",
        storagePath: "portfolio-assets/newasset0000000000000000.jpg",
      }),
    ]);

    // A QUEUED regeneration job is created + enqueued.
    expect(mocks.prisma.portfolioJob.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "REGENERATION",
        status: "QUEUED",
      }),
    });
    expect(mocks.enqueuePortfolioJob).toHaveBeenCalledWith(
      expect.objectContaining({ portfolioId: ID, type: "REGENERATION" }),
    );

    // The removed old asset's S3 object is deleted; the new one is NOT.
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith(
      "portfolio-assets/oldasset0000000000000000.jpg",
    );
    expect(mocks.deleteStorageObject).not.toHaveBeenCalledWith(
      "portfolio-assets/newasset0000000000000000.jpg",
    );
  });

  it("at/over the cap: saves the brief but files a NEEDS_APPROVAL job, never enqueues", async () => {
    mocks.prisma.portfolio.findUnique.mockResolvedValue(
      existingPortfolio({ regenerationCount: 5, regenLimit: 5 }),
    );
    const res = await PUT(req("PUT", { brief: validBrief() }), { params });
    expect(res.status).toBe(202);
    expect((await res.json()).needsApproval).toBe(true);

    // The edit is still persisted (formData updated) ...
    const updateArgs = mocks.prisma.portfolio.update.mock.calls[0][0];
    expect(updateArgs.data.formData.email).toBe("owner@example.com");
    // ... but WITHOUT consuming a regeneration or flipping to GENERATING.
    expect(updateArgs.data.regenerationCount).toBeUndefined();
    expect(updateArgs.data.status).toBeUndefined();

    expect(mocks.prisma.portfolioJob.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "NEEDS_APPROVAL" }),
    });
    expect(mocks.enqueuePortfolioJob).not.toHaveBeenCalled();
  });
});
