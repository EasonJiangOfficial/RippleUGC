/**
 * Task #131 — POST /api/portfolio/submit persisted `PortfolioAsset.sizeBytes`
 * / `.mimeType` straight from the RESUBMITTED request body, and enforced its
 * per-kind (25 MB image / 100 MB video) and aggregate (250 MB) caps against
 * that same claim. But nothing ties what's declared here to what was
 * declared when the presigned URL was minted (`app/api/portfolio/upload-url`)
 * — a client could upload an honestly-sized file and then submit a smaller
 * fabricated `sizeBytes` to dodge these caps entirely, while the bucket still
 * holds (and this repo still bills for) the real bytes.
 *
 * The fix re-derives the truth per storagePath with `headObject` and uses
 * THAT for every size decision and for the persisted row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioCreateMock = vi.fn();
const jobCreateMock = vi.fn();
const getServerSessionMock = vi.fn();
const allocateSlugMock = vi.fn();
const headObjectMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => getServerSessionMock(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/storage", () => ({
  headObject: (...args: unknown[]) => headObjectMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        portfolio: { create: (args: unknown) => portfolioCreateMock(args) },
        portfolioJob: { create: (args: unknown) => jobCreateMock(args) },
      }),
    portfolioJob: { update: vi.fn() },
    connectedAccount: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitSubmitByIp: vi.fn(async () => ({ allowed: true })),
  limitSubmitByEmail: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/portfolio/slug", () => ({
  allocateSlug: (...a: unknown[]) => allocateSlugMock(...a),
}));
vi.mock("@/lib/portfolio/magic-link", () => ({
  createMagicLink: vi.fn(async () => ({ rawToken: "tok" })),
  buildStatusUrl: vi.fn(() => "https://rippleugc.com/status?token=tok"),
}));
vi.mock("@/lib/portfolio/email", () => ({ sendMagicLinkEmail: vi.fn(async () => undefined) }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn(async () => "bull-1") }));
vi.mock("@/lib/portfolio/vercel", () => ({
  subdomainFor: (slug: string) => `${slug}.rippleugc.com`,
}));
vi.mock("@/lib/portfolio/brand-ingest", () => ({
  ingestSubmittedBrands: vi.fn(async () => undefined),
}));
vi.mock("@/lib/portfolio/settings", () => ({
  getPortfolioSettings: vi.fn(async () => ({ generationEnabled: true, defaultRegenLimit: 5 })),
}));

import { POST } from "@/app/api/portfolio/submit/route";

const BASE_FORM = {
  email: "ava@example.com",
  displayName: "Ava",
  preferredSlug: "ava",
  niches: ["beauty"],
  handles: [{ platform: "TIKTOK", handle: "@ava" }],
};

function makeReq(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/portfolio/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getServerSessionMock.mockResolvedValue(null);
  allocateSlugMock.mockImplementation(async (preferred: string) => preferred);
  portfolioCreateMock.mockImplementation((args: { data: unknown }) =>
    Promise.resolve({ id: "pf1", ...(args.data as object) }),
  );
  jobCreateMock.mockResolvedValue({ id: "job1" });
});

const PROFILE_PIC = {
  storagePath: "portfolio-assets/abcpicasset0000000000000.jpg",
  mimeType: "image/jpeg",
  // Claimed size is tiny — the point of these tests is that this claim is
  // NEVER trusted for a size decision once headObject is available.
  sizeBytes: 1000,
};

describe("POST /api/portfolio/submit re-derives asset size/type from S3", () => {
  it("rejects when the referenced object doesn't actually exist", async () => {
    headObjectMock.mockResolvedValue(null);
    const res = await POST(makeReq({ ...BASE_FORM, profilePic: PROFILE_PIC }));
    expect(res.status).toBe(400);
    expect(headObjectMock).toHaveBeenCalledWith(PROFILE_PIC.storagePath);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
  });

  it("rejects when the REAL size exceeds the image cap, even though the claimed size was tiny", async () => {
    headObjectMock.mockResolvedValue({
      contentLength: 26 * 1024 * 1024,
      contentType: "image/jpeg",
    });
    const res = await POST(makeReq({ ...BASE_FORM, profilePic: PROFILE_PIC }));
    expect(res.status).toBe(413);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
  });

  it("persists the HEAD-derived sizeBytes/mimeType, not the resubmitted claim", async () => {
    headObjectMock.mockResolvedValue({
      contentLength: 2_000_000,
      contentType: "image/webp",
    });
    const res = await POST(makeReq({ ...BASE_FORM, profilePic: PROFILE_PIC }));
    expect(res.status).toBe(200);
    const createArgs = portfolioCreateMock.mock.calls[0][0] as {
      data: { assets: { create: { storagePath: string; sizeBytes: number; mimeType: string }[] } };
    };
    const asset = createArgs.data.assets.create.find(
      (a) => a.storagePath === PROFILE_PIC.storagePath,
    );
    expect(asset?.sizeBytes).toBe(2_000_000);
    expect(asset?.mimeType).toBe("image/webp");
  });

  it("applies the higher 100 MB video cap (not the 25 MB default) to an EXAMPLE_VIDEO asset", async () => {
    const video = {
      storagePath: "portfolio-assets/clipvideo000000000000000.mp4",
      mimeType: "video/mp4",
      sizeBytes: 1000, // claim irrelevant
    };
    headObjectMock.mockResolvedValue({
      contentLength: 90 * 1024 * 1024, // over the 25 MB default, under the 100 MB video cap
      contentType: "video/mp4",
    });
    const res = await POST(makeReq({ ...BASE_FORM, exampleVideos: [video] }));
    expect(res.status).toBe(200);
  });

  it("still rejects an EXAMPLE_VIDEO whose REAL size is over its own 100 MB cap", async () => {
    const video = {
      storagePath: "portfolio-assets/clipvideo000000000000000.mp4",
      mimeType: "video/mp4",
      sizeBytes: 1000,
    };
    headObjectMock.mockResolvedValue({
      contentLength: 101 * 1024 * 1024,
      contentType: "video/mp4",
    });
    const res = await POST(makeReq({ ...BASE_FORM, exampleVideos: [video] }));
    expect(res.status).toBe(413);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
  });

  it("enforces the aggregate 250 MB cap against REAL bytes even when claimed sizes summed small", async () => {
    // Three assets each claiming a tiny size but each REALLY 90 MB — real
    // total is 270 MB, over the 250 MB aggregate cap. The claimed total
    // (3000 bytes) would have sailed through the old check.
    const mkVideo = (i: number) => ({
      storagePath: `portfolio-assets/clipvideo00000000000000${i}.mp4`,
      mimeType: "video/mp4",
      sizeBytes: 1000,
    });
    headObjectMock.mockResolvedValue({
      contentLength: 90 * 1024 * 1024,
      contentType: "video/mp4",
    });
    const res = await POST(
      makeReq({ ...BASE_FORM, exampleVideos: [mkVideo(1), mkVideo(2), mkVideo(3)] }),
    );
    expect(res.status).toBe(413);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
  });

  it("calls headObject exactly once per UNIQUE storagePath, not once per reference", async () => {
    // profilePic and heroBackground pointing at the SAME uploaded object.
    headObjectMock.mockResolvedValue({ contentLength: 1000, contentType: "image/jpeg" });
    const res = await POST(
      makeReq({ ...BASE_FORM, profilePic: PROFILE_PIC, heroBackground: PROFILE_PIC }),
    );
    expect(res.status).toBe(200);
    expect(headObjectMock).toHaveBeenCalledTimes(1);
  });
});
