/**
 * IN-FLIGHT SAFETY when a channel moves from Post for Me to YOUTUBE_DIRECT.
 *
 * Decision: the switch is NOT blocked. A target that is mid-publish on Post for
 * Me at the moment of the reconnect stays on Post for Me until Post for Me
 * settles it, and nothing re-sends it:
 *   1. The PFM recovery cron finds it by the TARGET's providerPostId, never by
 *      the account's provider, and resolves a batch with the account's PFM id —
 *      which the in-place conversion keeps (lib/connected-account/
 *      youtube-direct-connect.ts).
 *   2. A worker publish through the direct provider clears a stale PFM
 *      providerPostId at claim time, so that cron can never settle a DIRECT
 *      upload from an old PFM attempt; and a direct transient error never
 *      "adopts" an old PFM post as its own.
 *   3. Replays on the converted row ask Post for Me first
 *      (lib/posts/__tests__/youtube-direct-migrated-retry.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  pfmStatus: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postTarget: { findMany: mocks.findMany, updateMany: mocks.updateMany },
    scheduledPost: { findUnique: async () => ({ publishTransport: null }) },
    postLog: { create: vi.fn(async () => ({})) },
    connectedAccount: { updateMany: vi.fn(async () => ({ count: 0 })) },
  },
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  getPostForMePublishStatus: (...a: unknown[]) => mocks.pfmStatus(...a),
}));
vi.mock("@/lib/sync/track-published-post", () => ({ trackPublishedPost: vi.fn(async () => {}) }));

import {
  findStuckPublishingTargetsWithProviderId,
  recoverStuckPublishingTarget,
} from "@/lib/posting/publish-recovery";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.findMany.mockResolvedValue([]);
});

describe("1. the PFM recovery cron still settles a converted account's in-flight target", () => {
  it("its scan keys on the target's providerPostId, not on the account's provider", async () => {
    await findStuckPublishingTargetsWithProviderId(Date.now());
    const where = mocks.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ status: "PUBLISHING", providerPostId: { not: null } });
    expect(JSON.stringify(where)).not.toContain("provider\"");
    expect(where.connectedAccount).toBeUndefined();
  });

  it("asks Post for Me with the kept PFM account id and settles PUBLISHED", async () => {
    mocks.pfmStatus.mockResolvedValue({ status: "published", platformPostId: "yt_live" });
    const outcome = await recoverStuckPublishingTarget({
      id: "pt_1",
      providerPostId: "sp_pfm_inflight",
      providerAccountId: "spc_1", // still on the row after the conversion
      connectedAccountId: "ca_yt", // now YOUTUBE_DIRECT
      scheduledPostId: "sp_1",
      platform: "YOUTUBE",
      username: "chan",
      publishingSince: new Date(Date.now() - 5 * 60_000),
    });
    expect(mocks.pfmStatus).toHaveBeenCalledWith("sp_pfm_inflight", "spc_1");
    expect(outcome).toBe("published");
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "pt_1", status: "PUBLISHING" }),
        data: expect.objectContaining({ status: "PUBLISHED", platformPostId: "yt_live" }),
      }),
    );
  });
});

describe("2. the worker's direct publish cannot be confused with an old PFM attempt", () => {
  const worker = readFileSync(path.join(process.cwd(), "worker/index.ts"), "utf8");

  it("the per-target claim clears providerPostId for YOUTUBE_DIRECT, and only for it", () => {
    const claim = worker.slice(
      worker.indexOf("const claim = await tx.postTarget.updateMany({"),
      worker.indexOf("if (claim.count === 0) return { kind: \"claim-lost\" };"),
    );
    expect(claim).toMatch(
      /account\.provider === "YOUTUBE_DIRECT"\s*\?\s*\{ status: "PUBLISHING", providerPostId: null \}\s*:\s*\{ status: "PUBLISHING" \}/,
    );
  });

  it("the orphan-adoption lookup runs for Post for Me targets only", () => {
    expect(worker).toContain("if (transient && !savedProviderPostId && isPfmTarget) {");
  });

  it("the reviewer-only direct guard admits YOUTUBE_DIRECT through the rollout switch", () => {
    expect(worker).toMatch(
      /account\.provider === "YOUTUBE_DIRECT" &&\s*youtubeDirectPublishAllowed\(post\.user\.adminRole\)/,
    );
  });
});
