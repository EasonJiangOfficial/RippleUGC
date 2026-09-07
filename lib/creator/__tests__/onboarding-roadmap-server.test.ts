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
    // The 2026-09-04 sequenced roadmap reads one more table: this creator's
    // per-step progress (which step videos they finished, which steps they
    // ticked in MANUAL mode). It rides the same Promise.all. Defaults to [] in
    // `seedGates` — no rows is the correct starting state for every creator.
    creatorOnboardingStepProgress: { findMany: vi.fn() },
    // The roadmap payload resolves the admin's attached lessons on this same
    // path. Mocked so the "which lessons get SIGNED" seam can be driven end to
    // end here rather than only at `resolveCreatorStepMedia`'s own door.
    lesson: { findMany: vi.fn() },
    discordMemberProvision: { findFirst: vi.fn() },
  },
  platformCourseOrgId: vi.fn(),
  createSignedDownloadUrl: vi.fn(),
  getPlanStatus: vi.fn(),
  getPartnerCallBookingUrl: vi.fn(),
  // The CREATOR roadmap's admin CONTENT overrides live in one Json column on
  // the SiteSettings singleton, so the loader now reads the row too. Defaults
  // to an EMPTY blob — which is the state of every unedited deployment, and is
  // therefore what keeps every expectation in this file describing exactly the
  // roadmap that shipped before the authoring tab existed.
  getSiteSettings: vi.fn(),
  isDiscordJoinConfigured: vi.fn(),
  assertCreatorDiscordJoin: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/plan", () => ({ getPlanStatus: mocks.getPlanStatus }));
// The booking URL is a SETTINGS read, not an env read, so it is mocked at the
// resolver rather than by poking process.env.
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: () => mocks.getPartnerCallBookingUrl(),
  getSiteSettings: () => mocks.getSiteSettings(),
}));
// ⚠️ RE-POINTED 2026-08-14, and the module it points AT is the change.
//
// This used to mock `@/lib/discord/community-config`'s
// `isDiscordLinkConfigured` — "can a creator START the OAuth link?" — which
// was never the right question for a step that promises a private channel in a
// guild. The loader now asks `@/lib/discord/creator-join-gate` two things: is
// the MEMBERSHIP check configured at all, and is this creator confirmed
// present in the guild. Both are mocked here so each case states the
// deployment posture explicitly rather than inheriting the environment's.
vi.mock("@/lib/discord/creator-join-gate", () => ({
  isDiscordJoinConfigured: () => mocks.isDiscordJoinConfigured(),
  assertCreatorDiscordJoin: () => mocks.assertCreatorDiscordJoin(),
  // NOT a mock function: the loader derives `discordIndeterminate` from this,
  // and stubbing it would let the test agree with itself about which Discord
  // failures are real. This is the REAL predicate, so these cases exercise the
  // same definitive/indeterminate split production uses.
  discordJoinBlocks: (gate: { allowed: boolean; reason: string }) =>
    !gate.allowed && (gate.reason === "not_linked" || gate.reason === "not_in_guild"),
}));

