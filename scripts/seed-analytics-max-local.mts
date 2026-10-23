/**
 * scripts/seed-analytics-max-local.mts — GIVE THE LOCAL `max@ripple.local`
 * ACCOUNT ENOUGH METRIC ROWS THAT EVERY SECTION OF /analytics RENDERS.
 *
 * Owner, 2026-09-03: *"can you load in some fake data for the max local
 * account on the analytics page"*.
 *
 * ═══ WHY THE PAGE IS EMPTY ════════════════════════════════════════════════
 * `/analytics` redirects to `/dashboard`, whose every figure is aggregated
 * from **`PlatformPost`** rows reached through
 * `PlatformPost → ConnectedAccount → Campaign`. The account already has the
 * STRUCTURE (5 deals, connected accounts, scheduled posts) — what it lacks is
 * the metric rows:
 *   - 7 PlatformPosts total, ALL on ONE Instagram account, on ONE deal, all
 *     posted in May 2026. Every windowed aggregate (30d/90d trends, hero
 *     deltas, cadence, views-by-campaign, top videos, latest posts) reads
 *     `postedAt` inside a window, so every one of them saw zero rows.
 *   - 0 `UnifiedVideo` groups, so nothing exercised the cross-platform
 *     de-dup the earnings total is built on.
 *   - 16 of the 17 `ScheduledPost` rows are CANCELLED with an empty
 *     `description` and no target, which is exactly the "orphan draft" shape
 *     Recent Activity filters OUT — so that panel was empty too.
 *
 * ⚠️ TWO THINGS THE VIEWS CHART DOES **NOT** COME FROM, contrary to the
 * obvious guess:
 *   - `PostViewSnapshot` is read by NONE of the dashboard routes. The
 *     views-over-time series is `buildViewsByPlatform`, which buckets each
 *     post's `viewCount` by the UTC day of its `postedAt`. Chart SHAPE
 *     therefore comes from spreading `postedAt`, not from a snapshot series.
 *     Snapshots are still written here (they are the honest per-post history,
 *     and other surfaces read them), but they are not what makes this page
 *     draw.
 *   - `viewsFrozen` is read nowhere in the UI — there is no "Views final" tag
 *     on this page today. It is still set correctly (a post older than
 *     `DEFAULT_VIEW_FREEZE_DAYS` has stopped counting) so the rows are not a
 *     lie, but nothing renders it.
 *
 * ═══ ⛔ LOOPBACK ONLY ══════════════════════════════════════════════════════
 * `.env.local` in the REPO ROOT holds a REAL PRODUCTION `DATABASE_URL`. The
 * first thing this script does is `assertLoopbackDatabaseUrl` (see
 * `lib/local-db-guard.ts`, unit-tested in `__tests__/local-db-guard.test.ts`):
 * anything that is not `localhost` / `127.0.0.1` / `::1` / `0.0.0.0` throws
 * before a single row is read. The target `host:port/dbname` is printed; the
 * URL itself never is — it carries a credential.
 *
 * ═══ ⛔ NOTHING MONEY-REAL ═════════════════════════════════════════════════
 * No Stripe id, no `PayCycle` / `PayCycleEntry` / payout row, no credit-ledger
 * entry — nothing a job, cron or webhook could later act on or reconcile.
 * The only money-adjacent columns written are the per-post RATE SNAPSHOTS on
 * `PlatformPost` (`paymentPerVideoSnapshot` and friends). Those are DISPLAY
 * inputs: `calcSnapshotDashboardEarnings` DERIVES the earnings figure from
 * them, so writing them is what makes the dashboard's dollars reconcile with
 * the seeded views instead of being an independent invented number. They are
 * copied verbatim from each deal's CURRENT rate, which is exactly what a real
 * sync would have snapshotted.
 *
 * ═══ IDEMPOTENT ═══════════════════════════════════════════════════════════
 * Every row is keyed on the literal `seed:analytics` (`grep -r seed:analytics`)
 * and every number is drawn from a DETERMINISTIC PRNG seeded by the video
 * index — so a re-run rewrites the same rows with the same values rather than
 * doubling anything. `PlatformPost` is upserted on its natural unique key
 * `(connectedAccountId, platformPostId)`, which also means this script can
 * never overwrite a post it did not create: a real post's `platformPostId` is
 * a platform id, never `seed:analytics:*`. Snapshots have no unique key, so
 * they are deleted and rewritten — scoped to THIS script's posts only.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-analytics-max-local.mts
 *
 * Options:
 *   --user <email>   seed a different LOCAL account (default max@ripple.local)
 *   --videos <n>     how many synthetic videos to fan out (default 24)
 */
