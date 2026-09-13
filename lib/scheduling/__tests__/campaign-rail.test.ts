/**
 * Unit 4 — WHO OWNS THE RAIL: the campaign, the post, or both. TWO OWNER
 * RULINGS LIVE HERE. Read both before changing anything in this file; the
 * second is NARROWER than it first looks and did not cancel the first.
 *
 * ═══ RULING 1 — owner 2026-08-15 (STILL LOAD-BEARING IN PART) ══════════════
 * "The rail belongs to the CAMPAIGN, not the post. A boosted campaign only
 * boost-posts; a normal campaign only normal-posts. `ScheduledPost.premiumRail`
 * is a create-time stamp (worker shape) so the 3-hour freeze can read history."
 *
 * Shipped as 5152cd3c4, whose message reads "Stamp premiumRail from fulfilment
 * at create, refuse per-post rail-EXIT on a live boost, and move token-less
 * detach plus the 3-hour freeze into unboostCampaign."
 *
 * ═══ RULING 2 — owner 2026-08-29 (SUPERSEDES THE FIRST HALF ONLY) ══════════
 * Verbatim, said four times in one day:
 *   *"also allow boosted campagins to post normally aswell for normal api
 *     posting they have to connect their accounts again through api, there
 *     would be 2 sets of accounts for a ugc deal"*
 *   *"for boosted camapigns they should be able to post normally with api or
 *     boosted, with boosted posting being defualt on toggle, nomral campagins
 *     can only post normally"*
 *
 * ⚠️ WHAT RULING 2 OVERTURNED — exactly one sentence of ruling 1:
 *   · "a boosted campaign ONLY boost-posts" is GONE. A boosted deal now carries
 *     BOTH rails and the creator chooses per post, defaulting to boosted.
 *     `resolvePublishRouting` reads `premiumRail ?? true` on a boosted campaign;
 *     `stampPremiumRail` is the single derivation both writers call.
 *
 * ⚠️ WHAT RULING 2 DID **NOT** OVERTURN — and must not be "cleaned up" later:
 *   · "a NORMAL campaign only normal-posts." Untouched, and still enforced
 *     twice (routing's falsy `campaignBoosted`, plus `POST /api/posts`'s
 *     explicit `PREMIUM_REQUIRES_BOOSTED_CAMPAIGN` 400).
 *   · "premiumRail is a create-time STAMP the freeze reads as history."
 *     Untouched. `SHEET_HANDOFF_CLAIM_DATA.premiumRail` is still `true` and
 *     `boostedChangeFrozenFrom` still keys off the stamp, not live fulfilment.
 *   · **"refuse per-post rail-EXIT on a LIVE boost."** Untouched, and this is
 *     the distinction that makes the two rulings compatible rather than
 *     contradictory: ruling 2 is about CHOICE AT COMPOSE TIME, before anything
 *     is charged or handed off. Ruling 1's refusal protects a post that is
 *     ALREADY stamped, ALREADY charged and ALREADY in the partner's hands —
 *     the partner is warming the account and there is no "un-append the Sheet
 *     row". `PATCH /api/posts/[id]`'s `boosted-campaign-rail-locked` STAYS.
 *
 * Importers: vitest only. No production caller. No schema change.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  boostedChangeFrozenFrom,
  resolvePublishDestination,
  SHEET_HANDOFF_CLAIM_DATA,
} from "../destination";
import { resolvePublishRouting, stampPremiumRail } from "@/lib/plan/publish-routing";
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
  it("a boosted PRO campaign hands off when the creator made NO choice", async () => {
    // ⛳ THE DEFAULT-PRESERVING ARM (ruling 2). An absent choice — which is what
    // every row written before 2026-08-29 and every un-taught caller passes —
    // still boost-posts. If this ever flips, every queued boosted post silently
    // moves to the free rail and stops being charged.
    expect(await resolvePublishDestination(intent(), client)).toBe("EXTERNAL_SHEET");
    for (const notChosen of [undefined, null] as const) {
      expect(
        resolvePublishRouting({
          plan: "PRO",
          premiumRail: notChosen,
          premiumRailAvailable: true,
          campaignBoosted: true,
        }),
      ).toBe("EXTERNAL_HANDOFF");
    }
  });

  it("a boosted PRO campaign posts NORMALLY when the creator explicitly opts out", () => {
    // Ruling 2. Before 2026-08-29 this returned EXTERNAL_HANDOFF — the flag was
    // accepted and ignored — and there was no way to post normally on a
    // boosted deal at all.
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: false,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
  });

  it("an explicit true on a boosted campaign still hands off", () => {
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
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

  it("an unconfigured Sheet does not downgrade Boosted intent to the native queue", async () => {
    for (const name of [
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "HANDOFF_SHEET_REFRESH_TOKEN",
      "HANDOFF_SHEET_ID",
    ]) {
      delete process.env[name];
    }
    await expect(resolvePublishDestination(intent(), client)).resolves.toBe(
      "EXTERNAL_SHEET",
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

describe("create-time stamp: ONE derivation, shared by both writers", () => {
  // ⚠️ THESE WERE SOURCE-REGEX TESTS PINNING THE LITERAL EXPRESSION
  // `const stampedPremiumRail = postCampaignBoosted` IN TWO FILES. Under ruling
  // 2 the expression gained an argument, and keeping two copies of
  // `boosted && (requested ?? true)` in step by regex is the "one number
  // derived twice" shape this repo keeps paying for. The expression now lives
  // once, in `stampPremiumRail`, so these test the BEHAVIOUR directly and use
  // source only to prove neither writer re-derives it locally.

  it("stampPremiumRail: the campaign gates, the request chooses, absent follows", () => {
    // NORMAL campaign — the half of ruling 1 that ruling 2 did NOT overturn.
    expect(stampPremiumRail(false)).toBe(false);
    expect(stampPremiumRail(false, true)).toBe(false);
    expect(stampPremiumRail(false, false)).toBe(false);
    expect(stampPremiumRail(false, null)).toBe(false);
    // BOOSTED campaign — absent/null means "never chose" and follows the deal.
    expect(stampPremiumRail(true)).toBe(true);
    expect(stampPremiumRail(true, null)).toBe(true);
    expect(stampPremiumRail(true, undefined)).toBe(true);
    // BOOSTED campaign — an EXPLICIT choice wins. This is ruling 2.
    expect(stampPremiumRail(true, true)).toBe(true);
    expect(stampPremiumRail(true, false)).toBe(false);
  });

  it("both writers call the shared helper — neither re-derives the stamp", () => {
    for (const rel of ["../../../app/api/posts/route.ts", "../../../worker/index.ts"]) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(src).toMatch(/stampPremiumRail\(/);
      expect(src).toMatch(/from "@\/lib\/plan\/publish-routing"/);
    }
  });

  it("POST /api/posts stamps through the helper and persists the result", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../../app/api/posts/route.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(
      /const stampedPremiumRail = stampPremiumRail\(\s*postCampaignBoosted,\s*premiumRail,?\s*\)/,
    );
    expect(src).toMatch(/premiumRail: stampedPremiumRail/);
    // ⛔ THE ZOD DEFAULT MUST STAY ABSENT. `.default(false)` would make every
    // existing client — none of which send this field — opt every boosted post
    // onto the free rail and stop the charge. Three states or nothing.
    expect(src).toMatch(/premiumRail: z\.boolean\(\)\.optional\(\)/);
    expect(src).not.toMatch(/premiumRail: z\.boolean\(\)\.default\(/);
  });

  it("the worker new-row path honours the FOLDER's three-state choice", () => {
    // Restores what the owner asked for on 2026-08-14 (*"For Google Drive I
    // should be able to choose whether post should be posted normally or
    // boosted"*) and 5152cd3c4 made dead. `WatchFolder.premiumRail` is already
    // nullable, so an existing folder (NULL) stamps exactly what it does today.
    const src = readFileSync(
      fileURLToPath(new URL("../../../worker/index.ts", import.meta.url)),
      "utf8",
    );
    const anchor = src.indexOf("INITIAL_TOP_SORT_ORDER + fileIndex");
    expect(anchor).toBeGreaterThan(-1);
    // The row this poller CREATES is stamped from the shared helper...
    expect(src.slice(Math.max(0, anchor - 3500), anchor)).toMatch(
      /premiumRail: driveStampedPremiumRail/,
    );
    // ...whose two inputs are the campaign's fulfilment and the FOLDER's own
    // three-state choice — the 2026-08-14 ask 5152cd3c4 had made dead.
    expect(src).toMatch(
      /const driveCampaignBoosted =\s*\n?\s*folder\.campaign\.fulfilment === CAMPAIGN_FULFILMENT\.BOOSTED/,
    );
    expect(src).toMatch(
      /const driveStampedPremiumRail = stampPremiumRail\(\s*driveCampaignBoosted,\s*folder\.premiumRail,?\s*\)/,
    );
    // The charge descriptor must carry the SAME resolved pair the row is
    // stamped with, or the worker bills one rail and delivers the other.
    expect(src).toMatch(/premiumRail: driveStampedPremiumRail,\s*\n\s*campaignBoosted: driveCampaignBoosted/);
  });

  /**
   * ⚠️ SUPERSEDED 2026-08-31 — see the twin in
   * worker/__tests__/drive-fill-premium-rail.test.ts for the full record.
   * Owner, 2026-08-31: *"For every campaign, for Boosted campaigns on the Google
   * Drive thing, the user should be able to select if they want it normally
   * posted or Boosted"*. A fill stamps the FOLDER's rail now (campaign gates,
   * folder chooses) rather than `fulfilment` alone, so the row's rail and the
   * PostTargets built from that same folder can never name different rails.
   *
   * What has NOT changed: the claimed SHELL's own `premiumRail` is still not
   * read. That column is non-nullable `@default(false)`, so a videoless shell
   * cannot tell "chose normal" from "nobody ever set this".
   */
  it("slot FILL stamps the FOLDER's rail — a shell carries no choice of its own", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../../worker/index.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(/premiumRail: driveFolderRail\(folder\)/);
    expect(src).toMatch(
      /function driveFolderRail\([\s\S]{0,400}?stampPremiumRail\(/,
    );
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

describe("no SECOND write path for the rail choice", () => {
  /**
   * ⚠️ THIS GUARD SHRANK ON 2026-08-29, ON PURPOSE, AND THE REMAINING HALF IS
   * THE IMPORTANT HALF.
   *
   * It used to forbid THREE files. Two of them — `PremiumRailControl.tsx` and
   * `use-premium-rail-gate.ts` — were forbidden only because ruling 1 had
   * deleted the per-post choice, so a UI control for it was dead code. Ruling 2
   * brings the choice back and the UI wave rebuilds exactly those, so
   * forbidding them now would block the owner's own ask.
   *
   * The THIRD stays forbidden, and not as a leftover: a dedicated
   * `POST /api/posts/premium-rail` endpoint would be a SECOND door onto a write
   * the post create/update payload already carries. "Two doors to one write,
   * only one does the work" is a recurring root cause in this repo — the rail
   * decides both the destination AND the charge, so a door that sets it outside
   * the create/update transaction is a door that can set it without charging
   * for it. The choice rides on the existing payload. One door.
   */
  it("does not ship a separate rail-setting endpoint", () => {
    const exists = (rel: string) => {
      try {
        readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)));
        return true;
      } catch {
        return false;
      }
    };
    expect(exists("app/api/posts/premium-rail/route.ts")).toBe(false);
  });
});
