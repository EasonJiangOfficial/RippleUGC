/**
 * `/api/campaigns/boosted-picker` — the route's WIRING and, most load-bearing,
 * its SERVER-AUTHORITATIVE refusal of a selection beyond the real allowance.
 *
 * The entitlement math itself (`boostedCampaignEntitlement`,
 * `TRIAL_BOOSTED_CAMPAIGN_CAP`) is NOT mocked here — it is PURE, so exercising
 * it for real is cheap and proves the route reads the SAME arithmetic every
 * other boosted-campaign surface does, rather than re-deriving a count of its
 * own that could drift.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireCreatorWithPlanMock = vi.fn();
const boostCampaignMock = vi.fn();
const findManyMock = vi.fn();

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => requireCreatorWithPlanMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findMany: (...a: unknown[]) => findManyMock(...a) } },
}));

vi.mock("@/lib/plan/boosted-campaign-billing", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/plan/boosted-campaign-billing")
  >("@/lib/plan/boosted-campaign-billing");
  return {
    ...actual,
    boostCampaign: (...a: unknown[]) => boostCampaignMock(...a),
  };
});

import { NextRequest } from "next/server";

import { GET, POST } from "../route";

const asSession = (plan: string, creditMetered = true) => ({
  userId: "u1",
  plan,
  creditMetered,
  error: null,
});

const postReq = (body: unknown) =>
  new NextRequest("http://localhost/api/campaigns/boosted-picker", {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET — what the picker shows", () => {
  it("returns the real entitlement and the creator's own live campaigns", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX"));
    findManyMock.mockResolvedValue([
      { id: "c1", name: "A", color: "#111", fulfilment: "NORMAL" },
      { id: "c2", name: "B", color: "#222", fulfilment: "BOOSTED" },
    ]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      available: true,
      eligible: true,
      entitledCount: 3,
      campaigns: [
        { id: "c1", boosted: false },
        { id: "c2", boosted: true },
      ],
    });
  });

  it("⛔ a TRIAL account (creditMetered: false) is offered the CAPPED count, never the raw MAX 3", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX", false));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect((await res.json()).entitledCount).toBe(1);
  });

  it("LITE gets entitledCount 0 and eligible: false — no dead-end button", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("LITE"));
    findManyMock.mockResolvedValue([]);

    const res = await GET();

    expect(await res.json()).toMatchObject({ eligible: false, entitledCount: 0 });
  });

  it("reports `available: false` when the fulfilment column is not deployed, never 500s", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    findManyMock.mockRejectedValue(
      Object.assign(new Error("column Campaign.fulfilment does not exist"), { code: "P2022" }),
    );

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: false });
  });
});

describe("POST — server-authoritative selection", () => {
  it("⛔ refuses a selection larger than the REAL allowance, regardless of what the client sent", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ entitledCount: 1 });
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });

  it("selecting WITHIN the allowance charges nothing — routes through boostCampaign for each id", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX")); // 3 included
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      entitledCount: 3,
      results: [
        { campaignId: "c1", ok: true },
        { campaignId: "c2", ok: true },
      ],
    });
    expect(boostCampaignMock).toHaveBeenCalledTimes(2);
    expect(boostCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", plan: "MAX", campaignId: "c1" }),
    );
  });

  it("an empty selection (skip) is always valid and calls boostCampaign for nobody", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));

    const res = await POST(postReq({ boostIds: [] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, results: [] });
    expect(boostCampaignMock).not.toHaveBeenCalled();
  });

  it("⛔ a TRIAL account is capped at 1, never 3, on the WRITE path too", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX", false));

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ entitledCount: 1 });
  });

  it("a duplicate id in the selection is deduped before counting against the allowance", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO")); // 1 included
    boostCampaignMock.mockResolvedValue({ ok: true, chargedCredits: 0 });

    const res = await POST(postReq({ boostIds: ["c1", "c1"] }));

    expect(res.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(1);
  });

  it("re-submitting the SAME selection twice does not double-apply — boostCampaign's own idempotency covers it, this route adds nothing on top", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));
    boostCampaignMock.mockResolvedValue({ ok: true, alreadyBoosted: true, chargedCredits: 0 });

    const first = await POST(postReq({ boostIds: ["c1"] }));
    const second = await POST(postReq({ boostIds: ["c1"] }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(boostCampaignMock).toHaveBeenCalledTimes(2); // once per request — dedup is boostCampaign's job, not this route's
  });

  it("a per-campaign refusal (e.g. archived) is reported per id, not as a whole-request failure", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("MAX"));
    boostCampaignMock
      .mockResolvedValueOnce({ ok: true, chargedCredits: 0 })
      .mockResolvedValueOnce({ ok: false, reason: "ARCHIVED", message: "archived" });

    const res = await POST(postReq({ boostIds: ["c1", "c2"] }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      results: [
        { campaignId: "c1", ok: true },
        { campaignId: "c2", ok: false, reason: "ARCHIVED" },
      ],
    });
  });

  it("rejects a malformed body with a 400, never a 500", async () => {
    requireCreatorWithPlanMock.mockResolvedValue(asSession("PRO"));

    const res = await POST(postReq({ boostIds: "not-an-array" }));

    expect(res.status).toBe(400);
  });
});
