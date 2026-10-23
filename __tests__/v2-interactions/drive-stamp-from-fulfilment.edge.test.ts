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

/**
 * ⚠️ SUPERSEDED 2026-08-31. This used to demand the bare comparison
 * `premiumRail: folder.campaign.fulfilment === CAMPAIGN_FULFILMENT.BOOSTED`,
 * AND that the fill never read `folder.premiumRail` at all.
 *
 * That was right only while the folder toggle was DEAD - `premiumRail` was
 * missing from both drive-watch zod schemas, so it was permanently null and
 * reading it could only produce noise. The owner asked for the toggle to work
 * ("the user should be able to select if they want it normally posted or
 * Boosted"), so the folder now carries a real opt-out and a fill that ignored
 * it would bill the PARTNER rate on a folder switched to normal.
 *
 * `driveFolderRail(folder)` is `stampPremiumRail(campaignBoosted,
 * folder.premiumRail)`: the campaign still GATES boosting, the folder opts out
 * within it. One named helper instead of three copies that can disagree.
 */
const STAMP = /premiumRail:\s*driveFolderRail\(folder\)/;

/** Inlining the bare comparison again is the regression this file now guards. */
const BARE_FULFILMENT =
  /premiumRail:\s*(?:folder\.campaign|campaign)\.fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/;

function workerSrc(): string {
  return readFileSync(
    fileURLToPath(new URL("../../worker/index.ts", import.meta.url)),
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
  // ⚠️ SUPERSEDED 2026-08-29 (the FIRST half of the 2026-08-15 ruling only —
  // see the two-ruling header in lib/scheduling/__tests__/campaign-rail.test.ts).
  // The new-row path honours `WatchFolder.premiumRail` again; the campaign
  // still gates it, and NULL (every existing folder) still follows the deal.
  it("new-row create stamps through the shared helper, gated by fulfilment", () => {
    const src = workerSrc();
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor).toBeGreaterThan(-1);
    expect(src.slice(Math.max(0, anchor - 3500), anchor)).toMatch(
      /premiumRail: driveStampedPremiumRail/,
    );
    expect(src).toMatch(/const driveCampaignBoosted =[\s\S]{0,80}?fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/);
    expect(src).toMatch(/stampPremiumRail\(\s*driveCampaignBoosted,\s*folder\.premiumRail/);
  });

  it("fillPlannedSlot stamps the FOLDER rail, not campaign fulfilment alone", () => {
    const src = workerSrc();
    const start = src.indexOf("async function fillPlannedSlot(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("\n}\n", start);
    const body = src.slice(start, end);
    expect(body).toMatch(STAMP);
    // A fill that re-derives the rail itself is how the folder opt-out gets
    // silently dropped on the one path that spends credits.
    expect(body).not.toMatch(BARE_FULFILMENT);
  });
});

describe("leftover folder stamp cannot flip the live rail", () => {
  it("BOOSTED + an explicit folder opt-out posts normally", () => {
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: false,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("BOOSTED + no folder choice posts normally — boosted retired 2026-10-21", () => {
    // SPEC CHANGE 2026-10-21: boosted posting ended, so a BOOSTED deal routes
    // to the normal API rail whatever the post or folder says.
    expect(
      resolvePublishRouting({
        plan: "MAX",
        premiumRail: null,
        campaignBoosted: true,
        premiumRailAvailable: true,
      }),
    ).toBe("AUTO_PUBLISH");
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

  it("Drive watch destination: every folder goes to the publish queue (boosted retired 2026-10-21)", async () => {
    expect(
      await resolvePublishDestination(
        driveWatchIntent({ premiumRail: false }),
        boostedClient,
      ),
    ).toBe("PUBLISH_QUEUE");
    expect(
      await resolvePublishDestination(driveWatchIntent(), boostedClient),
    ).toBe("PUBLISH_QUEUE");
    expect(
      await resolvePublishDestination(
        driveWatchIntent({ premiumRail: true, campaignId: "campaign-normal" }),
        normalClient,
      ),
    ).toBe("PUBLISH_QUEUE");
  });
});
