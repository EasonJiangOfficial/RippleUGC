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
