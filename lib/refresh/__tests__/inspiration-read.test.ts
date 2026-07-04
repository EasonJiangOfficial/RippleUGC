import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyLegacy = vi.hoisted(() => vi.fn());
const findManyLinks = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inspirationSource: { findMany: findManyLegacy },
    campaignRefreshLink: { findMany: findManyLinks },
  },
}));

vi.mock("@/lib/feature-flags", () => ({
  REFRESH_READ_FROM_TARGETS: false,
}));

import {
  listCampaignInspirationSources,
  listCampaignInspirationSourcesFromTargets,
} from "@/lib/refresh/inspiration-read";

beforeEach(() => {
  vi.clearAllMocks();
  findManyLegacy.mockResolvedValue([]);
  findManyLinks.mockResolvedValue([]);
});

describe("listCampaignInspirationSources", () => {
  it("uses legacy path when flag is off", async () => {
    await listCampaignInspirationSources("cmp-1");
    expect(findManyLegacy).toHaveBeenCalled();
    expect(findManyLinks).not.toHaveBeenCalled();
  });
});

describe("listCampaignInspirationSourcesFromTargets", () => {
  it("reads via campaign refresh links", async () => {
    await listCampaignInspirationSourcesFromTargets("cmp-1");
    expect(findManyLinks).toHaveBeenCalled();
  });
});
