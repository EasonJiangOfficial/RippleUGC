/**
 * Tests for /api/brand/messaging/[platform]/feedback-channel (brand-only).
 *
 * Coverage:
 *  - AUTHZ: the requireBrandSession error passes through (creator ⇒ 403);
 *    the connection lookup is scoped to the caller's OWN master campaign
 *    (IDOR shape) — request data can never pick another brand's connection.
 *  - GET: unknown platform 400; not-connected → { connected: false, null };
 *    connected → current value.
 *  - PUT: persists { channelId, channelName }; null turns the feature off
 *    (and clears the stale name); invalid bodies 400; not connected 404.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  campaignMessaging: { findFirst: vi.fn(), update: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PUT } from "@/app/api/brand/messaging/[platform]/feedback-channel/route";

const BRAND = "brand-1";

/** Owning brand user fixtures for the setup PRO+ gate (EFFECTIVE_PLAN_SELECT). */
const PLAN_USER = {
  MAX: { plan: "MAX", trialEndsAt: null, stripeSubscriptionId: "sub_max", trialDecisionMade: true },
  ULTRA: { plan: "ULTRA", trialEndsAt: null, stripeSubscriptionId: null, trialDecisionMade: true },
  ADMIN: { plan: "ADMIN", trialEndsAt: null, stripeSubscriptionId: null, trialDecisionMade: true },
  FREE: { plan: "FREE", trialEndsAt: null, stripeSubscriptionId: null, trialDecisionMade: true },
  PRO: { plan: "PRO", trialEndsAt: null, stripeSubscriptionId: "sub_pro", trialDecisionMade: true },
  LITE: { plan: "LITE", trialEndsAt: null, stripeSubscriptionId: "sub_lite", trialDecisionMade: true },
  // Expired trial, undecided, no paid sub → effectivePlan FREE even though the
  // stored column still says MAX. The gate must key off the EFFECTIVE plan.
  TRIAL_LAPSED: {
    plan: "MAX",
    trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  },
  // ACTIVE trial, undecided, no paid sub → effectivePlan MAX (auto-posting,
  // auto-warmup and auto-editing all work), but Auto-feedback via Discord/Slack
  // is not one of the trial's three capabilities (owner, 2026-08-14) and must
  // still be refused — see lib/plan-entitlement.ts#isProTierFeatureEligible.
  TRIAL_ACTIVE: {
    plan: "MAX",
    trialEndsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  },
} as const;

function ctx(platform = "discord") {
  return { params: Promise.resolve({ platform }) };
}

function putReq(body: unknown) {
  return new NextRequest("http://t/api/brand/messaging/discord/feedback-channel", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function getReq() {
  return new NextRequest("http://t/api/brand/messaging/discord/feedback-channel");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue({ brandId: BRAND, error: null });
  mockPrisma.campaignMessaging.findFirst.mockResolvedValue({
    id: "cm-1",
    feedbackChannelId: null,
    feedbackChannelName: null,
  });
  mockPrisma.campaignMessaging.update.mockResolvedValue({});
  // Default owning brand user is MAX so the existing "set channel" paths pass
  // the plan gate; the plan-gate suite overrides this per-case.
  mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.MAX });
});

describe("feedback-channel · authz", () => {
  it("passes the brand-session error through (creator gets 403)", async () => {
    const forbidden = NextResponse.json({ error: "Forbidden" }, { status: 403 });
    mockRequireBrandSession.mockResolvedValue({ brandId: null, error: forbidden });
    const res = await GET(getReq(), ctx());
    expect(res).toBe(forbidden);
    expect(mockPrisma.campaignMessaging.findFirst).not.toHaveBeenCalled();
  });

  it("scopes the connection lookup to the caller's OWN master campaign (IDOR shape)", async () => {
    await GET(getReq(), ctx());
    expect(mockPrisma.campaignMessaging.findFirst).toHaveBeenCalledWith({
      where: { platform: "DISCORD", campaign: { brandId: BRAND, userId: BRAND } },
      select: { id: true, feedbackChannelId: true, feedbackChannelName: true },
    });
  });

  it("rejects an unknown platform with 400", async () => {
    const res = await GET(getReq(), ctx("telegram"));
    expect(res.status).toBe(400);
    const putRes = await PUT(putReq({ channelId: "c-1" }), ctx("telegram"));
    expect(putRes.status).toBe(400);
  });
});

describe("feedback-channel · GET", () => {
  it("answers { connected: false, null } when the platform is not connected", async () => {
    mockPrisma.campaignMessaging.findFirst.mockResolvedValue(null);
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      connected: false,
      feedbackChannelId: null,
      feedbackChannelName: null,
    });
  });

  it("returns the current shared channel when set", async () => {
    mockPrisma.campaignMessaging.findFirst.mockResolvedValue({
      id: "cm-1",
      feedbackChannelId: "chan-9",
      feedbackChannelName: "creator-feedback",
    });
    const res = await GET(getReq(), ctx());
    expect(await res.json()).toEqual({
      connected: true,
      feedbackChannelId: "chan-9",
      feedbackChannelName: "creator-feedback",
    });
  });
});