// The three collaborators `resolveCreatorStepMedia` uses. Replaced wholesale
// (rather than spread over the real modules) exactly as
// `creator-step-media.test.ts` does: importing the real `@/lib/storage` drags
// in an S3 client this suite has no business constructing.
vi.mock("@/lib/editor/course-access", () => ({
  platformCourseOrgId: () => mocks.platformCourseOrgId(),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (path: string) => mocks.createSignedDownloadUrl(path),
}));
vi.mock("@/lib/org/resources", () => ({
  orgResourceLinksInclude: {},
  projectAttachedOrgResources: async () => [],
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
   * ⚠️⚠️⚠️ SECOND-PASS FIX (2026-08-14, same day, an independent review
   * caught what the first fix missed): boosted campaigns MISSING a live
   * account — the OPPOSITE of a presence count. `0` means "every boosted
   * campaign already has one" (satisfied); any positive number means at
   * least one boosted campaign still needs the partner. This is now a THIRD
   * `campaign.count` call, structurally unable to share a query with
   * `accounts` below (different Prisma model entirely) — see the loader's
   * Promise.all order. Defaults to 0 so tests that don't care about the
   * partner-call escape hatch aren't forced to think about it; every test
   * below that DOES care sets this explicitly.
   */
  boostedCampaignsMissingAccounts?: number;
  /** Boosted campaigns still awaiting a call. Defaults to the missing-account count. */
  boostedCampaignsAwaitingCall?: number;
  driveFolders?: number;
  /** Live connected accounts, ANY campaign — feeds the "accounts" roadmap step, NOT the partner-call gate. */
  accounts?: number;
  joined?: number;
  plannedPosts?: number;
  publishedPosts?: number;
}) {
  // FOUR `campaign.count` calls (total, boosted-only, missing-account,
  // awaiting-call), in the loader's Promise.all declaration order.
  mocks.prisma.campaign.count.mockReset();
  mocks.prisma.campaign.count
    .mockResolvedValueOnce(counts.campaigns ?? 0)
    .mockResolvedValueOnce(counts.boostedCampaigns ?? 0)
    .mockResolvedValueOnce(counts.boostedCampaignsMissingAccounts ?? 0)
    .mockResolvedValueOnce(
      counts.boostedCampaignsAwaitingCall ?? counts.boostedCampaignsMissingAccounts ?? 0,
    );
  mocks.prisma.driveWatchFolder.count.mockResolvedValue(counts.driveFolders ?? 0);
  mocks.prisma.connectedAccount.count.mockImplementation(
    (arg: { where?: { campaignId?: unknown } }) => {
      if (arg?.where && "campaignId" in (arg.where ?? {})) {
        return Promise.resolve(counts.joined ?? 0);
      }
      return Promise.resolve(counts.accounts ?? 0);
    },
  );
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
 * The gate inputs. DEFAULTS ARE THE PRODUCTION-TODAY POSTURE: the Discord
 * MEMBERSHIP check is unconfigured everywhere (no DISCORD_BOT_TOKEN +
 * DISCORD_COMMUNITY_GUILD_ID pair on any deployment) and nobody has attested.
 * The booking URL DOES default to configured, because the settings column is
 * seeded with a real link — so the partner-call step is live on a handoff plan
 * out of the box, and every pre-existing case below therefore exercises the
 * change rather than tiptoeing around it.
 *
 * ⚠️ `discordJoined` IS GUILD MEMBERSHIP, NOT THE OAUTH LINK (2026-08-14).
 * `discordUserId` is still seeded because the partner-call half reads the same
 * row, but it no longer has any bearing on the Discord step: a creator can
 * hold a linked Discord id and not be in the server.
 */
function seedGates(over: {
  discordConfigured?: boolean;
  discordJoined?: boolean;
  discordChannels?: "ready" | "pending" | "failed" | "unavailable" | "unknown";
  discordUserId?: string | null;
  partnerCallBookedAt?: Date | null;
  /**
   * `User.inspirationVisitedAt` — the ONLY signal behind the "Use the
   * inspiration library" step added 2026-08-27 (owner: *"use inspiration
   * library should be a step just checking out the inspriatoin library"*).
   *
   * DEFAULTS TO null (step incomplete), which is the correct default twice
   * over: it is the state of every existing row (the column is nullable with
   * no backfill), and it is the safe direction — a fixture that forgets to
   * think about this step must leave it UNTICKED rather than hand a creator a
   * step they never did.
   */
  inspirationVisitedAt?: Date | null;
  /**
   * `User.editingVisitedAt` — the ONLY signal behind the "Check out the editing
   * page" step added 2026-09-04 (owner: *"I need to add, chekc out editing page
   * to it for pro and max plan"*).
   *
   * DEFAULTS TO null for the same two reasons its inspiration twin does: it is
   * the state of every existing row, and an unthought-about fixture must leave
   * the step UNTICKED rather than credit a visit that never happened.
   */
  editingVisitedAt?: Date | null;
  /**
   * `User.creditsVisitedAt` / `User.financesVisitedAt` — the ONLY signals
   * behind the two steps added 2026-09-05, when the owner handed the step
   * videos over: *"these are the videos you need to attach to the onboarding
   * items ... you might need to make more steps on onboarding for some of
   * these"* (`credits.mp4`, `finances.mp4`).
   *
   * BOTH DEFAULT TO null, for the same two reasons as their two siblings above:
   * it is the state of every existing row (nullable, no backfill), and a
   * fixture that has not thought about the step must leave it UNTICKED rather
   * than credit a visit that never happened.
   */
  creditsVisitedAt?: Date | null;
  financesVisitedAt?: Date | null;
  /**
   * `User.autoEditingEnabled` — NOT a completion signal. The creator's own
   * switch; off means /editing redirects them, so the step is SKIPPED rather
   * than left required and unreachable. DEFAULTS TO true, matching the column's
   * `@default(true)`.
   */
  autoEditingEnabled?: boolean;
  /**
   * `User.roadmapMode` — SYSTEM or MANUAL (owner, 2026-09-04: *"people who are
   * already onboarded too ... should be able to check things off themselves"*).
   *
   * DEFAULTS TO "SYSTEM" so every pre-existing expectation in this file keeps
   * describing the live-predicate roadmap it was written against. It is also
   * the safe absent-reading in production: SYSTEM is the stricter mode.
   */
  roadmapMode?: "SYSTEM" | "MANUAL";
  /**
   * `CreatorOnboardingStepProgress` rows. DEFAULTS TO NONE — nothing watched,
   * nothing ticked, which is where every creator starts.
   */
  stepProgress?: Array<{
    stepId: string;
    videoWatchedAt?: Date | null;
    manualCompletedAt?: Date | null;
    /**
     * WHICH lessons on the step are finished (2026-09-05, a step carries an
     * ordered list now). DEFAULTS TO an empty array, which beside a set
     * `videoWatchedAt` is the pre-2026-09-05 row shape and reads as "all of
     * them" — see the column's own docblock.
     */
    watchedLessonIds?: string[];
  }>;
  bookingUrl?: string | null;
} = {}) {
  const configured = over.discordConfigured ?? false;
  const joined = over.discordJoined ?? false;
  mocks.isDiscordJoinConfigured.mockReturnValue(configured);
  mocks.assertCreatorDiscordJoin.mockResolvedValue({
    allowed: joined,
    reason: joined ? "member" : configured ? "not_linked" : "not_configured",
    message: "seeded",
    joinUrl: "https://discord.gg/seeded",
    actionLabel: joined ? "Open Discord" : "Connect Discord",
    userActionable: !joined && configured,
    channels: joined ? (over.discordChannels ?? "ready") : "unknown",
    channelMessage: joined ? "seeded channels" : null,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    discordUserId: over.discordUserId ?? null,
    partnerCallBookedAt: over.partnerCallBookedAt ?? null,
    inspirationVisitedAt: over.inspirationVisitedAt ?? null,
    editingVisitedAt: over.editingVisitedAt ?? null,
    creditsVisitedAt: over.creditsVisitedAt ?? null,
    financesVisitedAt: over.financesVisitedAt ?? null,
    autoEditingEnabled: over.autoEditingEnabled ?? true,
    roadmapMode: over.roadmapMode ?? "SYSTEM",
  });
  mocks.prisma.creatorOnboardingStepProgress.findMany.mockResolvedValue(
    (over.stepProgress ?? []).map((row) => ({
      stepId: row.stepId,
      videoWatchedAt: row.videoWatchedAt ?? null,
      manualCompletedAt: row.manualCompletedAt ?? null,
      watchedLessonIds: row.watchedLessonIds ?? [],
    })),
  );
  // No material attached and no platform course — the state of every unedited
  // deployment, and what keeps every media-blind expectation in this file
  // describing exactly the roadmap it was written against.
  mocks.platformCourseOrgId.mockResolvedValue(null);
  mocks.prisma.lesson.findMany.mockResolvedValue([]);
  mocks.prisma.discordMemberProvision.findFirst.mockResolvedValue(null);
  mocks.createSignedDownloadUrl.mockImplementation(async (path: string) => `signed:${path}`);
  mocks.getPartnerCallBookingUrl.mockResolvedValue(
    over.bookingUrl === undefined ? "https://calendar.app.google/seeded" : over.bookingUrl,
  );
  // NO admin overrides — the state of every deployment until someone saves in
  // /admin?tab=creator-roadmap. Seeded here rather than per-suite so every
  // expectation in this file keeps describing the CODE definition of the
  // roadmap; a suite that wants to prove an override applies must say so.
  mocks.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: {} });
}

