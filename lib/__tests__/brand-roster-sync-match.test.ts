import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const m = vi.hoisted(() => ({ sync: vi.fn(), link: vi.fn(), add: vi.fn(), bucket: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: async () => ({ viewFreezeDays: 14 }) }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: m.sync }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: async (account: unknown) => account }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: m.link }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: m.add }, matchJobId: m.bucket }));
vi.mock("@/lib/sync/manual-account-refresh", () => ({ createManualRefreshContext: () => ({ pfmSyncs: new Map() }) }));

import { syncBrandRoster } from "../brand-roster-sync";

const accounts = ["one", "one", "zero", "three"].map((userId, index) => ({
  id: `account-${index}`, userId, platform: "INSTAGRAM", username: userId, provider: "POST_FOR_ME",
})) as ConnectedAccount[];

beforeEach(() => {
  vi.resetAllMocks();
  m.sync.mockImplementation(async (account: ConnectedAccount) => ({ synced: account.userId === "zero" ? 0 : 1, errors: 0 }));
  m.bucket.mockImplementation((id: string) => `match-user-${id}-123`);
});

describe("roster match jobs", () => {
  it("manual matches every distinct visited creator, including zero-post syncs, with fresh ids", async () => {
    const first = await syncBrandRoster("community", { accounts, manual: true });
    const second = await syncBrandRoster("community", { accounts, manual: true });
    expect(first.creatorsAffected).toBe(2);
    expect(first.matchJobIds).toHaveLength(3);
    expect(m.link.mock.calls.map(([id]) => id)).toEqual(["one", "zero", "three", "one", "zero", "three"]);
    expect(new Set([...first.matchJobIds, ...second.matchJobIds]).size).toBe(6);
    expect(m.add.mock.calls.slice(0, 3)).toEqual(["one", "zero", "three"].map((userId) => [
      "match-after-brand-refresh", { userId }, { jobId: expect.stringMatching(new RegExp(`^match-refresh-${userId}-\\d+-[a-f0-9]{8}$`)) },
    ]));
    expect(m.bucket).not.toHaveBeenCalled();
    expect(m.link.mock.invocationCallOrder[0]).toBeLessThan(m.add.mock.invocationCallOrder[0]);
  });

  it("cron matches only synced creators and uses matchJobId", async () => {
    const result = await syncBrandRoster("brand", { accounts });
    expect(result.matchJobIds).toEqual(["match-user-one-123", "match-user-three-123"]);
    expect(m.bucket.mock.calls).toEqual([["one"], ["three"]]);
    expect(m.add.mock.calls).toEqual(["one", "three"].map((userId) => ["match-after-brand-refresh", { userId }, { jobId: `match-user-${userId}-123` }]));
    expect(m.link.mock.calls).toEqual([["one"], ["three"]]);
  });

  it("returns no job ids for an empty roster", async () => {
    expect(await syncBrandRoster("brand", { accounts: [] })).toMatchObject({ matchJobIds: [] });
    expect(m.add).not.toHaveBeenCalled();
  });
});
