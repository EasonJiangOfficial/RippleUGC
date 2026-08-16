/**
 * Drive rail stamp — campaign fulfilment, not leftover folder.premiumRail.
 *
 * New Drive rows and slot fills used to inherit a leftover
 * `DriveWatchFolder.premiumRail = false` and skip freeze / delete-refund.
 * The stamp is `folder.campaign.fulfilment === BOOSTED` at every create site.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";
import {
  resolvePublishDestination,
  type PublishDestinationIntent,
} from "@/lib/scheduling/destination";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

const STAMP =
  /premiumRail:\s*(?:folder\.campaign|campaign)\.fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/;

function workerSrc(): string {
  return readFileSync(
    fileURLToPath(new URL("../../worker/index.ts", import.meta.url)),
    "utf8",
  );
}

function driveBatchSrc(): string {
  return readFileSync(
    fileURLToPath(
      new URL("../../app/api/videos/from-drive-batch/route.ts", import.meta.url),
    ),
    "utf8",
  );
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

describe("Drive new-row and fill stamp from campaign fulfilment", () => {
  it("new-row create stamps from fulfilment and ignores folder leftover", () => {
    const src = workerSrc();
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor).toBeGreaterThan(-1);
    const block = src.slice(Math.max(0, anchor - 800), anchor + 80);
    expect(block).toMatch(STAMP);
    expect(block).not.toMatch(/folder\.premiumRail/);
  });

  it("fillPlannedSlot overwrites a leftover-false planned row from fulfilment", () => {
    const src = workerSrc();
    const start = src.indexOf("async function fillPlannedSlot(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("\n}\n", start);
    const body = src.slice(start, end);
    expect(body).toMatch(STAMP);
    expect(body).not.toMatch(/folder\.premiumRail/);
  });

  it("from-drive-batch stamps every create from campaign.fulfilment", () => {
    const src = driveBatchSrc();
    const hits = src.match(
      /premiumRail:\s*campaign\.fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/g,
    );
    expect(hits?.length).toBeGreaterThanOrEqual(3);
    expect(src).not.toMatch(/folder\.premiumRail/);
  });
});

describe("leftover folder stamp cannot flip the live rail", () => {
  it("BOOSTED + leftover false still hands off", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("NORMAL + leftover true stays on the machine rail", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: true,
        campaignBoosted: false,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("Drive watch destination follows fulfilment, not the leftover stamp", async () => {
    expect(
      await resolvePublishDestination(
        driveWatchIntent({ premiumRail: false }),
        boostedClient,
      ),
    ).toBe("EXTERNAL_SHEET");
    expect(
      await resolvePublishDestination(
        driveWatchIntent({ premiumRail: true, campaignId: "campaign-normal" }),
        normalClient,
      ),
    ).toBe("PUBLISH_QUEUE");
  });
});
