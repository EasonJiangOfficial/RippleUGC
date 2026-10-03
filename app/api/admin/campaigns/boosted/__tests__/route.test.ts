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
const connectedAccountFindMany = vi.hoisted(() => vi.fn());
const swelloAccountMappingFindMany = vi.hoisted(() => vi.fn());
const swelloCreatorMappingFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    adminAccountConnection: {
      findMany: (...a: unknown[]) => adminAccountConnectionFindMany(...a),
    },
    connectedAccount: { findMany: (...a: unknown[]) => connectedAccountFindMany(...a) },
    swelloAccountMapping: { findMany: (...a: unknown[]) => swelloAccountMappingFindMany(...a) },
    swelloCreatorMapping: { findMany: (...a: unknown[]) => swelloCreatorMappingFindMany(...a) },
  },
}));

import { GET } from "@/app/api/admin/campaigns/boosted/route";

beforeEach(() => {
  vi.resetAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  // Default: the table IS deployed and no campaign has a live attach —
  // matches the happy-path fixtures' expectations unless a test overrides it.
  adminAccountConnectionFindMany.mockResolvedValue([]);
  connectedAccountFindMany.mockResolvedValue([]);
  swelloAccountMappingFindMany.mockResolvedValue([]);
  swelloCreatorMappingFindMany.mockResolvedValue([]);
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
        boosted: true,
        hasLivePartnerAccount: false,
        hasAdminBinding: false,
        needsAttach: true,
        // `archived` added 2026-09-06 (owner ruling): the list now includes
        // archived boosted deals, so every row has to say which it is.
        archived: false,
        swelloSetup: null,
      },
      {
        id: "c2",
        name: "No-name owner",
        ownerLabel: "anon@x.com",
        ownerEmail: "anon@x.com",
        boosted: true,
        hasLivePartnerAccount: false,
        hasAdminBinding: false,
        needsAttach: true,
        archived: false,
        swelloSetup: null,
      },
    ]);
  });
});