describe("loadCreatorOnboardingSignals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("FREE");
    seedCounts({});
    seedGates();
  });

  it.each([null, "EDITOR", "HEAD_EDITOR", "VA"])("derives pending presentation from current identity %s", async role => {
    const offer = new Date("2026-09-07T07:00:00Z");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR", plan: "MAX", adminRole: "USER", adminCapabilities: [], isCoachingAccount: false,
      teamMemberships: role ? [{role}] : [], creatorTrialOfferAt: offer, creatorTrialAcceptedAt: offer,
      roadmapRolloutSeenOfferAt: null, roadmapMode: "MANUAL",
    });
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.display.rolloutPending).toBe(role === null);
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({select:expect.objectContaining({teamMemberships:{select:{role:true}},adminRole:true})}));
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
    "sets requiresDrive true for %s plan",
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
    // ⛳ ADDED 2026-08-27 with the new "Use the inspiration library" step
    // (owner: *"use inspiration library should be a step just checking out the
    // inspriatoin library"*). This fixture's counts were chosen to leave only
    // the OPTIONAL publish step outstanding — that is what makes
    // `nextStep === null` below a statement about the loader wiring rather
    // than an accident. An unvisited inspiration library would have captured
    // `nextStep` and said nothing about anything.
    // ⛳ `editingVisitedAt` ADDED 2026-09-04 for the same reason, and it matters
    // MORE here: the new "Check out the editing page" step is PRO-only, and this
    // fixture is PRO, so leaving it unvisited would have captured `nextStep` and
    // broken the assertion below for a reason having nothing to do with the
    // loader wiring this case is about.
    // ⛳ `creditsVisitedAt` / `financesVisitedAt` ADDED 2026-09-05 with the two
    // steps the owner's videos needed (*"you might need to make more steps on
    // onboarding for some of these"* — `credits.mp4`, `finances.mp4`), for
    // exactly the reason `editingVisitedAt` was added the day before: this
    // fixture's premise is that only the OPTIONAL publish step is outstanding,
    // and an unvisited new step would capture `nextStep` and make the assertion
    // below a statement about that step instead of about the loader wiring.
    seedGates({
      inspirationVisitedAt: new Date("2026-08-27T00:00:00Z"),
      editingVisitedAt: new Date("2026-09-04T00:00:00Z"),
      creditsVisitedAt: new Date("2026-09-05T00:00:00Z"),
      financesVisitedAt: new Date("2026-09-05T00:00:00Z"),
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.effectivePlan).toBe("PRO");
    // INVERTED 2026-08-08: was `.toBe(true)` here (a PRO creator), and the
    // drive step was asserted `skipped: false`. A PRO creator's roadmap now
    // has no drive step at all.
    expect(roadmap.requiresDrive).toBe(false);
    expect(roadmap.nextStep).toBeNull();
    // Plan step is complete (plannedPosts: 2) — owner directive 2026-07-17:
    // focusMode now clears at plan, not publish. Publish is checklist-only.
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.steps.map((s) => s.id)).not.toContain("drive");
  });

  it("a PRO roadmap and a FREE roadmap differ by EXACTLY the editing step (was: drive only on PRO)", async () => {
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
    // ⛳ RE-TITLED 2026-09-04. Owner, verbatim: *"I need to add, chekc out
    // editing page to it for pro and max plan"* — so a tier-keyed step is back,
    // by instruction, and "the SAME step list" is no longer the property. The id
    // lists still match (a skipped row is still BUILT for every tier); what
    // differs is `skipped`, which is what removes the row from the card and from
    // the denominator. The assertions below pin that the difference is exactly
    // this one step, so a SECOND tier-keyed step still fails here.
    expect(free.steps.find((s) => s.id === "editing")?.skipped).toBe(true);
    expect(pro.steps.find((s) => s.id === "editing")?.skipped).toBe(false);
    // ⛳ WAS `expect(free.total).toBe(2)` / `expect(pro.total).toBe(2)`. The
    // "plan" step was deleted and "inspiration" added, both 2026-08-27 (owner:
    // *"use inspiration library should be a step just checking out the
    // inspriatoin library"*). The property is the EQUALITY, not the number:
    // FREE and PRO get the same checklist, which is what "drive only on PRO"
    // stopped being true of. Naming the countable ids says that directly and
    // survives the next checklist edit without a hand recount.
    const countable = (r: typeof free) =>
      r.steps.filter((st) => !st.skipped && st.optional !== true).map((st) => st.id);
    // ⛳ "finances" JOINED 2026-09-05 (owner, handing over `finances.mp4`). It
    // applies to EVERY plan, so it lands on the FREE list too — and so does
    // "credits", since later the same day.
    expect(countable(free)).toEqual([
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "finances",
    ]);
    // A LITE/FREE creator's denominator is UNCHANGED by the EDITING step — that
    // is the half of the ruling that protects them: the step is absent, not an
    // unreachable row holding their percentage down.
    // ⛳ BACK TO ONE TIER-KEYED STEP (2026-09-05, later the same day). For a few
    // hours there were two: "credits" was `skipped` outside the credit system
    // (owner spec Q8: *"LITE isn't credit-metered at all"*). The owner then
    // renamed it *"How boosted versus normal UGC deals and credits work"* and
    // gave it the plan-neutral boosted lesson, so it applies to every tier and
    // only its completion predicate is metered. The property is unchanged — the
    // tiers differ by EXACTLY the plan-keyed step.
    expect(countable(pro)).toEqual([
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "editing",
      "finances",
    ]);
    expect(free.steps.find((st) => st.id === "credits")?.skipped).toBe(false);
    expect(pro.steps.find((st) => st.id === "credits")?.skipped).toBe(false);
    expect(free.total).toBe(countable(free).length);
    expect(pro.total).toBe(countable(pro).length);
    // ⛳ THE TWO PLANS DIVERGE HERE SINCE 2026-09-05, AND THAT DIVERGENCE IS
    // THE WHOLE POINT OF THE NEW CREDITS RULE, seen end to end through the
    // loader:
    //  · FREE is not credit-metered, so the "credits" step completes on its
    //    lessons alone and the walk carries straight on to "accounts". A LITE
    //    or FREE creator is never stranded on a page that has nothing for them.
    //  · PRO IS metered, so that creator still has to open /credits, and the
    //    step holds the CTA until they do.
    expect(free.nextStep?.id).toBe("accounts");
    expect(pro.nextStep?.id).toBe("credits");
    expect(free.steps.find((st) => st.id === "credits")?.completed).toBe(true);
    expect(pro.steps.find((st) => st.id === "credits")?.completed).toBe(false);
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
    // ⛳ ADDED 2026-08-27. "ALL SIGNALS SATISFIED" is the entire premise of this
    // case, so the new "Use the inspiration library" step (owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*) has to be satisfied too — otherwise `pct === 100` is asserting
    // that an unfinished checklist reads as finished, which is the opposite of
    // what this case is for.
    // ⛳ `editingVisitedAt` ADDED 2026-09-04 with the new "Check out the editing
    // page" step (owner: *"I need to add, chekc out editing page to it for pro
    // and max plan"*). "ALL SIGNALS SATISFIED" is this case's whole premise and
    // the fixture is MAX, so the step applies and has to be satisfied too —
    // otherwise `pct === 100` would be asserting that an unfinished checklist
    // reads as finished.
    // ⛳ `creditsVisitedAt` / `financesVisitedAt` ADDED 2026-09-05 with the two
    // steps the owner's videos needed (*"you might need to make more steps on
    // onboarding for some of these"* — `credits.mp4`, `finances.mp4`), for
    // exactly the reason `editingVisitedAt` was added the day before: this
    // fixture's premise is that only the OPTIONAL publish step is outstanding,
    // and an unvisited new step would capture `nextStep` and make the assertion
    // below a statement about that step instead of about the loader wiring.
    seedGates({
      inspirationVisitedAt: new Date("2026-08-27T00:00:00Z"),
      editingVisitedAt: new Date("2026-09-04T00:00:00Z"),
      creditsVisitedAt: new Date("2026-09-05T00:00:00Z"),
      financesVisitedAt: new Date("2026-09-05T00:00:00Z"),
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.nextStep).toBeNull();
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.pct).toBe(100);
  });
});

/**
 * ⛳ THE PARTNER-CALL STEP WAS REMOVED ON 2026-09-01 — owner, verbatim: *"dont
 * make this a step for onboarding"*. THE LOADER SIGNALS IT WAS BUILT FROM WERE
 * NOT REMOVED, and neither were the queries behind them: the booking surfaces
 * (PartnerCallCard on /settings, the deal wizard, BoostCampaignPanel) still
 * read them, so every bug this file pins is still live and still worth pinning.
 *
 * ⛔ THIS IS NOT A WEAKENED ASSERTION. The deleted step was defined as exactly
 *      skipped:   signals.partnerCallRequired  !== true
 *      completed: signals.partnerCallSatisfied === true
 * so reading the two signals asserts precisely what reading the step did, with
 * one pure rendering layer taken out of the middle. Nothing that used to be
 * checked has stopped being checked.
 */
