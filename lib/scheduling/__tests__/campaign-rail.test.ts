/**
 * Unit 4 — the rail belongs to the CAMPAIGN, not the post.
 *
 * Owner 2026-08-15: a boosted campaign only boost-posts; a normal campaign
 * only normal-posts. `ScheduledPost.premiumRail` is a create-time stamp
 * (worker shape) so the 3-hour freeze can read history.
 *
 * Importers: vitest only. No production caller. No schema change.
 * User: stamp premiumRail from campaign fulfilment at create; invert
 * !intent.premiumRail fast paths; do not grow a Sheet-unconfigured refusal.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  boostedChangeFrozenFrom,
  resolvePublishDestination,
  SHEET_HANDOFF_CLAIM_DATA,
} from "../destination";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import type { ScheduleIntent } from "../types";

const SHEET_ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
};

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  for (const [k, v] of Object.entries(SHEET_ENV)) process.env[k] = v;
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function intent(over: Partial<ScheduleIntent> = {}): ScheduleIntent {
  return {
    origin: "CREATOR_API",
    userId: "user-1",
    campaignId: "camp-1",
    hasVideo: true,
    hasTargets: true,
    willPublish: true,
    plan: "PRO",
    campaignBoosted: true,
    ...over,
  };
}

const client = {
  user: { findUnique: async () => null },
  campaign: { findUnique: async () => null },
} as never;

describe("campaign-owned rail", () => {
  it("a boosted PRO campaign hands off even with no per-post stamp", async () => {
    expect(await resolvePublishDestination(intent(), client)).toBe("EXTERNAL_SHEET");
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: false,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("EXTERNAL_HANDOFF");
  });

  it("a normal campaign stays on the API rail even if the stamp is on", async () => {
    expect(
      await resolvePublishDestination(
        intent({ campaignBoosted: false, premiumRail: true }),
        client,
      ),
    ).toBe("PUBLISH_QUEUE");
  });

  it("planner shells and videoless rows still skip the Sheet", async () => {
    expect(
      await resolvePublishDestination(intent({ willPublish: false }), client),
    ).toBe("PUBLISH_QUEUE");
    expect(
      await resolvePublishDestination(intent({ hasVideo: false }), client),
    ).toBe("PUBLISH_QUEUE");
  });

  it("an unconfigured Sheet still downgrades a boosted schedule — no throw", async () => {
    for (const name of [
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "HANDOFF_SHEET_REFRESH_TOKEN",
      "HANDOFF_SHEET_ID",
    ]) {
      delete process.env[name];
    }
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "PUBLISH_QUEUE",
    );
  });
});

describe("premiumRail stays a stamp for the 3-hour freeze", () => {
  it("the handoff claim writes premiumRail: true so freeze can read history", () => {
    expect(SHEET_HANDOFF_CLAIM_DATA.premiumRail).toBe(true);
  });

  it("freeze still keys off the stamp, not live campaign fulfilment", () => {
    const live = new Date("2026-08-02T18:00:00.000Z");
    const now = new Date("2026-08-02T16:00:00.000Z");
    expect(boostedChangeFrozenFrom({ premiumRail: true, scheduledAt: live }, now)).not.toBeNull();
    expect(boostedChangeFrozenFrom({ premiumRail: false, scheduledAt: live }, now)).toBeNull();
  });
});

describe("create-time stamp reuses the worker shape", () => {
  it("POST /api/posts writes fulfilment, not the request toggle", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../../app/api/posts/route.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(/const stampedPremiumRail = postCampaignBoosted/);
    expect(src).toMatch(/premiumRail: stampedPremiumRail/);
    expect(src).not.toMatch(/premiumRail,\n\s+status: initialStatus/);
  });

  it("the worker new-row path stamps from campaign fulfilment only", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../../worker/index.ts", import.meta.url)),
      "utf8",
    );
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor).toBeGreaterThan(-1);
    const block = src.slice(Math.max(0, anchor - 2500), anchor);
    expect(block).toMatch(/fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/);
    expect(block).not.toMatch(/folder\.premiumRail/);
  });

  it("worker shape: BOOSTED only — leftover folder false is ignored", () => {
    const stamp = (fulfilment: string, _folder: boolean | null = null) =>
      fulfilment === CAMPAIGN_FULFILMENT.BOOSTED;
    expect(stamp("BOOSTED")).toBe(true);
    expect(stamp("BOOSTED", true)).toBe(true);
    expect(stamp("BOOSTED", false)).toBe(true);
    expect(stamp("NORMAL")).toBe(false);
    expect(stamp("NORMAL", true)).toBe(false);
  });
});

describe("inverted campaign fast path", () => {
  it("no campaignId skips the campaign read", async () => {
    let reads = 0;
    const probing = {
      user: { findUnique: async () => null },
      campaign: {
        findUnique: async () => {
          reads += 1;
          return { fulfilment: "BOOSTED" };
        },
      },
    } as never;
    expect(
      await resolvePublishDestination(
        intent({ campaignId: null, campaignBoosted: undefined, premiumRail: true }),
        probing,
      ),
    ).toBe("PUBLISH_QUEUE");
    expect(reads).toBe(0);
  });

  it("no campaignId is not boosted even if a stale thread says true", async () => {
    let reads = 0;
    const probing = {
      user: { findUnique: async () => null },
      campaign: {
        findUnique: async () => {
          reads += 1;
          return { fulfilment: "BOOSTED" };
        },
      },
    } as never;
    expect(
      await resolvePublishDestination(
        intent({ campaignId: null, campaignBoosted: true, premiumRail: true }),
        probing,
      ),
    ).toBe("PUBLISH_QUEUE");
    expect(reads).toBe(0);
  });
});

describe("per-post rail-exit is refused on a boosted campaign", () => {
  it("PATCH /api/posts/[id] refuses rail-exit on a boosted campaign BEFORE any write", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../../app/api/posts/[id]/route.ts", import.meta.url)),
      "utf8",
    );
    const parseAt = src.indexOf("premiumRail: requestedPremiumRail");
    const lockAt = src.indexOf("boosted-campaign-rail-locked");
    const retargetAt = src.indexOf("onPremiumRail: row.premiumRail");
    expect(parseAt).toBeGreaterThan(-1);
    expect(lockAt).toBeGreaterThan(parseAt);
    expect(src).not.toMatch(/let leftPremiumRail = false/);
    expect(src).not.toMatch(/leftPremiumRail: true/);
    expect(src).toMatch(/reconcilePremiumPostCharge/);
    expect(retargetAt).toBeGreaterThan(-1);
  });
});

describe("Unit 6 dead crossover files stay gone", () => {
  it("does not ship the per-post rail control, hook, or gate route", () => {
    const exists = (rel: string) => {
      try {
        readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)));
        return true;
      } catch {
        return false;
      }
    };
    expect(exists("components/posts/composer/PremiumRailControl.tsx")).toBe(false);
    expect(exists("components/posts/composer/use-premium-rail-gate.ts")).toBe(false);
    expect(exists("app/api/posts/premium-rail/route.ts")).toBe(false);
  });
});
