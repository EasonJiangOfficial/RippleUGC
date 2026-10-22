/**
 * boosted-rail-01 — POST /api/campaigns/boosted-picker under an admin act-as.
 *
 * SPEC CHANGE (owner 2026-10-21, verbatim): "prevent peopel from using boosted
 * or making boosted campaigns". The finding was that the picker could flip a
 * creator's deal to BOOSTED under act-as. The picker is retired: every caller,
 * impersonating or not, gets 410 BOOSTED_RETIRED and boostCampaign is never
 * reached. This asserts the refusal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockGuard = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () =>
    NextResponse.json({ error: "impersonating" }, { status: 403 }),
  ),
);
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => mockGuard() }));
const mockBoostCampaign = vi.hoisted(() => vi.fn(async (_arg: unknown) => ({ ok: true, campaignId: "c1" })));
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  isBoostedBillingUnavailable: () => false,
}));

const route = await import("@/app/api/campaigns/boosted-picker/route");

beforeEach(() => vi.clearAllMocks());

describe("boosted-rail-01: the picker refuses everyone, act-as included", () => {
  it.each([true, false])("impersonating=%s → 410 and never calls boostCampaign", async (impersonating) => {
    mockGuard.mockResolvedValue(impersonating ? NextResponse.json({ error: "impersonating" }, { status: 403 }) : null);
    const req = new NextRequest("http://localhost/api/campaigns/boosted-picker", {
      method: "POST",
      body: JSON.stringify({ boostIds: ["c1"] }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.POST(req);
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ code: "BOOSTED_RETIRED", error: "Boosted posting has ended" });
    expect(mockBoostCampaign).not.toHaveBeenCalled();
  });
});