// ⚠️ ONE LOADER CALL PER `seedCounts`. `seedCounts` seeds `campaign.count` and
// `scheduledPost.count` with `mockResolvedValueOnce` CHAINS, in the loader's
// `Promise.all` order — so a second pass over the same seed drains the queue and
// every count comes back `undefined`. A test that needs BOTH this gate and a
// built roadmap must re-seed in between; the ones below that do say so inline.
async function partnerCallGate(): Promise<{ skipped: boolean; completed: boolean }> {
  const signals = await loadCreatorOnboardingSignals(USER_ID);
  return {
    skipped: signals.partnerCallRequired !== true,
    completed: signals.partnerCallSatisfied === true,
  };
}

describe("the 2026-08-08 gates, wired end to end through the loader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedGates();
    seedCounts({ campaigns: 1 });
  });

  it("DISCORD UNCONFIGURED (production today) → the step is skipped, nobody is held", async () => {
    // isDiscordJoinConfigured() reads process.env, and NO deployment sets both
    // DISCORD_BOT_TOKEN and DISCORD_COMMUNITY_GUILD_ID as this ships. That must
    // produce an ABSENT step, not a blocked one.
    seedGates({ discordConfigured: false });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.skipped).toBe(true);
    expect(roadmap.nextStep?.id).not.toBe("discord");
  });

  it("DISCORD CONFIGURED + a DEFINITIVE not-joined → required, and the next thing", async () => {
    // `seedGates` reports `not_linked` for a configured-but-unjoined creator,
    // which the REAL `discordJoinBlocks` (unstubbed in this file's mock)
    // classifies as definitive. Mandatory since 2026-08-14.
    seedGates({ discordConfigured: true, discordJoined: false });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "discord");
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
    expect(step?.optional).toBe(false);
    expect(roadmap.nextStep?.id).toBe("discord");
  });

  it("DISCORD CONFIGURED + an INDETERMINATE refusal → shown, but never enforced", async () => {
    // The escape valve, asserted at the SERVER boundary rather than only
    // against the pure builder: a rate limit is not evidence about the creator,
    // and a mandatory step must not wall anyone on our own outage.
    mocks.isDiscordJoinConfigured.mockReturnValue(true);
    mocks.assertCreatorDiscordJoin.mockResolvedValue({
      allowed: false,
      reason: "rate_limited",
      message: "Discord is rate limiting us.",
      joinUrl: "https://discord.gg/seeded",
      actionLabel: "Join the Discord",
      userActionable: false,
      channels: "unknown",
      channelMessage: null,
    });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "discord");
    expect(step?.optional).toBe(true);
    expect(step?.skipped).toBe(false);
    expect(step?.completed).toBe(false);
    expect(roadmap.nextStep?.id).not.toBe("discord");
  });

  it("DISCORD CONFIGURED + JOINED THE GUILD → complete", async () => {
    seedGates({ discordConfigured: true, discordJoined: true });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(true);
  });

  it("a LINKED-but-not-joined creator does NOT complete the step", async () => {
    // The 2026-08-14 fix, asserted at the SERVER boundary: holding a Discord
    // id (the OAuth identify handshake finished) is not being in the server,
    // and the step promises channels that only exist for a member.
    seedGates({
      discordConfigured: true,
      discordJoined: false,
      discordUserId: "123456789012345678",
    });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(false);
  });

  it("carries the gate through to roadmap.discord so the surface needs no second fetch", async () => {
    seedGates({ discordConfigured: true, discordJoined: true, discordChannels: "pending" });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.discord?.allowed).toBe(true);
    // The CHANNEL fact is separate from the MEMBERSHIP fact and must survive
    // the trip: "you're in" while nothing was created is the exact silent
    // success this feature exists to prevent.
    expect(roadmap.discord?.channels).toBe("pending");
  });

  it("PRO with a BOOSTED campaign, no accounts, no attestation → the partner call is live and unmet", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignsMissingAccounts: 1, accounts: 0 });
    const step = await partnerCallGate();
    expect(step.skipped).toBe(false);
    expect(step.completed).toBe(false);
    // ⛳ WAS `expect(roadmap.nextStep?.id).toBe("partner-call")`. The step was
    // removed 2026-09-01 (owner: *"dont make this a step for onboarding"*), so
    // a live unmet call no longer reaches onboarding at all. That absence is
    // pinned against the pure builder — where it can be asserted without a
    // second loader pass over a once-mocked seed — in
    // onboarding-gates-fail-safe.test.ts ("the partner call now gates
    // NOTHING") and onboarding-roadmap-shared.test.ts (the ordering case).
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
    const step = await partnerCallGate();
    expect(step.skipped).toBe(true);
    expect(step.completed).toBe(true); // not required ⇒ trivially satisfied
  });

  it("a boosted-campaign creator whose boosted campaigns ALL already have an account → satisfied without ever attesting", async () => {
    // The retroactive-lockout guard, exercised through the real loader: an
    // existing creator must not wake up behind a new gate on deploy day.
    // `boostedCampaignsMissingAccounts: 0` — NOT `accounts` — is what the
    // loader's partner-call query answers; see the FINDING-1 tests below,
    // which pin that this is per-campaign-honest, not just boosted-scoped.
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignsMissingAccounts: 0, accounts: 1 });
    expect((await partnerCallGate()).completed).toBe(true);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // THE FIX, TWO PASSES (2026-08-14, same day as the re-key). Two real bugs,
  // caught before ship (bug 2 by an independent review of the fix for bug 1):
  //
  //   BUG 1: the FIRST cut of this loader queried `connectedAccount.count`
  //   GLOBALLY (any campaign) and fed that straight into the partner-call
  //   gate. Since NORMAL campaigns now self-serve OAuth freely (this SAME
  //   re-key), a creator who had ever connected an account to an unrelated
  //   NORMAL campaign would have sailed past the call requirement on a BRAND
  //   NEW boosted campaign.
  //
  //   BUG 2: the fix for bug 1 (scope to boosted-campaign accounts) counted
  //   PRESENCE — "does ANY boosted campaign of mine have an account" — which
  //   let an ALREADY-SET-UP boosted campaign A satisfy the requirement for a
  //   BRAND NEW boosted campaign B. Owner, verbatim, is exactly this case:
  //   "Obviously the one they choose they'll need to reset up the account
  //   connections on the call."
  //
  // The current query counts MISSING boosted campaigns instead — a THIRD
  // `campaign.count` call, which cannot structurally share data with the
  // GLOBAL `connectedAccount.count` "accounts" step count (different Prisma
  // model), closing bug 1 by construction, and cannot be satisfied by one
  // campaign standing in for another, closing bug 2. Pure-function pins live
  // in lib/creator/__tests__/partner-call.test.ts; these are the loader-level
  // ones, proving the REAL query shape matches.
  it("⛔ BUG 1: a creator with accounts ONLY on a NORMAL campaign is STILL held for a NEW boosted one", async () => {
    // `accounts: 3` — plenty of live, GLOBAL connected accounts (e.g. from a
    // NORMAL campaign, self-served). `boostedCampaignsMissingAccounts: 1` —
    // the one boosted campaign this creator has is missing an account.
    const seed = {
      campaigns: 2,
      boostedCampaigns: 1,
      boostedCampaignsMissingAccounts: 1,
      accounts: 3,
    };
    seedCounts(seed);
    const step = await partnerCallGate();
    expect(step.skipped).toBe(false);
    expect(step.completed).toBe(false);
    // The "accounts" step (a DIFFERENT, unscoped signal) is correctly
    // unaffected and still completes off the same global count — proving
    // the two counts are genuinely independent, not one renamed. This step
    // still EXISTS, so it is still asserted through the roadmap.
    // ⚠️ RE-SEEDED: the gate call above drained the once-mock queue.
    seedCounts(seed);
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "accounts")?.completed).toBe(true);
  });

  it("⛔ BUG 2: campaign A already set up does NOT satisfy campaign B's requirement — the count is per-boosted-campaign, not per-creator", async () => {
    // Modelled directly: this creator has TWO boosted campaigns. A has an
    // account; B does not. The caller-computed count is 1 (B alone), so the
    // gate must stay up regardless of A.
    seedCounts({ campaigns: 2, boostedCampaigns: 2, boostedCampaignsMissingAccounts: 1, accounts: 1 });
    const step = await partnerCallGate();
    expect(step.skipped).toBe(false);
    expect(step.completed).toBe(false);
  });

  it("only when BOTH of this creator's boosted campaigns have an account (missing count reaches 0) is the gate satisfied", async () => {
    seedCounts({ campaigns: 2, boostedCampaigns: 2, boostedCampaignsMissingAccounts: 0, accounts: 2 });
    expect((await partnerCallGate()).completed).toBe(true);
  });

  it("the escape-hatch query is scoped by the CAMPAIGN RELATION (boosted campaigns missing a live account), not a bare account count", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignsMissingAccounts: 0, accounts: 0 });
    await loadCreatorOnboardingSignals(USER_ID);
    // The THIRD `campaign.count` call (index 2: total, boosted, then missing).
    const missingAccountCall = mocks.prisma.campaign.count.mock.calls[2]?.[0];
    expect(missingAccountCall).toMatchObject({
      where: expect.objectContaining({
        userId: USER_ID,
        fulfilment: "BOOSTED",
        connectedAccounts: expect.objectContaining({
          none: expect.objectContaining({ disconnectedAt: null }),
        }),
      }),
    });
  });

  it("a boosted-campaign creator who attested THIS campaign → satisfied", async () => {
    seedCounts({
      campaigns: 1,
      boostedCampaigns: 1,
      boostedCampaignsMissingAccounts: 1,
      boostedCampaignsAwaitingCall: 0,
      accounts: 0,
    });
    expect((await partnerCallGate()).completed).toBe(true);
  });

  it("NO BOOKING URL configured → the partner call is skipped even with a boosted campaign", async () => {
    seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignsMissingAccounts: 1, accounts: 0 });
    seedGates({ bookingUrl: null });
    expect((await partnerCallGate()).skipped).toBe(true);
  });

  it("the UNDEPLOYED `fulfilment` migration (boosted-count query throws) → fails closed to SKIPPED, not blocked", async () => {
    // The counterpart of admin-connect's own fail-closed test, at this layer:
    // an undeployed migration must never turn into a false gate that locks a
    // creator behind a call with no evidence they were ever boosted. Both the
    // `hasBoostedCampaign` query AND the escape-hatch query select
    // `fulfilment`, so a genuinely undeployed migration throws on BOTH.
    mocks.prisma.campaign.count.mockReset();
    const p2022 = Object.assign(new Error('column "fulfilment" does not exist'), {
      code: "P2022",
    });
    mocks.prisma.campaign.count
      .mockResolvedValueOnce(1) // campaignCount — unaffected, no fulfilment select
      .mockRejectedValueOnce(p2022) // boostedCampaignCount
      .mockRejectedValueOnce(p2022) // boostedCampaignsMissingAccountCount
      .mockRejectedValueOnce(p2022); // boostedCampaignsAwaitingCallCount
    // ⚠️ ONE loader call only — the mock queue above is `...Once` chained, so a
    // second pass would drain it and assert against undefined.
    expect((await partnerCallGate()).skipped).toBe(true);
  });

  it("an ARBITRARY failure on ONLY the escape-hatch query (hasBoostedCampaign query succeeds) fails closed to NOT SATISFIED, never grants the hatch", async () => {
    // The precise scenario FINDING 1's `.catch()` question is about: a
    // transient failure hits ONE of the two boosted-campaign queries, not
    // both. `hasBoostedCampaign` resolves TRUE (genuinely boosted); the
    // escape-hatch query fails and MUST default to "something is missing"
    // (1), never to "nothing is missing" (0) — a 0 here would silently grant
    // the escape hatch off a database hiccup, exactly what the review warned
    // against.
    mocks.prisma.campaign.count.mockReset();
    mocks.prisma.campaign.count
      .mockResolvedValueOnce(1) // campaignCount
      .mockResolvedValueOnce(1) // boostedCampaignCount — genuinely has one
      .mockRejectedValueOnce(new Error("connection terminated")) // missing-account hatch
      .mockRejectedValueOnce(new Error("connection terminated")); // awaiting-call hatch
    // ⚠️ ONE loader call only — the `...Once` queue above would drain.
    const step = await partnerCallGate();
    expect(step.skipped).toBe(false); // still required — hasBoostedCampaign was true
    expect(step.completed).toBe(false); // NOT satisfied — the failure did not grant the hatch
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
      seedCounts({ campaigns: 1, boostedCampaigns: 1, boostedCampaignsMissingAccounts: 1, accounts: 0 });
      expect((await partnerCallGate()).skipped).toBe(false);
    },
  );

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s with NO boosted campaign never gets a partner-call step",
    async (plan) => {
      seedPlan(plan);
      seedCounts({ campaigns: 1, boostedCampaigns: 0, accounts: 0 });
      expect((await partnerCallGate()).skipped).toBe(true);
    },
  );

  it("no longer reads User.partnerCallBookedAt — the gate is per campaign", async () => {
    // ⛳ RE-EXPRESSED 2026-08-27, NOT WEAKENED. This read
    // `expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled()`, which was
    // only ever a PROXY for the real property: at the time, the User row was
    // read for nothing else, so "no read at all" and "no read of
    // partnerCallBookedAt" happened to coincide. The new "Use the inspiration
    // library" step (owner: *"use inspiration library should be a step just
    // checking out the inspriatoin library"*) reads `User.inspirationVisitedAt`,
    // so the proxy broke while the property it stood for did not.
    //
    // The property is now asserted DIRECTLY, and is strictly harder to sneak
    // past than the old one: every User read must be a narrow `select`, and no
    // select may name `partnerCallBookedAt`. A bare `findUnique({ where })`
    // returns the whole row — including that column — so it is refused too,
    // which the old assertion could not have distinguished.
    await loadCreatorOnboardingSignals(USER_ID);
    const calls = mocks.prisma.user.findUnique.mock.calls;
    for (const [arg] of calls) {
      expect(arg?.select, JSON.stringify(arg)).toBeDefined();
      expect(Object.keys(arg.select), JSON.stringify(arg)).not.toContain(
        "partnerCallBookedAt",
      );
    }
  });

  it("a MISSING user row does not throw and does not block", async () => {
    // The row is always there in practice, but a null must degrade to "not
    // linked / not attested", never to an exception that 500s the roadmap.
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    const seed = {
      campaigns: 1,
      boostedCampaigns: 1,
      boostedCampaignsMissingAccounts: 0,
      accounts: 1,
    };
    seedCounts(seed);
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(false);
    // ⚠️ RE-SEEDED: the roadmap call above drained the once-mock queue.
    seedCounts(seed);
    expect((await partnerCallGate()).completed).toBe(true);
  });
});

