/**
 * Tests for POST /api/admin/inspiration/popular — the manual promote/demote
 * override (owner ask 2026-07-26: "allow me to just promote someone to
 * popular creator... overrides the 10k requirement").
 *
 * Verifies:
 *   - non-admin → 403, no DB writes
 *   - malformed JSON / bad override value → 400
 *   - PROMOTE writes the DURABLE promotedByAdmin column, not just isPopular
 *     (an isPopular-only write is exactly what the next sync would revert)
 *   - PROMOTE needs no niche, unlike PATCH
 *   - EXCLUDE writes the durable negative arm and clears the positive one
 *   - unknown creatorId → 404
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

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

import { POST } from "@/app/api/admin/inspiration/popular/route";

function makeReq(body: unknown, raw?: string): NextRequest {
  return new NextRequest("http://localhost/api/admin/inspiration/popular", {
    method: "POST",
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    headers: { "Content-Type": "application/json" },
  });
}

/** The update payload the route's service layer sent to Prisma. */
function updateData(): Record<string, unknown> {
  return updateMock.mock.calls[0][0].data;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "u-admin", error: null });
  findUniqueMock.mockResolvedValue({
    id: "c-1",
    source: "ADMIN",
    autoActive: true,
    maxVideoViews: 12, // deliberately FAR below the 10k bar
  });
  updateMock.mockResolvedValue({
    id: "c-1",
    username: "aahir_hacks",
    platform: "INSTAGRAM",
    isPopular: true,
    promotedByAdmin: true,
    excludedByAdmin: false,
    maxVideoViews: 12,
  });
});

describe("POST /api/admin/inspiration/popular — auth + validation", () => {
  it("403s for a non-admin and writes nothing", async () => {
    requireAdminMock.mockResolvedValue({
      error: new Response("forbidden", { status: 403 }),
    });

    const res = await POST(makeReq({ creatorId: "c-1", override: "PROMOTE" }));

    expect(res.status).toBe(403);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("400s on malformed JSON", async () => {
    const res = await POST(makeReq(undefined, "{not json"));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("400s on an unknown override value", async () => {
    const res = await POST(makeReq({ creatorId: "c-1", override: "SUPERSTAR" }));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("400s on a missing creatorId", async () => {
    const res = await POST(makeReq({ override: "PROMOTE" }));
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("404s for an unknown creator", async () => {
    findUniqueMock.mockResolvedValue(null);
    const res = await POST(makeReq({ creatorId: "nope", override: "PROMOTE" }));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({
      error: "Creator not found",
    });
  });
});

describe("POST /api/admin/inspiration/popular — PROMOTE", () => {
  it("promotes a creator 12 views deep — the threshold does not apply", async () => {
    const res = await POST(makeReq({ creatorId: "c-1", override: "PROMOTE" }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      creator: { isPopular: true, promotedByAdmin: true },
    });
  });

  // The durability contract. `isPopular` alone is a derived column that
  // recomputeAutoPopularity and the daily reconcile both rewrite; the promotion
  // is only durable because promotedByAdmin is what the derivation READS.
  it("writes promotedByAdmin (durable), not just isPopular", async () => {
    await POST(makeReq({ creatorId: "c-1", override: "PROMOTE" }));

    expect(updateData()).toMatchObject({
      isPopular: true,
      promotedByAdmin: true,
      excludedByAdmin: false,
    });
  });

  it("requires no niche — unlike the PATCH path", async () => {
    const res = await POST(makeReq({ creatorId: "c-1", override: "PROMOTE" }));

    expect(res.status).toBe(200);
    expect(updateData()).not.toHaveProperty("popularNicheId");
  });
});

// REWRITTEN 2026-07-26 — the `AUTO` override ("hand this row back to the
// >=10k view rule") no longer exists; the owner deleted the rule it handed
// back to. `DEMOTE` replaces it. The two AUTO cases below are inverted: what
// was "clears both arms and applies the threshold to the stored views"
// (asserting isPopular TRUE for a 42,195-view row) now asserts FALSE, because
// no view count can promote.
describe("POST /api/admin/inspiration/popular — EXCLUDE and DEMOTE", () => {
  it("EXCLUDE writes the durable negative arm and clears the positive one", async () => {
    updateMock.mockResolvedValue({
      id: "c-1",
      username: "aahir_hacks",
      platform: "INSTAGRAM",
      isPopular: false,
      promotedByAdmin: false,
      excludedByAdmin: true,
      maxVideoViews: 12,
    });

    const res = await POST(makeReq({ creatorId: "c-1", override: "EXCLUDE" }));

    expect(res.status).toBe(200);
    expect(updateData()).toMatchObject({
      isPopular: false,
      excludedByAdmin: true,
      promotedByAdmin: false,
      popularNicheId: null,
      popularCampaignId: null,
      popularRank: 0,
    });
  });

  it("DEMOTE clears the promotion WITHOUT excluding, even far over the bar", async () => {
    // 42,195 — the real @aahir_hacks figure, comfortably over the old bar.
    findUniqueMock.mockResolvedValue({
      id: "c-1",
      source: "ADMIN",
      autoActive: true,
      maxVideoViews: 42_195,
    });
    updateMock.mockResolvedValue({
      id: "c-1",
      username: "aahir_hacks",
      platform: "INSTAGRAM",
      isPopular: false,
      promotedByAdmin: false,
      excludedByAdmin: false,
      maxVideoViews: 42_195,
    });

    const res = await POST(makeReq({ creatorId: "c-1", override: "DEMOTE" }));

    expect(res.status).toBe(200);
    expect(updateData()).toMatchObject({
      isPopular: false,
      promotedByAdmin: false,
      // THE difference from EXCLUDE — this is what makes it re-promotable and
      // keeps it eligible for the review queue.
      excludedByAdmin: false,
    });
  });

  it("DEMOTE on a sub-threshold creator also resolves to not-popular", async () => {
    updateMock.mockResolvedValue({
      id: "c-1",
      username: "aahir_hacks",
      platform: "INSTAGRAM",
      isPopular: false,
      promotedByAdmin: false,
      excludedByAdmin: false,
      maxVideoViews: 12,
    });

    await POST(makeReq({ creatorId: "c-1", override: "DEMOTE" }));

    expect(updateData()).toMatchObject({ isPopular: false });
  });

  it("rejects the retired AUTO override with a 400", async () => {
    const res = await POST(makeReq({ creatorId: "c-1", override: "AUTO" }));
    expect(res.status).toBe(400);
  });
});
