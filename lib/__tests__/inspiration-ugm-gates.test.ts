/**
 * Every inspiration gate admits a LITE UGM student (owner, 2026-09-30:
 * *"allow students in UGM to have access to inspriatoin library even if theyre
 * on lite"*), refuses a LITE non-member, and admits PRO. One rule
 * (`hasInspirationAccess`), so the API, the playback routes and the
 * `inspirationAvailable` boolean the page / sidebar / agent mirror agree.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, requireSessionMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn(), updateMany: vi.fn() },
    brandMembership: { count: vi.fn() },
  },
  requireSessionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
vi.mock("@/lib/editor/auth", () => ({ userHoldsEditorSeat: vi.fn(async () => false) }));
vi.mock("@/lib/trial-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/trial-gate")>()),
  needsTrialDecision: () => false,
  TRIAL_FREE_POSTS: 5,
}));

import { getPlanStatus, requireInspirationUser } from "@/lib/plan";
import { requireReferenceVideoViewer } from "@/lib/inspiration/reference-video-access";
import { UGM_COMMUNITY_BRAND_ID } from "@/lib/inspiration/ugm-access";

let memberOf: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  memberOf = [];
  requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.campaign.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.brandMembership.count.mockImplementation(
    async ({ where }: { where: { brandId?: string } }) =>
      where.brandId && memberOf.includes(where.brandId) ? 1 : 0,
  );
});

function onPlan(plan: string) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan,
    planExpiresAt: null,
    trialEndsAt: null,
    trialDecisionMade: true,
    stripeSubscriptionId: "sub_real",
  });
}

const COHORTS = [
  { name: "a LITE UGM student", plan: "LITE", ugm: true, allowed: true },
  { name: "a LITE non-UGM user", plan: "LITE", ugm: false, allowed: false },
  { name: "a LITE member of another community", plan: "LITE", ugm: false, other: true, allowed: false },
  { name: "a PRO user", plan: "PRO", ugm: false, allowed: true },
] as const;

describe.each(COHORTS)("$name", (c) => {
  beforeEach(() => {
    onPlan(c.plan);
    if (c.ugm) memberOf = [UGM_COMMUNITY_BRAND_ID];
    if ("other" in c) memberOf = ["some-other-community"];
  });

  it(`requireInspirationUser ${c.allowed ? "admits" : "refuses"}`, async () => {
    const r = await requireInspirationUser();
    expect(r.error?.status ?? null).toBe(c.allowed ? null : 403);
    expect(r.userId).toBe(c.allowed ? "u1" : null);
  });

  it(`requireReferenceVideoViewer ${c.allowed ? "admits" : "refuses"}`, async () => {
    const r = await requireReferenceVideoViewer();
    expect(r.error?.status ?? null).toBe(c.allowed ? null : 403);
  });

  it(`getPlanStatus.inspirationAvailable is ${c.allowed}`, async () => {
    const status = await getPlanStatus("u1");
    expect(status?.inspirationAvailable).toBe(c.allowed);
  });

  it("the research agent stays MAX-only", async () => {
    const status = await getPlanStatus("u1");
    expect(status?.researchAgentAvailable).toBe(false);
  });
});

describe("GET /api/user/profile uses the same rule", () => {
  it("computes inspirationAvailable through hasInspirationAccess", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../../app/api/user/profile/route.ts"),
      "utf8",
    );
    expect(src).toContain("inspirationAvailable: await hasInspirationAccess(");
    expect(src).not.toContain("isInspirationEligible(");
  });
});
