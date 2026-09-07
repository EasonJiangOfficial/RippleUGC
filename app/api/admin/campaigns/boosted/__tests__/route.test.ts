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
        // `archived` added 2026-09-06 (owner ruling): the list now includes
        // archived boosted deals, so every row has to say which it is.
        archived: false,
      },
      {
        id: "c2",
        name: "No-name owner",
        ownerLabel: "anon@x.com",
        ownerEmail: "anon@x.com",
        needsAttach: true,
        archived: false,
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

/**
 * ⛳ RULING 2, owner 2026-09-06: the admin list must still SHOW archived boosted
 * UGC deals. Archiving hides a deal from its creator; it does not hand back the
 * partner-run handles staff still own, so a deal that vanishes from this screen
 * is an account nobody remembers to detach.
 *
 * ⛔ AND THE MONEY HALF MUST NOT MOVE WITH IT. `BOOSTED_CAMPAIGN_WHERE` still
 * carries `archivedAt: null` for billing and entitlement (ruling 1); this list
 * reads the SEPARATE `BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE`. Both are asserted here
 * so a future edit cannot collapse them back into one.
 */
describe("archived boosted deals stay visible (owner ruling 2026-09-06)", () => {
  it("the list query does NOT filter on archivedAt — an archived deal is returned", async () => {
    campaignFindMany.mockResolvedValue([
      {
        id: "c_live",
        name: "Live push",
        archivedAt: null,
        user: { name: "Jamie", email: "jamie@x.com" },
      },
      {
        id: "c_arch",
        name: "Archived push",
        archivedAt: new Date("2026-09-01T00:00:00Z"),
        user: { name: "Robin", email: "robin@x.com" },
      },
    ]);
    const body = await (await GET()).json();

    // The predicate the route handed Prisma must not exclude archived rows.
    const where = campaignFindMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty("archivedAt");
    expect(where).toMatchObject({ fulfilment: "BOOSTED" });

    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["c_live", "c_arch"]);
    expect(body.campaigns[0].archived).toBe(false);
    expect(body.campaigns[1].archived).toBe(true);
  });

  it("archived rows sort LAST so they are never mistaken for the live set", async () => {
    // Name order (the database `orderBy`) would put "Archived push" first.
    campaignFindMany.mockResolvedValue([
      {
        id: "c_arch",
        name: "Archived push",
        archivedAt: new Date("2026-09-01T00:00:00Z"),
        user: { name: "Robin", email: "robin@x.com" },
      },
      {
        id: "c_live",
        name: "Live push",
        archivedAt: null,
        user: { name: "Jamie", email: "jamie@x.com" },
      },
    ]);
    const body = await (await GET()).json();
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["c_live", "c_arch"]);
  });

  it("⛔ the MONEY predicate is untouched: it still excludes archived deals", async () => {
    const { BOOSTED_CAMPAIGN_WHERE, BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE } = await import(
      "@/lib/plan/boosted-campaigns"
    );
    // Billing/entitlement: archived is OUT (owner: "they shouldn't be charged
    // and it should not count against the included boosted campaigns").
    expect(BOOSTED_CAMPAIGN_WHERE).toEqual({ fulfilment: "BOOSTED", archivedAt: null });
    // Admin visibility: archived is IN. Two predicates, and they must differ on
    // exactly this key — identical fragments would mean one of them is wrong.
    expect(BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE).toEqual({ fulfilment: "BOOSTED" });
    expect(BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE).not.toHaveProperty("archivedAt");
    expect(Object.isFrozen(BOOSTED_CAMPAIGN_ADMIN_LIST_WHERE)).toBe(true);
  });
});