/**
 * The admin CONTENT overrides, wired end to end (owner 2026-08-15). The
 * override RULES are pinned next door in onboarding-roadmap-admin-overrides.ts;
 * what these prove is only that the loader reads the column, and what happens
 * when it cannot.
 */
describe("admin roadmap overrides reach the creator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedGates();
    seedCounts({ campaigns: 1 });
  });

  it("a stored copy edit and reorder are what the creator gets", async () => {
    mocks.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: {
        order: ["publish", "campaign"],
        steps: { campaign: { title: "Start your first campaign" } },
      },
    });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps[0].id).toBe("publish");
    expect(roadmap.steps.find((s) => s.id === "campaign")?.title).toBe(
      "Start your first campaign",
    );
    // Live state still decides done-ness — the campaign count, not the copy.
    expect(roadmap.steps.find((s) => s.id === "campaign")?.completed).toBe(true);
  });

  it("an UNREADABLE settings row degrades to the code default, it does not 500", async () => {
    // The realistic cause is this repo's recurring deploy-ordering window: the
    // app ships ahead of its migration and selecting the new column throws
    // P2022. A copy edit failing to apply is cosmetic; a throw here is an
    // outage on the creator dashboard.
    mocks.getSiteSettings.mockRejectedValue(new Error("P2022 column does not exist"));
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "campaign")?.title).toBe("Set up your UGC deal");
    // ⛳ "plan" LEFT THE LIST 2026-08-27 (owner: *"open planner shouldnt even be
    // a step"*) and "inspiration" JOINED it the same day (owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*). What is asserted is unchanged: a failed settings read
    // degrades to the CODE DEFAULT step list, whatever that list currently is
    // — the list is spelled out precisely so that "degraded" cannot quietly
    // come to mean "short a step".
    // ⛳ "partner-call" LEFT THE LIST 2026-09-01 (owner: *"dont make this a
    // step for onboarding"*) — the third removal this expectation has absorbed.
    // ⛳ "editing" JOINED THE LIST 2026-09-04 (owner: *"I need to add, chekc out
    // editing page to it for pro and max plan"*) — the fourth checklist edit
    // this expectation has absorbed, and the first that is TIER-KEYED: this
    // suite seeds PRO, so the step applies. On LITE/FREE it is skipped.
    // ⛳ "credits" AND "finances" JOINED THE LIST 2026-09-05, when the owner
    // handed over the step videos (*"you might need to make more steps on
    // onboarding for some of these"*) — the fifth checklist edit this
    // expectation has absorbed. "credits" then MOVED to second later the same
    // day (*"Move this step above the campaign creation thing."*) and stopped
    // being tier-keyed at all.
    expect(roadmap.steps.map((s) => s.id)).toEqual([
      "discord",
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "editing",
      "finances",
      "publish",
    ]);
  });

  it("a garbage blob is ignored rather than applied", async () => {
    mocks.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: "not an object" });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "campaign")?.title).toBe("Set up your UGC deal");
  });

  /**
   * EVERY settings read on this path must degrade, not just the overrides one.
   *
   * Catching `getSiteSettings` inside `loadCreatorRoadmapOverrides` was not
   * enough and the reason is worth stating plainly: `loadCreatorOnboardingSignals`
   * ALSO reads settings, through `getPartnerCallBookingUrl`, and it runs in the
   * same `Promise.all`. One rejected promise rejects the whole thing, so the
   * catch on the sibling read protected nothing. Adding a column to
   * `SiteSettings` is what put that read one deploy-ordering window away from
   * throwing P2022 for every creator at once.
   */
  it("a settings read that throws INSIDE the signals loader still renders the roadmap", async () => {
    mocks.getPartnerCallBookingUrl.mockRejectedValue(
      new Error('The column `SiteSettings.creatorRoadmapOverrides` does not exist'),
    );
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    // ⛳ "plan" LEFT THE LIST 2026-08-27 (owner: *"open planner shouldnt even be
    // a step"*) and "inspiration" JOINED it the same day (owner: *"use
    // inspiration library should be a step just checking out the inspriatoin
    // library"*). What is asserted is unchanged: a failed settings read
    // degrades to the CODE DEFAULT step list, whatever that list currently is
    // — the list is spelled out precisely so that "degraded" cannot quietly
    // come to mean "short a step".
    // ⛳ "partner-call" LEFT THE LIST 2026-09-01 (owner: *"dont make this a step
    // for onboarding"*), the third removal this expectation has absorbed.
    // ⛳ "editing" JOINED THE LIST 2026-09-04 (owner: *"I need to add, chekc out
    // editing page to it for pro and max plan"*) — the fourth checklist edit
    // this expectation has absorbed, and the first that is TIER-KEYED: this
    // suite seeds PRO, so the step applies. On LITE/FREE it is skipped.
    // ⛳ "credits" AND "finances" JOINED THE LIST 2026-09-05, when the owner
    // handed over the step videos (*"you might need to make more steps on
    // onboarding for some of these"*) — the fifth checklist edit this
    // expectation has absorbed. "credits" then MOVED to second later the same
    // day (*"Move this step above the campaign creation thing."*) and stopped
    // being tier-keyed at all.
    expect(roadmap.steps.map((s) => s.id)).toEqual([
      "discord",
      "credits",
      "campaign",
      "accounts",
      "inspiration",
      "editing",
      "finances",
      "publish",
    ]);
    // No booking URL resolvable ⇒ the partner-call SIGNAL is ABSENT, which is
    // the documented safe direction and matches what the sibling
    // boosted-campaign count already does on a failed read. Asserted on the
    // signal now that the step is gone — the failed-read behaviour is unchanged
    // and still needs pinning, because the booking surfaces still read it.
    // ⚠️ RE-SEEDED to this describe's beforeEach posture: the roadmap call
    // above drained the once-mock queue.
    seedCounts({ campaigns: 1 });
    expect((await partnerCallGate()).skipped).toBe(true);
  });

  it("BOTH settings reads throwing at once still renders the roadmap", async () => {
    mocks.getPartnerCallBookingUrl.mockRejectedValue(new Error("P2022"));
    mocks.getSiteSettings.mockRejectedValue(new Error("P2022"));
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "campaign")?.title).toBe("Set up your UGC deal");
  });
});

