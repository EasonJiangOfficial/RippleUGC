/**
 * ⛳ A BOOSTED UGC DEAL POSTS BOTH WAYS — the money contract for it.
 *
 * Owner, 2026-08-29, four times in one day. Verbatim: *"also allow boosted
 * campagins to post normally aswell for normal api posting they have to connect
 * their accounts again through api, there would be 2 sets of accounts for a ugc
 * deal"* and *"for boosted camapigns they should be able to post normally with
 * api or boosted, with boosted posting being defualt on toggle, nomral
 * campagins can only post normally"*.
 *
 * The pricing model this pins is the owner's own, unchanged since 2026-08-08:
 *   NORMAL rail   API posting via Post-for-Me. Costs Ripple $0 → costs the
 *                 creator NOTHING. `lib/credits/rates.ts` prices no live `POST`
 *                 action at all, which is why LITE can post 40×/day holding
 *                 zero credits.
 *   BOOSTED rail  the partner's phone farm warms the account and posts by hand.
 *                 `PREMIUM_POST`, 0.5 credits PER PLATFORM TARGET.
 *   the boost     $25/month of real cost to Ripple, billed as a SEPARATE
 *                 recurring `BOOSTED_CAMPAIGN` action. Untouched by any of this.
 *
 * ⚠️ THE WHOLE POINT IS THAT LETTING A DEAL DO BOTH DID NOT CHANGE ANY PRICE.
 * Nothing here introduces a rate. Every figure is read from the shared rate
 * table or the shared helper.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { resolvePublishRouting, stampPremiumRail } from "@/lib/plan/publish-routing";
import { priceCredits } from "@/lib/credits/rates";
import {
  postRailCost,
  premiumPostTotalCredits,
} from "@/lib/credits/premium-post-cost";
import { hasApiRail, assertApiRail, NoApiRailError } from "@/lib/connected-account/rails";
import {
  PARTNER_ACCESS_TOKEN,
  PARTNER_PROVIDER,
  PARTNER_PLATFORM_USER_ID_PREFIX,
} from "@/lib/connected-account/admin-connect";
import {
  boostedCampaignChargeKey,
  BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST,
} from "@/lib/plan/boosted-campaigns";
import {
  scheduledPostChargeKey,
  SCHEDULED_POST_BILLABLE_ACTION,
  SCHEDULED_POST_REF_TYPE,
  isPremiumRailIntent,
} from "@/lib/scheduling/hooks";
import type { ScheduleIntent } from "@/lib/scheduling/types";

const PER_PLATFORM = priceCredits("PREMIUM_POST", 1);
/** Read from the table, never retyped — the whole point of a versioned rate. */
const BOOST_MONTHLY = priceCredits("BOOSTED_CAMPAIGN", 1);

/**
 * `isPremiumRailIntent` also requires the handoff Sheet to be CONFIGURED — an
 * unconfigured service downgrades the post to the free rail, so charging for it
 * would bill a creator for a partner post that quietly auto-published. Every
 * environment that exists has it unset, so the suite must set it to exercise
 * the charging arm at all.
 */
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
    ...over,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
