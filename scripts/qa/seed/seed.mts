/**
 * scripts/qa/seed/seed.mts — THE DETERMINISTIC QA SEED FACTORY.
 *
 * Methodology §4. Every row here exists because a hunter needs that exact state
 * to reach a transition, and the states were chosen from the read-only
 * production survey in `docs/QA-SHAPE-SURVEY.md` rather than from the schema.
 * Three things that survey changed:
 *
 *   1. **The V2 money surface does not exist on production yet.** `EditRequest`,
 *      `CreditAccount`, `CreditLedgerEntry`, `Campaign.fulfilment`,
 *      `ScheduledPost.publishHandoff` and `ScheduledPost.premiumRail` all came
 *      back "does not exist". So there is no legacy shape to imitate for those —
 *      but there IS a deploy-shape risk, and the legacy rows below are the
 *      pre-V2 half of it.
 *   2. **A NULL `publishJobId` is the MAJORITY, not an edge case** (3,713 of
 *      7,057). The seed carries plenty, on SCHEDULED posts, deliberately.
 *   3. **Every one of production's 604 connected accounts has a NULL
 *      `tokenExpiresAt`.** So the expiry-driven paths have never seen real data.
 *      The seed carries NULL (production's shape), expired, and valid.
 *
 * ═══ DETERMINISTIC AND IDEMPOTENT ══════════════════════════════════════════
 * Every id this script writes starts with `qa-`, so a re-run deletes exactly
 * what it made — in dependency order — and nothing else. There is no
 * `migrate reset`, no `db push` and no TRUNCATE anywhere: a lane database is
 * shared with nothing, but the campaign's own rule is that a seed may never be
 * the thing that drops a schema.
 *
 * There is no randomness at all — every id, handle and amount is written out, so
 * two runs produce byte-identical rows and a repro can name a row. Times are relative to `QA_SEED_NOW` (default: the wall clock) because an
 * "overdue" deadline has to be overdue *now* for a sweep to pick it up; the
 * summary prints which instant was used.
 *
 * ═══ CREDITS GO THROUGH THE REAL GRANT PATH ════════════════════════════════
 * `grantCycleCreditsInTx`, `debitCreditsInTx`, `refundCreditsInTx` — never a
 * direct write to `CreditAccount.balanceCredits`. Seeding a balance directly
 * leaves Σ|DEBIT| at zero for every reference, which makes `refundCredits`'
 * per-reference bound a silent no-op and every refund/compensation test pass
 * without proving anything. The ONE exception is the deliberately DRIFTED
 * account, which is written raw on purpose so the reconciler has something to
 * catch.
 *
 * ═══ RUN ═══════════════════════════════════════════════════════════════════
 *   set -a; . .env.qa; set +a
 *   npx tsx scripts/qa/seed/seed.mts
 *
 * Refuses any DATABASE_URL that is not loopback (`assertLoopbackDatabaseUrl`)
 * AND any database whose name does not contain `_qa` — the second half is the
 * one `lib/local-db-guard.ts` cannot give us, and it is what keeps this off the
 * owner's `ripplev2` while he is recording.
 */
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { assertLoopbackDatabaseUrl } from "@/lib/local-db-guard";
import { grantCycleCreditsInTx } from "@/lib/credits/cycle";
import { debitCreditsInTx } from "@/lib/credits/debit";
import { refundCreditsInTx } from "@/lib/credits/refund";
import { getOrCreateCreditAccountInTx } from "@/lib/credits/account";
import path from "node:path";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { lessonUploadKey } from "@/lib/community/lesson-upload-limits";
import { uploadLocalFile } from "@/lib/storage";
import {
  ROADMAP_MATERIAL_COURSE_TITLE,
  ROADMAP_MATERIAL_MODULE_TITLE,
  type CreatorRoadmapOverrides,
} from "@/lib/creator/onboarding-roadmap-overrides";

// ── the rail ────────────────────────────────────────────────────────────────

/** Loopback is not enough: `ripplev2` (the owner's recording database) is
 *  loopback too. The name must say `_qa`. */
function assertQaDatabase(): string {
  const safe = assertLoopbackDatabaseUrl(process.env.DATABASE_URL);
  const dbName = safe.split("/").pop() ?? "";
  if (!dbName.includes("_qa")) {
    throw new Error(
      `REFUSING: database "${dbName}" is loopback but is not a QA database. ` +
        `The owner's local database is ALSO loopback — the name must contain "_qa".`,
    );
  }
  return safe;
}

const NOW = new Date(process.env.QA_SEED_NOW ?? Date.now());
const PASSWORD = "qa-ripple-123";
const DOMAIN = "qa.ripple.local";

const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const hours = (n: number) => minutes(n * 60);
const days = (n: number) => hours(n * 24);

/** The ten hunt streams of methodology §7. One creator + one editor each. */
const LANES = [
  "boosted-rail",
  "boosted-writeback",
  "editing-intake",
  "editing-assignment",
  "editing-delivery",
  "credits-billing",
  "publishing",
  "workers-crons",
  "tenancy",
  "journey",
] as const;
type Lane = (typeof LANES)[number];

/**
 * The plan each lane's creator carries, and why. Spread rather than repeated:
 * ten identical MAX creators would leave the tier gates untested.
 * Production's histogram was MAX 177 / FREE 23 / PRO 5 / ADMIN 3 / LITE 0 — so
 * FREE (a cancelled, locked-out user) is a real population, not a hypothetical.
 */
const LANE_PLANS: Record<Lane, { plan: "MAX" | "PRO" | "LITE" | "FREE"; note: string }> = {
  "boosted-rail": { plan: "MAX", note: "boosted needs a credit-metered plan" },
  "boosted-writeback": { plan: "MAX", note: "same rail, second lane" },
  "editing-intake": { plan: "PRO", note: "PRO is metered; 4 credits per edit" },
  "editing-assignment": { plan: "MAX", note: "pool distribution" },
  "editing-delivery": { plan: "MAX", note: "delivery + money-out" },
  "credits-billing": { plan: "PRO", note: "ledger, cycles, top-ups, plan changes" },
  publishing: { plan: "MAX", note: "the API rail" },
  "workers-crons": { plan: "MAX", note: "sweeps and repeatables" },
  tenancy: { plan: "LITE", note: "LITE is locked out of editing by tier" },
  journey: { plan: "MAX", note: "trialing — see trialEndsAt below" },
};

const id = {
  creator: (lane: Lane) => `qa-user-creator-${lane}`,
  editor: (lane: Lane) => `qa-user-editor-${lane}`,
};

const summary: { table: string; what: string; rows: number }[] = [];
function counted(table: string, what: string, rows: number) {
  summary.push({ table, what, rows });
  return rows;
}

// ── reset: delete exactly what we made, children first ──────────────────────

