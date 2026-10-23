/**
 * Tests for POST /api/campaigns/[id]/inspiration/[sourceId]/scrape.
 *
 * F8 fix (cost-control) focus: this is the ONE call site that should opt
 * INTO retrying a handle already confirmed handle-dead
 * (lib/inspiration/handle-dead-state.ts) — a human explicitly clicking
 * "scrape this source" on one specific, already-visible creator. Every bulk
 * path (scrape-all, admin bulk, the scrapeQueue worker) must NOT opt in and
 * stays blocked by refreshPublicCreator's default. See
 * RefreshPublicCreatorOptions's doc comment in lib/scrape/refresh-public-
 * creator.ts for the full design-decision writeup.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireSoftwareFeatureUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: (...a: unknown[]) => requireSoftwareFeatureUser(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn(), update: vi.fn() },
  campaignRefreshLink: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const refreshPublicCreator = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/refresh-public-creator", () => ({
  refreshPublicCreator: (...a: unknown[]) => refreshPublicCreator(...a),
}));

const getCampaignInspirationSourceByLinkId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh/inspiration-read", () => ({
  getCampaignInspirationSourceByLinkId: (...a: unknown[]) =>
    getCampaignInspirationSourceByLinkId(...a),
}));

import { POST } from "@/app/api/campaigns/[id]/inspiration/[sourceId]/scrape/route";

const CAMPAIGN_ID = "camp-1";
const SOURCE_ID = "link-1";
const CREATOR_ID = "pc-1";

function params(id = CAMPAIGN_ID, sourceId = SOURCE_ID) {
  return { params: Promise.resolve({ id, sourceId }) };
}

function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/inspiration/${SOURCE_ID}/scrape`,
    { method: "POST" },
  );
}

const LINK = {
  id: SOURCE_ID,
  target: {
    publicCreator: {
      id: CREATOR_ID,
      platform: "TIKTOK",
      username: "spc_deadhandle",
      lastScrapedAt: null,
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSoftwareFeatureUser.mockResolvedValue({ userId: "u1", error: null });
  mockPrisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    viewsRefreshCount: 0,
    viewsRefreshDate: null,
  });
  mockPrisma.campaign.update.mockResolvedValue({});
  mockPrisma.campaignRefreshLink.findFirst.mockResolvedValue(LINK);
  refreshPublicCreator.mockResolvedValue({
    creatorId: CREATOR_ID,
    username: "spc_deadhandle",
    platform: "TIKTOK",
    videosFound: 0,
    handleDeadSkipped: true,
  });
  getCampaignInspirationSourceByLinkId.mockResolvedValue({
    id: SOURCE_ID,
    username: "spc_deadhandle",
  });
});

describe("POST scrape — dead-handle opt-in wiring (F8)", () => {
  it("calls refreshPublicCreator with { allowDeadHandleRetry: true } — the ONE call site allowed to retry a confirmed-dead handle", async () => {
    await POST(req(), params());

    expect(refreshPublicCreator).toHaveBeenCalledTimes(1);
    expect(refreshPublicCreator).toHaveBeenCalledWith(
      CREATOR_ID,
      "interactive",
      { allowDeadHandleRetry: true },
    );
  });

  it("a handleDeadSkipped result (no error) still completes as a normal 200, not a 500", async () => {
    const res = await POST(req(), params());

    expect(res.status).toBe(200);
  });
});