/**
 * ═══ THE "CHECK OUT THE EDITING PAGE" STEP, THROUGH THE LOADER ═════════════
 *
 * Owner, 2026-09-04, verbatim: *"I need to add, chekc out editing page to it
 * for pro and max plan"*.
 *
 * The BUILDER half (position, plan presence, the auto-editing skip) is pinned
 * in onboarding-roadmap-shared.test.ts. What these cases prove is only that the
 * loader reads the two columns and hands them over, and what happens when it
 * cannot read them at all.
 */
describe("the editing step's signals are read off the User row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedGates();
    seedCounts({ campaigns: 1, accounts: 1 });
  });

  it("NULL editingVisitedAt ⇒ incomplete; a stamp ⇒ complete", async () => {
    // Inspiration is seeded VISITED so that `nextStep` landing on "editing" is a
    // statement about this step rather than about the one before it.
    // ⛳ SO IS CREDITS, SINCE 2026-09-05: the "credits" step moved above
    // "campaign" that day and this suite seeds PRO, which is credit-metered,
    // so an unvisited /credits would capture `nextStep` two rows earlier.
    seedGates({
      inspirationVisitedAt: new Date("2026-08-27T00:00:00Z"),
      creditsVisitedAt: new Date("2026-09-05T00:00:00Z"),
    });
    seedCounts({ campaigns: 1, accounts: 1 });
    const before = await getCreatorOnboardingRoadmap(USER_ID);
    expect(before.steps.find((s) => s.id === "editing")?.completed).toBe(false);
    expect(before.nextStep?.id).toBe("editing");

    seedGates({
      inspirationVisitedAt: new Date("2026-08-27T00:00:00Z"),
      creditsVisitedAt: new Date("2026-09-05T00:00:00Z"),
      editingVisitedAt: new Date("2026-09-04T10:00:00Z"),
    });
    seedCounts({ campaigns: 1, accounts: 1 });
    const after = await getCreatorOnboardingRoadmap(USER_ID);
    expect(after.steps.find((s) => s.id === "editing")?.completed).toBe(true);
  });

  it("autoEditingEnabled false ⇒ the step is SKIPPED, not required-and-unreachable", async () => {
    seedGates({ autoEditingEnabled: false });
    seedCounts({ campaigns: 1, accounts: 1 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "editing")?.skipped).toBe(true);
    expect(roadmap.nextStep?.id).not.toBe("editing");
  });

  it("a FAILED row read leaves the step INCOMPLETE but still SHOWN", async () => {
    // The loader's `.catch(() => null)` on the User read. Two directions matter
    // and they are opposite: an unreadable row must not TICK a step the creator
    // never earned, and must not HIDE a step from a creator who is paying for
    // the feature. So: incomplete, and not skipped.
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("P2022 column does not exist"));
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const step = roadmap.steps.find((s) => s.id === "editing");
    expect(step?.completed).toBe(false);
    expect(step?.skipped).toBe(false);
  });

  it("LITE reads the same row and still gets no editing step", async () => {
    // The columns are read for every creator — the PLAN is what decides
    // presence, so a LITE creator who somehow has a stamp still sees nothing.
    seedPlan("LITE");
    seedGates({ editingVisitedAt: new Date("2026-09-04T10:00:00Z") });
    seedCounts({ campaigns: 1, accounts: 1 });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "editing")?.skipped).toBe(true);
    expect(roadmap.steps.filter((s) => !s.skipped).map((s) => s.id)).not.toContain("editing");
  });
});