import { Platform, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { assertLoopbackDatabaseUrl } from "@/lib/local-db-guard";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

// ── 0. THE RAIL ───────────────────────────────────────────────────────────
// Before anything else, and before any read. Throws on a non-loopback host.
const target = assertLoopbackDatabaseUrl(process.env.DATABASE_URL);
console.log(`target database: ${target}`);

/** The one literal every seeded row is keyed on. */
const SEED = "seed:analytics";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const email = arg("user") ?? "max@ripple.local";
/**
 * ~1 video per day over the 60-day spread below. The count is deliberately
 * NOT "one per existing ScheduledPost": the views-over-time chart buckets
 * `viewCount` by the UTC DAY of `postedAt`, so a sparse set draws isolated
 * spikes with flat zero between them — technically real data, visually a
 * broken chart. One posting day per calendar day is what gives the series a
 * line to follow.
 */
const VIDEO_COUNT = Number(arg("videos") ?? 55);

// ── DETERMINISM ───────────────────────────────────────────────────────────
// A re-run must produce byte-identical numbers, otherwise "idempotent" only
// means "no duplicate rows" while every chart silently redraws. mulberry32
// over a string hash gives that for free and needs no dependency.
function rngFor(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reach differs by platform — a TikTok cut out-reaches its YouTube twin. */
const PLATFORM_REACH: Record<string, number> = {
  TIKTOK: 2.4,
  INSTAGRAM: 1,
  YOUTUBE: 0.55,
  FACEBOOK: 0.28,
};

/** Deals with no connected account get handle-only rows on these platforms. */
const FILLER_PLATFORMS: Platform[] = [
  Platform.INSTAGRAM,
  Platform.TIKTOK,
  Platform.YOUTUBE,
];

const DAY_MS = 86_400_000;
const now = new Date();

// ── 1. THE ACCOUNT ────────────────────────────────────────────────────────
const user = await prisma.user.findUnique({
  where: { email },
  select: { id: true, name: true, plan: true },
});
if (!user) {
  console.error(`REFUSING: no local user with email "${email}".`);
  process.exit(1);
}

/** Count the tables this script owns, for the before/after proof. */
async function census() {
  const [platformPosts, snapshots, unifiedVideos, accounts, scheduledPosts] =
    await Promise.all([
      prisma.platformPost.count({
        where: { connectedAccount: { userId: user!.id } },
      }),
      prisma.postViewSnapshot.count({
        where: { platformPost: { connectedAccount: { userId: user!.id } } },
      }),
      prisma.unifiedVideo.count({ where: { userId: user!.id } }),
      prisma.connectedAccount.count({ where: { userId: user!.id } }),
      prisma.scheduledPost.count({ where: { userId: user!.id } }),
    ]);
  return { platformPosts, snapshots, unifiedVideos, accounts, scheduledPosts };
}
const before = await census();

// ── 2. THE DEALS ──────────────────────────────────────────────────────────
const campaigns = await prisma.campaign.findMany({
  // Same gate the dashboard's campaign cards use — a master or archived deal
  // never appears there, so seeding one would write invisible rows.
  where: { userId: user.id, archivedAt: null, isMaster: false },
  orderBy: { createdAt: "asc" },
  select: {
    id: true,
    name: true,
    fulfilment: true,
    paymentPerVideo: true,
    basePayMinViews: true,
    viewBonuses: true,
    viewBonusMode: true,
    viewAggregationMode: true,
    cpmRate: true,
    cpmViewUnit: true,
    cpmCapViews: true,
    cpmTiers: true,
    cpmMode: true,
    cpmMinViews: true,
    tierEvaluationMode: true,
    viewFreezeDays: true,
    connectedAccounts: {
      where: { disconnectedAt: null },
      select: { id: true, platform: true, username: true },
      orderBy: { createdAt: "asc" },
    },
  },
});
if (campaigns.length === 0) {
  console.error(`REFUSING: ${email} has no live deals to attach posts to.`);
  process.exit(1);
}

const notes: string[] = [];

// ── 3. EVERY DEAL NEEDS AN ACCOUNT, AND A PAYABLE RATE ────────────────────
// A deal with no live connected account can hold no PlatformPost at all, so
// it would stay invisible on the page no matter how much data we write. The
// filler rows are handle-only, exactly like scripts/seed-trial-owner-testing:
// `provider: "PARTNER"` + `accessToken: ""` means `hasApiRail()` is false and
// every publish edge throws before reaching a platform. No credential is
// stored because there is none.
//
// A deal with `paymentPerVideo = null` derives $0 for every video, which is a
// truthful reading of an unconfigured deal but leaves two of the five cards
// reading "$0". Since the whole point is a page with numbers on it, this
// script CONFIGURES a rate on such a deal (and says so below). It only ever
// fills a NULL — an owner-set rate is never overwritten.
const FILLER_RATE = [25, 35, 20, 40, 30];

for (const [ci, campaign] of campaigns.entries()) {
  if (campaign.connectedAccounts.length === 0) {
    // Two platforms per filler deal so the platform-mix donut has more than
    // one slice on it, and cross-platform de-dup gets exercised there too.
    const wanted = [
      FILLER_PLATFORMS[ci % FILLER_PLATFORMS.length]!,
      FILLER_PLATFORMS[(ci + 1) % FILLER_PLATFORMS.length]!,
    ];
    for (const platform of wanted) {
      const platformUserId = `${SEED}:${campaign.id}:${platform.toLowerCase()}`;
      const created = await prisma.connectedAccount.upsert({
        where: {
          userId_platform_platformUserId: {
            userId: user.id,
            platform,
            platformUserId,
          },
        },
        update: { campaignId: campaign.id, disconnectedAt: null },
        create: {
          userId: user.id,
          campaignId: campaign.id,
          platform,
          platformUserId,
          username: `max_${campaign.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`.slice(0, 30),
          provider: "PARTNER",
          // The field that makes the row unable to reach a platform.
          accessToken: "",
          disconnectedAt: null,
        },
        select: { id: true, platform: true, username: true },
      });
      campaign.connectedAccounts.push(created);
    }
    notes.push(`account: created ${wanted.length} handle-only rows for "${campaign.name}"`);
  }

  if (campaign.paymentPerVideo == null) {
    const rate = FILLER_RATE[ci % FILLER_RATE.length]!;
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { paymentPerVideo: new Prisma.Decimal(rate) },
    });
    campaign.paymentPerVideo = new Prisma.Decimal(rate);
    notes.push(`rate: "${campaign.name}" had no paymentPerVideo, set $${rate}/video`);
  }
}

