/**
 * Org-editor pay: skip Ripple mint, track videos per creator, editor-set rates.
 *
 * METHOD (money): skip reads seat/assignment/rates INSIDE the claim
 * transaction. Rates never write EditorEarning. Unique (editorUserId, brandId)
 * makes a retried save one row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  orgChargeProduct,
  orgChargingEnabled,
  parseOrgChargeAmount,
  resolveOrgChargeVideoRate,
  shouldSkipRipplePayForOrgJob,
  listEditorOrgChargeOrgs,
  saveEditorOrgChargeRates,
  saveEditorOrgChargeVideoRate,
} from "@/lib/editor/org-staff-pay";
import {
  claimEditRequest,
  createEditRequest,
} from "@/lib/editor/requests";
import { getEditorEarningsSummary } from "@/lib/editor/earnings";
import { getEditorRequestQueue } from "@/lib/editor/request-queue";

describe("shouldSkipRipplePayForOrgJob", () => {
  it("pays freelance marketplace jobs with no org brand", () => {
    expect(
      shouldSkipRipplePayForOrgJob({
        brandId: null,
        isPlatformOrg: false,
        hasEditorSeat: false,
        hasAssignment: false,
        chargingEnabled: false,
      }),
    ).toBe(false);
  });

  it("pays Ripple platform-pool jobs", () => {
    expect(
      shouldSkipRipplePayForOrgJob({
        brandId: "org_platform",
        isPlatformOrg: true,
        hasEditorSeat: true,
        hasAssignment: true,
        chargingEnabled: true,
      }),
    ).toBe(false);
  });

  it("pays a brand-scoped contractor who has a seat but no assignment and no rates", () => {
    expect(
      shouldSkipRipplePayForOrgJob({
        brandId: "org_a",
        isPlatformOrg: false,
        hasEditorSeat: true,
        hasAssignment: false,
        chargingEnabled: false,
      }),
    ).toBe(false);
  });

  it("skips Ripple pay when the editor is assigned on that org", () => {
    expect(
      shouldSkipRipplePayForOrgJob({
        brandId: "org_a",
        isPlatformOrg: false,
        hasEditorSeat: true,
        hasAssignment: true,
        chargingEnabled: false,
      }),
    ).toBe(true);
  });

  it("skips Ripple pay when the editor turned org charging on", () => {
    expect(
      shouldSkipRipplePayForOrgJob({
        brandId: "org_a",
        isPlatformOrg: false,
        hasEditorSeat: true,
        hasAssignment: false,
        chargingEnabled: true,
      }),
    ).toBe(true);
  });
});

describe("orgChargeProduct", () => {
  it("multiplies videos by cents with integer arithmetic", () => {
    expect(orgChargeProduct(12, 500)).toBe(6000);
    expect(orgChargeProduct(0, 350)).toBe(0);
    expect(orgChargingEnabled(0, 0)).toBe(false);
    expect(orgChargingEnabled(1, 0)).toBe(true);
    expect(orgChargingEnabled(0, 1)).toBe(true);
  });

  it("refuses a non-integer count rather than rounding money", () => {
    expect(() => orgChargeProduct(1.5, 100)).toThrow(/non-negative integer/);
  });
});

describe("resolveOrgChargeVideoRate", () => {
  it("uses the default when there is no override", () => {
    expect(
      resolveOrgChargeVideoRate({
        defaultCreditsCents: 500,
        defaultUsdCents: 4000,
        override: null,
      }),
    ).toEqual({ creditsCents: 500, usdCents: 4000, usesDefault: true });
  });

  it("keeps an override of zero instead of falling back", () => {
    expect(
      resolveOrgChargeVideoRate({
        defaultCreditsCents: 500,
        defaultUsdCents: 4000,
        override: { creditsPerVideoCents: 0, usdCentsPerVideo: 0 },
      }),
    ).toEqual({ creditsCents: 0, usdCents: 0, usesDefault: false });
  });
});

describe("parseOrgChargeAmount", () => {
  it("stores two-decimal credits as cents", () => {
    expect(parseOrgChargeAmount("5.00", "credits")).toEqual({ ok: true, cents: 500 });
    expect(parseOrgChargeAmount("40", "usd")).toEqual({ ok: true, cents: 4000 });
    expect(parseOrgChargeAmount("0", "credits")).toEqual({ ok: true, cents: 0 });
  });

  it("refuses a third decimal place", () => {
    const parsed = parseOrgChargeAmount("5.001", "credits");
    expect(parsed.ok).toBe(false);
  });
});

const CREATOR = "u_creator";
const ORG_A = "org_a";

describe("claim does not mint EditorEarning for an assigned org editor", () => {
  beforeEach(() => {
    fake.reset();
    vi.clearAllMocks();
  });

  it("leaves the editor with a zero Ripple balance after claiming org work", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    await fake.seedCredits(CREATOR, 100);
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({ brandId: ORG_A, editorUserId: "ed_org", creatorUserId: CREATOR });

    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "ref_1",
      brandId: ORG_A,
      title: "A video",
    } as Parameters<typeof createEditRequest>[0]);
    if (!created.ok) throw new Error(`submit failed: ${JSON.stringify(created)}`);
    const claimed = await claimEditRequest(created.editRequestId, "ed_org", ORG_A);
    expect(claimed.ok).toBe(true);

    expect([...fake.editorEarnings.values()]).toHaveLength(0);
    const queue = await getEditorRequestQueue("ed_org", ORG_A);
    expect(queue.claimed.find((row) => row.id === created.editRequestId)?.recordedEditorPayCents).toBeNull();
    const summary = await getEditorEarningsSummary("ed_org", fake.client as never);
    expect(summary.totalCents).toBe(0);
    expect(summary.jobCount).toBe(0);
  });

  it("still mints Ripple pay for a brand-seat contractor with no assignment", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    await fake.seedCredits(CREATOR, 100);
    fake.seedEditor("ed_1", { brandId: ORG_A });

    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "ref_1",
      brandId: ORG_A,
      title: "A video",
    } as Parameters<typeof createEditRequest>[0]);
    if (!created.ok) throw new Error(`submit failed: ${JSON.stringify(created)}`);
    const claimed = await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
    expect(claimed.ok).toBe(true);
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
    expect([...fake.editorEarnings.values()][0].amountCents).toBe(350);
  });

  it("skips Ripple pay when org charging is on even with no assignment", async () => {
    fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    await fake.seedCredits(CREATOR, 100);
    fake.seedEditor("ed_org", { brandId: ORG_A });
    const saved = await saveEditorOrgChargeRates({
      editorUserId: "ed_org",
      brandId: ORG_A,
      creditsPerVideoCents: 500,
      usdCentsPerVideo: 0,
    });
    expect(saved.ok).toBe(true);

    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "ref_1",
      brandId: ORG_A,
      title: "A video",
    } as Parameters<typeof createEditRequest>[0]);
    if (!created.ok) throw new Error(`submit failed: ${JSON.stringify(created)}`);
    const claimed = await claimEditRequest(created.editRequestId, "ed_org", ORG_A);
    expect(claimed.ok).toBe(true);
    expect([...fake.editorEarnings.values()]).toHaveLength(0);
  });
});

describe("listEditorOrgChargeOrgs", () => {
  beforeEach(() => fake.reset());

  it("counts finished videos per creator and multiplies the editor-set rates", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({ brandId: ORG_A, editorUserId: "ed_org", creatorUserId: CREATOR });
    fake.seedOrgChargeSettings({
      editorUserId: "ed_org",
      brandId: ORG_A,
      creditsPerVideoCents: 500,
      usdCentsPerVideo: 4000,
    });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Easy cut",
    });
    fake.seedScheduledPost("p2", new Date("2026-09-02T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Hard cut",
    });
    fake.seedScheduledPost("p3", new Date("2026-09-03T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "EDITING",
    });

    const orgs = await listEditorOrgChargeOrgs("ed_org", fake.client as never);
    expect(orgs).toHaveLength(1);
    expect(orgs[0].orgName).toBe("Acme");
    expect(orgs[0].creators).toHaveLength(1);
    expect(orgs[0].creators[0].creatorName).toBe("Ada");
    expect(orgs[0].creators[0].videosEdited).toBe(2);
    expect(orgs[0].creators[0].creditsCents).toBe(1000);
    expect(orgs[0].creators[0].usdCents).toBe(8000);
    expect(orgs[0].creators[0].creditsLabel).toBe("10.00");
    expect(orgs[0].creators[0].usdLabel).toBe("80.00");
    expect(orgs[0].totals.videosEdited).toBe(2);
    expect(orgs[0].creators[0].videos.map((v) => v.title)).toEqual(["Easy cut", "Hard cut"]);
    expect(orgs[0].creators[0].videos.every((v) => v.usesDefault)).toBe(true);
  });

  it("uses a per-video override instead of multiplying the default", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({ brandId: ORG_A, editorUserId: "ed_org", creatorUserId: CREATOR });
    fake.seedOrgChargeSettings({
      editorUserId: "ed_org",
      brandId: ORG_A,
      creditsPerVideoCents: 500,
      usdCentsPerVideo: 4000,
    });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Easy cut",
    });
    fake.seedScheduledPost("p2", new Date("2026-09-02T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Hard cut",
    });
    const saved = await saveEditorOrgChargeVideoRate({
      editorUserId: "ed_org",
      scheduledPostId: "p1",
      creditsPerVideoCents: 200,
      usdCentsPerVideo: 1000,
    });
    expect(saved.ok).toBe(true);

    const orgs = await listEditorOrgChargeOrgs("ed_org", fake.client as never);
    const videos = orgs[0].creators[0].videos;
    expect(videos[0].title).toBe("Easy cut");
    expect(videos[0].usesDefault).toBe(false);
    expect(videos[0].creditsCents).toBe(200);
    expect(videos[1].usesDefault).toBe(true);
    expect(videos[1].creditsCents).toBe(500);
    expect(orgs[0].creators[0].creditsCents).toBe(700);
    expect(orgs[0].creators[0].usdCents).toBe(5000);
  });

  it("hides the Ripple platform org from organization charging", async () => {
    fake.seedUser({
      id: "org_platform",
      role: "BRAND",
      brandName: "Ripple",
      isPlatformOrg: true,
    });
    fake.seedEditor("ed_inhouse", { brandId: "org_platform" });
    const orgs = await listEditorOrgChargeOrgs("ed_inhouse", fake.client as never);
    expect(orgs).toEqual([]);
  });
});

describe("saveEditorOrgChargeRates", () => {
  beforeEach(() => fake.reset());

  it("refuses a platform org", async () => {
    fake.seedUser({
      id: "org_platform",
      role: "BRAND",
      brandName: "Ripple",
      isPlatformOrg: true,
    });
    fake.seedEditor("ed_inhouse", { brandId: "org_platform" });
    const saved = await saveEditorOrgChargeRates({
      editorUserId: "ed_inhouse",
      brandId: "org_platform",
      creditsPerVideoCents: 100,
      usdCentsPerVideo: 0,
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error("expected refuse");
    expect(saved.status).toBe(400);
  });

  it("refuses an editor with no seat on that org", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedEditor("ed_1");
    const saved = await saveEditorOrgChargeRates({
      editorUserId: "ed_1",
      brandId: ORG_A,
      creditsPerVideoCents: 100,
      usdCentsPerVideo: 0,
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error("expected refuse");
    expect(saved.status).toBe(403);
  });
});

describe("saveEditorOrgChargeVideoRate", () => {
  beforeEach(() => fake.reset());

  it("refuses a video this editor did not finish", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({ brandId: ORG_A, editorUserId: "ed_org", creatorUserId: CREATOR });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_other",
      editorState: "DONE",
    });
    const saved = await saveEditorOrgChargeVideoRate({
      editorUserId: "ed_org",
      scheduledPostId: "p1",
      creditsPerVideoCents: 200,
      usdCentsPerVideo: 1000,
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error("expected refuse");
    expect(saved.status).toBe(403);
  });

  it("clears an override back to the default", async () => {
    fake.seedUser({ id: ORG_A, role: "BRAND", brandName: "Acme", isPlatformOrg: false });
    fake.seedUser({ id: CREATOR, name: "Ada" });
    fake.seedEditor("ed_org", { brandId: ORG_A });
    fake.seedEditorAssignment({ brandId: ORG_A, editorUserId: "ed_org", creatorUserId: CREATOR });
    fake.seedOrgChargeSettings({
      editorUserId: "ed_org",
      brandId: ORG_A,
      creditsPerVideoCents: 500,
      usdCentsPerVideo: 4000,
    });
    fake.seedScheduledPost("p1", new Date("2026-09-01T00:00:00Z"), [], {
      userId: CREATOR,
      editedByUserId: "ed_org",
      editorState: "DONE",
      description: "Easy cut",
    });
    await saveEditorOrgChargeVideoRate({
      editorUserId: "ed_org",
      scheduledPostId: "p1",
      creditsPerVideoCents: 200,
      usdCentsPerVideo: 1000,
    });
    const cleared = await saveEditorOrgChargeVideoRate({
      editorUserId: "ed_org",
      scheduledPostId: "p1",
      clear: true,
    });
    expect(cleared.ok).toBe(true);
    const orgs = await listEditorOrgChargeOrgs("ed_org", fake.client as never);
    expect(orgs[0].creators[0].videos[0].usesDefault).toBe(true);
    expect(orgs[0].creators[0].videos[0].creditsCents).toBe(500);
  });
});
