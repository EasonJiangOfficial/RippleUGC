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
    unifiedVideoLink: { findMany: vi.fn() },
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
    // Ungrouped by default — the sibling-aware standalone guard finds no group.
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([]);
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

  it("paymentOverride:number writes manualEarningsOverride + SELF attribution", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 42.5 }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      // A creator self-override marks SELF; the brand-only original/reason are
      // nulled (a self-edit clears any lingering brand attribution).
      data: {
        manualEarningsOverride: 42.5,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("paymentOverride:null clears the override AND all attribution", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: null }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: null,
        overrideSource: null,
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("paymentOverride:0 is accepted as a valid override", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 0 }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: 0,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("both fields are written together when both provided", async () => {
    authed();
    await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true, paymentOverride: 10 }),
    );
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        excludeFromEarnings: true,
        manualEarningsOverride: 10,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("a creator can NEVER stamp BRAND source — a forged overrideSource is ignored (server forces SELF)", async () => {
    authed();
    // A malicious body tries to forge brand attribution. The zod schema does not
    // accept overrideSource, so it's stripped; the route hard-codes SELF.
    await PATCH(
      patchRequest({
        earningId: "pp-1",
        paymentOverride: 20,
        overrideSource: "BRAND",
        overrideOriginalCents: 999,
        overrideReason: "faked brand note",
      } as Record<string, unknown>),
    );
    const arg = mocks.prisma.platformPost.update.mock.calls[0][0];
    expect(arg.data.overrideSource).toBe("SELF");
    expect(arg.data.overrideOriginalCents).toBeNull();
    expect(arg.data.overrideReason).toBeNull();
  });

  it("ignorePayment alone writes NO override attribution (leaves the override untouched)", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    const arg = mocks.prisma.platformPost.update.mock.calls[0][0];
    expect(arg.data).toEqual({ excludeFromEarnings: true });
    expect(arg.data).not.toHaveProperty("overrideSource");
  });

  // ── UnifiedVideo propagation ───────────────────────────────────────────────

  it("UnifiedVideo id propagates the change to all linked posts", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
        {
          platformPostId: "pp-b",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
      ],
    });

    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 30 }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-a", "pp-b"] } },
      data: {
        manualEarningsOverride: 30,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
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

  // ── Brand-lock guard (money safety) ─────────────────────────────────────────
  // A creator may NOT clear or overwrite a payout amount their BRAND set. The
  // check reads the CURRENT stored overrideSource, never the request body.

  /** A standalone post the creator owns whose CURRENT override was set by the
   *  brand (manualEarningsOverride set + overrideSource "BRAND"). */
  function brandLockedStandalone() {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 42.5,
      overrideSource: "BRAND",
      connectedAccount: { userId: USER_ID },
    });
  }

  it("403s a creator CLEARING a brand-set override (standalone) — DB untouched", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The override row must be left exactly as the brand set it.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s a creator OVERWRITING a brand-set override with a new amount (standalone)", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 5 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("cannot be laundered: body overrideSource/SELF against a stored BRAND override still 403s", async () => {
    authed();
    brandLockedStandalone();
    // The malicious body claims SELF; the guard reads the STORED source (BRAND).
    const res = await PATCH(
      patchRequest({
        earningId: "pp-1",
        paymentOverride: 5,
        overrideSource: "SELF",
      } as Record<string, unknown>),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s a creator clearing a brand override on a GROUP (any brand-locked member)", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
        {
          platformPostId: "pp-b",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s a creator overwriting a brand override on a GROUP", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 12 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("still lets a creator OVERWRITE their OWN self override (standalone)", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 35 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: 35,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("still lets a creator CLEAR their OWN self override (standalone)", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: null }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  it("still lets a creator edit a LEGACY null-source override (back-compat)", async () => {
    authed();
    // Pre-attribution override: amount set, source null → treated as the
    // creator's own, freely editable.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: null,
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 35 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  // ── Exclude direction: excluding a brand-locked video also erases the
  // brand's decision (zeroes its payout), so it is blocked too. UN-excluding is
  // allowed — restoring a brand-decided payout doesn't contradict the brand.

  it("403s a creator EXCLUDING (ignorePayment:true) a brand-locked video — DB untouched", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The override row + its ignore flag must be left exactly as the brand set.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("ALLOWS a creator to UN-exclude (ignorePayment:false) a brand-locked video", async () => {
    authed();
    brandLockedStandalone();
    // Restoring the brand-decided payout is permitted; only excluding is blocked.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: false }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: false },
    });
  });

  it("ALLOWS a creator to exclude their OWN self-override video", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("ALLOWS a creator to exclude a legacy null-source override video", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: null,
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  it("ALLOWS excluding a video with NO override at all", async () => {
    authed();
    // Default beforeEach mock: no override fields → not brand-locked.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("403s a creator EXCLUDING a brand-locked GROUP", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  // ── Sibling bypass (round-3 REJECT): a group member addressed by its OWN
  // post id hits the STANDALONE branch (unifiedVideo.findUnique(postId)=null).
  // Acting on a NON-locked sibling B zeroes the whole group's pay, erasing the
  // brand override on sibling A. The standalone guard must be group-aware.

  /** Target B is itself non-locked but lives in a group whose sibling A carries
   *  a brand override (e.g. B was linked AFTER the override, so it never got the
   *  brand attribution copied to it). B is addressed by its own post id. */
  function nonLockedSiblingOfBrandLockedGroup() {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null); // B.id is a post id
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } }, // B
      { platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" } }, // A (locked)
    ]);
  }

  it("403s EXCLUDING a non-locked sibling of a brand-locked group (the confirmed repro) — DB untouched", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s OVERRIDING (set) a non-locked sibling of a brand-locked group", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", paymentOverride: 5 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s CLEARING (null) an override via a non-locked sibling of a brand-locked group", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s a CROSS-CAMPAIGN sibling (B on a different campaign than the brand-locked A)", async () => {
    authed();
    // The group membership query returns EVERY member regardless of campaign,
    // so a corrupt cross-campaign group still fails closed.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-x" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 99, overrideSource: "BRAND" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("ALLOWS a sibling edit when the group has NO brand-locked member (no over-block)", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 15, overrideSource: "SELF" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-b" },
      data: { excludeFromEarnings: true },
    });
  });

  it("does NOT run the group query for an UNGROUPED standalone post", async () => {
    authed();
    // Default beforeEach post has no unifiedVideoLink → single-row check only.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.unifiedVideoLink.findMany).not.toHaveBeenCalled();
  });
});
