/**
 * app/api/admin/campaigns/boosted/__tests__/route.test.ts
 *
 * The picker list for the admin account-connect screen. Two properties:
 *   1. Admin-only.
 *   2. FAILS CLOSED TO `{ unavailable: true, campaigns: [] }`, not a 500, when
 *      the `fulfilment` column is not deployed (P2022) — the undeployed-
 *      migration state the task brief calls out explicitly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const campaignFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) } },
}));

import { GET } from "@/app/api/admin/campaigns/boosted/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
});

describe("authorisation", () => {
  it("⛔ a non-admin is rejected before the query runs", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(campaignFindMany).not.toHaveBeenCalled();
  });
});

describe("the happy path", () => {
  it("returns id/name/ownerLabel, preferring the owner's name over email", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "c1", name: "Summer push", user: { name: "Jamie", email: "jamie@x.com" } },
      { id: "c2", name: "No-name owner", user: { name: null, email: "anon@x.com" } },
    ]);
    const body = await (await GET()).json();
    expect(body.unavailable).toBe(false);
    expect(body.campaigns).toEqual([
      { id: "c1", name: "Summer push", ownerLabel: "Jamie" },
      { id: "c2", name: "No-name owner", ownerLabel: "anon@x.com" },
    ]);
  });
});

describe("⛔ THE UNDEPLOYED `fulfilment` MIGRATION — fails closed to empty, not a 500", () => {
  it("P2022 on the boosted query → unavailable:true, campaigns:[]", async () => {
    campaignFindMany.mockRejectedValue(
      Object.assign(
        new Error('The column `Campaign.fulfilment` does not exist in the current database.'),
        { code: "P2022" },
      ),
    );
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ unavailable: true, campaigns: [] });
  });

  it("an arbitrary database failure ALSO fails closed, never a 500", async () => {
    campaignFindMany.mockRejectedValue(new Error("connection terminated"));
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).unavailable).toBe(true);
  });
});
