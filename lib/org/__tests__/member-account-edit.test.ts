/**
 * coachActiveDeals — the deals a community coach may link a student's
 * accounts to: the source of the payload's `activeDeals` (the coach's deal
 * chips and deal panels; owner, 2026-11-04: "just have their ugc deals show
 * up").
 *
 * Real: lib/org/member-account-edit.ts, lib/sync/campaign-pay-snapshot.ts's
 * override lookup and lib/pay-overrides.ts, against coach-world (which
 * evaluates the where it is handed and throws on any key it does not know).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/lib/org/__tests__/coach-world")).mockPrisma }));

import { coachActiveDeals, coachArchivedBrandDeals } from "@/lib/org/member-account-edit";
import { COACH_DEAL_SELECT } from "@/lib/org/member-deal-edit";
import { fakeAccount, fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

const GATE = { orgId: "org-c", orgKind: "COMMUNITY" as const };
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  world.deals = [
    fakeDeal({ id: "d-own", name: "Glow", paymentPerVideo: 10 }),
    // A standalone replica: no brand, the coach edits it.
    fakeDeal({ id: "d-replica", name: "Lift Off", masterCampaignId: "m-open" }),
    // A joined brand-sponsored deal.
    fakeDeal({ id: "d-brand", name: "Acme", brandId: "org-b", masterCampaignId: "m-acme", paymentPerVideo: 25, basePayMinViews: 1000 }),
    // The brand's master row itself (another user's, and a master).
    fakeDeal({ id: "m-acme", userId: "org-b", name: "Acme", brandId: "org-b", isMaster: true, paymentPerVideo: 25 }),
    // The community's own program row, and another community's.
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c", masterCampaignId: "m-ugm" }),
    fakeDeal({ id: "d-program-2", name: "Other Program", brandId: "org-c2" }),
    // A master the student owns, and an archived deal.
    fakeDeal({ id: "d-master", name: "Own Master", isMaster: true }),
    fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-30T00:00:00Z") }),
    // Another student's deal.
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs" }),
  ];
});

describe("coachActiveDeals", () => {
  it("reads named columns only: the editable terms, the version, brandId and masterCampaignId", async () => {
    await coachActiveDeals(GATE, "creator-1", []);
    const { select } = mockPrisma.campaign.findMany.mock.calls[0][0] as { select: Record<string, unknown> };
    expect(select).toEqual({ ...COACH_DEAL_SELECT, brandId: true, masterCampaignId: true });
    // No brand-private column and no relation.
    for (const key of ["notes", "budgetCap", "brand", "brandContactNote", "fulfilment", "user"]) {
      expect(select, key).not.toHaveProperty(key);
    }
  });

  it("this student's active non-master deals, by name: never a community's program row, a master, an archived or another student's deal", async () => {
    const rows = await coachActiveDeals(GATE, "creator-1", []);
    // coach-world does not sort: the order is the orderBy asserted below.
    expect(ids(rows).sort()).toEqual(["d-brand", "d-own", "d-replica"]);
    const { where, orderBy } = mockPrisma.campaign.findMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      orderBy: unknown;
    };
    expect(where).toEqual({
      userId: "creator-1",
      isMaster: false,
      archivedAt: null,
      NOT: [{ brand: { is: { orgType: "COMMUNITY" } } }],
    });
    expect(orderBy).toEqual({ name: "asc" });
  });

  it("editable: a deal with no brand; brandSponsored: a brand's deal", async () => {
    const rows = await coachActiveDeals(GATE, "creator-1", []);
    const flags = Object.fromEntries(rows.map((r) => [r.id, [r.editable, r.brandSponsored]]));
    expect(flags).toEqual({ "d-own": [true, false], "d-replica": [true, false], "d-brand": [false, true] });
    // The wire shape: the terms, never the scoping columns.
    expect(rows[0]).not.toHaveProperty("brandId");
    expect(rows[0]).not.toHaveProperty("masterCampaignId");
  });

  it("accountCount: the accounts it is handed, per deal", async () => {
    const rows = await coachActiveDeals(GATE, "creator-1", [
      { campaignId: "d-own" },
      { campaignId: "d-own" },
      { campaignId: "d-brand" },
      { campaignId: null },
      { campaignId: "d-archived" },
    ]);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.accountCount]))).toEqual({ "d-own": 2, "d-brand": 1, "d-replica": 0 });
  });

  it("a brand's deal shows the pay THIS creator is paid on: their override, resolved per field", async () => {
    world.overrides = [
      { id: "o1", creatorId: "creator-1", campaignId: "m-acme", createdAt: new Date("2026-10-01T00:00:00Z"), paymentPerVideo: 40, basePayMinViews: null },
      // Another creator's override never applies.
      { id: "o2", creatorId: "creator-2", campaignId: "m-acme", createdAt: new Date("2026-09-01T00:00:00Z"), paymentPerVideo: 99, basePayMinViews: 5 },
    ];
    const rows = await coachActiveDeals(GATE, "creator-1", []);
    const acme = rows.find((r) => r.id === "d-brand")!;
    // Overridden: 40, not the replica's 25. Not overridden (null): the replica's 1000.
    expect(acme.paymentPerVideo).toBe(40);
    expect(acme.basePayMinViews).toBe(1000);
    // A personal deal has no override: its own rates.
    expect(rows.find((r) => r.id === "d-own")!.paymentPerVideo).toBe(10);
    // Only the resolved values: no override row rides along.
    expect(acme).not.toHaveProperty("creatorId");
  });

  it("no override: the brand deal's own rates", async () => {
    const rows = await coachActiveDeals(GATE, "creator-1", []);
    expect(rows.find((r) => r.id === "d-brand")!.paymentPerVideo).toBe(25);
  });

  it("only a COMMUNITY gate reads anything", async () => {
    expect(await coachActiveDeals({ orgId: "org-b", orgKind: "BRAND" }, "creator-1", [])).toEqual([]);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });
});

describe("coachArchivedBrandDeals", () => {
  it("only this student's ARCHIVED brand deals that still hold one of their live accounts", async () => {
    const archived = new Date("2026-10-30T00:00:00Z");
    world.deals.push(
      fakeDeal({ id: "d-brand-old", name: "Fall Brand Push", brandId: "org-b", archivedAt: archived }),
      // An archived brand deal with no account of theirs, or only a gone one.
      fakeDeal({ id: "d-brand-empty", name: "Empty", brandId: "org-b", archivedAt: archived }),
      fakeDeal({ id: "d-brand-gone", name: "Gone", brandId: "org-b", archivedAt: archived }),
      fakeDeal({ id: "d-program-old", name: "Old Program", brandId: "org-c", archivedAt: archived }),
      fakeDeal({ id: "d-master-old", name: "Old Master", brandId: "org-b", isMaster: true, archivedAt: archived }),
      fakeDeal({ id: "d-brand-other", userId: "creator-2", name: "Theirs", brandId: "org-b", archivedAt: archived }),
    );
    world.accounts = [
      fakeAccount({ id: "a-fall", campaignId: "d-brand-old" }),
      fakeAccount({ id: "a-gone", campaignId: "d-brand-gone", disconnectedAt: archived }),
      fakeAccount({ id: "a-partner", campaignId: "d-brand-empty", provider: "PARTNER", accessToken: "" }),
      fakeAccount({ id: "a-program", campaignId: "d-program-old" }),
      fakeAccount({ id: "a-master", campaignId: "d-master-old" }),
      fakeAccount({ id: "a-theirs", userId: "creator-2", campaignId: "d-brand-other" }),
      fakeAccount({ id: "a-personal", campaignId: "d-archived" }),
    ];
    // d-archived (personal, archived) and d-brand (active) are in the world already.
    const rows = await coachArchivedBrandDeals(GATE, "creator-1");
    expect(rows).toEqual([{ id: "d-brand-old", name: "Fall Brand Push" }]);
    const { select } = mockPrisma.campaign.findMany.mock.calls[0][0] as { select: Record<string, unknown> };
    expect(select).toEqual({ id: true, name: true });
  });

  it("only a COMMUNITY gate reads anything", async () => {
    expect(await coachArchivedBrandDeals({ orgId: "org-b", orgKind: "BRAND" }, "creator-1")).toEqual([]);
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