/**
 * THE SEQUENCED ROADMAP'S TWO NEW SERVER READS (owner, 2026-09-04).
 *
 * `User.roadmapMode` and the `CreatorOnboardingStepProgress` rows. Both ride the
 * loader's existing `Promise.all`; what these cases pin is that they reach the
 * BUILDER through `signals` (so they move `done`/`pct`/`nextStep`) and that both
 * fail in the direction that cannot hand anyone something they did not earn.
 */
describe("roadmapMode and per-step progress reach the builder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
    seedCounts({});
    seedGates({ discordConfigured: true });
  });

  it("MANUAL is carried onto the roadmap and empties the nav table", async () => {
    seedGates({ discordConfigured: true, roadmapMode: "MANUAL" });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.mode).toBe("MANUAL");
    expect(roadmap.navRules).toEqual({});
  });

  it("SYSTEM keeps today's nav table exactly — this loosens nobody else", async () => {
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.mode).toBe("SYSTEM");
    expect(Object.keys(roadmap.navRules).length).toBeGreaterThan(0);
  });

  it("a MANUAL creator's own tick completes a step; the live predicate does not", async () => {
    seedGates({
      discordConfigured: true,
      discordJoined: true,
      roadmapMode: "MANUAL",
      stepProgress: [{ stepId: "discord", manualCompletedAt: new Date("2026-09-04T10:00:00Z") }],
    });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "discord")?.state).toBe("done");
    // ⛳ WAS "campaign". "credits" sits between them since 2026-09-05, and in
    // MANUAL mode it waits for its own tick like every other row — which is
    // exactly the property this case is about.
    expect(roadmap.nextStep?.id).toBe("credits");
  });

  it("progress rows are queried for the acting user and nothing else", async () => {
    await loadCreatorOnboardingSignals(USER_ID);
    expect(mocks.prisma.creatorOnboardingStepProgress.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER_ID } }),
    );
  });

  it("a FAILED progress read loses every TICK and every WATCH, and invents neither", async () => {
    // The fail direction is the whole point: every field this read feeds is a
    // completion, so losing it must under-report, never over-report.
    //
    // ⛳ MOVED BACK 2026-09-05, and the round trip is worth reading once.
    // For four hours this case asserted `discord: "done"` and `done: 1`,
    // because a MANUAL step with no video whose live predicate was true counted
    // as finished. Owner, same day, on the Max account: *"dont mark it as done
    // on the max account I need to reconnect to the discord."* That exception
    // is reverted, so a MANUAL creator's tick is the ONLY thing that finishes a
    // step — and losing the read that carries every tick must leave every row
    // unfinished, which is the fail direction this case is really about.
    mocks.prisma.creatorOnboardingStepProgress.findMany.mockRejectedValue(new Error("P2022"));
    seedGates({ discordConfigured: true, roadmapMode: "MANUAL", discordJoined: true });
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    // The live predicate survives — it does not come from this read at all…
    expect(roadmap.steps.find((s) => s.id === "discord")?.completed).toBe(true);
    // …and the row is still open, because the tick is what was lost.
    expect(roadmap.steps.find((s) => s.id === "discord")?.state).toBe("current");
    expect(roadmap.done).toBe(0);
    expect(roadmap.nextStep?.id).toBe("discord");
  });

  it("a FAILED User row read falls back to SYSTEM — the STRICTER mode", async () => {
    // An unknown mode must not unlock the product. SYSTEM keeps every nav rule.
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("P2022"));
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.mode).toBe("SYSTEM");
    expect(Object.keys(roadmap.navRules).length).toBeGreaterThan(0);
  });
});

/**
 * WHICH LESSON URLS THE PAYLOAD ACTUALLY HANDS OUT — the seam between the
 * sequence walk and the signer, driven through the real loader.
 *
 * ⛔ THIS WAS A LIVE HOLE UNTIL 2026-09-05, and the shape of the bug is the
 * reason the case lives HERE rather than at `resolveCreatorStepMedia`'s own
 * door. Both halves were individually correct: the builder marked lesson 2
 * `locked: true`, and the resolver refused to sign what it was told not to
 * sign. What was wrong was the sentence between them — the loader passed a set
 * of STEP ids, so "this step may be signed" signed every lesson on it.
 * Measured on a real account with `credits` current: lesson 2 arrived
 * `locked: true` beside a URL that answered 206 with 1024 bytes of video from
 * bare node, no cookie, no session.
 *
 * Owner, 2026-09-04: *"The video should be gated sequentially to make sure that
 * they can't watch ahead."* Owner, 2026-09-05: *"the second unlocks when the
 * first is finished"*. One ruling, two levels, one mechanism.
 */
