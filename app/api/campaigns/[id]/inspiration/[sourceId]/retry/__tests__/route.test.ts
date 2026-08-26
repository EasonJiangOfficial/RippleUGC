/**
 * Tests for POST /api/campaigns/[id]/inspiration/[sourceId]/retry — coverage
 * round (inspiration-fix FIX 2 was implemented with zero tests; closing that
 * gap here).
 *
 * Focus: auth propagation, tenancy scoping (campaign ownership AND the link
 * belonging to THAT campaign), the 409 nothing-to-retry path, the 10/hr rate
 * limit path, and the success shape (scrapeError/lastScrapedAt cleared,
 * scrape re-queued, mapped source returned).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireSoftwareFeatureUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: (...a: unknown[]) => requireSoftwareFeatureUser(...a),
}));

const checkRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  campaignRefreshLink: { findFirst: vi.fn() },
  publicCreator: { update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const getCampaignInspirationSourceByLinkId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh/inspiration-read", () => ({
  getCampaignInspirationSourceByLinkId: (...a: unknown[]) =>
    getCampaignInspirationSourceByLinkId(...a),
}));

const scrapeAdd = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({ scrapeQueue: { add: (...a: unknown[]) => scrapeAdd(...a) } }));

import { POST } from "@/app/api/campaigns/[id]/inspiration/[sourceId]/retry/route";

const CAMPAIGN_ID = "camp-1";
const SOURCE_ID = "link-1";
const CREATOR_ID = "pc-1";

function params(id = CAMPAIGN_ID, sourceId = SOURCE_ID) {
  return { params: Promise.resolve({ id, sourceId }) };
}

function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/inspiration/${SOURCE_ID}/retry`,
    { method: "POST" },
  );
}

const ERRORED_LINK = {
  id: SOURCE_ID,
  target: {
    publicCreator: {
      id: CREATOR_ID,
      platform: "INSTAGRAM",
      username: "broken_creator",
      scrapeError: "Account is private",
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSoftwareFeatureUser.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  mockPrisma.campaign.findFirst.mockResolvedValue({ id: CAMPAIGN_ID });
  mockPrisma.campaignRefreshLink.findFirst.mockResolvedValue(ERRORED_LINK);
  mockPrisma.publicCreator.update.mockResolvedValue({});
  scrapeAdd.mockResolvedValue({ id: "job-1" });
  getCampaignInspirationSourceByLinkId.mockResolvedValue({
    id: SOURCE_ID,
    username: "broken_creator",
    scrapeError: null,
    lastScrapedAt: null,
  });
});

describe("POST retry — auth propagation", () => {
  it("propagates requireSoftwareFeatureUser's error response as-is (e.g. 401) without touching rate-limit/prisma", async () => {
    requireSoftwareFeatureUser.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(401);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
  });
});

describe("POST retry — 10/hr rate limit path", () => {
  it("checks the rate limit keyed per-user at 10 requests / 3600s, BEFORE any tenancy lookup", async () => {
    await POST(req(), params());

    expect(checkRateLimit).toHaveBeenCalledWith("retry-inspiration-source:u1", {
      maxRequests: 10,
      windowSec: 60 * 60,
    });
  });

  it("429s with a Retry-After header when the limit is exceeded, and never reaches prisma/queue", async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 42 });

    const res = await POST(req(), params());

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    const body = await res.json();
    expect(body.error).toMatch(/too many retries/i);
    expect(mockPrisma.campaign.findFirst).not.toHaveBeenCalled();
    expect(scrapeAdd).not.toHaveBeenCalled();
  });
});

describe("POST retry — tenancy scoping", () => {
  it("404s when the campaign is not owned by the acting user — never reaches the link lookup", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    // Scoped by BOTH id and userId — a campaign owned by someone else must
    // never resolve here (structural tenancy check, not just presence).
    expect(mockPrisma.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: CAMPAIGN_ID, userId: "u1" } }),
    );
    expect(mockPrisma.campaignRefreshLink.findFirst).not.toHaveBeenCalled();
  });

  it("scopes the link lookup to THIS campaign (id + campaignId together) — a sourceId from another campaign 404s", async () => {
    mockPrisma.campaignRefreshLink.findFirst.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Source not found" });
    expect(mockPrisma.campaignRefreshLink.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: SOURCE_ID, campaignId: CAMPAIGN_ID }),
      }),
    );
    expect(mockPrisma.publicCreator.update).not.toHaveBeenCalled();
    expect(scrapeAdd).not.toHaveBeenCalled();
  });

  it("404s when the link resolves but carries no publicCreator (non-PUBLIC_CREATOR target)", async () => {
    mockPrisma.campaignRefreshLink.findFirst.mockResolvedValue({
      id: SOURCE_ID,
      target: { publicCreator: null },
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Source not found" });
  });
});

describe("POST retry — 409 nothing-to-retry", () => {
  it("409s when the source has NO scrapeError — never mutates or enqueues", async () => {
    mockPrisma.campaignRefreshLink.findFirst.mockResolvedValue({
      id: SOURCE_ID,
      target: {
        publicCreator: { id: CREATOR_ID, platform: "INSTAGRAM", username: "healthy", scrapeError: null },
      },
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "This source has no failed fetch to retry",
    });
    expect(mockPrisma.publicCreator.update).not.toHaveBeenCalled();
    expect(scrapeAdd).not.toHaveBeenCalled();
  });
});

describe("POST retry — success shape", () => {
  it("clears scrapeError + lastScrapedAt, re-queues the SAME creator id, and returns { source: mapped }", async () => {
    const res = await POST(req(), params());

    expect(res.status).toBe(200);
    expect(mockPrisma.publicCreator.update).toHaveBeenCalledWith({
      where: { id: CREATOR_ID },
      data: { scrapeError: null, lastScrapedAt: null },
    });
    expect(scrapeAdd).toHaveBeenCalledTimes(1);
    expect(scrapeAdd.mock.calls[0][0]).toBe(`scrape-${CREATOR_ID}`);
    expect(scrapeAdd.mock.calls[0][1]).toEqual({ creatorId: CREATOR_ID });
    expect(getCampaignInspirationSourceByLinkId).toHaveBeenCalledWith(SOURCE_ID, CAMPAIGN_ID);
    const body = await res.json();
    expect(body).toEqual({
      source: { id: SOURCE_ID, username: "broken_creator", scrapeError: null, lastScrapedAt: null },
    });
  });

  it("500s if the mapped source can't be re-loaded after a successful enqueue (defensive)", async () => {
    getCampaignInspirationSourceByLinkId.mockResolvedValue(null);

    const res = await POST(req(), params());

    expect(res.status).toBe(500);
    // The mutation + enqueue had already committed — this is a read-back
    // failure, not a rollback signal.
    expect(mockPrisma.publicCreator.update).toHaveBeenCalledTimes(1);
    expect(scrapeAdd).toHaveBeenCalledTimes(1);
  });
});