async function reset() {
  const qa = { startsWith: "qa-" };
  // EditorEarning -> EditRequest is onDelete: Restrict, so earnings go first.
  await prisma.editorEarning.deleteMany({ where: { editRequestId: qa } });
  await prisma.editRequest.deleteMany({ where: { id: qa } });
  await prisma.platformPost.deleteMany({ where: { id: qa } });
  await prisma.postTarget.deleteMany({ where: { id: qa } });
  await prisma.scheduledPost.deleteMany({ where: { id: qa } });
  // CreditAccount is Restrict-referenced by both entries and cycle events.
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: qa } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: qa } });
  await prisma.creditAccount.deleteMany({ where: { userId: qa } });
  await prisma.escrowLedgerEntry.deleteMany({ where: { brandId: qa } });
  await prisma.escrowAccount.deleteMany({ where: { brandId: qa } });
  await prisma.brandMembership.deleteMany({ where: { id: qa } });
  await prisma.connectedAccount.deleteMany({ where: { id: qa } });
  await prisma.campaign.deleteMany({ where: { id: qa } });
  await prisma.editorPayoutAccount.deleteMany({ where: { userId: qa } });
  await prisma.editorProfile.deleteMany({ where: { userId: qa } });
  // The onboarding roadmap fixtures. Progress rows CASCADE off User, but they
  // are deleted by name too so the count in the summary is honest on a re-run.
  await prisma.creatorOnboardingStepProgress.deleteMany({ where: { userId: qa } });
  await prisma.user.deleteMany({ where: { id: qa } });
  // The roadmap material: lessons first (the module cascades them, but this
  // keeps the delete explicit and the row counts readable), then the container.
  await prisma.lesson.deleteMany({ where: { id: qa } });
  await prisma.courseModule.deleteMany({ where: { id: qa } });
  await prisma.course.deleteMany({ where: { id: qa } });
}

// ── users ───────────────────────────────────────────────────────────────────

async function seedUsers(passwordHash: string) {
  const users: { id: string; email: string; role: string }[] = [];

  const mk = async (data: Parameters<typeof prisma.user.create>[0]["data"]) => {
    const u = await prisma.user.create({ data });
    users.push({ id: u.id, email: u.email, role: u.role });
    return u;
  };

  // ── the admin and the brand ────────────────────────────────────────────
  await mk({
    id: "qa-user-admin",
    email: `admin@${DOMAIN}`,
    name: "QA Admin",
    passwordHash,
    emailVerified: true,
    onboardingCompleted: true,
    adminRole: "ADMIN",
    plan: "ADMIN",
  });
  await mk({
    id: "qa-user-brand",
    email: `brand@${DOMAIN}`,
    name: "QA Brand",
    brandName: "QA Brand Co",
    passwordHash,
    emailVerified: true,
    onboardingCompleted: true,
    role: "BRAND",
    plan: "MAX",
    escrowEnabled: true,
  });

  // ── one creator + one editor per lane ──────────────────────────────────
  for (const lane of LANES) {
    const { plan } = LANE_PLANS[lane];
    await mk({
      id: id.creator(lane),
      email: `creator-${lane}@${DOMAIN}`,
      name: `QA Creator (${lane})`,
      passwordHash,
      emailVerified: true,
      onboardingCompleted: true,
      plan,
      // The JOURNEY lane's creator is TRIALING: stored plan MAX, a live
      // trialEndsAt, and the trial counters untouched. `effectivePlan` is what
      // every gate reads, so a trialing user is not the same as a MAX user with
      // no clock — and the journey lane is the one that has to see the copy.
      trialEndsAt: lane === "journey" ? days(3) : null,
      trialPostsUsed: lane === "journey" ? 2 : 0,
      // ONE creator with auto-editing OFF (§4). Assignment must not reach it.
      autoEditingEnabled: lane !== "editing-assignment",
      isCreatorEnabled: true,
    });
    await mk({
      id: id.editor(lane),
      email: `editor-${lane}@${DOMAIN}`,
      name: `QA Editor (${lane})`,
      passwordHash,
      emailVerified: true,
      onboardingCompleted: true,
      plan: "LITE",
      editorCountry: lane === "tenancy" ? "PH" : "US",
    });
  }

  // ── a LEGACY pre-V2 subscriber (§4) ────────────────────────────────────
  // Migrated from V1, still renewing on a RETIRED Stripe price. `planForPriceId`
  // must still resolve them to PRO through STRIPE_PRICE_LEGACY_PRO; if it does
  // not, this user silently loses their tier at the first renewal after launch.
  await mk({
    id: "qa-user-legacy-pro",
    email: `legacy-pro@${DOMAIN}`,
    name: "QA Legacy Pro (pre-V2)",
    passwordHash,
    emailVerified: true,
    onboardingCompleted: true,
    plan: "PRO",
    migratedFromV1At: days(-400),
    stripeCustomerId: "cus_qa_legacy_pro",
    stripeSubscriptionId: "sub_qa_legacy_pro",
    stripePriceId: "price_qa_legacy_pro_69",
    stripePriceAmountCents: 6900,
    stripePriceInterval: "month",
  });

  // ── a CANCELLED user, locked out (§5 by-design register) ───────────────
  // FREE is not a plan anyone can buy; it is where a cancelled subscriber lands.
  // Production still holds 23 of them, so "nobody is on FREE" is false.
  await mk({
    id: "qa-user-cancelled",
    email: `cancelled@${DOMAIN}`,
    name: "QA Cancelled",
    passwordHash,
    emailVerified: true,
    onboardingCompleted: true,
    plan: "FREE",
    planExpiresAt: days(-2),
    stripeCustomerId: "cus_qa_cancelled",
  });

  counted("User", "lane creators + lane editors + admin, brand, legacy PRO, cancelled", users.length);
  return users;
}

// ── editors: payout accounts, tax answers, onboarding ───────────────────────

async function seedEditorProfiles() {
  let profiles = 0;
  let payoutAccounts = 0;
  for (const [i, lane] of LANES.entries()) {
    const userId = id.editor(lane);
    // A quarter are NOT onboarded and a quarter are PENDING approval — an
    // editor the pool must never route work to is a state, not an accident.
    const approved = i % 4 !== 3;
    await prisma.editorProfile.create({
      data: {
        userId,
        active: approved,
        approvedAt: approved ? days(-30 + i) : null,
        status: approved ? "APPROVED" : "PENDING",
        appliedAt: days(-40 + i),
        reviewedAt: approved ? days(-30 + i) : null,
        onboardingCompletedAt: i % 4 === 2 ? null : days(-29 + i),
        weeklyVideoCapacity: 3 + (i % 4),
        globalScope: lane !== "tenancy",
        portfolioUrl: `http://localhost:3100/qa/editor/${lane}`,
      },
    });
    profiles += 1;

    // Half have a payout account; of those, half have answered the US-person
    // tax question. "No payout account" and "no tax answer" are two DIFFERENT
    // ways a delivered edit fails to become money.
    if (i % 2 === 0) {
      await prisma.editorPayoutAccount.create({
        data: {
          userId,
          // NOT a real encrypted blob — the QA env has its own ENCRYPTION_KEY
          // and nothing in the campaign decrypts this. A decrypt failure here
          // is a finding, not a fixture bug.
          paypalEmailEncrypted: `qa-not-encrypted:${lane}`,
          paypalEmailMasked: `e***r-${lane}@${DOMAIN}`,
          usPerson: i % 4 === 0 ? true : null,
        },
      });
      payoutAccounts += 1;
    }
  }
  counted("EditorProfile", "approved/pending, onboarded/not, capacity 3-6", profiles);
  counted("EditorPayoutAccount", "half the editors; half of those have answered the tax question", payoutAccounts);
}

