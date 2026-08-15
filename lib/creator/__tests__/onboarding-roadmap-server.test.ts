import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { count: vi.fn() },
    driveWatchFolder: { count: vi.fn() },
    connectedAccount: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
    // The two 2026-08-08 onboarding gates read one User row (discordUserId +
    // partnerCallBookedAt). Added to the mock rather than the loader being
    // reshaped to avoid it: it is a single indexed lookup that runs inside the
    // existing Promise.all.
    user: { findUnique: vi.fn() },
  },
  getPlanStatus: vi.fn(),
  getPartnerCallBookingUrl: vi.fn(),
  isDiscordLinkConfigured: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/plan", () => ({ getPlanStatus: mocks.getPlanStatus }));
// The booking URL is a SETTINGS read, not an env read, so it is mocked at the
// resolver rather than by poking process.env.
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: () => mocks.getPartnerCallBookingUrl(),
}));
// Discord link configuration IS an env read. Mocked so these cases state the
// deployment posture explicitly instead of inheriting whatever the test
// environment happens to have set.
vi.mock("@/lib/discord/community-config", () => ({
  isDiscordLinkConfigured: () => mocks.isDiscordLinkConfigured(),
}));

import {
  getCreatorOnboardingRoadmap,
  loadCreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap";

const USER_ID = "creator-1";

function seedCounts(counts: {
  campaigns?: number;
  /**
   * Live BOOSTED campaigns (2026-08-14 — replaces plan tier as the
   * partner-call gate's key). Defaults to 0: the production-today posture,
   * where every campaign is NORMAL.
   */
  boostedCampaigns?: number;
  /**
   * ⚠️⚠️ SCOPED, CORRECTED 2026-08-14 (same day as the re-key, a real bug
   * caught before ship): live connected accounts bound to a BOOSTED campaign
   * SPECIFICALLY — the partner-call grandfather clause's escape hatch. This
   * is DELIBERATELY a separate count from `accounts` below: the FIRST cut of
   * this test file's seed helper fed ONE mocked value to BOTH, which would
   * have hidden the exact bug it was supposed to catch — a NORMAL-campaign
   * account (counted by `accounts`) silently satisfying the gate for an
   * unrelated boosted campaign. Defaults to 0.
   */
  boostedCampaignAccounts?: number;
  driveFolders?: number;
  /** Live connected accounts, ANY campaign — feeds the "accounts" roadmap step, NOT the partner-call gate. */
  accounts?: number;
  plannedPosts?: number;
  publishedPosts?: number;
}) {
  // Two DISTINCT `campaign.count` calls now (total, then boosted-only) — see
  // the loader's Promise.all order. `mockResolvedValueOnce` is consumed in
  // CALL order, which is the array's declaration order.
  mocks.prisma.campaign.count.mockReset();
  mocks.prisma.campaign.count
    .mockResolvedValueOnce(counts.campaigns ?? 0)
    .mockResolvedValueOnce(counts.boostedCampaigns ?? 0);
  mocks.prisma.driveWatchFolder.count.mockResolvedValue(counts.driveFolders ?? 0);
  // Two DISTINCT `connectedAccount.count` calls, in the loader's declared
  // order: boosted-scoped FIRST (the partner-call gate), then the GLOBAL
  // count (the "accounts" step) second.
  mocks.prisma.connectedAccount.count.mockReset();
  mocks.prisma.connectedAccount.count
    .mockResolvedValueOnce(counts.boostedCampaignAccounts ?? 0)
    .mockResolvedValueOnce(counts.accounts ?? 0);
  mocks.prisma.scheduledPost.count.mockReset();
  mocks.prisma.scheduledPost.count
    .mockResolvedValueOnce(counts.plannedPosts ?? 0)
    .mockResolvedValueOnce(counts.publishedPosts ?? 0);
}

function seedPlan(plan: string, isTrialing = false) {
  mocks.getPlanStatus.mockResolvedValue({
    plan,
    trial: isTrialing ? { isTrialing: true } : { isTrialing: false },
  });
}

/**
 * The 2026-08-08 gate inputs. DEFAULTS ARE THE PRODUCTION-TODAY POSTURE:
 * Discord is unconfigured everywhere (no DISCORD_CLIENT_ID) and nobody has
 * attested. The booking URL DOES default to configured, because the settings
 * column is seeded with a real link — so the partner-call step is live on a
 * handoff plan out of the box, and every pre-existing case below therefore
 * exercises the change rather than tiptoeing around it.
 */
function seedGates(over: {
  discordConfigured?: boolean;
  discordUserId?: string | null;
  partnerCallBookedAt?: Date | null;
  bookingUrl?: string | null;
} = {}) {
  mocks.isDiscordLinkConfigured.mockReturnValue(over.discordConfigured ?? false);
  mocks.prisma.user.findUnique.mockResolvedValue({
    discordUserId: over.discordUserId ?? null,
    partnerCallBookedAt: over.partnerCallBookedAt ?? null,
  });
  mocks.getPartnerCallBookingUrl.mockResolvedValue(
    over.bookingUrl === undefined ? "https://calendar.app.google/seeded" : over.bookingUrl,
  );
}

describe("loadCreatorOnboardingSignals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("FREE");
    seedCounts({});
    seedGates();
  });

  it("queries prisma with the acting user id and archived filter", async () => {
    await loadCreatorOnboardingSignals(USER_ID);

    expect(mocks.getPlanStatus).toHaveBeenCalledWith(USER_ID);
    expect(mocks.prisma.campaign.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, archivedAt: null },
    });
    expect(mocks.prisma.driveWatchFolder.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, driveTokenExpiry: { not: null } },
    });
    expect(mocks.prisma.connectedAccount.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, disconnectedAt: null },
    });
    expect(mocks.prisma.scheduledPost.count).toHaveBeenCalledTimes(2);
  });

  it("queries planned posts with active status filter, including PARTIALLY_PUBLISHED", async () => {
    await loadCreatorOnboardingSignals(USER_ID);
    const plannedCall = mocks.prisma.scheduledPost.count.mock.calls[0]?.[0];
    expect(plannedCall?.where?.status?.in).toEqual(
      expect.arrayContaining([
        "SCHEDULED",
        "PENDING_APPROVAL",
        "PUBLISHING",
        "PUBLISHED",
        "PARTIALLY_PUBLISHED",
        "FAILED",
      ]),
    );
  });

  it("returns driveLinked true when linked folders exist", async () => {
    seedCounts({ driveFolders: 2 });
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.driveLinked).toBe(true);
  });

  it("sets requiresDrive false for free non-trial users", async () => {
    seedPlan("FREE", false);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.requiresDrive).toBe(false);
    expect(signals.effectivePlan).toBe("FREE");
    expect(signals.isTrialing).toBe(false);
  });

  // ── INVERTED 2026-08-08 ──────────────────────────────────────────────────
  // These two used to assert `requiresDrive: true` — for trialing FREE users
  // and for PRO/MAX/ADMIN. Owner: "For the new onboarding flow don't require
  // people to connect their Google Drive. I'm moving away from that onto just
  // using Ripple." The LOADER is where that used to be decided, so it is the
  // right layer to pin the new answer: no plan, and no trial, is told Drive is
  // required. Cases kept one-for-one so the diff reads as a flip, not as lost
  // coverage.
  it("sets requiresDrive FALSE for trialing free users too (was true)", async () => {
    seedPlan("FREE", true);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.requiresDrive).toBe(false);
    expect(signals.isTrialing).toBe(true);
  });

  it.each(["PRO", "MAX", "ADMIN"] as const)(
    "sets requiresDrive FALSE for %s plan (was true)",
    async (plan) => {
      seedPlan(plan, false);
      const signals = await loadCreatorOnboardingSignals(USER_ID);
      expect(signals.requiresDrive).toBe(false);
      expect(signals.effectivePlan).toBe(plan);
    },
  );

  it("defaults to FREE when plan status is null", async () => {
    mocks.getPlanStatus.mockResolvedValue(null);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.effectivePlan).toBe("FREE");
    expect(signals.requiresDrive).toBe(false);
  });

  it("returns all signal counts from prisma", async () => {
    seedCounts({
      campaigns: 3,
      driveFolders: 1,
      accounts: 2,
      plannedPosts: 5,
      publishedPosts: 1,
    });
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals).toMatchObject({
      campaignCount: 3,
      driveLinked: true,
      accountCount: 2,
      plannedPostCount: 5,
      publishedPostCount: 1,
    });
  });
});