// ── 4. THUMBNAILS ─────────────────────────────────────────────────────────
// Reuse image URLs that already resolve in THIS database rather than inventing
// ones that 404 — a broken tile in the top-videos grid reads as a bug.
const existingMedia = await prisma.platformPost.findMany({
  where: {
    connectedAccount: { userId: user.id },
    mediaUrl: { not: null },
    platformPostId: { not: { startsWith: SEED } },
  },
  select: { mediaUrl: true },
  take: 24,
});
const thumbs = [...new Set(existingMedia.map((m) => m.mediaUrl!))];

// ── 5. THE VIDEOS ─────────────────────────────────────────────────────────
// One synthetic video per index, round-robined across the deals and fanned out
// to 1-3 of that deal's platforms. Each fan-out shares ONE UnifiedVideo, so
// the cross-platform copies collapse to a single paid video exactly as a real
// matched group does.
interface SeededPost {
  campaignName: string;
  campaignId: string;
  platform: string;
  views: number;
  postedAt: Date;
  frozen: boolean;
  snapshots: number;
}
const seeded: SeededPost[] = [];

for (let v = 0; v < VIDEO_COUNT; v++) {
  const label = `${SEED} v${String(v).padStart(2, "0")}`;
  const rand = rngFor(label);
  const campaign = campaigns[v % campaigns.length]!;
  const accounts = campaign.connectedAccounts;

  // Spread postedAt over the last 60 days, oldest first, with jitter — so the
  // 14-day freeze line falls INSIDE the set and both the live and the
  // "Views final" states have posts to show.
  const ageDays = Math.round(
    (59 * (VIDEO_COUNT - 1 - v)) / Math.max(1, VIDEO_COUNT - 1) + rand() * 0.9,
  );
  const postedAt = new Date(
    now.getTime() - ageDays * DAY_MS - Math.floor(rand() * 20) * 3_600_000,
  );
  const frozen = ageDays > DEFAULT_VIEW_FREEZE_DAYS;

  // A believable reach distribution: a long tail in the low thousands, and
  // roughly one video in six that breaks out. A flat set of numbers is the
  // tell that data is fake.
  const breakout = rand() < 0.17;
  const base = breakout
    ? 40_000 + Math.floor(rand() * 260_000)
    : 900 + Math.floor(rand() * 7_500);

  // 1-3 platforms for this video, taken from this deal's accounts.
  const fanout = 1 + Math.floor(rand() * Math.min(3, accounts.length));
  const chosen = accounts.slice(0, fanout);

  const unified = await prisma.unifiedVideo.upsert({
    // No natural unique key exists, so the id is DERIVED from the seed label:
    // stable across runs, and impossible to collide with a cuid().
    where: { id: `${SEED}-uv-${user.id.slice(-6)}-${v}` },
    update: { label },
    create: { id: `${SEED}-uv-${user.id.slice(-6)}-${v}`, userId: user.id, label },
    select: { id: true },
  });

  for (const account of chosen) {
    const reach = PLATFORM_REACH[account.platform] ?? 1;
    const views = Math.max(1, Math.round(base * reach * (0.72 + rand() * 0.56)));
    // Engagement ratios inside the bands these platforms actually sit in:
    // ~2-7% like rate, and roughly a comment per 25-60 likes.
    const likeCount = Math.round(views * (0.02 + rand() * 0.05));
    const commentCount = Math.round(likeCount / (25 + rand() * 35));
    const shareCount = Math.round(likeCount * (0.04 + rand() * 0.09));
    const savedCount =
      account.platform === "TIKTOK" ? 0 : Math.round(likeCount * (0.05 + rand() * 0.12));

    const platformPostId = `${SEED}:${v}:${account.platform.toLowerCase()}`;
    // Rate snapshot = the deal's CURRENT rate, which is what a sync at
    // postedAt would have captured. This is what makes the dashboard's
    // dollars derive from the views above rather than be a second guess.
    // `Prisma.DbNull` (not `null`) is how a nullable Json column is set to SQL
    // NULL. It matters here: `resolveRowRate` decides "has a snapshot" from
    // RAW column nullness, and an explicit `[]` IS a snapshot while NULL is
    // not — so the two must not be conflated.
    const jsonOrNull = (v: Prisma.JsonValue | null) =>
      v == null ? Prisma.DbNull : (v as Prisma.InputJsonValue);
    const snapshot = {
      paymentPerVideoSnapshot: campaign.paymentPerVideo,
      basePayMinViewsSnapshot: campaign.basePayMinViews,
      viewBonusesSnapshot: jsonOrNull(campaign.viewBonuses),
      viewBonusModeSnapshot: campaign.viewBonusMode,
      cpmRateSnapshot: campaign.cpmRate,
      cpmViewUnitSnapshot: campaign.cpmViewUnit,
      cpmCapViewsSnapshot: campaign.cpmCapViews,
      cpmTiersSnapshot: jsonOrNull(campaign.cpmTiers),
      cpmModeSnapshot: campaign.cpmMode,
      cpmMinViewsSnapshot: campaign.cpmMinViews,
      tierEvaluationModeSnapshot: campaign.tierEvaluationMode,
    };
    const mutable = {
      caption: `${["Day in the life", "Honest review", "3 things I wish I knew", "How I actually use it", "Unboxing"][v % 5]} — ${campaign.name}`,
      mediaUrl: thumbs.length ? thumbs[(v * 3 + chosen.indexOf(account)) % thumbs.length]! : null,
      mediaType: "VIDEO",
      viewCount: views,
      likeCount,
      commentCount,
      shareCount,
      savedCount,
      postedAt,
      viewsFrozen: frozen,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      // The freshness signal the UI reads: a frozen post stopped being
      // fetched on the day it froze, a live one was fetched just now.
      viewsSyncedAt: frozen
        ? new Date(postedAt.getTime() + DEFAULT_VIEW_FREEZE_DAYS * DAY_MS)
        : now,
      ...snapshot,
    };

    const post = await prisma.platformPost.upsert({
      where: {
        connectedAccountId_platformPostId: {
          connectedAccountId: account.id,
          platformPostId,
        },
      },
      update: mutable,
      create: {
        connectedAccountId: account.id,
        platformPostId,
        platform: account.platform as Platform,
        ...mutable,
      },
      select: { id: true },
    });

    await prisma.unifiedVideoLink.upsert({
      where: { platformPostId: post.id },
      update: { unifiedVideoId: unified.id },
      create: { unifiedVideoId: unified.id, platformPostId: post.id },
    });

    // ── The views-over-time series ──────────────────────────────────────
    // A daily point from postedAt to the freeze date (or now), following a
    // saturating curve — steep in the first days, flattening after — so the
    // chart has the shape a real video has instead of a straight line.
    const lastDay = frozen ? DEFAULT_VIEW_FREEZE_DAYS : ageDays;
    const points: { platformPostId: string; views: number; likes: number; comments: number; capturedAt: Date }[] = [];
    for (let d = 0; d <= lastDay; d++) {
      const t = lastDay === 0 ? 1 : d / lastDay;
      // 1 - e^(-kt) normalised to hit exactly `views` on the final day, so
      // the series and the row's viewCount can never disagree.
      const k = 4.2;
      const frac = (1 - Math.exp(-k * t)) / (1 - Math.exp(-k));
      const capturedAt = new Date(postedAt.getTime() + d * DAY_MS);
      if (capturedAt > now) break;
      points.push({
        platformPostId: post.id,
        views: Math.max(1, Math.round(views * frac)),
        likes: Math.max(0, Math.round(likeCount * frac)),
        comments: Math.max(0, Math.round(commentCount * frac)),
        capturedAt,
      });
    }
    // PostViewSnapshot has no unique key, so idempotency is delete-then-write
    // — scoped to THIS post, which this script provably owns (its
    // platformPostId is `seed:analytics:*`).
    await prisma.postViewSnapshot.deleteMany({ where: { platformPostId: post.id } });
    await prisma.postViewSnapshot.createMany({ data: points });

    seeded.push({
      campaignName: campaign.name,
      campaignId: campaign.id,
      platform: account.platform,
      views,
      postedAt,
      frozen,
      snapshots: points.length,
    });
  }
}