// ── campaigns, memberships (the deals), connected accounts ──────────────────

async function seedCampaignsAndAccounts() {
  // BOOSTED — the partner rail. `fulfilment` is the ONLY column that means
  // "this is billed".
  await prisma.campaign.create({
    data: {
      id: "qa-campaign-boosted",
      userId: "qa-user-brand",
      brandId: "qa-user-brand",
      name: "QA Boosted Campaign",
      fulfilment: "BOOSTED",
      inviteCode: "qa-boosted",
    },
  });
  // NORMAL — the ordinary API rail.
  await prisma.campaign.create({
    data: {
      id: "qa-campaign-normal",
      userId: "qa-user-brand",
      brandId: "qa-user-brand",
      name: "QA Normal Campaign",
      fulfilment: "NORMAL",
      inviteCode: "qa-normal",
    },
  });
  // THE REPLICA. join-campaign copies a campaign for the joining creator and
  // does NOT carry `fulfilment` across, so a creator who joins a BOOSTED
  // campaign ends up owning a NORMAL one. That is exactly the row shape the
  // boosted lanes have to judge, so it is seeded rather than discovered.
  await prisma.campaign.create({
    data: {
      id: "qa-campaign-boosted-replica",
      userId: id.creator("boosted-rail"),
      name: "QA Boosted Campaign (creator replica)",
      fulfilment: "NORMAL",
    },
  });
  counted("Campaign", "boosted, normal, and the join-campaign REPLICA that lost its fulfilment", 3);

  // The deals: every lane creator is a member of the brand.
  let memberships = 0;
  for (const lane of LANES) {
    await prisma.brandMembership.create({
      data: {
        id: `qa-membership-${lane}`,
        brandId: "qa-user-brand",
        creatorId: id.creator(lane),
        joinedAt: days(-20),
        preferredEditorUserId: lane === "editing-assignment" ? id.editor(lane) : null,
      },
    });
    memberships += 1;
  }
  counted("BrandMembership", "one deal per lane creator; one names a preferred editor", memberships);

  // Connected accounts. Production is 96% POST_FOR_ME and 100% NULL expiry, so
  // that is the default here — with an EXPIRED and a VALID row added because
  // the expiry paths have no production data at all to have been proven against.
  const platforms = ["TIKTOK", "INSTAGRAM", "YOUTUBE", "FACEBOOK"] as const;
  let accounts = 0;
  for (const [i, lane] of LANES.entries()) {
    for (const [j, platform] of platforms.entries()) {
      // Two accounts on ONE platform for the tenancy lane — the COPPA and
      // brand-organic cells need a post with two targets on the same platform.
      const extra = lane === "tenancy" && platform === "TIKTOK" ? 2 : 1;
      for (let k = 0; k < extra; k += 1) {
        const n = i * 10 + j * 2 + k;
        await prisma.connectedAccount.create({
          data: {
            id: `qa-account-${lane}-${platform.toLowerCase()}-${k}`,
            userId: id.creator(lane),
            platform,
            platformUserId: `qa-platform-user-${n}`,
            username: `qa_${lane.replace(/-/g, "_")}_${platform.toLowerCase()}${k || ""}`,
            // Deliberately NOT a real ciphertext. Isolation review §4: every
            // seeded token is invalid so a publish that escapes the guard
            // cannot authenticate against anything.
            accessToken: `qa-invalid-token-${n}`,
            provider: "POST_FOR_ME",
            providerAccountId: `sa_qa_${n}`,
            tokenExpiresAt:
              n % 5 === 0 ? days(-1) : n % 5 === 1 ? days(30) : null,
            disconnectedAt: n % 17 === 0 ? days(-3) : null,
            needsReauthAt: n % 19 === 0 ? days(-1) : null,
            campaignId: lane === "boosted-rail" ? "qa-campaign-boosted" : null,
          },
        });
        accounts += 1;
      }
    }
  }
  counted(
    "ConnectedAccount",
    "4 platforms per lane creator; NULL expiry (production's shape) plus expired and valid; every token deliberately invalid",
    accounts,
  );
}

// ── scheduled posts: every handoff state, plus the legacy rows ──────────────

interface PostSpec {
  suffix: string;
  lane: Lane;
  status: "SCHEDULED" | "PUBLISHING" | "PUBLISHED" | "PARTIALLY_PUBLISHED" | "FAILED" | "CANCELLED" | "PENDING_APPROVAL";
  handoff: "SHEET_PENDING" | "SHEET_WRITTEN" | "SHEET_PUBLISHED" | null;
  premiumRail: boolean;
  jobId: string | null;
  at: Date;
  note: string;
}

