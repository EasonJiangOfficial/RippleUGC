/**
 * Tests for POST/DELETE /api/brand/logo.
 * Validates brand gating, size/MIME validation, HEIC normalization,
 * S3 upload call, and delete behavior.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  uploadBuffer: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: mocks.uploadBuffer,
  createSignedDownloadUrl: mocks.createSignedDownloadUrl,
  deleteStorageObject: mocks.deleteStorageObject,
}));

import { POST, GET, DELETE } from "@/app/api/brand/logo/route";
import { NextRequest } from "next/server";

function makeUploadReq(file: File | null): NextRequest {
  const formData = new FormData();
  if (file) formData.append("file", file);

  // Construct a real Request-like body via FormData. Next.js NextRequest wraps
  // a standard Request. Use the global Request to construct the body, then
  // pass to NextRequest.
  const base = new Request("http://localhost/api/brand/logo", {
    method: "POST",
    body: formData,
  });
  return new NextRequest(base);
}

function seedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "brand-1", role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    brandLogo: null,
  });
}

/** A non-BRAND-role caller holding a MANAGER seat on brand-1's team. */
function seedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "coach-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

describe("POST /api/brand/logo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  it("returns 403 for non-brand user (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      brandLogo: null,
    });

    const file = new File([new Uint8Array(100)], "logo.jpg", {
      type: "image/jpeg",
    });
    const res = await POST(makeUploadReq(file));
    expect(res.status).toBe(403);
  });

  it("returns 403 for a team MANAGER — logo upload is OWNER-ONLY (brand identity)", async () => {
    seedManager();

    const file = new File([new Uint8Array(100)], "logo.jpg", {
      type: "image/jpeg",
    });
    const res = await POST(makeUploadReq(file));
    expect(res.status).toBe(403);
    expect(mocks.uploadBuffer).not.toHaveBeenCalled();
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("returns 413 when file > 10 MB", async () => {
    seedBrand();
    // 10 MB + 1 byte
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    const file = new File([big], "big.jpg", { type: "image/jpeg" });
    const res = await POST(makeUploadReq(file));
    expect(res.status).toBe(413);
  });

  it("returns 400 for invalid MIME (video/mp4)", async () => {
    seedBrand();
    const file = new File([new Uint8Array(100)], "bad.mp4", {
      type: "video/mp4",
    });
    const res = await POST(makeUploadReq(file));
    expect(res.status).toBe(400);
  });

  it("uploads valid JPEG to storage and saves brandLogo path", async () => {
    seedBrand();
    mocks.uploadBuffer.mockResolvedValue(undefined);
    mocks.prisma.user.update.mockResolvedValue({});

    const buf = new Uint8Array(200).fill(1);
    const file = new File([buf], "logo.jpg", { type: "image/jpeg" });
    const res = await POST(makeUploadReq(file));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imageUrl).toMatch(/^\/api\/brand\/logo\?v=/);

    expect(mocks.uploadBuffer).toHaveBeenCalledTimes(1);
    const [storagePath, uploadedBuf, contentType] =
      mocks.uploadBuffer.mock.calls[0];
    expect(storagePath).toBe("brand-logos/brand-1/logo.jpg");
    expect(Buffer.isBuffer(uploadedBuf)).toBe(true);
    expect(contentType).toBe("image/jpeg");

    expect(mocks.prisma.user.update).toHaveBeenCalledWith({
      where: { id: "brand-1" },
      data: { brandLogo: "brand-logos/brand-1/logo.jpg" },
    });
  });

  it("normalizes HEIC content-type to image/jpeg", async () => {
    seedBrand();
    mocks.uploadBuffer.mockResolvedValue(undefined);
    mocks.prisma.user.update.mockResolvedValue({});

    const buf = new Uint8Array(100).fill(1);
    const file = new File([buf], "logo.heic", { type: "image/heic" });
    const res = await POST(makeUploadReq(file));

    expect(res.status).toBe(200);
    const ct = mocks.uploadBuffer.mock.calls[0][2];
    expect(ct).toBe("image/jpeg");
  });
});

describe("GET /api/brand/logo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  it("a team MANAGER can GET the logo, resolved off the BRAND's row (not their own userId)", async () => {
    seedManager();
    // The org-row lookup (by brandId) returns the brand's stored logo.
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandLogo: "https://cdn.example.com/logo.jpg",
    });

    const res = await GET(
      new NextRequest("http://localhost/api/brand/logo"),
    );
    // External URL → redirect straight to it.
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get("location")).toBe("https://cdn.example.com/logo.jpg");

    // The logo row is fetched by the BRAND org id, never the coach's id.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "brand-1" } }),
    );
  });
});

describe("DELETE /api/brand/logo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  function delReq(): NextRequest {
    return new NextRequest("http://localhost/api/brand/logo", {
      method: "DELETE",
    });
  }

  it("returns 403 for non-brand user (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      brandLogo: null,
    });

    const res = await DELETE(delReq());
    expect(res.status).toBe(403);
  });

  it("returns 403 for a team MANAGER — logo removal is OWNER-ONLY (brand identity)", async () => {
    seedManager();

    const res = await DELETE(delReq());
    expect(res.status).toBe(403);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("removes storage object and nulls brandLogo when logo exists", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      brandLogo: "brand-logos/brand-1/logo.jpg",
    });
    mocks.deleteStorageObject.mockResolvedValue(undefined);
    mocks.prisma.user.update.mockResolvedValue({});

    const res = await DELETE(delReq());
    expect(res.status).toBe(200);

    expect(mocks.deleteStorageObject).toHaveBeenCalledWith(
      "brand-logos/brand-1/logo.jpg",
    );
    expect(mocks.prisma.user.update).toHaveBeenCalledWith({
      where: { id: "brand-1" },
      data: { brandLogo: null },
    });
  });

  it("skips storage delete when brandLogo is an http URL", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      brandLogo: "https://cdn.example.com/logo.jpg",
    });
    mocks.prisma.user.update.mockResolvedValue({});

    const res = await DELETE(delReq());
    expect(res.status).toBe(200);
    expect(mocks.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("succeeds even when storage delete throws", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      brandLogo: "brand-logos/brand-1/logo.jpg",
    });
    mocks.deleteStorageObject.mockRejectedValue(new Error("not found"));
    mocks.prisma.user.update.mockResolvedValue({});

    const res = await DELETE(delReq());
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalled();
  });
});