describe("getCreatorOnboardingRoadmap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedGates();
  });

  it("builds a roadmap from loaded signals", async () => {
    seedCounts({
      campaigns: 1,
      driveFolders: 1,
      accounts: 1,
      plannedPosts: 2,
      publishedPosts: 0,
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.effectivePlan).toBe("PRO");
    // INVERTED 2026-08-08: was `.toBe(true)` here (a PRO creator), and the
    // drive step was asserted `skipped: false`. A PRO creator's roadmap now
    // has no drive step at all.
    expect(roadmap.requiresDrive).toBe(false);
    expect(roadmap.nextStep?.id).toBe("publish");
    // Plan step is complete (plannedPosts: 2) — owner directive 2026-07-17:
    // focusMode now clears at plan, not publish, so it's false here even
    // though publish is still the nextStep.
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.steps.map((s) => s.id)).not.toContain("drive");
  });

  it("a PRO roadmap and a FREE roadmap now have the SAME step list (was: drive only on PRO)", async () => {
    // INVERTED 2026-08-08. This case used to be "skips drive in roadmap for
    // free non-trial users" — i.e. it asserted the ONE tier-dependent
    // difference in the checklist. That difference is gone, so the case now
    // pins its absence: `total` for a plain creator stays 4 (unchanged — the
    // FREE number was always 4, and PRO has come DOWN to it, so nobody's
    // denominator grew), and nextStep is still "accounts".
    // bookingUrl: null on BOTH so the partner-call gate is skipped either way
    // and the only thing this case can be measuring is the Drive step. (On a
    // PRO plan with a booking URL the partner call is live, which would make
    // the two roadmaps differ for a reason that has nothing to do with Drive.)
    seedGates({ bookingUrl: null });
    seedPlan("FREE", false);
    seedCounts({ campaigns: 1 });
    const free = await getCreatorOnboardingRoadmap(USER_ID);

    seedGates({ bookingUrl: null });
    seedPlan("PRO", false);
    seedCounts({ campaigns: 1 });
    const pro = await getCreatorOnboardingRoadmap(USER_ID);

    expect(free.requiresDrive).toBe(false);
    expect(pro.requiresDrive).toBe(false);
    expect(free.steps.map((s) => s.id)).not.toContain("drive");
    expect(pro.steps.map((s) => s.id)).toEqual(free.steps.map((s) => s.id));
    expect(free.total).toBe(4);
    expect(pro.total).toBe(4);
    expect(free.nextStep?.id).toBe("accounts");
    expect(pro.nextStep?.id).toBe("accounts");
  });

  it("returns completed roadmap when all signals are satisfied", async () => {
    seedPlan("MAX");
    seedCounts({
      campaigns: 1,
      driveFolders: 1,
      accounts: 1,
      plannedPosts: 3,
      publishedPosts: 1,
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.nextStep).toBeNull();
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.pct).toBe(100);
  });
});