function postSpecs(): PostSpec[] {
  return [
    // ── the boosted rail, state by state ───────────────────────────────
    {
      suffix: "sheet-pending",
      lane: "boosted-rail",
      status: "SCHEDULED",
      handoff: "SHEET_PENDING",
      premiumRail: true,
      jobId: null,
      at: hours(6),
      note: "routed to the sheet, row NOT confirmed written — credits are HELD against it",
    },
    {
      suffix: "sheet-written",
      lane: "boosted-rail",
      status: "SCHEDULED",
      handoff: "SHEET_WRITTEN",
      premiumRail: true,
      jobId: null,
      at: hours(3),
      note: "the append landed; staff will publish it by hand",
    },
    {
      suffix: "sheet-published",
      lane: "boosted-writeback",
      status: "PUBLISHED",
      handoff: "SHEET_PUBLISHED",
      premiumRail: true,
      jobId: null,
      at: hours(-4),
      note: "TERMINAL — the sweep settled it; every automated publish path must refuse it forever",
    },
    {
      suffix: "sheet-written-overdue",
      lane: "boosted-writeback",
      status: "SCHEDULED",
      handoff: "SHEET_WRITTEN",
      premiumRail: true,
      jobId: null,
      at: hours(-26),
      note: "written, slot long past, staff never filled post_link — the alerting case",
    },
    {
      suffix: "sheet-pending-stale",
      lane: "workers-crons",
      status: "SCHEDULED",
      handoff: "SHEET_PENDING",
      premiumRail: true,
      jobId: null,
      at: hours(-2),
      note: "the recovery sweep's target: pending past its slot, needs read-before-append",
    },
    // ── the API rail ───────────────────────────────────────────────────
    {
      suffix: "api-scheduled",
      lane: "publishing",
      status: "SCHEDULED",
      handoff: null,
      premiumRail: false,
      jobId: "qa-job-api-scheduled",
      at: hours(2),
      note: "ordinary scheduled post with a live BullMQ job id",
    },
    {
      suffix: "api-publishing",
      lane: "publishing",
      status: "PUBLISHING",
      handoff: null,
      premiumRail: false,
      jobId: "qa-job-api-publishing",
      at: minutes(-5),
      note: "mid-publish — the worker-killed-and-restarted case",
    },
    {
      suffix: "api-partial",
      lane: "publishing",
      status: "PARTIALLY_PUBLISHED",
      handoff: null,
      premiumRail: false,
      jobId: "qa-job-api-partial",
      at: hours(-3),
      note: "one target published, one failed — the per-target retry case",
    },
    {
      suffix: "api-failed",
      lane: "publishing",
      status: "FAILED",
      handoff: null,
      premiumRail: false,
      jobId: "qa-job-api-failed",
      at: hours(-8),
      note: "permanently failed — the refund bound is computed over this reference",
    },
    // ── the LEGACY rows the survey found (§4) ──────────────────────────
    {
      suffix: "legacy-null-job",
      lane: "publishing",
      status: "SCHEDULED",
      handoff: null,
      premiumRail: false,
      jobId: null,
      at: hours(9),
      note: "SCHEDULED with NO publishJobId — 3,713 of production's 7,057 posts look like this",
    },
    {
      suffix: "legacy-null-job-past",
      lane: "workers-crons",
      status: "SCHEDULED",
      handoff: null,
      premiumRail: false,
      jobId: null,
      at: hours(-30),
      note: "the STRANDED shape: no job, slot long gone, nothing will ever pick it up",
    },
    {
      suffix: "legacy-published",
      lane: "journey",
      status: "PUBLISHED",
      handoff: null,
      premiumRail: false,
      jobId: null,
      at: days(-9),
      note: "pre-V2 published post — no handoff, no job id",
    },
    {
      suffix: "cancelled",
      lane: "journey",
      status: "CANCELLED",
      handoff: null,
      premiumRail: false,
      jobId: null,
      at: days(-1),
      note: "CANCELLED is production's second-largest status (1,905 rows)",
    },
    {
      suffix: "pending-approval",
      lane: "tenancy",
      status: "PENDING_APPROVAL",
      handoff: null,
      premiumRail: false,
      jobId: null,
      at: hours(20),
      note: "awaiting the brand's decision — the approval/impersonation surface",
    },
    // ── content-shape edge cases ───────────────────────────────────────
    {
      suffix: "formula-caption",
      lane: "boosted-rail",
      status: "SCHEDULED",
      handoff: "SHEET_WRITTEN",
      premiumRail: true,
      jobId: null,
      at: hours(12),
      note: "caption starts with '=' — RAW input option is the only thing stopping Sheets evaluating it",
    },
    {
      suffix: "huge-caption",
      lane: "boosted-rail",
      status: "SCHEDULED",
      handoff: "SHEET_PENDING",
      premiumRail: true,
      jobId: null,
      at: hours(14),
      note: "a caption past every platform's limit",
    },
  ];
}

async function seedPosts() {
  const specs = postSpecs();
  let targets = 0;
  let platformPosts = 0;

  for (const spec of specs) {
    const postId = `qa-post-${spec.suffix}`;
    const description =
      spec.suffix === "formula-caption"
        ? `=HYPERLINK("http://evil.invalid","click me") — a caption that must never be evaluated`
        : spec.suffix === "huge-caption"
          ? "qa ".repeat(1200)
          : `QA post: ${spec.note}`;

    await prisma.scheduledPost.create({
      data: {
        id: postId,
        userId: id.creator(spec.lane),
        campaignId: spec.premiumRail ? "qa-campaign-boosted" : "qa-campaign-normal",
        description,
        hashtags: "#qa #ripple",
        scheduledAt: spec.at,
        status: spec.status,
        premiumRail: spec.premiumRail,
        publishHandoff: spec.handoff,
        publishHandoffAt: spec.handoff ? hours(-1) : null,
        publishJobId: spec.jobId,
      },
    });

    // One target per post, with two deliberate exceptions:
    //  · the tenancy lane posts to the SAME platform twice (the COPPA and
    //    brand-organic cells need two targets on one platform);
    //  · the settled boosted post is a genuine cross-post, so invariant 6 of
    //    the reconciler ("no duplicate PlatformPost per handoff row") has a
    //    multi-target handoff row to actually check.
    const accountIds =
      spec.lane === "tenancy"
        ? ["qa-account-tenancy-tiktok-0", "qa-account-tenancy-tiktok-1"]
        : spec.suffix === "sheet-published"
          ? [`qa-account-${spec.lane}-tiktok-0`, `qa-account-${spec.lane}-youtube-0`]
          : [`qa-account-${spec.lane}-tiktok-0`];
    for (const [i, connectedAccountId] of accountIds.entries()) {
      await prisma.postTarget.create({
        data: {
          id: `qa-target-${spec.suffix}-${i}`,
          scheduledPostId: postId,
          connectedAccountId,
        },
      });
      targets += 1;
    }

    // A PUBLISHED post has a minted PlatformPost. `SHEET_PUBLISHED` gets one
    // too — the write-back mints it from the staff link — and the reconciler
    // checks there is never more than ONE per handoff row.
    if (spec.status === "PUBLISHED" || spec.status === "PARTIALLY_PUBLISHED") {
      for (const [i, connectedAccountId] of accountIds.entries()) {
        await prisma.platformPost.create({
          data: {
            id: `qa-platformpost-${spec.suffix}-${i}`,
            connectedAccountId,
            platformPostId: `qa-platform-post-${spec.suffix}-${i}`,
            platform: connectedAccountId.includes("youtube") ? "YOUTUBE" : "TIKTOK",
            postedAt: spec.at,
            // The LINK is what makes a mint attributable to a handoff row.
            // Without it the reconciler cannot tell a legitimate second target
            // from the same video posted twice.
            scheduledPostTargetId: `qa-target-${spec.suffix}-${i}`,
          },
        });
        platformPosts += 1;
      }
    }
  }

  counted("ScheduledPost", "every publishHandoff state, the legacy NULL-handoff/NULL-jobId rows, and the caption edge cases", specs.length);
  counted("PostTarget", "one per post; two on ONE platform for the tenancy lane", targets);
  counted("PlatformPost", "minted for published and partially-published posts", platformPosts);
}

