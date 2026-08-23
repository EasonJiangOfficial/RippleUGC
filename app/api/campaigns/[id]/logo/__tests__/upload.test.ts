/**
 * POST / DELETE /api/campaigns/[id]/logo — the creator's custom campaign image.
 *
 * Owner request 2026-08-20: "allow the creator to upload custom images for the
 * image of a campaign". Campaign.logo already existed as a text column with no
 * upload path; this route is the path.
 *
 * What is pinned here:
 *  - the WRITE is self-serve only. A replica (brand campaign or community
 *    program) stores the MASTER's storage path, so a joiner overwriting it
 *    would re-brand the program for every other member → 403.
 *  - type and size are enforced SERVER-SIDE (415 / 413), not only in the
 *    picker, so the cap is not merely advisory.
 *  - DELETE clears the row BEFORE touching the bucket, and still succeeds when
 *    the bucket delete throws — the colour fallback must not depend on storage.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: { campaign: { findFirst: vi.fn(), update: vi.fn() } },
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: mocks.uploadBuffer,
  deleteStorageObject: mocks.deleteStorageObject,
  createSignedDownloadUrl: mocks.createSignedDownloadUrl,
}));

import { POST, DELETE } from "@/app/api/campaigns/[id]/logo/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const SELF_SERVE = { id: CAMPAIGN_ID, logo: null, brandId: null, masterCampaignId: null };

const params = () => ({ params: Promise.resolve({ id: CAMPAIGN_ID }) });

function uploadReq(file: File) {
  const fd = new FormData();
  fd.append("file", file);
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/logo`, {
    method: "POST",
    body: fd,
  });
}

function png(bytes = 128, type = "image/png") {
  return new File([new Uint8Array(bytes)], "mark.png", { type });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(SELF_SERVE);
  mocks.prisma.campaign.update.mockResolvedValue({});
  mocks.uploadBuffer.mockResolvedValue(undefined);
  mocks.deleteStorageObject.mockResolvedValue(undefined);
});

describe("POST /api/campaigns/[id]/logo", () => {
  it("stores the image and points the campaign row at it", async () => {
    const res = await POST(uploadReq(png()), params());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      logoUrl: expect.stringContaining(`/api/campaigns/${CAMPAIGN_ID}/logo?v=`),
    });
    expect(mocks.uploadBuffer).toHaveBeenCalledWith(
      `campaign-logos/${CAMPAIGN_ID}/logo.jpg`,
      expect.any(Buffer),
      "image/png",
    );
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: { logo: `campaign-logos/${CAMPAIGN_ID}/logo.jpg` },
    });
  });

  it("rejects a non-image (415) and never reaches storage", async () => {
    const res = await POST(uploadReq(new File(["x"], "a.pdf", { type: "application/pdf" })), params());
    expect(res.status).toBe(415);
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects an oversized image (413) and never reaches storage", async () => {
    const res = await POST(uploadReq(png(5 * 1024 * 1024 + 1)), params());
    expect(res.status).toBe(413);
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });

  it("refuses a replica — its logo belongs to the master (403)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...SELF_SERVE,
      masterCampaignId: "master-1",
    });
    const res = await POST(uploadReq(png()), params());
    expect(res.status).toBe(403);
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });

  it("refuses a campaign the caller does not own (404)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    const res = await POST(uploadReq(png()), params());
    expect(res.status).toBe(404);
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
  });

  it("surfaces a storage failure as an error, and leaves the row unchanged", async () => {
    mocks.uploadBuffer.mockRejectedValue(new Error("s3 down"));
    const res = await POST(uploadReq(png()), params());
    expect(res.status).toBe(500);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/campaigns/[id]/logo", () => {
  it("clears the row and removes the stored object", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...SELF_SERVE,
      logo: `campaign-logos/${CAMPAIGN_ID}/logo.jpg`,
    });
    const res = await DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: { logo: null },
    });
    expect(mocks.deleteStorageObject).toHaveBeenCalledWith(
      `campaign-logos/${CAMPAIGN_ID}/logo.jpg`,
    );
  });

  it("still falls back to the colour when the bucket delete throws", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...SELF_SERVE,
      logo: `campaign-logos/${CAMPAIGN_ID}/logo.jpg`,
    });
    mocks.deleteStorageObject.mockRejectedValue(new Error("bucket down"));
    const res = await DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: CAMPAIGN_ID },
      data: { logo: null },
    });
  });

  it("refuses a replica (403)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({ ...SELF_SERVE, brandId: "brand-1" });
    const res = await DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});
