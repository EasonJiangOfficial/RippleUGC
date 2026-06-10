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
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PUT } from "@/app/api/brand/messaging/[platform]/feedback-channel/route";

const BRAND = "brand-1";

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
