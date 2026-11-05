/**
 * attachWizardConnectedAccounts (the join wizard's attach) starts the first
 * read of every account it puts on the new replica (owner 2026-11-05), after
 * the claim. An account it does not claim (lost race, bound elsewhere) is not
 * read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const kick = vi.hoisted(() => vi.fn());
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({ getPfmLinkedAccount: vi.fn(async () => null) }));
vi.mock("@/lib/sync/first-sync-on-attach", () => ({ kickFirstSyncOnAttach: (...a: unknown[]) => kick(...a) }));

import { attachWizardConnectedAccounts } from "@/lib/campaign/attach-wizard-accounts";

const db = (claimed: Record<string, boolean>) => ({
  campaign: { findFirst: vi.fn(async () => ({ id: "rep-1", isMaster: false, name: "Rep" })) },
  connectedAccount: {
    findMany: vi.fn(async (): Promise<Array<{ id: string; platform: string; campaignId: string | null; disconnectedAt: null }>> => [
      { id: "a-ig", platform: "INSTAGRAM", campaignId: null, disconnectedAt: null },
      { id: "a-tt", platform: "TIKTOK", campaignId: null, disconnectedAt: null },
    ]),
    findFirst: vi.fn(async () => null),
    updateMany: vi.fn(async ({ where }: { where: { id: string } }) => ({ count: claimed[where.id] ? 1 : 0 })),
  },
});

beforeEach(() => kick.mockReset());

describe("join wizard attach -> first read", () => {
  it("fires once per claimed account, after its claim", async () => {
    const fake = db({ "a-ig": true, "a-tt": true });
    const result = await attachWizardConnectedAccounts(
      { creatorId: "c1", campaignId: "rep-1", platforms: [], accountIds: ["a-ig", "a-tt"] },
      fake as never,
    );
    expect(result.attached.map((a) => a.id)).toEqual(["a-ig", "a-tt"]);
    expect(kick.mock.calls).toEqual([
      ["a-ig", "join-wizard"],
      ["a-tt", "join-wizard"],
    ]);
    // Each kick right after ITS claim, before the next claim.
    const [claim1, claim2] = fake.connectedAccount.updateMany.mock.invocationCallOrder;
    const [kick1, kick2] = kick.mock.invocationCallOrder;
    expect(claim1).toBeLessThan(kick1);
    expect(kick1).toBeLessThan(claim2);
    expect(claim2).toBeLessThan(kick2);
  });

  it("is scheduled right after each claim: a throw later in the pass cannot skip it", async () => {
    const fake = db({ "a-ig": true });
    // The TikTok pick is live on another deal; naming that deal throws.
    fake.connectedAccount.findMany.mockResolvedValue([
      { id: "a-ig", platform: "INSTAGRAM", campaignId: null, disconnectedAt: null },
      { id: "a-tt", platform: "TIKTOK", campaignId: "other-deal", disconnectedAt: null },
    ]);
    fake.campaign.findFirst
      .mockResolvedValueOnce({ id: "rep-1", isMaster: false, name: "Rep" })
      .mockRejectedValueOnce(new Error("db down"));
    await expect(
      attachWizardConnectedAccounts(
        { creatorId: "c1", campaignId: "rep-1", platforms: [], accountIds: ["a-ig", "a-tt"] },
        fake as never,
      ),
    ).rejects.toThrow("db down");
    expect(kick.mock.calls).toEqual([["a-ig", "join-wizard"]]);
  });

  it("an account it lost the claim on is not read", async () => {
    await attachWizardConnectedAccounts(
      { creatorId: "c1", campaignId: "rep-1", platforms: [], accountIds: ["a-ig", "a-tt"] },
      db({ "a-ig": true, "a-tt": false }) as never,
    );
    expect(kick.mock.calls).toEqual([["a-ig", "join-wizard"]]);
  });
});