// ── edit requests: every state, with deadlines ──────────────────────────────

async function seedEditRequests() {
  const specs: {
    suffix: string;
    lane: Lane;
    status: "AVAILABLE" | "CLAIMED" | "DELIVERED" | "CANCELLED";
    editor: Lane | null;
    creditsCharged: number;
    claimDeadlineAt: Date;
    deliveryDeadlineAt: Date | null;
    claimedAt: Date | null;
    deliveredAt: Date | null;
    cancelledAt: Date | null;
    refundedAt: Date | null;
    autoEdit: boolean;
    /** CHECK-constrained against autoEdit: false ⇔ null, true ⇔ a stage. */
    autoEditStage: "PENDING" | "RUNNING" | "COMPLETE" | "FAILED" | "SKIPPED" | null;
    trialSubsidised: boolean;
    batchGroupId: string | null;
    note: string;
  }[] = [
    {
      suffix: "available",
      lane: "editing-intake",
      status: "AVAILABLE",
      editor: null,
      creditsCharged: 4,
      claimDeadlineAt: hours(20),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "paid and waiting in the pool",
    },
    {
      suffix: "available-overdue-claim",
      lane: "editing-assignment",
      status: "AVAILABLE",
      editor: null,
      creditsCharged: 4,
      claimDeadlineAt: hours(-3),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: true,
      autoEditStage: "PENDING",
      trialSubsidised: false,
      batchGroupId: null,
      note: "claim deadline BLOWN — the sweep must act, and the creator must be told",
    },
    {
      suffix: "claimed",
      lane: "editing-assignment",
      status: "CLAIMED",
      editor: "editing-assignment",
      creditsCharged: 4,
      claimDeadlineAt: hours(-6),
      deliveryDeadlineAt: hours(18),
      claimedAt: hours(-6),
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "claimed, delivery still ahead",
    },
    {
      suffix: "claimed-overdue-delivery",
      lane: "editing-delivery",
      status: "CLAIMED",
      editor: "editing-delivery",
      creditsCharged: 4,
      claimDeadlineAt: days(-2),
      deliveryDeadlineAt: hours(-5),
      claimedAt: days(-2),
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "delivery deadline BLOWN — reclaim, forfeit, or strand: the money branch",
    },
    {
      suffix: "delivered",
      lane: "editing-delivery",
      status: "DELIVERED",
      editor: "editing-delivery",
      creditsCharged: 4,
      claimDeadlineAt: days(-3),
      deliveryDeadlineAt: days(-1),
      claimedAt: days(-3),
      deliveredAt: days(-1),
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "delivered — an EditorEarning exists against it",
    },
    {
      suffix: "cancelled-refunded",
      lane: "credits-billing",
      status: "CANCELLED",
      editor: null,
      creditsCharged: 4,
      claimDeadlineAt: days(-4),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: days(-3),
      refundedAt: days(-3),
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "cancelled AND refunded — the reconciler bounds Σ REFUND by Σ|DEBIT| here",
    },
    {
      suffix: "cancelled-unrefunded",
      lane: "credits-billing",
      status: "CANCELLED",
      editor: null,
      creditsCharged: 4,
      claimDeadlineAt: days(-5),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: days(-4),
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "cancelled and NOT refunded — money the creator paid for nothing, if that is wrong",
    },
    {
      suffix: "trial-subsidised",
      lane: "journey",
      status: "AVAILABLE",
      editor: null,
      creditsCharged: 0,
      claimDeadlineAt: hours(22),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: true,
      autoEditStage: "PENDING",
      trialSubsidised: true,
      batchGroupId: null,
      note: "the trial subsidy — 0 charged ON PURPOSE, and the reconciler must not flag it",
    },
    {
      suffix: "batch-1",
      lane: "editing-intake",
      status: "AVAILABLE",
      editor: null,
      creditsCharged: 0,
      claimDeadlineAt: hours(21),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: "qa-batch-a",
      note: "BULK EDITING CHARGES 0 while single charges 4 — the known revenue hole, seeded so it is measured",
    },
    {
      suffix: "batch-2",
      lane: "editing-intake",
      status: "AVAILABLE",
      editor: null,
      creditsCharged: 0,
      claimDeadlineAt: hours(21),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: "qa-batch-a",
      note: "the second row of the same free batch",
    },
    {
      suffix: "lite-locked-out",
      lane: "tenancy",
      status: "CANCELLED",
      editor: null,
      creditsCharged: 0,
      claimDeadlineAt: days(-6),
      deliveryDeadlineAt: null,
      claimedAt: null,
      deliveredAt: null,
      cancelledAt: days(-6),
      refundedAt: null,
      autoEdit: false,
      autoEditStage: null,
      trialSubsidised: false,
      batchGroupId: null,
      note: "a LITE creator's request — Lite is locked out of editing by tier",
    },
  ];

  for (const s of specs) {
    await prisma.editRequest.create({
      data: {
        id: `qa-edit-${s.suffix}`,
        creatorUserId: id.creator(s.lane),
        brandId: "qa-user-brand",
        campaignId: "qa-campaign-normal",
        referenceVideoId: `qa-reference-video-${s.suffix}`,
        title: `QA edit: ${s.suffix}`,
        notes: s.note,
        status: s.status,
        editorUserId: s.editor ? id.editor(s.editor) : null,
        creditsCharged: s.creditsCharged,
        claimDeadlineAt: s.claimDeadlineAt,
        deliveryDeadlineAt: s.deliveryDeadlineAt,
        claimedAt: s.claimedAt,
        deliveredAt: s.deliveredAt,
        cancelledAt: s.cancelledAt,
        refundedAt: s.refundedAt,
        autoEdit: s.autoEdit,
        autoEditStage: s.autoEditStage,
        trialSubsidised: s.trialSubsidised,
        batchGroupId: s.batchGroupId,
        scheduledPostId: s.suffix === "delivered" ? "qa-post-api-scheduled" : null,
      },
    });
  }

  // The delivered request has an earning; the overdue one has a FORFEITED
  // earning, which is the shape "the editor did the work and got nothing" takes.
  await prisma.editorEarning.create({
    data: {
      id: "qa-earning-delivered",
      editorUserId: id.editor("editing-delivery"),
      editRequestId: "qa-edit-delivered",
      amountCents: 300,
      status: "RECORDED",
      recordedAt: days(-1),
    },
  });
  await prisma.editorEarning.create({
    data: {
      id: "qa-earning-forfeited",
      editorUserId: id.editor("editing-delivery"),
      editRequestId: "qa-edit-claimed-overdue-delivery",
      amountCents: 300,
      status: "FORFEITED",
      forfeitedAt: hours(-4),
      forfeitReason: "LATE_REPOOL",
      recordedAt: days(-2),
    },
  });

  counted("EditRequest", "AVAILABLE/CLAIMED/DELIVERED/CANCELLED, blown claim and delivery deadlines, trial subsidy, the free batch, refunded and unrefunded", specs.length);
  counted("EditorEarning", "one RECORDED, one FORFEITED", 2);
}

