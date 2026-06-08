/**
 * Worker account-selection test for the brand-only warmup scoping.
 *
 * The publish worker (worker/index.ts) picks warmup accounts with exactly:
 *
 *   shouldEnqueueWarmupAtPublish(post.warmupScheduled, candidates)
 *     ? candidates.filter(isWarmupEligibleAccount)
 *     : []
 *
 * This test reproduces that expression against a MIXED candidate list to prove
 * the worker enqueues warmup ONLY for accounts on a brand-sponsored campaign,
 * and SKIPS an own-campaign account even when it carries a stale
 * autoWarmup=true (defense-in-depth).
 *
 * The flag is forced ON so the only thing under test is the brand-only gate.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

import {
  isWarmupEligibleAccount,
  shouldEnqueueWarmupAtPublish,
  type WarmupEligibleAccountInput,
} from "@/lib/posts/warmup-gate";

const brandCampaign = { brandId: "brand_1", brand: { orgType: "BRAND" } };
const communityCampaign = {
  brandId: "community_1",
  brand: { orgType: "COMMUNITY" },
};
const ownCampaign = { brandId: null, brand: null };

// Mirrors the worker's per-account record (id/username/userId are along for the
// ride; only the gate-relevant fields matter to isWarmupEligibleAccount).
type WorkerAccount = WarmupEligibleAccountInput & {
  id: string;
  username: string;
  userId: string;
};

const brandSponsoredAccount: WorkerAccount = {
  id: "ca_brand",
  username: "brand_creator",
  userId: "u1",
  autoWarmup: true,
  browserCookies: "enc",
  platform: "INSTAGRAM",
  campaign: brandCampaign,
};

// Stale autoWarmup=true on an OWN campaign — must be skipped.
const ownCampaignStale: WorkerAccount = {
  id: "ca_own",
  username: "own_creator",
  userId: "u1",
  autoWarmup: true,
  browserCookies: "enc",
  platform: "INSTAGRAM",
  campaign: ownCampaign,
};

// Stale autoWarmup=true on a COMMUNITY org — must be skipped.
const communityStale: WorkerAccount = {
  id: "ca_comm",
  username: "comm_creator",
  userId: "u1",
  autoWarmup: true,
  browserCookies: "enc",
  platform: "TIKTOK",
  campaign: communityCampaign,
};

/** Reproduces the worker's selection expression. */
function selectWarmupAccounts(
  warmupScheduled: boolean,
  candidates: readonly WorkerAccount[],
): WorkerAccount[] {
  return shouldEnqueueWarmupAtPublish(warmupScheduled, candidates)
    ? candidates.filter(isWarmupEligibleAccount)
    : [];
}

describe("worker warmup selection — brand-only", () => {
  const candidates = [brandSponsoredAccount, ownCampaignStale, communityStale];

  it("selects ONLY the brand-sponsored account from a mixed candidate list", () => {
    const selected = selectWarmupAccounts(true, candidates);
    expect(selected.map((a) => a.id)).toEqual(["ca_brand"]);
  });

  it("skips an own-campaign account even with a stale autoWarmup=true", () => {
    const selected = selectWarmupAccounts(true, [ownCampaignStale]);
    expect(selected).toEqual([]);
  });

  it("skips a community-org account even with a stale autoWarmup=true", () => {
    const selected = selectWarmupAccounts(true, [communityStale]);
    expect(selected).toEqual([]);
  });

  it("selects nothing when the post is not warmup-scheduled (flag cleared)", () => {
    const selected = selectWarmupAccounts(false, candidates);
    expect(selected).toEqual([]);
  });

  it("selects multiple brand-sponsored accounts when several are eligible", () => {
    const secondBrand: WorkerAccount = {
      ...brandSponsoredAccount,
      id: "ca_brand2",
      username: "brand_creator2",
      platform: "TIKTOK",
    };
    const selected = selectWarmupAccounts(true, [
      brandSponsoredAccount,
      secondBrand,
      ownCampaignStale,
    ]);
    expect(selected.map((a) => a.id).sort()).toEqual(["ca_brand", "ca_brand2"]);
  });
});
