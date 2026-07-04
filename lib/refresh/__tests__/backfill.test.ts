import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyInspiration = vi.hoisted(() => vi.fn());
const findManyAccounts = vi.hoisted(() => vi.fn());
const ensurePc = vi.hoisted(() => vi.fn());
const link = vi.hoisted(() => vi.fn());
const ensureTag = vi.hoisted(() => vi.fn());
const assignTag = vi.hoisted(() => vi.fn());
const ensureCa = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    inspirationSource: { findMany: findManyInspiration },
    connectedAccount: { findMany: findManyAccounts },
  },
}));

vi.mock("@/lib/refresh/targets", () => ({
  ensurePublicCreatorTarget: ensurePc,
  linkTargetToCampaign: link,
  ensureRefreshTag: ensureTag,
  assignTagToTarget: assignTag,
  ensureConnectedAccountTarget: ensureCa,
  tagNameForOrigin: (origin: string) => (origin === "MANUAL" ? "Competitors" : "Brand creators"),
  DEFAULT_REFRESH_TAG_NAMES: { MY_ACCOUNTS: "My accounts" },
}));

import { backfillRefreshTargets } from "@/lib/refresh/backfill";

beforeEach(() => {
  vi.clearAllMocks();
  findManyInspiration.mockResolvedValue([
    {
      id: "src-1",
      campaignId: "cmp-1",
      origin: "MANUAL",
      publicCreatorId: "pc-1",
      publicCreator: { platform: "INSTAGRAM", username: "foo" },
      campaign: { userId: "user-1" },
    },
  ]);
  findManyAccounts.mockResolvedValue([]);
  ensurePc.mockResolvedValue("target-1");
  ensureTag.mockResolvedValue("tag-1");
});

describe("backfillRefreshTargets", () => {
  it("dry-run counts without writing", async () => {
    const result = await backfillRefreshTargets({ dryRun: true });
    expect(result.inspirationSourcesProcessed).toBe(1);
    expect(ensurePc).not.toHaveBeenCalled();
  });

  it("live run upserts target, link, and tag", async () => {
    const result = await backfillRefreshTargets({ dryRun: false });
    expect(result.inspirationSourcesProcessed).toBe(1);
    expect(ensurePc).toHaveBeenCalledWith("pc-1", "INSTAGRAM", "foo");
    expect(link).toHaveBeenCalledWith("cmp-1", "target-1", "MANUAL");
    expect(assignTag).toHaveBeenCalledWith("tag-1", "target-1");
  });
});