// ── credits: through the real paths, plus one deliberate drift ──────────────

async function seedCredits() {
  const cycleKey = `${NOW.getUTCFullYear()}-${String(NOW.getUTCMonth() + 1).padStart(2, "0")}`;
  const prev = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - 1, 1));
  const previousCycleKey = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
  let accounts = 0;
  let grants = 0;
  let debits = 0;
  let refunds = 0;

  for (const lane of LANES) {
    const { plan } = LANE_PLANS[lane];
    // LITE / FREE are NOT credit-metered: the grant path must skip them
    // entirely rather than create a 0-balance account. That skip is a seeded
    // assertion — an account appearing for the tenancy lane's LITE creator IS
    // the bug.
    const res = await prisma.$transaction((tx) =>
      grantCycleCreditsInTx(tx, { userId: id.creator(lane), plan, cycleKey }),
    );
    if (!res.skipped) {
      accounts += 1;
      grants += 1;
    }
  }

  // A CLAIMED IDEMPOTENCY KEY. Granting the same (account, cycle) twice must be
  // a no-op through the structural unique index, not a second allotment.
  const duplicate = await prisma.$transaction((tx) =>
    grantCycleCreditsInTx(tx, {
      userId: id.creator("credits-billing"),
      plan: "PRO",
      cycleKey,
    }),
  );
  if (!duplicate.skipped && !duplicate.duplicate) {
    throw new Error(
      "a second grant for the same (account, cycle) was NOT reported duplicate — the structural guard is not holding",
    );
  }

  // A PRIOR CYCLE, so `currentCycleKey` has actually moved at least once and a
  // per-cycle query has more than one bucket to get wrong.
  await prisma.$transaction((tx) =>
    grantCycleCreditsInTx(tx, {
      userId: id.creator("credits-billing"),
      plan: "PRO",
      cycleKey: previousCycleKey,
    }),
  );
  grants += 1;

  // EVERY CHARGED EditRequest GETS ITS DEBIT, through the real path and with the
  // real reference shape (`EDIT_REQUEST` / the request id, which is what
  // `lib/editor/requests.ts` posts). This is not decoration: invariant 3 of the
  // reconciler is "a charged request has a matching DEBIT", and a seed that
  // wrote `creditsCharged` without the ledger row would make that invariant
  // report the fixture on every single run.
  const planByCreator = new Map(
    LANES.map((lane) => [id.creator(lane), LANE_PLANS[lane].plan] as const),
  );
  const charged = await prisma.editRequest.findMany({
    where: { creditsCharged: { gt: 0 } },
    select: { id: true, creatorUserId: true, creditsCharged: true },
  });
  for (const req of charged) {
    const plan = planByCreator.get(req.creatorUserId ?? "");
    if (!plan) throw new Error(`seeded EditRequest ${req.id} has no known creator plan`);
    await prisma.$transaction(async (tx) => {
      const posted = await debitCreditsInTx(tx, {
        userId: req.creatorUserId!,
        plan,
        action: "EDIT",
        unitCount: 1,
        refType: "EDIT_REQUEST",
        refId: req.id,
        idempotencyKey: `qa-debit-edit-${req.id}`,
        cycleKey,
        memo: "QA: edit request submitted",
      });
      if (!posted.ok) throw new Error(`seed debit refused for ${req.id}: ${JSON.stringify(posted)}`);
      debits += 1;
    });
  }

  // A PARTIALLY REFUNDED REFERENCE. The charge above was 4; give back 2 — so
  // Σ REFUND is strictly between 0 and Σ|DEBIT| and the refund bound is
  // exercised in its interesting middle rather than at either end.
  await prisma.$transaction(async (tx) => {
    const r = await refundCreditsInTx(tx, {
      userId: id.creator("credits-billing"),
      refType: "EDIT_REQUEST",
      refId: "qa-edit-cancelled-refunded",
      idempotencyKey: "qa-refund-partial",
      credits: 2,
      cycleKey,
      memo: "QA: half back",
    });
    if (!r.ok) throw new Error(`seed refund refused: ${JSON.stringify(r)}`);
    refunds += 1;
  });

  // A SHEET_PENDING POST WITH ITS CREDITS HELD. The boosted charge happens
  // BEFORE the row is confirmed written, so a pending row that never becomes
  // written is a post the creator paid for and nobody will publish. The
  // reconciler asserts this hold exists for every SHEET_PENDING post.
  for (const [postId, lane] of [
    ["qa-post-sheet-pending", "boosted-rail"],
    ["qa-post-huge-caption", "boosted-rail"],
    ["qa-post-sheet-pending-stale", "workers-crons"],
  ] as const) {
    await prisma.$transaction(async (tx) => {
      const d = await debitCreditsInTx(tx, {
        userId: id.creator(lane),
        plan: "MAX",
        action: "PREMIUM_POST",
        unitCount: 1,
        refType: "SCHEDULED_POST",
        refId: postId,
        idempotencyKey: `qa-debit-hold-${postId}`,
        cycleKey,
        memo: "QA: credits held for a SHEET_PENDING post",
      });
      if (!d.ok) throw new Error(`seed hold refused for ${postId}: ${JSON.stringify(d)}`);
      debits += 1;
    });
  }

  // A charge for the boosted-writeback lane's settled post, so the writeback
  // lane has a reference of its own to reason about.
  await prisma.$transaction(async (tx) => {
    const d = await debitCreditsInTx(tx, {
      userId: id.creator("boosted-writeback"),
      plan: "MAX",
      action: "PREMIUM_POST",
      unitCount: 1,
      refType: "SCHEDULED_POST",
      refId: "qa-post-sheet-published",
      idempotencyKey: "qa-debit-writeback-settled",
      cycleKey,
    });
    if (!d.ok) throw new Error(`seed writeback debit refused: ${JSON.stringify(d)}`);
    debits += 1;
  });

  // ⚠️ THE ONE DELIBERATE RAW WRITE IN THE WHOLE SEED.
  // `balanceCredits` is a CACHED column over an append-only ledger. Every other
  // credit row above went through the real paths precisely so the cache and the
  // ledger AGREE; this one account is pushed out of agreement on purpose, so
  // `reconcile.mts` has something to catch and a green reconciler means
  // something. Any lane that reports THIS account is reporting the fixture.
  const drifted = await prisma.$transaction((tx) =>
    getOrCreateCreditAccountInTx(tx, id.creator("workers-crons")),
  );
  await prisma.creditAccount.update({
    where: { id: drifted.id },
    data: { balanceCredits: { increment: 7 } },
  });

  counted("CreditAccount", "one per credit-metered lane creator; LITE/FREE deliberately have none", accounts);
  counted("CreditLedgerEntry", `${grants} GRANT, ${debits} DEBIT, ${refunds} REFUND — all through the real paths`, grants + debits + refunds);
  counted("CreditAccount (drifted)", "ONE account pushed +7 out of agreement with its ledger, on purpose, so the reconciler is proven", 1);
  return { cycleKey, driftedAccountId: drifted.id };
}