describe("existing links on deals that are no longer boosted", () => {
  it("lists live admin bindings on NORMAL deals for review, without marking them as needing an attach", async () => {
    campaignFindMany
      .mockResolvedValueOnce([{ id: "boosted", name: "Boosted", archivedAt: null, user: { name: "A", email: "a@x.com" } }])
      .mockResolvedValueOnce([{ id: "normal", name: "Normal", archivedAt: null, user: { name: "B", email: "b@x.com" } }]);
    adminAccountConnectionFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    const body = await (await GET()).json();
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["boosted", "normal"]);
    expect(body.campaigns[1]).toMatchObject({ boosted: false, needsAttach: false, archived: false });
    expect(campaignFindMany.mock.calls[1][0].where).toMatchObject({ id: { in: ["normal"] }, fulfilment: "NORMAL" });
    expect(adminAccountConnectionFindMany.mock.calls[0][0].where).toEqual({ detachedAt: null });
  });

  it("includes a live PARTNER account without an audit row and deduplicates both sources", async () => {
    campaignFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "normal", name: "Normal", archivedAt: null, user: { name: "B", email: "b@x.com" } },
    ]);
    connectedAccountFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    adminAccountConnectionFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    const body = await (await GET()).json();
    expect(body.campaigns).toHaveLength(1);
    expect(body.campaigns[0]).toMatchObject({ id: "normal", boosted: false, hasLivePartnerAccount: true, hasAdminBinding: true });
    expect(connectedAccountFindMany.mock.calls[0][0].where).toMatchObject({ provider: "PARTNER", disconnectedAt: null, campaignId: { not: null } });
  });

  it("includes a partner-only link when the audit table has no row", async () => {
    campaignFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "normal", name: "Normal", archivedAt: null, user: { name: "B", email: "b@x.com" } },
    ]);
    connectedAccountFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    const body = await (await GET()).json();
    expect(body.campaigns).toHaveLength(1);
    expect(body.campaigns[0]).toMatchObject({ id: "normal", boosted: false, hasLivePartnerAccount: true, hasAdminBinding: false });
  });

  it("keeps Boosted rows visible and reports an error if the review query fails", async () => {
    campaignFindMany.mockResolvedValueOnce([
      { id: "boosted", name: "Boosted", archivedAt: null, user: { name: "A", email: "a@x.com" } },
    ]).mockRejectedValueOnce(new Error("read failed"));
    connectedAccountFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    const body = await (await GET()).json();
    expect(body.unavailable).toBe(false);
    expect(body.linksUnavailable).toBe(true);
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["boosted"]);
  });

  it("keeps the Boosted cap separate from old NORMAL links and reports truncation", async () => {
    const boosted = Array.from({ length: 501 }, (_, index) => ({
      id: `boosted-${index}`, name: `Boosted ${index}`, archivedAt: null,
      user: { name: "A", email: "a@x.com" },
    }));
    campaignFindMany.mockResolvedValueOnce(boosted).mockResolvedValueOnce([
      { id: "normal", name: "Normal", archivedAt: null, user: { name: "B", email: "b@x.com" } },
    ]);
    connectedAccountFindMany.mockResolvedValue([{ campaignId: "normal" }]);
    const body = await (await GET()).json();
    expect(body.truncated).toBe(true);
    expect(body.campaigns.filter((c: { boosted: boolean }) => c.boosted)).toHaveLength(500);
    expect(body.campaigns.find((c: { id: string }) => c.id === "normal")).toMatchObject({ boosted: false });
  });

  it("does not list a NORMAL deal if its binding was detached", async () => {
    campaignFindMany.mockResolvedValue([]);
    adminAccountConnectionFindMany.mockResolvedValue([]);
    const body = await (await GET()).json();
    expect(body.campaigns).toEqual([]);
    expect(campaignFindMany).toHaveBeenCalledTimes(1);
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

describe("swelloSetup — a live Boosted deal whose partner accounts cannot post yet", () => {
  it("names the missing step per deal: creator link first, then account adoption", async () => {
    campaignFindMany.mockResolvedValue([
      { id: "no-link", name: "A", archivedAt: null, user: { name: null, email: "a@x.com" } },
      { id: "unadopted", name: "B", archivedAt: null, user: { name: null, email: "b@x.com" } },
      { id: "ready", name: "C", archivedAt: null, user: { name: null, email: "c@x.com" } },
      { id: "no-accounts", name: "D", archivedAt: null, user: { name: null, email: "d@x.com" } },
      { id: "archived", name: "E", archivedAt: new Date(), user: { name: null, email: "e@x.com" } },
    ]);
    connectedAccountFindMany.mockResolvedValue([
      { id: "a1", campaignId: "no-link" }, { id: "b1", campaignId: "unadopted" }, { id: "c1", campaignId: "ready" }, { id: "e1", campaignId: "archived" },
    ]);
    swelloAccountMappingFindMany.mockResolvedValue([{ connectedAccountId: "c1", schedulable: true }]);
    swelloCreatorMappingFindMany.mockResolvedValue([{ campaignId: "unadopted" }, { campaignId: "ready" }]);
    const body = await (await GET()).json();
    const setup = Object.fromEntries(body.campaigns.map((c: { id: string; swelloSetup: unknown }) => [c.id, c.swelloSetup]));
    expect(setup).toEqual({ "no-link": "needs_creator_link", unadopted: "needs_adoption", ready: null, "no-accounts": null, archived: null });
    expect(swelloCreatorMappingFindMany.mock.calls[0][0].where).toMatchObject({ revokedAt: null });
  });
  it("a failed mapping read leaves the list up and the setup state unknown", async () => {
    campaignFindMany.mockResolvedValue([{ id: "no-link", name: "A", archivedAt: null, user: { name: null, email: "a@x.com" } }]);
    connectedAccountFindMany.mockResolvedValue([{ id: "a1", campaignId: "no-link" }]);
    swelloAccountMappingFindMany.mockRejectedValue(new Error("down"));
    const body = await (await GET()).json();
    expect(body.unavailable).toBe(false);
    expect(body.campaigns[0].swelloSetup).toBeNull();
  });
});
