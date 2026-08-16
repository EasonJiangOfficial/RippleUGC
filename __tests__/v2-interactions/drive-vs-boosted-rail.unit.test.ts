/**
 * Drive auto-poster vs the boosted rail.
 *
 * Owner, 2026-08-15: the posting rail belongs to the CAMPAIGN. A leftover
 * `DriveWatchFolder.premiumRail = false` must not put a boosted Drive post
 * on the normal rail.
 *
 * These cases call the real Unit 4 functions (`resolvePublishRouting`,
 * `resolvePublishDestination`) and pin the worker new-row stamp in
 * `worker/index.ts`. There is no local composer.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";
import {
  resolvePublishDestination,
  type PublishDestinationIntent,
} from "@/lib/scheduling/destination";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "MAX",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 40,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

const SHEET_ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
};

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const name of HANDOFF_SHEET_ENV_VARS) saved[name] = process.env[name];
  for (const [k, v] of Object.entries(SHEET_ENV)) process.env[k] = v;
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function driveWatchIntent(
  over: Partial<PublishDestinationIntent> = {},
): PublishDestinationIntent {
  return {
    origin: "DRIVE_WATCH_WORKER",
    userId: "user-1",
    campaignId: "campaign-boosted",
    hasVideo: true,
    willPublish: true,
    plan: "MAX",
    ...over,
  } as PublishDestinationIntent;
}

const boostedClient = {
  campaign: { findUnique: async () => ({ fulfilment: CAMPAIGN_FULFILMENT.BOOSTED }) },
  user: {
    findUnique: async () => ({
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_1",
      trialDecisionMade: true,
    }),
  },
} as never;

const normalClient = {
  campaign: { findUnique: async () => ({ fulfilment: CAMPAIGN_FULFILMENT.NORMAL }) },
  user: {
    findUnique: async () => ({
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: "sub_1",
      trialDecisionMade: true,
    }),
  },
} as never;

describe("leftover folder.premiumRail=false is ignored on a BOOSTED campaign", () => {
  it("BOOSTED + leftover false still hands off for MAX", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("BOOSTED + leftover null (never chose) still hands off", () => {
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: null,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("BOOSTED + leftover true is the same answer — leftover is not a second switch", () => {
    const a = resolvePublishRouting({
      plan: "MAX",
      premiumRail: true,
      campaignBoosted: true,
      premiumRailAvailable: true,
    });
    const b = resolvePublishRouting({
      plan: "MAX",
      premiumRail: false,
      campaignBoosted: true,
      premiumRailAvailable: true,
    });
    expect(a).toBe(b);
    expect(a).toBe("EXTERNAL_HANDOFF");
  });

  it("the Drive watch destination still hands off when the per-post stamp is dropped", async () => {
    expect(
      await resolvePublishDestination(driveWatchIntent({ premiumRail: false }), boostedClient),
    ).toBe("EXTERNAL_SHEET");
    expect(await resolvePublishDestination(driveWatchIntent(), boostedClient)).toBe(
      "EXTERNAL_SHEET",
    );
  });
});

describe("leftover folder.premiumRail=true cannot upgrade a NORMAL campaign", () => {
  it("NORMAL + leftover true stays on the API rail", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        campaignBoosted: false,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("NORMAL + leftover false stays on the API rail", () => {
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: false,
        campaignBoosted: false,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("the Drive watch destination keeps a NORMAL campaign on the machine rail", async () => {
    expect(
      await resolvePublishDestination(
        driveWatchIntent({ premiumRail: true, campaignId: "campaign-normal" }),
        normalClient,
      ),
    ).toBe("PUBLISH_QUEUE");
  });
});

describe("Drive + plan / Sheet edges", () => {
  it("LITE on a boosted campaign still cannot take the partner rail", () => {
    expect(
      resolvePublishRouting({
        plan: "LITE",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("Sheet down: a leftover-false boosted folder still downgrades (availability is part of the rail)", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: false,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("the composer still treats a boosted campaign as the rail, leftover or not", () => {
    const offer = evaluatePremiumRailOffer(gate(), 1, true);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked).toBeNull();
  });
});

describe("the worker new-row stamp ignores leftover folder false", () => {
  it("processDriveWatchFolder stamps from campaign fulfilment only", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../worker/index.ts", import.meta.url)),
      "utf8",
    );
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor).toBeGreaterThan(-1);
    const block = src.slice(Math.max(0, anchor - 2500), anchor);
    expect(block).toMatch(/fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/);
    expect(block).not.toMatch(/folder\.premiumRail/);
  });
});
