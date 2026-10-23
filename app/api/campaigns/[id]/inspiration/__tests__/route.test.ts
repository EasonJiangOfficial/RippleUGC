/**
 * Tests for POST /api/campaigns/[id]/inspiration — the manual-add flow.
 *
 * Focus: gate follow-up (b) — identity is resolved FIRST (target-first, then a
 * case-insensitive adopt), and the on-demand scrape + niche stamp + link all
 * operate on the ADOPTED row. The old code created/looked up the exact-lowercase
 * row and scraped it BEFORE linking, so when a legacy mixed-case target already
 * owned the handle the fresh lowercase fork was scraped for nothing (wasted
 * RapidAPI call) and the visible source pointed at a stale row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSoftwareFeatureUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: (...a: unknown[]) => requireSoftwareFeatureUser(...a) }));

vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const checkRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => checkRateLimit(...a) }));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  publicCreator: { update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const resolvePublicCreatorIdentity = vi.hoisted(() => vi.fn());
const findCampaignLinkByPublicCreator = vi.hoisted(() => vi.fn());
const linkPublicCreatorToCampaign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh/targets", () => ({
  resolvePublicCreatorIdentity: (...a: unknown[]) => resolvePublicCreatorIdentity(...a),
  findCampaignLinkByPublicCreator: (...a: unknown[]) => findCampaignLinkByPublicCreator(...a),
  linkPublicCreatorToCampaign: (...a: unknown[]) => linkPublicCreatorToCampaign(...a),
}));

const stampInspirationCreatorNicheFromCampaign = vi.hoisted(() => vi.fn());
const resolveCampaignNicheId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampInspirationCreatorNicheFromCampaign: (...a: unknown[]) =>
    stampInspirationCreatorNicheFromCampaign(...a),
  resolveCampaignNicheId: (...a: unknown[]) => resolveCampaignNicheId(...a),
}));

const getCampaignInspirationSourceByLinkId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh/inspiration-read", () => ({
  getCampaignInspirationSourceByLinkId: (...a: unknown[]) =>
    getCampaignInspirationSourceByLinkId(...a),
  listCampaignInspirationSources: vi.fn(),
}));

const scrapeAdd = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({ scrapeQueue: { add: (...a: unknown[]) => scrapeAdd(...a) } }));

import { POST } from "@/app/api/campaigns/[id]/inspiration/route";

const CAMPAIGN_ID = "camp-1";

function params(id = CAMPAIGN_ID) {
  return { params: Promise.resolve({ id }) };
}

function req(body: unknown) {
  return new NextRequest("http://localhost/api/campaigns/camp-1/inspiration", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

// The row every existing link for the handle renders through — mixed-case,
// pre-scraped, error-free (the identity resolvePublicCreatorIdentity adopts).
const ADOPTED = {
  id: "pc-mixed",
  platform: "INSTAGRAM",
  username: "Beschy_Phrasly",
  lastScrapedAt: new Date("2026-01-01"),
  scrapeError: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSoftwareFeatureUser.mockResolvedValue({ userId: "u1", error: null });
  checkRateLimit.mockResolvedValue({ allowed: true });
  mockPrisma.campaign.findFirst.mockResolvedValue({ id: CAMPAIGN_ID });
  mockPrisma.publicCreator.update.mockResolvedValue({});
  resolvePublicCreatorIdentity.mockResolvedValue({ creator: ADOPTED, created: false });
  findCampaignLinkByPublicCreator.mockResolvedValue(null);
  linkPublicCreatorToCampaign.mockResolvedValue("link-1");
  stampInspirationCreatorNicheFromCampaign.mockResolvedValue(undefined);
  getCampaignInspirationSourceByLinkId.mockResolvedValue({ id: "link-1", username: "Beschy_Phrasly" });
});

describe("POST inspiration — identity resolved first, scrape hits the adopted row", () => {
  it("resolves the normalized handle then scrapes exactly the adopted row once", async () => {
    // A brand-new-looking add: adopted row has never been scraped.
    resolvePublicCreatorIdentity.mockResolvedValue({
      creator: { ...ADOPTED, lastScrapedAt: null, scrapeError: null },
      created: false,
    });

    const res = await POST(req({ username: "@Beschy_Phrasly", platform: "INSTAGRAM" }), params());

    expect(res.status).toBe(201);
    // Identity resolved BEFORE any scrape, on the normalized (lowercased) handle.
    expect(resolvePublicCreatorIdentity).toHaveBeenCalledWith("INSTAGRAM", "beschy_phrasly");
    // Scrape targets the ADOPTED row id — exactly once — not a lowercase fork.
    expect(scrapeAdd).toHaveBeenCalledTimes(1);
    expect(scrapeAdd.mock.calls[0][0]).toBe("scrape-pc-mixed");
    expect(scrapeAdd.mock.calls[0][1]).toEqual({ creatorId: "pc-mixed" });
    // Link + niche stamp both use the adopted identity.
    expect(linkPublicCreatorToCampaign).toHaveBeenCalledWith({
      campaignId: CAMPAIGN_ID,
      publicCreatorId: "pc-mixed",
      platform: "INSTAGRAM",
      username: "beschy_phrasly",
      origin: "MANUAL",
    });
    expect(stampInspirationCreatorNicheFromCampaign).toHaveBeenCalledWith(CAMPAIGN_ID, "pc-mixed");
  });

  it("does NOT scrape when the adopted row is already scraped and error-free (no wasted scrape)", async () => {
    // Default ADOPTED: lastScrapedAt set, scrapeError null, created false.
    const res = await POST(req({ username: "beschy_phrasly", platform: "INSTAGRAM" }), params());

    expect(res.status).toBe(201);
    expect(resolvePublicCreatorIdentity).toHaveBeenCalledWith("INSTAGRAM", "beschy_phrasly");
    // The adopted row already has scrape history — re-scraping it would waste a
    // RapidAPI call; the fix respects the ADOPTED row's freshness, not a fork's.
    expect(scrapeAdd).not.toHaveBeenCalled();
    expect(linkPublicCreatorToCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ publicCreatorId: "pc-mixed", origin: "MANUAL" }),
    );
  });

  it("re-scrapes the ADOPTED row (clearing its scrapeError) when its last scrape FAILED", async () => {
    resolvePublicCreatorIdentity.mockResolvedValue({
      creator: { ...ADOPTED, lastScrapedAt: new Date(), scrapeError: "boom" },
      created: false,
    });

    const res = await POST(req({ username: "beschy_phrasly", platform: "INSTAGRAM" }), params());

    expect(res.status).toBe(201);
    // scrapeError cleared on the ADOPTED row (not a forked lowercase row)…
    expect(mockPrisma.publicCreator.update).toHaveBeenCalledWith({
      where: { id: "pc-mixed" },
      data: { scrapeError: null },
    });
    // …and the re-scrape is enqueued for the adopted id.
    expect(scrapeAdd).toHaveBeenCalledTimes(1);
    expect(scrapeAdd.mock.calls[0][1]).toEqual({ creatorId: "pc-mixed" });
  });

  it("409s on a duplicate of the RESOLVED identity — never scrapes or links", async () => {
    // The campaign already tracks the adopted identity (link resolves through
    // the shared target to pc-mixed).
    findCampaignLinkByPublicCreator.mockResolvedValue({ id: "existing-link" });

    const res = await POST(req({ username: "beschy_phrasly", platform: "INSTAGRAM" }), params());

    expect(res.status).toBe(409);
    // Duplicate is checked against the RESOLVED id (pc-mixed) — the old code
    // could miss it when a fork had a different id and create a duplicate.
    expect(findCampaignLinkByPublicCreator).toHaveBeenCalledWith(CAMPAIGN_ID, "pc-mixed");
    expect(scrapeAdd).not.toHaveBeenCalled();
    expect(linkPublicCreatorToCampaign).not.toHaveBeenCalled();
  });

  it("rejects an unsupported platform (400) before touching identity resolution", async () => {
    // FACEBOOK is the only platform with no data source, so it is the only one
    // the add schema still refuses. YOUTUBE was accepted on 2026-09-02.
    const res = await POST(req({ username: "foo", platform: "FACEBOOK" }), params());

    expect(res.status).toBe(400);
    expect(resolvePublicCreatorIdentity).not.toHaveBeenCalled();
    expect(scrapeAdd).not.toHaveBeenCalled();
  });
});
