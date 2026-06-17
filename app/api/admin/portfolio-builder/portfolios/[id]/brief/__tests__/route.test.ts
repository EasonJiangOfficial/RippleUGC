/**
 * Admin portfolio brief route — admin gate, GET (brief + signed assets), and
 * PUT (validation + UNLIMITED save-and-regenerate). The save semantics live in
 * saveBriefAndRegenerate (separately tested); here we assert the route wires
 * admin auth, validation, and `unlimited: true` through correctly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireAdmin = vi.fn();
const mockFindUnique = vi.fn();
const mockSave = vi.fn();
const mockSignedDownload = vi.fn();

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mockRequireAdmin(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { portfolio: { findUnique: (a: unknown) => mockFindUnique(a) } },
}));
vi.mock("@/lib/portfolio/edit-brief", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/portfolio/edit-brief")
  >("@/lib/portfolio/edit-brief");
  return {
    BUSY_STATUSES: actual.BUSY_STATUSES,
    saveBriefAndRegenerate: (...a: unknown[]) => mockSave(...a),
  };
});
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => mockSignedDownload(...a),
}));

import {
  GET,
  PUT,
} from "@/app/api/admin/portfolio-builder/portfolios/[id]/brief/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

const VALID_BRIEF = {
  email: "owner@real.com",
  displayName: "Acme Creator",
  preferredSlug: "acme",
  niches: ["fitness"],
  handles: [{ platform: "TIKTOK", handle: "@acme" }],
};

const putReq = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAdmin.mockResolvedValue({ userId: "admin", error: null });
  mockFindUnique.mockResolvedValue({
    id: "p1",
    status: "COMPLETE",
    slug: "acme",
    email: "owner@real.com",
    formData: VALID_BRIEF,
    regenerationCount: 99,
    regenLimit: 5,
    assets: [
      { id: "a1", kind: "VIRAL_SCREENSHOT", storagePath: "x/1.png", mimeType: "image/png", brand: null, viewCount: null, caption: null, sortOrder: 0 },
    ],
  });
  mockSignedDownload.mockResolvedValue("https://signed/1.png");
  mockSave.mockResolvedValue({ ok: true, queued: true, needsApproval: false, jobId: "job1" });
});

describe("admin brief route — auth gate", () => {
  it("GET returns the admin auth error without touching the db", async () => {
    mockRequireAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Admin only" }, { status: 403 }),
    });
    const res = await GET(new NextRequest("https://app/x"), params("p1"));
    expect(res.status).toBe(403);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("PUT returns the admin auth error without saving", async () => {
    mockRequireAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Admin only" }, { status: 403 }),
    });
    const res = await PUT(putReq({ brief: VALID_BRIEF }), params("p1"));
    expect(res.status).toBe(403);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/.../brief", () => {
  it("404s a missing/deleted portfolio", async () => {
    mockFindUnique.mockResolvedValue(null);
    expect((await GET(new NextRequest("https://app/x"), params("p1"))).status).toBe(404);
    mockFindUnique.mockResolvedValue({ status: "DELETED", assets: [] });
    expect((await GET(new NextRequest("https://app/x"), params("p1"))).status).toBe(404);
  });

  it("returns the brief + signed asset URLs + canEdit", async () => {
    const res = await GET(new NextRequest("https://app/x"), params("p1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brief).toEqual(VALID_BRIEF);
    expect(body.assets[0].downloadUrl).toBe("https://signed/1.png");
    expect(body.canEdit).toBe(true);
  });

  it("marks canEdit false while GENERATING", async () => {
    mockFindUnique.mockResolvedValue({
      id: "p1", status: "GENERATING", slug: "acme", email: "o@x.com",
      formData: VALID_BRIEF, regenerationCount: 0, regenLimit: 5, assets: [],
    });
    const body = await (await GET(new NextRequest("https://app/x"), params("p1"))).json();
    expect(body.canEdit).toBe(false);
  });
});

describe("PUT /api/admin/.../brief — validation + unlimited save", () => {
  it("400s a non-object body", async () => {
    expect((await PUT(putReq(null), params("p1"))).status).toBe(400);
  });

  it("400s an invalid brief", async () => {
    const res = await PUT(putReq({ brief: { email: "not-an-email" } }), params("p1"));
    expect(res.status).toBe(400);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("saves with unlimited:true and returns {saved, queued}", async () => {
    const res = await PUT(
      putReq({ brief: VALID_BRIEF, feedback: "  punch up the hero  " }),
      params("p1"),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ saved: true, queued: true });
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({
        portfolioId: "p1",
        unlimited: true,
        feedback: "punch up the hero",
      }),
    );
  });

  it("propagates a save failure status (e.g. 409 busy)", async () => {
    mockSave.mockResolvedValue({ ok: false, status: 409, error: "A generation is already in progress" });
    const res = await PUT(putReq({ brief: VALID_BRIEF }), params("p1"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/in progress/);
  });
});