// ── escrow: LIVE vs SANDBOX, stamped ────────────────────────────────────────

async function seedEscrow() {
  const account = await prisma.escrowAccount.create({
    data: {
      id: "qa-escrow-account-brand",
      brandId: "qa-user-brand",
      availableCents: 50_000,
      // The QA environment runs PAYMENT_MODE=sandbox, so the account it would
      // really create is SANDBOX. The LIVE-stamped ENTRY below is the coherence
      // tripwire: a live-stamped row under a sandbox account must be refused,
      // and if it is not, that is a money-shaped launch blocker.
      providerEnvironment: "SANDBOX",
      lifetimeDepositedCents: BigInt(50_000),
    },
  });

  const entries = [
    { suffix: "deposit-sandbox", type: "DEPOSIT" as const, amountCents: 50_000, env: "SANDBOX" as const, balanceAfterCents: 50_000 },
    { suffix: "payout-sandbox", type: "PAYOUT" as const, amountCents: -12_000, env: "SANDBOX" as const, balanceAfterCents: 38_000 },
    { suffix: "deposit-live", type: "DEPOSIT" as const, amountCents: 10_000, env: "LIVE" as const, balanceAfterCents: 48_000 },
  ];
  for (const e of entries) {
    await prisma.escrowLedgerEntry.create({
      data: {
        id: `qa-escrow-entry-${e.suffix}`,
        escrowAccountId: account.id,
        brandId: "qa-user-brand",
        type: e.type,
        amountCents: e.amountCents,
        providerEnvironment: e.env,
        balanceAfterCents: e.balanceAfterCents,
        refType: "MANUAL_ADJUSTMENT",
        refId: `qa-${e.suffix}`,
        idempotencyKey: `qa-escrow-${e.suffix}`,
        memo: "QA seed",
      },
    });
  }
  counted("EscrowAccount", "one SANDBOX-stamped brand account", 1);
  counted("EscrowLedgerEntry", "two SANDBOX and one LIVE — the mixed-environment tripwire", entries.length);
}

// ── the sequential, video-gated creator onboarding roadmap ──────────────────
//
// New on this branch (migrations 20260904140000_creator_roadmap_mode_and_step_progress
// and 20260905000000_user_credits_finances_visited_at). The onboarding stream
// cannot hunt it without three things, and none of them existed in the seed:
//
//   1. a SYSTEM creator per plan with NO progress rows — the state a brand new
//      account is in, where the sequence walk has everything still to do and
//      the nav lock is at its tightest. One per plan because the step list
//      itself is plan-shaped (a LITE creator is locked out of editing by tier,
//      so "editing" behaves differently for them than for MAX);
//   2. a MANUAL creator with three steps ticked — the backfilled population,
//      where `manualCompletedAt` stands in for the live predicate and the
//      complete route is the only writer;
//   3. a real Lesson with a real video object behind EVERY video step, because
//      "you cannot move on until you have watched it" is unreachable when
//      there is nothing to watch. The video is a 10-second stub committed at
//      scripts/qa/seed/fixtures/onboarding-step-stub.mp4 and uploaded through
//      the SAME key layout the admin lesson upload and
//      scripts/attach-onboarding-videos.mts use (`lessonUploadKey`), into the
//      QA MinIO bucket — never the owner's recordings, which are multi-megabyte
//      and live in the production bucket.
//
// ⚠️ THE STUB IS COMMITTED, NOT GENERATED. The seed runs under the egress
// guard, whose child allow-list refuses `ffmpeg` and `ffprobe` by name; a seed
// that shelled out to make its own fixture would either fail or need the guard
// widened. A 10.8 KB file in the tree is cheaper than either, and it keeps the
// seed's own contract — byte-identical rows on every run — which a re-encode
// would not.

/** The steps that carry a video, and the lesson title a creator reads. Same
 *  seven, same titles, as scripts/attach-onboarding-videos.mts — "discord" is
 *  the one step with no recording. */
const ONBOARDING_VIDEO_STEPS = [
  { stepId: "campaign", title: "Boosted vs normal posting, and UGC deals" },
  { stepId: "accounts", title: "Connecting your accounts to UGC deals" },
  { stepId: "inspiration", title: "Finding ideas in the inspiration section" },
  { stepId: "editing", title: "Sending a post to editing" },
  { stepId: "credits", title: "How credits work" },
  { stepId: "finances", title: "Your finances page" },
  { stepId: "publish", title: "Posting and planning" },
] as const;

/** The four creator-facing plans (ADMIN is not one). */
const ROADMAP_PLANS = ["FREE", "LITE", "PRO", "MAX"] as const;

/** What the MANUAL creator has already ticked: the first three, in order, so
 *  the sequence walk has a real "next" rather than an empty or a finished one. */
const MANUAL_DONE_STEPS = ["discord", "campaign", "accounts"] as const;

const STUB_VIDEO = path.resolve(import.meta.dirname, "fixtures/onboarding-step-stub.mp4");
/** Exactly 10s, measured with ffprobe when the fixture was made. Written out
 *  rather than probed: `ffprobe` is refused by the guard's child allow-list. */
const STUB_VIDEO_SECONDS = 10;

