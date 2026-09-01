/**
 * app/api/admin/campaigns/boosted/__tests__/route.test.ts
 *
 * The picker list for the admin account-connect screen. Properties:
 *   1. Admin-only.
 *   2. FAILS CLOSED TO `{ unavailable: true, campaigns: [] }`, not a 500, when
 *      the `fulfilment` column is not deployed (P2022) — the undeployed-
 *      migration state the task brief calls out explicitly.
 *   3. `needsAttach` (audit 2.4/§5 fix): true only when boosted AND zero LIVE
 *      `AdminAccountConnection` rows; `null` — NOT `false` — when that table
 *      is unreadable (its own migration is written-but-unapplied in every
 *      environment today), because "cannot tell" must never render as
 *      "nothing needs attention".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const campaignFindMany = vi.hoisted(() => vi.fn());
const adminAccountConnectionFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    adminAccountConnection: {
      findMany: (...a: unknown[]) => adminAccountConnectionFindMany(...a),
    },
  },
}));

import { GET } from "@/app/api/admin/campaigns/boosted/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  // Default: the table IS deployed and no campaign has a live attach —
  // matches the happy-path fixtures' expectations unless a test overrides it.
  adminAccountConnectionFindMany.mockResolvedValue([]);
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
  it("names the owning creator on every row: label, plus the email always", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "c1", name: "Summer push", user: { name: "Jamie", email: "jamie@x.com" } },
      { id: "c2", name: "No-name owner", user: { name: null, email: "anon@x.com" } },
    ]);
    const body = await (await GET()).json();
    expect(body.unavailable).toBe(false);
    // ⛳ `ownerEmail` IS UNCONDITIONAL, `ownerLabel` IS NOT. Owner 2026-08-31:
    // *"for each boosted campaigns it should list the creator who owns it"*.
    // `ownerLabel` falls back to the email only when a name is MISSING (c2), so
    // on a named creator (c1) it alone leaves nobody reachable — hence both.
    expect(body.campaigns).toEqual([
      {
        id: "c1",
        name: "Summer push",
        ownerLabel: "Jamie",
        ownerEmail: "jamie@x.com",
        needsAttach: true,
      },
      {
        id: "c2",
        name: "No-name owner",
        ownerLabel: "anon@x.com",
        ownerEmail: "anon@x.com",
        needsAttach: true,
      },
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

describe("needsAttach (audit 2.4/§5) — boosted ∧ zero live AdminAccountConnection rows", () => {
  it("true when the campaign has NO live admin-attached account", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "c1", name: "Summer push", user: { name: "Jamie", email: "jamie@x.com" } },
    ]);
    adminAccountConnectionFindMany.mockResolvedValue([]);
    const body = await (await GET()).json();
    expect(body.campaigns[0].needsAttach).toBe(true);
  });

  it("false when at least one LIVE (detachedAt: null) connection exists", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "c1", name: "Summer push", user: { name: "Jamie", email: "jamie@x.com" } },
      { id: "c2", name: "Still waiting", user: { name: "Robin", email: "robin@x.com" } },
    ]);
    // Only c1 has a live row — asserts the query is scoped correctly (per
    // campaign, not "any connection exists anywhere").
    adminAccountConnectionFindMany.mockResolvedValue([{ campaignId: "c1" }]);
    const body = await (await GET()).json();
    expect(body.campaigns.find((c: { id: string }) => c.id === "c1").needsAttach).toBe(false);
    expect(body.campaigns.find((c: { id: string }) => c.id === "c2").needsAttach).toBe(true);
  });

  it("⚠️ null — NOT false — when AdminAccountConnection is unreadable (unapplied migration)", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "c1", name: "Summer push", user: { name: "Jamie", email: "jamie@x.com" } },
    ]);
    adminAccountConnectionFindMany.mockRejectedValue(
      Object.assign(
        new Error(
          'The table `public.AdminAccountConnection` does not exist in the current database.',
        ),
        { code: "P2021" },
      ),
    );
    const res = await GET();
    // The campaign list itself must still render — only the attach signal is
    // unknown, not the whole listing (that would over-fail-close).
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.unavailable).toBe(false);
    expect(body.campaigns[0].needsAttach).toBeNull();
    // The literal danger this field exists to prevent: collapsing "cannot
    // tell" into "nothing needs attention".
    expect(body.campaigns[0].needsAttach).not.toBe(false);
  });
});
