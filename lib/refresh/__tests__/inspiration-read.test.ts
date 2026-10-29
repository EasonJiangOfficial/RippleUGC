import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyLinks = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignRefreshLink: { findMany: findManyLinks },
  },
}));

import {
  listCampaignInspirationSources,
  listCampaignInspirationSourcesFromTargets,
} from "@/lib/refresh/inspiration-read";

beforeEach(() => {
  vi.clearAllMocks();
  findManyLinks.mockResolvedValue([]);
});

describe("listCampaignInspirationSources", () => {
  it("reads via campaign refresh links (targets path only)", async () => {
    await listCampaignInspirationSources("cmp-1");
    expect(findManyLinks).toHaveBeenCalled();
  });
});

describe("listCampaignInspirationSourcesFromTargets", () => {
  it("reads via campaign refresh links", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");
    expect(findManyLinks).toHaveBeenCalled();
  });
});

// A viewer outside a brand deal (the Inspiration filter, owner 2026-10-29)
// sees only the deal's popular creators, never its members' handles.
describe("popularOnly", () => {
  it("narrows the links to the deal's own popular creators", async () => {
    await listCampaignInspirationSources("master-1", { popularOnly: true });
    expect(findManyLinks.mock.calls[0][0].where).toEqual({
      campaignId: "master-1",
      target: {
        kind: "PUBLIC_CREATOR",
        publicCreatorId: { not: null },
        publicCreator: { isPopular: true, popularCampaignId: "master-1" },
      },
    });
  });

  it("is off by default", async () => {
    await listCampaignInspirationSources("cmp-1");
    expect(findManyLinks.mock.calls[0][0].where).toEqual({
      campaignId: "cmp-1",
      target: { kind: "PUBLIC_CREATOR", publicCreatorId: { not: null } },
    });
  });
});
