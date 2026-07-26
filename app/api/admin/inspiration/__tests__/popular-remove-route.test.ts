/**
 * Tests for DELETE /api/admin/inspiration/popular — remove a creator from the
 * inspiration (popular creators) list.
 *
 * Verifies:
 *   - non-admin → 403 (no DB writes)
 *   - missing/blank creatorId → 400 (validation)
 *   - happy path → clears isPopular/niche/rank, returns the creator envelope
 *   - unknown creatorId → 404
 *   - removal is durable: it sets isPopular=false (the daily sync only scrapes
 *     isPopular creators, so it won't re-add a removed one)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (...args: unknown[]) => findUniqueMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
    },
    niche: { findUnique: vi.fn() },
  },
}));

// Import AFTER mocks so the route + service pick them up.
import { DELETE } from "@/app/api/admin/inspiration/popular/route";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/inspiration/popular", {
    method: "DELETE",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue({ id: "c-1" });
  updateMock.mockResolvedValue({
    id: "c-1",
    username: "babblershii",
    platform: "INSTAGRAM",
    isPopular: false,
  });
});

describe("DELETE /api/admin/inspiration/popular", () => {
  it("returns 403 when the caller is not an admin", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    requireAdminMock.mockResolvedValueOnce({ userId: null, error: forbidden });

    const res = await DELETE(makeReq({ creatorId: "c-1" }));
    expect(res.status).toBe(403);
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("returns 400 when creatorId is missing", async () => {
    const res = await DELETE(makeReq({}));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("returns 400 when creatorId is blank", async () => {
    const res = await DELETE(makeReq({ creatorId: "   " }));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("removes the creator from the inspiration list on the happy path", async () => {
    const res = await DELETE(makeReq({ creatorId: "c-1" }));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      creator: {
        id: "c-1",
        username: "babblershii",
        platform: "INSTAGRAM",
        isPopular: false,
      },
    });

    // Durable removal: clears isPopular + niche/rank/campaign. The daily sync
    // worker only scrapes isPopular creators, so this won't be re-added.
    // popularCampaignId is cleared too (repair round 1, verifier-confirmed):
    // this DELETE-backed removal — not setCreatorPopular({isPopular:false})
    // directly — is the product's real "turn off popular" path (the trash
    // button, and the Popular checkbox's uncheck handler), so it must not
    // leave a stale campaign assignment behind.
    //
    // 2026-07-26: the two admin-override flags joined this write, and are now
    // UNCONDITIONAL (they used to be spread in only for `source: "PLATFORM"`).
    // isPopular alone is no longer durable — the >=10k auto-promotion applies
    // to every source, so without `excludedByAdmin: true` the next popularity
    // reconcile would put a >=10k creator straight back on the page.
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "c-1" },
        data: {
          isPopular: false,
          popularNicheId: null,
          popularCampaignId: null,
          popularRank: 0,
          promotedByAdmin: false,
          excludedByAdmin: true,
        },
      }),
    );
  });

  it("returns 404 when the creator does not exist", async () => {
    findUniqueMock.mockResolvedValueOnce(null);

    const res = await DELETE(makeReq({ creatorId: "missing" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Creator not found");
    expect(updateMock).not.toHaveBeenCalled();
  });
});
