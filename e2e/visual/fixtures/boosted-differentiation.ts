/**
 * Fixtures for the boosted-vs-normal differentiation harness.
 *
 * Owner, 2026-08-14: *"with boosted posts and campaigns make sure that the
 * planner slideout and other surfaces that share the normal post thing are
 * differentiated"* — so every fixture below comes in a BOOSTED and a NORMAL
 * flavour, and the harness renders them SIDE BY SIDE. A mark that only looks
 * obvious in isolation is exactly the failure mode being checked for.
 *
 * Shaped exactly as the real endpoints return them (`GET /api/campaigns`,
 * `GET /api/posts`, `GET /api/campaigns/:id/boost`, `GET /api/posts/premium-rail`),
 * so the REAL components are rendered against a stubbed `fetch`. No database,
 * no auth.
 *
 * THE GATE IS NOT ALWAYS-TRUE. A single planEligible/railAvailable true plus
 * requiredCredits: 1 stub hides the three states the control is designed
 * around (ineligible hides, rail locked hides, credit short greys with a
 * reason). Each world below is a real PremiumRailGate the product can return.
 */

import {
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";

export const BOOSTED_CAMPAIGN_ID = "camp-boosted";
export const NORMAL_CAMPAIGN_ID = "camp-normal";
export const BOOST_ON_CAMPAIGN_ID = "camp-boosted-on";
export const BOOST_INELIGIBLE_CAMPAIGN_ID = "camp-boost-ineligible";
export const BOOST_LOCKED_CAMPAIGN_ID = "camp-boost-locked";
export const BOOST_SHORT_CAMPAIGN_ID = "camp-boost-short";
/**
 * ⛳ BOOSTED, PAID, AND THE SETUP CALL NOT BOOKED YET (owner, 2026-08-31:
 * *"yeah require a booked meeting to get social media accounts set up for
 * boosted campaigns but dont make it make the boosted account pending"*).
 * Boosting is instant now, so this state is reachable and is the one the
 * 2026-08-31 copy rewrite was aimed at. It had no harness slot at all.
 */
export const BOOST_CALL_PENDING_CAMPAIGN_ID = "camp-boost-call-pending";

/** Worlds the premium-rail gate can actually be in. */
export type PremiumRailGateWorld =
  | "eligible"
  | "ineligible"
  | "railLocked"
  | "creditShort";

export const HARNESS_PREMIUM_RAIL_GATES: Record<
  PremiumRailGateWorld,
  PremiumRailGate
> = {
  /** PRO, Sheet up, balance covers a multi-platform post. */
  eligible: {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 120,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
  },
  /** LITE. The partner does not serve this tier. Control renders nothing. */
  ineligible: {
    plan: "LITE",
    planEligible: false,
    railAvailable: true,
    creditMetered: false,
    balanceCredits: 0,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: null,
  },
  /** PRO, but this deployment cannot deliver (handoff Sheet down). Hidden. */
  railLocked: {
    plan: "PRO",
    planEligible: true,
    railAvailable: false,
    creditMetered: true,
    balanceCredits: 120,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
  },
  /** PRO, Sheet up, balance is zero. Offered, greyed, names the shortfall. */
  creditShort: {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 0,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
  },
};

/** Slideout ?state= suffix to which gate the stub returns. */
export function premiumRailGateWorldFromSlideoutState(
  state: string,
): PremiumRailGateWorld {
  if (state.includes("ineligible")) return "ineligible";
  if (state.includes("rail-locked")) return "railLocked";
  if (state.includes("credit-short")) return "creditShort";
  return "eligible";
}

/** `GET /api/campaigns` — the planner/composer payload. */
export const HARNESS_CAMPAIGNS = [
  {
    id: BOOSTED_CAMPAIGN_ID,
    name: "Sleep Gummies",
    color: "#3b82f6",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-boosted",
        platform: "INSTAGRAM",
        username: "sleepgummies",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 12 },
    createdAt: "2026-06-01T00:00:00.000Z",
    description: "Nightly routine clips for the gummies launch.",
    logoUrl: null,
  },
  {
    id: NORMAL_CAMPAIGN_ID,
    name: "Desk Setup Tips",
    color: "#a855f7",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "NORMAL" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-normal",
        platform: "TIKTOK",
        username: "deskdaily",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 8 },
    createdAt: "2026-06-04T00:00:00.000Z",
    description: "Weekly desk tours and cable-management clips.",
    logoUrl: null,
  },
  {
    /** Long name + boosted: the 390px truncation check. A badge that wraps or
     *  gets clipped away at mobile width has stopped differentiating anything. */
    id: "camp-boosted-long",
    name: "Q4 Holiday Gift Guide — Extended Cut Collaboration",
    color: "#22c55e",
    brandId: null,
    brand: null,
    dailyVideos: 0,
    driveWatchFolder: null,
    fulfilment: "BOOSTED" as const,
    defaultHashtags: null,
    connectedAccounts: [
      {
        id: "acc-long",
        platform: "TIKTOK",
        username: "giftguide",
        tokenExpiresAt: null,
        provider: "POST_FOR_ME",
      },
    ],
    requiredPlatforms: [],
    _count: { scheduledPosts: 3 },
    createdAt: "2026-06-08T00:00:00.000Z",
    description: null,
    logoUrl: null,
  },
];