describe("feedback-channel · PUT", () => {
  it("persists the picked channel id + name on the brand's connection", async () => {
    const res = await PUT(
      putReq({ channelId: "chan-9", channelName: "creator-feedback" }),
      ctx(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      feedbackChannelId: "chan-9",
      feedbackChannelName: "creator-feedback",
    });
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: "chan-9", feedbackChannelName: "creator-feedback" },
    });
  });

  it("channelId: null turns the feature off and clears the stale name", async () => {
    const res = await PUT(
      putReq({ channelId: null, channelName: "stale-name" }),
      ctx("slack"),
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: null, feedbackChannelName: null },
    });
  });

  it("works for the SLACK platform row too", async () => {
    await PUT(putReq({ channelId: "C123", channelName: "feedback" }), ctx("slack"));
    expect(mockPrisma.campaignMessaging.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { platform: "SLACK", campaign: { brandId: BRAND, userId: BRAND } },
      }),
    );
  });

  it("400 when channelId is missing from the body", async () => {
    const res = await PUT(putReq({ channelName: "x" }), ctx());
    expect(res.status).toBe(400);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  it("400 when channelId is an empty/blank string or a non-string", async () => {
    expect((await PUT(putReq({ channelId: "" }), ctx())).status).toBe(400);
    expect((await PUT(putReq({ channelId: "   " }), ctx())).status).toBe(400);
    expect((await PUT(putReq({ channelId: 42 }), ctx())).status).toBe(400);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  it("400 on a malformed JSON body", async () => {
    const req = new NextRequest("http://t/x", { method: "PUT", body: "not json" });
    const res = await PUT(req, ctx());
    expect(res.status).toBe(400);
  });

  it("404 when the platform is not connected yet", async () => {
    mockPrisma.campaignMessaging.findFirst.mockResolvedValue(null);
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(404);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });
});

describe("feedback-channel · plan gate (setup is PRO+)", () => {
  it("resolves the OWNING brand user's plan (brandId), not a session plan", async () => {
    await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: BRAND },
      select: expect.objectContaining({ plan: true, trialEndsAt: true }),
    });
  });

  it("FREE brand ENABLING a channel → 403, row NOT written", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.FREE });
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      // ⬅️ COPY CHANGED 2026-08-15 with the second widening — the message may
      // not keep naming a tier list the gate no longer enforces.
      error:
        "Auto-feedback via Discord & Slack needs a paid plan. Upgrade to access it.",
    });
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  // ── INVERTED 2026-08 ──────────────────────────────────────────────────
  // This case read "PRO brand ENABLING a channel → 403, row NOT written
  // (Max+, not self-serve Pro)". The owner has since directed that PRO and MAX
  // carry the same feature access, so the assertion is inverted rather than
  // deleted: PRO now WRITES the row. Its send-time twin
  // (lib/messaging/__tests__/dispatcher-shared-feedback.test.ts) was inverted
  // in the same commit — a brand that can enable the channel here but gets no
  // messages there is the bug both halves exist to prevent.
  it("PRO brand ENABLING a channel → 200, row written (was 403 until 2026-08)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.PRO });
    const res = await PUT(putReq({ channelId: "chan-9", channelName: "x" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: "chan-9", feedbackChannelName: "x" },
    });
  });

  // ── INVERTED AGAIN 2026-08-15 ─────────────────────────────────────────
  // Was "LITE brand ENABLING a channel → 403, row NOT written", on the
  // reasoning that LITE sits outside PRO_TIER_PLANS by design. The owner moved
  // the line: *"give LITE everything except boosted."* Auto-feedback is a
  // webhook post — pure software, zero credits on any tier, no human — so it
  // falls on the software side of that ruling and the gate moved to
  // `isSoftwareFeatureEligible`. Its send-time twin
  // (lib/messaging/__tests__/dispatcher-shared-feedback.test.ts) was inverted in
  // the same commit; a brand that can enable a channel here but gets no
  // messages there is the exact bug both halves exist to prevent.
  it("LITE brand ENABLING a channel → 200, row written (was 403 until 2026-08-15)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.LITE });
    const res = await PUT(putReq({ channelId: "chan-9", channelName: "x" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: "chan-9", feedbackChannelName: "x" },
    });
  });

  it("a LAPSED MAX trial (stored MAX, effective FREE) → 403, row NOT written", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.TRIAL_LAPSED });
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  it("an ACTIVE trial (stored MAX, effective MAX) → 403, row NOT written — the trial is 5 videos, not the PRO/MAX feature set", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.TRIAL_ACTIVE });
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  it("a missing brand user (no row) → 403, fail closed", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.campaignMessaging.update).not.toHaveBeenCalled();
  });

  it("the gate runs BEFORE the connection lookup — FREE brand on an unconnected platform still 403s (no 404 leak)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.FREE });
    mockPrisma.campaignMessaging.findFirst.mockResolvedValue(null);
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.campaignMessaging.findFirst).not.toHaveBeenCalled();
  });

  it("MAX brand ENABLING a channel → 200, row written", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.MAX });
    const res = await PUT(putReq({ channelId: "chan-9", channelName: "cf" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: "chan-9", feedbackChannelName: "cf" },
    });
  });

  it("ULTRA brand ENABLING a channel → 200", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.ULTRA });
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledTimes(1);
  });

  it("ADMIN brand ENABLING a channel → 200", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.ADMIN });
    const res = await PUT(putReq({ channelId: "chan-9" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledTimes(1);
  });

  it("any plan may UNSET (channelId: null) — the gate never blocks a removal; FREE brand succeeds", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ ...PLAN_USER.FREE });
    mockPrisma.campaignMessaging.findFirst.mockResolvedValue({
      id: "cm-1",
      feedbackChannelId: "was-set",
      feedbackChannelName: "old",
    });
    const res = await PUT(putReq({ channelId: null }), ctx());
    expect(res.status).toBe(200);
    // The removal is not plan-gated — the brand user is never even fetched.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.campaignMessaging.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { feedbackChannelId: null, feedbackChannelName: null },
    });
  });
});