async function seedOnboardingRoadmap() {
  const org = await getOrCreatePlatformOrg(prisma);

  const course = await prisma.course.upsert({
    where: { id: "qa-course-roadmap-material" },
    update: { brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE },
    create: { id: "qa-course-roadmap-material", brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE, published: false },
    select: { id: true },
  });
  const courseModule = await prisma.courseModule.upsert({
    where: { id: "qa-module-roadmap-steps" },
    update: { courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
    create: { id: "qa-module-roadmap-steps", courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
    select: { id: true },
  });
  counted("Course + CourseModule", "the platform org's \"Creator roadmap material\" container", 2);

  const steps: NonNullable<CreatorRoadmapOverrides["steps"]> = {};
  for (const [index, entry] of ONBOARDING_VIDEO_STEPS.entries()) {
    const lessonId = `qa-lesson-roadmap-${entry.stepId}`;
    // A DETERMINISTIC uuid, not randomUUID(): the lesson-upload ownership check
    // (`LESSON_OBJECT_NAME`, lib/community/lesson-upload-limits.ts) demands the
    // object be named `<uuid>.<ext>` and nothing else, and a fresh uuid per run
    // would leave an orphan object in the bucket on every re-seed.
    const uuid = `00000000-0000-4000-8000-00000000000${index}`;
    const key = lessonUploadKey(org.id, lessonId, uuid, "mp4");
    await uploadLocalFile(key, STUB_VIDEO, "video/mp4");
    await prisma.lesson.upsert({
      where: { id: lessonId },
      update: {
        moduleId: courseModule.id,
        title: entry.title,
        videoPath: key,
        durationSec: STUB_VIDEO_SECONDS,
        sortOrder: index,
        // Already web-sane, so the original IS the rendition — the schema's own
        // word for "do not re-encode". Nothing enqueues a transcode here: only
        // PATCH /api/community/courses/lessons/[id] does, and this is Prisma.
        videoTranscodeStatus: "SKIPPED",
        videoRenditionPath: null,
      },
      create: {
        id: lessonId,
        moduleId: courseModule.id,
        title: entry.title,
        videoPath: key,
        durationSec: STUB_VIDEO_SECONDS,
        sortOrder: index,
        videoTranscodeStatus: "SKIPPED",
      },
      select: { id: true },
    });
    steps[entry.stepId] = { lessonId };
  }
  counted("Lesson", `a 10s stub video on each of the ${ONBOARDING_VIDEO_STEPS.length} video steps, in MinIO`, ONBOARDING_VIDEO_STEPS.length);

  // Every attached video is REQUIRED — required is the ABSENCE of an entry in
  // `optionalVideoSteps`, so the key is left off entirely.
  const overrides: CreatorRoadmapOverrides = { steps };
  await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: { creatorRoadmapOverrides: overrides as object },
    create: { id: "default", creatorRoadmapOverrides: overrides as object },
  });
  counted("SiteSettings", "creatorRoadmapOverrides: every video step required", 1);

  // ── the SYSTEM population: one per plan, no progress rows at all ─────────
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  for (const plan of ROADMAP_PLANS) {
    await prisma.user.create({
      data: {
        id: `qa-user-roadmap-${plan.toLowerCase()}`,
        email: `roadmap-${plan.toLowerCase()}@${DOMAIN}`,
        name: `QA Roadmap ${plan}`,
        passwordHash,
        emailVerified: true,
        // NOT onboardingCompleted: the whole point is a creator the sequence
        // walk still has everything to do for.
        onboardingCompleted: false,
        plan,
        roadmapMode: "SYSTEM",
      },
    });
  }
  counted("User", `SYSTEM roadmap mode, no progress rows, one per plan (${ROADMAP_PLANS.join(", ")})`, ROADMAP_PLANS.length);

  // ── the MANUAL population: the backfilled shape, three steps ticked ──────
  await prisma.user.create({
    data: {
      id: "qa-user-roadmap-manual",
      email: `roadmap-manual@${DOMAIN}`,
      name: "QA Roadmap MANUAL",
      passwordHash,
      emailVerified: true,
      onboardingCompleted: true,
      plan: "MAX",
      roadmapMode: "MANUAL",
    },
  });
  for (const [index, stepId] of MANUAL_DONE_STEPS.entries()) {
    await prisma.creatorOnboardingStepProgress.create({
      data: {
        id: `qa-roadmap-progress-manual-${stepId}`,
        userId: "qa-user-roadmap-manual",
        stepId,
        // Ticked by hand, in order, one hour apart — MANUAL mode only; the
        // complete route refuses a SYSTEM creator outright.
        manualCompletedAt: hours(-(MANUAL_DONE_STEPS.length - index)),
      },
    });
  }
  counted("CreatorOnboardingStepProgress", `${MANUAL_DONE_STEPS.length} steps ticked by hand for the MANUAL creator`, MANUAL_DONE_STEPS.length);

  // ── the ten lane creators stay MANUAL, deliberately ──────────────────────
  // They are this seed's pre-existing accounts, and the migration's own
  // backfill makes every account that predates the feature MANUAL for a stated
  // reason: SYSTEM would wall a creator who finished these steps months ago
  // behind videos that did not exist yet. Leaving them on the column DEFAULT
  // (SYSTEM) would nav-lock all ten and change every other lane's behaviour as
  // a side effect of this one merge. The SYSTEM population above is where that
  // state is hunted.
  const laned = await prisma.user.updateMany({
    where: { id: { startsWith: "qa-user-" }, NOT: { id: { startsWith: "qa-user-roadmap-" } } },
    data: { roadmapMode: "MANUAL" },
  });
  counted("User", "the pre-existing qa-* accounts pinned to MANUAL (the migration's own backfill rule)", laned.count);
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const target = assertQaDatabase();
  console.log(`[qa-seed] target ${target}`);
  console.log(`[qa-seed] now = ${NOW.toISOString()} (override with QA_SEED_NOW)`);

  await reset();
  console.log("[qa-seed] reset: every qa-* row removed");

  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  await seedUsers(passwordHash);
  await seedEditorProfiles();
  await seedCampaignsAndAccounts();
  await seedPosts();
  await seedEditRequests();
  const { cycleKey } = await seedCredits();
  await seedEscrow();
  await seedOnboardingRoadmap();

  const width = Math.max(...summary.map((s) => s.table.length), 24);
  console.log("");
  console.log(`${"TABLE".padEnd(width)}  ROWS  WHAT`);
  console.log(`${"-".repeat(width)}  ----  ${"-".repeat(60)}`);
  for (const s of summary) {
    console.log(`${s.table.padEnd(width)}  ${String(s.rows).padStart(4)}  ${s.what}`);
  }
  console.log("");
  console.log(`Lanes: ${LANES.join(", ")}`);
  console.log(`Logins: creator-<lane>@${DOMAIN} / editor-<lane>@${DOMAIN}, plus brand@ admin@ legacy-pro@ cancelled@`);
  console.log(`Onboarding roadmap: roadmap-{free,lite,pro,max}@${DOMAIN} (SYSTEM, no progress) and roadmap-manual@${DOMAIN} (MANUAL, ${MANUAL_DONE_STEPS.length} ticked)`);
  console.log(`Password: ${PASSWORD} (every account; never max@ripple.local)`);
  console.log(`Credit cycle seeded: ${cycleKey}`);
  console.log("");
  console.log("Next, the money reconciler. Bare, it MUST report exactly ONE violation — the");
  console.log("deliberately drifted account. Anything else is a real defect or a seed bug:");
  console.log("  npx tsx scripts/qa/seed/reconcile.mts");
  console.log("Between hunt rounds, exclude that one fixture so a green run means something:");
  console.log(`  QA_RECONCILE_IGNORE=${id.creator("workers-crons")} npx tsx scripts/qa/seed/reconcile.mts`);
  await prisma.$disconnect();
}

await main();
