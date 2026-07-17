import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } },
}));

const mockGetCreatorFeedback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/creator/feedback", () => ({
  getCreatorFeedback: (...args: unknown[]) => mockGetCreatorFeedback(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-a", error: null });
  mockFindUnique.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
  mockGetCreatorFeedback.mockResolvedValue([]);
});

describe("GET /api/creator/feedback", () => {
  it("401 when unauthenticated", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mockGetCreatorFeedback).not.toHaveBeenCalled();
  });

  it("404 when the session user row is gone", async () => {
    mockFindUnique.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(404);
  });

  it("403 for a non-enabled BRAND (brand org) session — role negative", async () => {
    mockFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetCreatorFeedback).not.toHaveBeenCalled();
  });

  it("403 for a COMMUNITY-org BRAND session — role negative (community is orgType, not a distinct AccountRole)", async () => {
    // COMMUNITY leaders are role=BRAND with orgType=COMMUNITY at the DB level
    // (prisma/schema.prisma OrgType) — the capability check reads role/
    // isCreatorEnabled only, so this is the exact same 403 path as a plain
    // brand owner.
    mockFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("403 for a dedicated VA account", async () => {
    mockFindUnique.mockResolvedValue({ role: "VA", isCreatorEnabled: false });
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("200 for a classic CREATOR", async () => {
    mockFindUnique.mockResolvedValue({ role: "CREATOR", isCreatorEnabled: false });
    const res = await GET();
    expect(res.status).toBe(200);
  });

  it("200 for a dual-account BRAND owner with isCreatorEnabled=true", async () => {
    mockFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: true });
    const res = await GET();
    expect(res.status).toBe(200);
  });

  it("always queries with the SESSION's own userId — never a client-supplied id (IDOR)", async () => {
    await GET();
    expect(mockGetCreatorFeedback).toHaveBeenCalledWith("creator-a");
    expect(mockGetCreatorFeedback).toHaveBeenCalledTimes(1);
  });

  it("returns the exact items array from the read model, wrapped in { items }", async () => {
    const fakeItems = [
      {
        id: "rejection:post-1",
        postId: "post-1",
        type: "REJECTION",
        postDescription: "d",
        campaignId: "c1",
        campaignName: "Camp",
        isBrandSponsored: true,
        message: "Too dark",
        authorName: "Jane",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ];
    mockGetCreatorFeedback.mockResolvedValue(fakeItems);
    const res = await GET();
    const body = await res.json();
    expect(body).toEqual({ items: fakeItems });
  });

  it("empty feedback returns { items: [] }, not an error", async () => {
    mockGetCreatorFeedback.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ items: [] });
  });
});