describe("the 2026-08-08 gates, wired end to end through the loader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedGates();
    seedCounts({ campaigns: 1 });
  });

  it("DISCORD UNCONFIGURED (production today) → the step is skipped, nobody is held", async () => {
    // isDiscordLinkConfigured() reads process.env, and NO environment sets
    // DISCORD_CLIENT_ID as this ships. That must produce an ABSENT step, not a
    // blocked one.
    seedGates({ discordConfigured: false });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.skipped).toBe(true);
    expect(roadmap.nextStep?.id).not.toBe("discord");
  });

  it("DISCORD CONFIGURED + unlinked → the step is live and becomes the next thing to do", async () => {
    seedGates({ discordConfigured: true, discordUserId: null });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "discord");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
  });

  it("DISCORD CONFIGURED + linked → complete", async () => {
    seedGates({ discordConfigured: true, discordUserId: "123456789012345678" });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(true);
  });

  it("PRO with a BOOSTED campaign, no accounts, no attestation → the partner call is live and unmet", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, accounts: 0 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "partner-call");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
    expect(roadmap.nextStep?.id).toBe("partner-call");
  });

  // ── INVERTED 2026-08-14 ──────────────────────────────────────────────────
  // This used to be "PRO with no accounts and no attestation → the partner
  // call is live and unmet" with NO boosted-campaign signal at all — plan
  // tier alone was the gate. Owner: "Maybe boosted campaigns, you can just
  // connect ... for the unboosted ones it's one where you can just connect it
  // with the Oauth" (confirmed). THE LOOSENING: a PRO creator with a NORMAL
  // (non-boosted) campaign is no longer held, however many campaigns they
  // have. See lib/creator/partner-call.ts's module header.
  it("PRO with a NORMAL (non-boosted) campaign → the partner call is SKIPPED (was: live) — THE LOOSENING", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 0, accounts: 0 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "partner-call");
    expect(step?.skipped).toBe(true);
    expect(step?.completed).toBe(true); // skipped ⇒ trivially satisfied
    expect(roadmap.nextStep?.id).not.toBe("partner-call");
  });

  it("a boosted-campaign creator who ALREADY has an account bound to a BOOSTED campaign → satisfied without ever attesting", async () => {
    // The retroactive-lockout guard, exercised through the real loader: an
    // existing creator must not wake up behind a new gate on deploy day.
    // `boostedCampaignAccounts` — NOT `accounts` — is what the loader's
    // partner-call query is scoped to; see the `THE FIX` test right below,
    // which pins that a global `accounts` count is NOT enough.
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignAccounts: 1, accounts: 1 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "partner-call")?.completed).toBe(true);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // THE FIX (2026-08-14, same day as the re-key). A real bug, caught before
  // ship: the FIRST cut of this loader queried `connectedAccount.count`
  // GLOBALLY (any campaign) and fed that straight into the partner-call
  // gate. Since NORMAL campaigns now self-serve OAuth freely (this SAME
  // re-key), a creator who has ever connected an account to an unrelated
  // NORMAL campaign would have sailed past the call requirement on a BRAND
  // NEW boosted campaign — exactly the owner's stated NO: "Obviously the one
  // they choose they'll need to reset up the account connections on the
  // call." This is the loader-level pin of the fix; the pure-function pin
  // lives in lib/creator/__tests__/partner-call.test.ts.
  it("⛔ THE BUG THIS FIXES: a creator with accounts ONLY on a NORMAL campaign is STILL held for a NEW boosted one", async () => {
    // `accounts: 3` — plenty of live, GLOBAL connected accounts (e.g. from a
    // NORMAL campaign, self-served). `boostedCampaignAccounts: 0` — NONE of
    // them are bound to a boosted campaign. `boostedCampaigns: 1` — this
    // creator just created one. The gate must fire.
    seedCounts({ campaigns: 2, boostedCampaigns: 1, boostedCampaignAccounts: 0, accounts: 3 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "partner-call");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
    expect(roadmap.nextStep?.id).toBe("partner-call");
    // The "accounts" step (a DIFFERENT, unscoped signal) is correctly
    // unaffected and still completes off the same global count — proving
    // the two counts are genuinely independent, not one renamed.
    expect(roadmap.steps.find((s) => s.id === "accounts")?.completed).toBe(true);
  });

  it("the boosted-campaign-accounts query is scoped by the CAMPAIGN RELATION, not the bare userId", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, accounts: 0 });
    await loadCreatorOnboardingSignals(USER_ID);
    const firstAccountCall = mocks.prisma.connectedAccount.count.mock.calls[0]?.[0];
    expect(firstAccountCall).toMatchObject({
      where: expect.objectContaining({
        userId: USER_ID,
        disconnectedAt: null,
        campaign: expect.objectContaining({
          is: expect.objectContaining({ fulfilment: "BOOSTED" }),
        }),
      }),
    });
  });

  it("a boosted-campaign creator who attested → satisfied", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, accounts: 0 });
    seedGates({ partnerCallBookedAt: new Date("2026-08-08T09:00:00Z") });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "partner-call")?.completed).toBe(true);
  });

  it("NO BOOKING URL configured → the partner call is skipped even with a boosted campaign", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, accounts: 0 });
    seedGates({ bookingUrl: null });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "partner-call")?.skipped).toBe(true);
  });

  it("the UNDEPLOYED `fulfilment` migration (boosted-count query throws) → fails closed to SKIPPED, not blocked", async () => {
    // The counterpart of admin-connect's own fail-closed test, at this layer:
    // an undeployed migration must never turn into a false gate that locks a
    // creator behind a call with no evidence they were ever boosted.
    mocks.prisma.campaign.count.mockReset();
    mocks.prisma.campaign.count
      .mockResolvedValueOnce(1) // campaignCount — unaffected
      .mockRejectedValueOnce(
        Object.assign(new Error('column "fulfilment" does not exist'), { code: "P2022" }),
      );
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "partner-call")?.skipped).toBe(true);
  });

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s with a boosted campaign is STILL held — the gate no longer reads plan at all",
    async (plan) => {
      // In practice a LITE/FREE/ADMIN creator can never actually have a
      // boosted campaign (boostedCampaignEntitlement is 0 for all three,
      // lib/plan/boosted-campaigns.ts) — but the loader itself no longer
      // checks plan for this gate, so this proves the boosted signal alone
      // decides it, whatever the plan says.
      seedPlan(plan);
      seedCounts({ campaigns: 1, boostedCampaigns: 1, accounts: 0 });
      const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
      expect(roadmap.steps.find((s) => s.id === "partner-call")?.skipped).toBe(false);
    },
  );

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s with NO boosted campaign never gets a partner-call step",
    async (plan) => {
      seedPlan(plan);
      seedCounts({ campaigns: 1, boostedCampaigns: 0, accounts: 0 });
      const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
      expect(roadmap.steps.find((s) => s.id === "partner-call")?.skipped).toBe(true);
    },
  );

  it("reads BOTH gate columns from ONE user row, for the acting user", async () => {
    await loadCreatorOnboardingSignals(USER_ID);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: { discordUserId: true, partnerCallBookedAt: true },
    });
  });

  it("a MISSING user row does not throw and does not block", async () => {
    // The row is always there in practice, but a null must degrade to "not
    // linked / not attested", never to an exception that 500s the roadmap.
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignAccounts: 1, accounts: 1 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(false);
    expect(roadmap.steps.find((s) => s.id === "partner-call")?.completed).toBe(true);
  });
});