function row(over: Record<string, unknown>) {
  return {
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    video: { id: "vid", filename: "clip.mp4", thumbnailUrl: null },
    targets: [{ viewCount: null, connectedAccount: { platform: "TIKTOK" } }],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
    filledFromDriveAt: null,
    reviewLink: null,
    ...over,
  };
}

/** `GET /api/posts` — three rows, alternating rails so the pair is adjacent. */
export const HARNESS_POSTS = [
  row({
    id: "post-boosted",
    description: "Night routine, take 3",
    scheduledAt: "2026-08-20T15:00:00.000Z",
    campaignId: BOOSTED_CAMPAIGN_ID,
  }),
  row({
    id: "post-normal",
    description: "Cable management in 30 seconds",
    scheduledAt: "2026-08-20T17:00:00.000Z",
    campaignId: NORMAL_CAMPAIGN_ID,
  }),
  row({
    id: "post-boosted-long",
    description: "Gift guide part one",
    scheduledAt: "2026-08-20T19:00:00.000Z",
    campaignId: "camp-boosted-long",
  }),
];

/** The real production calendar, so the CTA is not a dead link in the harness. */
export const HARNESS_BOOKING_URL = "https://calendar.app.google/qxYquvptmbEYugkJA";

/** `GET /api/campaigns/:id/boost` — the BoostCampaignPanel preview wire. */
export function boostPreview(over: Record<string, unknown> = {}) {
  return {
    available: true,
    eligible: true,
    campaignId: BOOSTED_CAMPAIGN_ID,
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 1,
    remainingIncluded: 1,
    chargeCredits: 0,
    recurringCredits: 50,
    cycleKey: "2026-08",
    nextChargeAt: "2026-09-14T00:00:00.000Z",
    balanceCredits: 120,
    shortfallCredits: 0,
    blockedReason: null,
    ...over,
  };
}

/** Named boost-panel worlds. Not always available+eligible. */
export function boostPreviewFor(
  world:
    | "off"
    | "on"
    | "ineligible"
    | "unavailable"
    | "creditShort"
    | "callPending",
) {
  switch (world) {
    case "off":
      return boostPreview();
    case "on":
      return boostPreview({
        campaignId: BOOST_ON_CAMPAIGN_ID,
        boosted: true,
        boostedAt: "2026-07-01T00:00:00.000Z",
        activeCount: 1,
        remainingIncluded: 0,
        // Call already booked: no setup step, and the quiet footnote link is
        // the only booking affordance on the card.
        partnerCallRequired: false,
        partnerCallBookingUrl: HARNESS_BOOKING_URL,
      });
    case "callPending":
      return boostPreview({
        campaignId: BOOST_CALL_PENDING_CAMPAIGN_ID,
        boosted: true,
        boostedAt: "2026-09-01T00:00:00.000Z",
        activeCount: 1,
        remainingIncluded: 0,
        balanceCredits: 0,
        partnerCallRequired: true,
        partnerCallBookingUrl: HARNESS_BOOKING_URL,
      });
    case "ineligible":
      return boostPreview({
        campaignId: BOOST_INELIGIBLE_CAMPAIGN_ID,
        eligible: false,
      });
    case "unavailable":
      return boostPreview({
        campaignId: BOOST_LOCKED_CAMPAIGN_ID,
        available: false,
      });
    case "creditShort":
      return boostPreview({
        campaignId: BOOST_SHORT_CAMPAIGN_ID,
        chargeCredits: 50,
        remainingIncluded: 0,
        balanceCredits: 10,
        shortfallCredits: 40,
      });
    default: {
      const _never: never = world;
      return _never;
    }
  }
}
