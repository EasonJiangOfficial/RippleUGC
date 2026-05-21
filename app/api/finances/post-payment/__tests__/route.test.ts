/**
 * Tests for PATCH /api/finances/post-payment
 *
 * Covers the per-post payment-control endpoint that replaced the old
 * exclude-checkbox + override-pencil mechanism:
 *  - 401 for unauthenticated requests
 *  - 400 for invalid / empty bodies
 *  - ignorePayment maps to excludeFromEarnings
 *  - paymentOverride maps to manualEarningsOverride (incl. null to clear)
 *  - both fields applied together
 *  - UnifiedVideo id propagates to all linked PlatformPosts
 *  - standalone PlatformPost id updates one row
 *  - ownership enforcement (404 on non-owner)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    unifiedVideo: { findUnique: vi.fn() },
    platformPost: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/finances/post-payment/route";

const USER_ID = "user-pp";

function authed() {
  mocks.getServerSession.mockResolvedValue({ user: { id: USER_ID } });
}
function unauthed() {
  mocks.getServerSession.mockResolvedValue(null);
}

function patchRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/finances/post-payment", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/finances/post-payment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: not a UnifiedVideo, IS a standalone post owned by USER_ID.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.platformPost.update.mockResolvedValue({ id: "pp-1" });
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });
  });

  // ── Auth ──────────────────────────────────────────────────────────────────

  it("returns 401 when not authenticated", async () => {
    unauthed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(401);
  });

  // ── Validation ─────────────────────────────────────────────────────────────

  it("returns 400 when neither ignorePayment nor paymentOverride is given", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when earningId is missing", async () => {
    authed();
    const res = await PATCH(patchRequest({ ignorePayment: true }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when paymentOverride is negative", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: -5 }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid JSON body", async () => {
    authed();
    const bad = new NextRequest("http://localhost/api/finances/post-payment", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await PATCH(bad);
    expect(res.status).toBe(400);
  });

  // ── Ignore payment ─────────────────────────────────────────────────────────

  it("ignorePayment:true writes excludeFromEarnings:true on the post", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("ignorePayment:false writes excludeFromEarnings:false (un-ignore)", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: false }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: false },
    });
  });

  // ── Override ───────────────────────────────────────────────────────────────

  it("paymentOverride:number writes manualEarningsOverride", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 42.5 }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { manualEarningsOverride: 42.5 },
    });
  });

  it("paymentOverride:null clears the override", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: null }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { manualEarningsOverride: null },
    });
  });

  it("paymentOverride:0 is accepted as a valid override", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 0 }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { manualEarningsOverride: 0 },
    });
  });

  it("both fields are written together when both provided", async () => {
    authed();
    await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true, paymentOverride: 10 }),
    );
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true, manualEarningsOverride: 10 },
    });
  });

  // ── UnifiedVideo propagation ───────────────────────────────────────────────

  it("UnifiedVideo id propagates the change to all linked posts", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [{ platformPostId: "pp-a" }, { platformPostId: "pp-b" }],
    });

    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 30 }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-a", "pp-b"] } },
      data: { manualEarningsOverride: 30 },
    });
    // Should NOT fall through to the standalone path
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  // ── Ownership ──────────────────────────────────────────────────────────────

  it("returns 404 when the post belongs to another user", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: { userId: "someone-else" },
    });
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("returns 404 when a UnifiedVideo belongs to another user", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: "someone-else",
      links: [{ platformPostId: "pp-a" }],
    });
    const res = await PATCH(patchRequest({ earningId: "uv-1", ignorePayment: true }));
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the earningId matches nothing", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchRequest({ earningId: "ghost", ignorePayment: true }));
    expect(res.status).toBe(404);
  });
});