describe("an existing NORMAL deal is completely unchanged", () => {
  it("never reaches the boosted rail, however the flag is crafted", () => {
    for (const chosen of [undefined, null, false, true] as const) {
      expect(
        resolvePublishRouting({
          plan: "PRO",
          premiumRail: chosen,
          premiumRailAvailable: true,
          campaignBoosted: false,
        }),
      ).toBe("AUTO_PUBLISH");
    }
  });

  it("can never be STAMPED boosted either, so the freeze cannot read a false history", () => {
    for (const chosen of [undefined, null, false, true] as const) {
      expect(stampPremiumRail(false, chosen)).toBe(false);
    }
  });

  it("is charged nothing for a post, on any plan", () => {
    for (const plan of ["LITE", "PRO", "MAX"] as const) {
      expect(isPremiumRailIntent(intent({ plan }), plan, false)).toBe(false);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a BOOSTED deal now carries both rails", () => {
  it("defaults to boosted when the creator has not chosen — the queued-post guarantee", () => {
    // Every ScheduledPost row written before 2026-08-29, and every caller not
    // yet taught the toggle, passes nothing here. They must keep boost-posting.
    for (const notChosen of [undefined, null] as const) {
      expect(stampPremiumRail(true, notChosen)).toBe(true);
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

  it("posts NORMALLY, for FREE, when the creator opts out on that post", () => {
    expect(stampPremiumRail(true, false)).toBe(false);
    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: false,
        premiumRailAvailable: true,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
    // …and the charge follows the SAME predicate, so it cannot disagree.
    expect(
      isPremiumRailIntent(intent({ premiumRail: false }), "PRO", true),
    ).toBe(false);
    expect(postRailCost({ rail: "NORMAL", unitCredits: PER_PLATFORM, platformCount: 4 }))
      .toEqual({ credits: 0, warmupIncluded: false });
  });

  it("still boost-posts, and is charged, when the creator keeps the default", () => {
    expect(isPremiumRailIntent(intent({ premiumRail: true }), "PRO", true)).toBe(true);
  });

  /**
   * ⛳ THE FINALIZE PATCH IS THE PATH MOST POSTS TAKE, and until 2026-08-30 it
   * FORCED `premiumRail = true` on any boosted deal, ignoring the request. That
   * made the new toggle a control that changed nothing and charged anyway:
   * `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so both compose surfaces finalize
   * a pre-created draft with a PATCH. Source-scanned for the same reason the
   * Drive path is: it pins the DERIVATION, not one sampled outcome.
   */
  it("the finalize PATCH stamps through the shared derivation, not a forced true", () => {
    const src = readFileSync(
      join(process.cwd(), "app/api/posts/[id]/route.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /stampPremiumRail\(\s*campaignBoostedForStamp,\s*requestedPremiumRail,?\s*\)/,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a boosted post costs N × the per-platform rate", () => {
  it("scales with the platform count, through the shared helper", () => {
    for (const n of [1, 2, 3, 4]) {
      expect(premiumPostTotalCredits(PER_PLATFORM, n)).toBe(PER_PLATFORM * n);
      expect(
        postRailCost({ rail: "BOOSTED", unitCredits: PER_PLATFORM, platformCount: n }),
      ).toEqual({ credits: PER_PLATFORM * n, warmupIncluded: true });
    }
    // The 4-platform ceiling is exactly the old v2 flat price — nobody who
    // already posts everywhere pays more (lib/credits/rates.ts v3).
    expect(premiumPostTotalCredits(PER_PLATFORM, 4)).toBe(2);
  });

  it("floors at one platform and passes null through", () => {
    expect(premiumPostTotalCredits(PER_PLATFORM, 0)).toBe(PER_PLATFORM);
    expect(premiumPostTotalCredits(PER_PLATFORM, null)).toBeNull();
    expect(
      postRailCost({ rail: "BOOSTED", unitCredits: PER_PLATFORM, platformCount: null })
        .credits,
    ).toBeNull();
  });

  it("warm-up is boosted-only, because the action is coupled and cannot be split", () => {
    // Owner 2026-08-08: "posting + autowarmup should be coupled together".
    // There is no priced warmup action, so a normal post structurally has none.
    expect(postRailCost({ rail: "BOOSTED", unitCredits: PER_PLATFORM, platformCount: 1 }).warmupIncluded).toBe(true);
    expect(postRailCost({ rail: "NORMAL", unitCredits: PER_PLATFORM, platformCount: 1 }).warmupIncluded).toBe(false);
    expect(() => priceCredits("WARMUP" as never, 1)).toThrow();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the monthly boosted fee is untouched by any of this", () => {
  it("is a different action, a different key, and still charged once per cycle", () => {
    // ⚠️ READ FROM THE TABLE. Several docblocks in this repo say "50 credits
    // per month" for an extra boosted campaign; the rate table actually prices
    // it at 30. The table is authoritative — a literal here would pin prose.
    expect(BOOST_MONTHLY).toBe(priceCredits("BOOSTED_CAMPAIGN", 1));
    expect(BOOST_MONTHLY).toBeGreaterThan(0);
    // Per CAMPAIGN per CYCLE — not per post, not per platform.
    const key = boostedCampaignChargeKey("camp-1", "2026-08");
    expect(key).toBe(boostedCampaignChargeKey("camp-1", "2026-08"));
    expect(key).not.toBe(boostedCampaignChargeKey("camp-1", "2026-09"));
    expect(key).not.toBe(boostedCampaignChargeKey("camp-2", "2026-08"));
    // …and it shares NOTHING with the per-post key, so a post can never
    // replay-ack the monthly charge or vice versa.
    expect(key).not.toBe(scheduledPostChargeKey("camp-1"));
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

  it("does not multiply by platforms, unlike the post charge", () => {
    expect(priceCredits("BOOSTED_CAMPAIGN", 2)).toBe(BOOST_MONTHLY * 2); // 2 campaigns, not 2 platforms
    expect(priceCredits("PREMIUM_POST", 4)).toBe(PER_PLATFORM * 4);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the two account sets stay separate", () => {
  const partner = {
    id: "acct-partner",
    platform: "INSTAGRAM",
    provider: PARTNER_PROVIDER,
    accessToken: PARTNER_ACCESS_TOKEN,
    providerAccountId: null,
  };
  const oauth = {
    id: "acct-oauth",
    platform: "INSTAGRAM",
    provider: "POST_FOR_ME",
    accessToken: "aes-256-gcm-ciphertext",
    providerAccountId: "pfm-1",
  };

  it("the rail predicate tells them apart by the TOKEN, not the provider name", () => {
    expect(hasApiRail(oauth)).toBe(true);
    expect(hasApiRail(partner)).toBe(false);
    // Whitespace is not a token either.
    expect(hasApiRail({ ...partner, accessToken: "   " })).toBe(false);
  });

  it("a NORMAL post can never publish through a partner handle", () => {
    expect(() => assertApiRail(partner, "normal-rail post")).toThrow(NoApiRailError);
    expect(() => assertApiRail(oauth, "normal-rail post")).not.toThrow();
  });

  it("the same social account may sit in BOTH sets — no unique collision", () => {
    // `@@unique([userId, platform, platformUserId])`. A partner handle's id is
    // namespaced, so the creator's OAuth row for the same @handle coexists.
    const handle = "ripplecreator";
    const partnerId = `${PARTNER_PLATFORM_USER_ID_PREFIX}${handle}`;
    const oauthId = "17841400000000000"; // a real IG user id
    expect(partnerId).not.toBe(oauthId);
    expect(partnerId.startsWith(PARTNER_PLATFORM_USER_ID_PREFIX)).toBe(true);
    expect(oauthId.startsWith(PARTNER_PLATFORM_USER_ID_PREFIX)).toBe(false);
  });

  it("a partner handle stores no credential — only a handle", () => {
    expect(PARTNER_ACCESS_TOKEN).toBe("");
    expect(hasApiRail({ accessToken: PARTNER_ACCESS_TOKEN })).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("SOURCE GUARD — exactly ONE debit path for a post", () => {
  /**
   * The recurring defect this repo pays for is "two doors to one write, only
   * one does the work". Making the rail switchable is precisely the change that
   * invites a second debit beside the existing one, so this scans the tree.
   *
   * ponytail: windowed regex over the source, in the style of
   * campaign-bind-guard-coverage.test.ts. It over-matches far more readily than
   * it under-matches; an extra file just has to justify itself below.
   */
  const ROOT = process.cwd();
  const SEARCH_DIRS = ["app", "lib", "worker"];

  /** Files allowed to name the posting action. Each entry is a claim. */
  const ALLOWED: Record<string, string> = {
    "lib/swello/authorization.ts":
      "Disabled Swello authorization reuses the scheduling rate/key and credit lock; " +
      "its atomic source/funding/intent contract is proved by swello-authorization.integration.test.ts.",
    "lib/credits/rates.ts": "IS the rate table — the only place a price is written.",
    "lib/scheduling/hooks.ts":
      "IS the single charge seam. Owns the debit, the refund and the key.",
    "lib/credits/premium-post-cost.ts":
      "Pure display arithmetic. Takes a unit price as an argument, holds none, " +
      "and performs no I/O — it can quote a number but can never debit one.",
  };

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === ".next" || entry === "__tests__") continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
    }
    return out;
  }

  it("only the scheduling seam actually debits the posting action", () => {
    const offenders: string[] = [];
    for (const dir of SEARCH_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = file.slice(ROOT.length + 1);
        if (rel in ALLOWED) continue;
        const src = readFileSync(file, "utf8");
        // A debit call site that also names the premium posting action within
        // the same 800-character window is a second door.
        const debits = [...src.matchAll(/debitCredits(InTx)?\s*\(/g)];
        for (const m of debits) {
          const window = src.slice(
            Math.max(0, m.index! - 800),
            Math.min(src.length, m.index! + 800),
          );
          if (/PREMIUM_POST|SCHEDULED_POST_BILLABLE_ACTION/.test(window)) {
            offenders.push(rel);
            break;
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the one seam still names one action, one refType and one key shape", () => {
    expect(SCHEDULED_POST_BILLABLE_ACTION).toBe("PREMIUM_POST");
    expect(SCHEDULED_POST_REF_TYPE).toBe("SCHEDULED_POST");
    // One key per post GROUP, never per PostTarget — so a 4-platform post is
    // priced at 4 units and debited exactly ONCE.
    expect(scheduledPostChargeKey("post-1")).toBe(scheduledPostChargeKey("post-1"));
    expect(scheduledPostChargeKey("post-1")).not.toContain("target");
  });
});