// ── 6. RECENT ACTIVITY ────────────────────────────────────────────────────
// The "Recent Activity" panel reads ScheduledPost, not PlatformPost, and it
// filters OUT the orphan-draft shape (`videoId: null` AND no target AND
// `description: ""` AND `creativePhase: "NOT_STARTED"`) — which is precisely
// what 16 of this account's 17 existing rows are. So the panel stayed empty
// however many platform posts we wrote. A non-empty `description` is the
// cheapest field that clears that filter, so these rows carry one.
//
// PUBLISHED with an `updatedAt` inside the trailing week is also what lights
// the "Via Ripple" tile. Nothing is attached to a target or a video, so no
// publish path can ever pick these up.
// The "Scheduled" tile counts the LIVE queue via `reallyScheduledWhere`,
// which admits a row with no video and no target as long as it carries a
// campaign — so the last few are SCHEDULED into the future instead of
// PUBLISHED into the past, and the tile stops reading 0.
const RECENT = 8;
const QUEUED = 4;
for (let i = 0; i < RECENT + QUEUED; i++) {
  const campaign = campaigns[i % campaigns.length]!;
  const queued = i >= RECENT;
  const id = `${SEED}-sp-${user.id.slice(-6)}-${i}`;
  const data = {
    userId: user.id,
    campaignId: campaign.id,
    description: queued
      ? `Queued — ${campaign.name}`
      : `${["Posted", "Went live", "Delivered", "Shipped"][i % 4]} — ${campaign.name}`,
    status: queued ? ("SCHEDULED" as const) : ("PUBLISHED" as const),
    scheduledAt: queued
      ? new Date(now.getTime() + (i - RECENT + 1) * 19 * 3_600_000)
      : new Date(now.getTime() - i * 9 * 3_600_000),
  };
  await prisma.scheduledPost.upsert({
    where: { id },
    update: data,
    create: { id, ...data },
  });
}
notes.push(
  `activity: ${RECENT} PUBLISHED + ${QUEUED} SCHEDULED ScheduledPost rows (no target, no video)`,
);