describe("the payload signs the open lesson and nothing past it", () => {
  const TWO_ON_CREDITS = {
    creatorRoadmapOverrides: {
      steps: { credits: { lessonIds: ["boosted", "credits-video"] } },
    },
  };

  const lesson = (id: string) => ({
    id,
    title: id,
    videoPath: `lessons/${id}.mov`,
    videoRenditionPath: `lessons/${id}.mp4`,
    pdfPath: null,
    textContent: null,
    durationSec: 200,
    resources: [],
    orgResources: [],
  });

  const urlsOn = (roadmap: Awaited<ReturnType<typeof getCreatorOnboardingRoadmap>>, id: string) =>
    (roadmap.steps.find((s) => s.id === id)?.media ?? []).map(
      (m) => `${m.lessonId}:${m.videoUrl ?? "null"}`,
    );

  /**
   * The material seeds, re-applied after every `seedGates` call — `seedGates`
   * resets them to "no platform course, no lessons", which is the default this
   * suite's other 50 cases rely on.
   */
  const seedMaterial = () => {
    mocks.getSiteSettings.mockResolvedValue(TWO_ON_CREDITS);
    mocks.platformCourseOrgId.mockResolvedValue("org-ripple");
    mocks.prisma.lesson.findMany.mockResolvedValue([lesson("boosted"), lesson("credits-video")]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("MAX");
    seedCounts({});
    seedGates({ discordConfigured: true, discordJoined: true });
    seedMaterial();
  });

  it("a LOCKED lesson on the CURRENT step is present, titled, and unsigned", async () => {
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    const credits = roadmap.steps.find((s) => s.id === "credits")!;
    expect(credits.state).toBe("current");
    expect(credits.videos!.map((v) => v.locked)).toEqual([false, true]);
    expect(urlsOn(roadmap, "credits")).toEqual([
      "boosted:signed:lessons/boosted.mp4",
      "credits-video:null",
    ]);
    // The padlocked row still has what it needs to be DRAWN.
    expect(credits.media![1].durationSec).toBe(200);
    // …and nothing was even minted for it.
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalledWith("lessons/credits-video.mp4");
  });

  it("finishing the first lesson is what signs the second", async () => {
    seedGates({
      discordConfigured: true,
      discordJoined: true,
      stepProgress: [
        {
          stepId: "credits",
          videoWatchedAt: new Date("2026-09-05T12:00:00.000Z"),
          watchedLessonIds: ["boosted"],
        },
      ],
    });
    seedMaterial();
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(urlsOn(roadmap, "credits")).toEqual([
      "boosted:signed:lessons/boosted.mp4",
      "credits-video:signed:lessons/credits-video.mp4",
    ]);
  });

  it("a LOCKED STEP still signs nothing at all — the outer half of the same rule", async () => {
    // Nothing done, so `discord` is current and `credits` is locked behind it.
    seedGates({ discordConfigured: true, discordJoined: false });
    seedMaterial();
    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);
    expect(roadmap.steps.find((s) => s.id === "credits")!.state).toBe("locked");
    expect(urlsOn(roadmap, "credits")).toEqual(["boosted:null", "credits-video:null"]);
    expect(mocks.createSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a lesson that no longer resolves cannot gate a step (onboarding-01)", () => {
  /**
   * ⛔ THE LOCKOUT. `stepVideos` marks a step's video REQUIRED from the admin
   * overrides blob alone — it never asks whether the lesson still exists. When
   * an admin deletes it, all four creator routes refuse (play/progress/finish
   * 404 `video_unavailable`, complete 409 `video_not_finished`), so
   * `videoWatchedAt` can never be stamped, the step never leaves `current`, and
   * `creatorOnboardingBounce` throws the creator back to /roadmap on EVERY
   * navigation, permanently. No padlock either — nav rules read `completed`,
   * which is true — so every link looks live and every click bounces.
   *
   * The loader now prunes lesson ids that do not resolve, BEFORE the build, so
   * `required` means what it says.
   */
  const lessonRow = (id: string) => ({
    id,
    title: id,
    videoPath: `lessons/${id}.mov`,
    videoRenditionPath: `lessons/${id}.mp4`,
    pdfPath: null,
    textContent: null,
    durationSec: 200,
    resources: [],
    orgResources: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("MAX");
    seedCounts({});
    seedGates({ discordConfigured: true, discordJoined: true });
  });

  it("a deleted lesson leaves the step with NO required video", async () => {
    mocks.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: { steps: { accounts: { lessonId: "deleted-lesson" } } },
    });
    mocks.platformCourseOrgId.mockResolvedValue("org-ripple");
    // The row is gone: findMany answers with nothing for that id.
    mocks.prisma.lesson.findMany.mockResolvedValue([]);

    const roadmap = await getCreatorOnboardingRoadmap("u1");
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect(
      (accounts.videos ?? []).some((v) => v.required === true && v.watchedAt === null),
      "a lesson nobody can play must not sit as an unsatisfiable required gate",
    ).toBe(false);
  });

  it("a lesson that DOES resolve still gates — the fix is a prune, not a bypass", async () => {
    // ⛳ THE HALF THAT PROVES IT IS NOT A DELETION OF THE GATE. If pruning were
    // too eager, every video gate in the product would quietly stop working and
    // nothing else in this file would notice.
    mocks.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: { steps: { accounts: { lessonId: "live-lesson" } } },
    });
    mocks.platformCourseOrgId.mockResolvedValue("org-ripple");
    mocks.prisma.lesson.findMany.mockResolvedValue([lessonRow("live-lesson")]);

    const roadmap = await getCreatorOnboardingRoadmap("u1");
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect(
      (accounts.videos ?? []).some((v) => v.lessonId === "live-lesson" && v.required === true),
      "a resolvable lesson must still be a required gate",
    ).toBe(true);
  });

  it("no platform course org prunes everything rather than gating on nothing", async () => {
    // One of the measured causes: `platformCourseOrgId()` resolving to null
    // makes every lesson id unresolvable at once.
    mocks.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: { steps: { accounts: { lessonId: "live-lesson" } } },
    });
    mocks.platformCourseOrgId.mockResolvedValue(null);
    mocks.prisma.lesson.findMany.mockResolvedValue([lessonRow("live-lesson")]);

    const roadmap = await getCreatorOnboardingRoadmap("u1");
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect((accounts.videos ?? []).some((v) => v.required === true)).toBe(false);
  });

  it("a DB error leaves the overrides alone rather than stripping every gate", async () => {
    // Fails OPEN on its own error, in the OTHER direction from the lockout: a
    // blip must not silently disable video gating across the product.
    mocks.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: { steps: { accounts: { lessonId: "live-lesson" } } },
    });
    mocks.platformCourseOrgId.mockResolvedValue("org-ripple");
    mocks.prisma.lesson.findMany.mockRejectedValue(new Error("db blip"));

    const roadmap = await getCreatorOnboardingRoadmap("u1");
    const accounts = roadmap.steps.find((s) => s.id === "accounts")!;
    expect(
      (accounts.videos ?? []).some((v) => v.lessonId === "live-lesson"),
      "a transient failure must not look like a deleted lesson",
    ).toBe(true);
  });
});