// ── 7. THE PROOF ──────────────────────────────────────────────────────────
const after = await census();

const byCampaign = new Map<string, { posts: number; views: number }>();
for (const s of seeded) {
  const row = byCampaign.get(s.campaignName) ?? { posts: 0, views: 0 };
  row.posts += 1;
  row.views += s.views;
  byCampaign.set(s.campaignName, row);
}

console.log(`\n${email}  (${user.name}, plan ${user.plan})`);
for (const n of notes) console.log(`  ${n}`);
console.log("\n  row counts (this user):");
console.table([
  { table: "ConnectedAccount", before: before.accounts, after: after.accounts },
  { table: "PlatformPost", before: before.platformPosts, after: after.platformPosts },
  { table: "PostViewSnapshot", before: before.snapshots, after: after.snapshots },
  { table: "UnifiedVideo", before: before.unifiedVideos, after: after.unifiedVideos },
  { table: "ScheduledPost", before: before.scheduledPosts, after: after.scheduledPosts },
]);
console.log("  seeded content per deal:");
console.table(
  [...byCampaign.entries()].map(([name, r]) => ({
    deal: name,
    platformPosts: r.posts,
    views: r.views,
  })),
);
console.log(
  `  ${seeded.length} platform posts across ${byCampaign.size} deals · ` +
    `${seeded.filter((s) => s.frozen).length} frozen (older than ` +
    `${DEFAULT_VIEW_FREEZE_DAYS}d) / ${seeded.filter((s) => !s.frozen).length} still counting · ` +
    `${seeded.reduce((a, s) => a + s.snapshots, 0)} view snapshots`,
);

await prisma.$disconnect();
